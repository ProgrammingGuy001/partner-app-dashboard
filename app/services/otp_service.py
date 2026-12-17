import logging
import threading
from datetime import datetime, timedelta, timezone

import requests
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.config import settings
from app.model.ip import ip
from app.model.otp_session import OTPSession
from app.utils.helpers import capitalize_first_name, generate_otp

logger = logging.getLogger(__name__)
pwd_context = CryptContext(schemes=["argon2"], deprecated="auto")


class OTPRateLimited(Exception):
    """Too many codes were sent to this phone number recently."""


# A real argon2 hash of a throwaway value, verified against when the phone or code session
# does not exist, so unknown numbers cost the same time as known ones.
_DUMMY_HASH = pwd_context.hash("000000")


class OTPService:
    LOGIN_PURPOSE = "ip_login"
    # Sends allowed per (client address, phone) in the window. Keyed by both so a stranger
    # can only use up their own allowance, never the owner's.
    SEND_LIMIT = 3
    SEND_WINDOW_MINUTES = 10
    # Cost fuse per phone across every address; far above any real person's needs.
    PHONE_FUSE = 30
    # ponytail: in-process, like the slowapi limits; move to Redis/DB if more than one replica runs.
    _sends: dict[tuple[str, str], list[datetime]] = {}
    _sends_lock = threading.Lock()

    @staticmethod
    def check_send_allowed(client_ip: str, phone_number: str) -> None:
        """Count a send request for this address and phone, known number or not, so the
        reply is the same for both. Raises OTPRateLimited past the limit."""
        now = datetime.utcnow()
        cutoff = now - timedelta(minutes=OTPService.SEND_WINDOW_MINUTES)
        with OTPService._sends_lock:
            if len(OTPService._sends) > 10_000:
                OTPService._sends = {
                    key: [t for t in times if t > cutoff]
                    for key, times in OTPService._sends.items()
                    if any(t > cutoff for t in times)
                }
            key = (client_ip, phone_number)
            times = [t for t in OTPService._sends.get(key, []) if t > cutoff]
            if len(times) >= OTPService.SEND_LIMIT:
                OTPService._sends[key] = times
                raise OTPRateLimited("Too many codes sent. Wait 10 minutes and try again.")
            times.append(now)
            OTPService._sends[key] = times

    @staticmethod
    def _mask_phone(phone_number: str) -> str:
        if not phone_number:
            return "unknown"
        if len(phone_number) <= 4:
            return "*" * len(phone_number)
        return f"{phone_number[:2]}****{phone_number[-2:]}"

    @staticmethod
    def generate_and_store_otp(db: Session, phone_number: str) -> str:
        """Generate OTP and persist in otp_sessions."""
        otp = settings.fixed_login_code(phone_number) or generate_otp(settings.OTP_LENGTH)
        expiry_time = datetime.now(timezone.utc) + timedelta(
            minutes=settings.OTP_EXPIRY_MINUTES
        )

        user = db.query(ip).filter(ip.phone_number == phone_number).first()
        if not user:
            raise Exception("User not found")

        # Keep recent rows: they are the per-phone send count and the failed-attempt
        # history. Re-requesting a code must not reset either.
        now = datetime.utcnow()
        window_start = now - timedelta(minutes=OTPService.SEND_WINDOW_MINUTES)
        db.query(OTPSession).filter(
            OTPSession.purpose == OTPService.LOGIN_PURPOSE,
            OTPSession.phone_number == phone_number,
            OTPSession.created_at < now - timedelta(days=1),
        ).delete(synchronize_session=False)
        recent = (
            db.query(OTPSession)
            .filter(
                OTPSession.purpose == OTPService.LOGIN_PURPOSE,
                OTPSession.phone_number == phone_number,
                OTPSession.created_at >= window_start,
            )
            .with_for_update()
            .all()
        )
        if len(recent) >= OTPService.PHONE_FUSE:
            db.rollback()
            raise OTPRateLimited("Too many codes sent. Wait 10 minutes and try again.")
        # ponytail: carries failures across codes but leaves one try, so a real user is
        # never locked out of a fresh code; ceiling is ~MAX_ATTEMPTS + SEND_LIMIT guesses per window.
        carried = min(
            sum(row.attempt_count or 0 for row in recent),
            settings.OTP_MAX_ATTEMPTS - 1,
        )
        for row in recent:
            row.is_used = True

        db.add(
            OTPSession(
                purpose=OTPService.LOGIN_PURPOSE,
                phone_number=phone_number,
                otp_hash=pwd_context.hash(str(otp)),
                expires_at=expiry_time,
                ip_user_id=user.id,
                is_used=False,
                attempt_count=carried,
            )
        )
        db.commit()

        if settings.log_plaintext_otp:
            logger.warning(
                "OTP_DEBUG purpose=%s phone=%s otp=%s expires_at=%s",
                OTPService.LOGIN_PURPOSE,
                OTPService._mask_phone(phone_number),
                otp,
                expiry_time.isoformat(),
            )

        return otp

    @staticmethod
    def verify_otp(db: Session, phone_number: str, otp: str) -> bool:
        """Verify OTP from otp_sessions."""
        session = (
            db.query(OTPSession)
            .filter(
                OTPSession.purpose == OTPService.LOGIN_PURPOSE,
                OTPSession.phone_number == phone_number,
                OTPSession.is_used == False,
            )
            .order_by(OTPSession.created_at.desc())
            .with_for_update()
            .first()
        )

        if not session:
            pwd_context.verify(str(otp).strip(), _DUMMY_HASH)
            return False

        expiry = session.expires_at
        if expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=timezone.utc)

        if expiry < datetime.now(timezone.utc):
            session.is_used = True
            db.commit()
            return False

        if (session.attempt_count or 0) >= settings.OTP_MAX_ATTEMPTS:
            session.is_used = True
            db.commit()
            return False

        if not pwd_context.verify(str(otp).strip(), session.otp_hash):
            session.attempt_count = (session.attempt_count or 0) + 1
            if session.attempt_count >= settings.OTP_MAX_ATTEMPTS:
                session.is_used = True
            db.commit()
            return False

        session.is_used = True
        db.commit()
        return True

    @staticmethod
    def send_sms(mobile_number: str, first_name: str, otp_code: str) -> bool:
        formatted_number = (
            mobile_number
            if mobile_number.startswith("91")
            else f"91{mobile_number}"
        )

        if not settings.should_send_sms:
            logger.warning(
                "SMS_DISABLED environment=%s purpose=%s phone=%s otp=%s",
                settings.normalized_environment,
                OTPService.LOGIN_PURPOSE,
                OTPService._mask_phone(formatted_number),
                otp_code if settings.log_plaintext_otp else "<redacted>",
            )
            return True

        try:
            username = settings.RML_SMS_USERNAME
            password = settings.RML_SMS_PASSWORD
            sender_id = settings.RML_SMS_SENDER_ID
            entity_id = settings.RML_SMS_ENTITY_ID
            template_id = settings.RML_SMS_TEMPLATE_ID

            capitalized_first_name = capitalize_first_name(first_name)
            message = (
                f"Hi {capitalized_first_name}, Here's your Modula OTP: {otp_code}. "
                "Keep it safe and don't share it with anyone. - Team Modula"
            )

            response = requests.post(
                "https://sms6.rmlconnect.net:8443/bulksms/bulksms",
                data={
                    "username": username,
                    "password": password,
                    "type": "0",
                    "dlr": "1",
                    "destination": formatted_number,
                    "source": sender_id,
                    "message": message,
                    "entityid": entity_id,
                    "tempid": template_id,
                },
                timeout=10,
            )
            response.raise_for_status()
            logger.info(f"OTP sent successfully to {formatted_number[:4]}****")
            return True
        except requests.exceptions.RequestException as e:
            logger.error(f"Error sending SMS: {str(e)}")
            return False

    @staticmethod
    def burn_verify_time(otp: str) -> None:
        """Spend the same hashing time as a real check (for unknown phone numbers)."""
        pwd_context.verify(str(otp).strip(), _DUMMY_HASH)

    @staticmethod
    def send_otp(db: Session, phone_number: str, user_name: str = "ip") -> dict:
        otp = OTPService.generate_and_store_otp(db, phone_number)
        # The test number's code is fixed, so it never goes out by SMS.
        sms_sent = bool(settings.fixed_login_code(phone_number)) or OTPService.send_sms(
            phone_number, user_name, otp
        )
        return {
            "success": sms_sent,
            "message": "OTP sent successfully" if sms_sent else "Failed to send OTP",
        }
