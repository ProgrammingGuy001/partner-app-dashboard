"""Login for every role. Cookies and JWTs are the ones the old API issues, so a
session made here is valid there and vice versa."""

import logging
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import (
    clear_cookie,
    consume_refresh_token,
    create_access_token,
    create_refresh_token,
    decode_refresh_token,
    revoke_refresh_tokens,
    set_bearer_cookie,
    store_refresh_token,
    strip_bearer_prefix,
    verify_hashed_password,
)
from app.crud.user import get_user_by_email
from app.database import get_db
from app.model.ip import ip as IP
from app.services.otp_service import OTPService
from app.utils.admin_scope import is_manager, supervisor_ids
from app.utils.rate_limiter import limiter
from fieldapi.deps import Principal, current_principal
from fieldapi.schemas import EmailLogin, MeResponse, OtpVerify, PhoneLogin

router = APIRouter()
logger = logging.getLogger(__name__)

ADMIN_PAIR = (settings.ADMIN_AUTH_COOKIE_NAME, settings.ADMIN_REFRESH_COOKIE_NAME)
IP_PAIR = (settings.IP_AUTH_COOKIE_NAME, settings.IP_REFRESH_COOKIE_NAME)


def _issue(response: Response, db: Session, subject: str, pair: tuple[str, str], other: tuple[str, str]) -> None:
    access = create_access_token({"sub": subject}, expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES))
    refresh = create_refresh_token({"sub": subject})
    store_refresh_token(db, subject, refresh)
    db.commit()
    set_bearer_cookie(response, key=pair[0], token=access, max_age=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60)
    set_bearer_cookie(response, key=pair[1], token=refresh, max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60)
    for key in other:
        clear_cookie(response, key=key)


def _principal_for_admin(db: Session, user) -> Principal:
    return Principal(
        kind="manager" if is_manager(user) else "supervisor",
        user=user,
        supervisor_ids=supervisor_ids(db, user),
    )


@router.post("/login", response_model=MeResponse)
@limiter.limit("5/minute")
def login(request: Request, response: Response, body: EmailLogin, db: Session = Depends(get_db)):
    user = get_user_by_email(db, body.email)
    if not user or not verify_hashed_password(body.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if not user.is_approved or not user.is_active:
        raise HTTPException(status_code=401, detail="User not approved or inactive")
    _issue(response, db, user.email, ADMIN_PAIR, IP_PAIR)
    return MeResponse.from_principal(_principal_for_admin(db, user))


@router.post("/otp")
@limiter.limit("5/minute")
def send_otp(request: Request, body: PhoneLogin, db: Session = Depends(get_db)):
    # Identical reply whether or not the number is registered, and whether or not
    # the SMS went out: no account enumeration. Failures are logged, not reported.
    user = db.query(IP).filter(IP.phone_number == body.phone_number).first()
    if user:
        parts = (user.first_name or "").split()
        first = parts[0] if parts else "User"
        if not OTPService.send_otp(db, body.phone_number, first).get("success"):
            logger.error("OTP SMS delivery failed for ip_id=%s", user.id)
    return {"message": "If this number is registered, an OTP has been sent."}


@router.post("/verify-otp", response_model=MeResponse)
@limiter.limit("10/minute")
def verify_otp(request: Request, response: Response, body: OtpVerify, db: Session = Depends(get_db)):
    user = db.query(IP).filter(IP.phone_number == body.phone_number).first()
    if not user or not OTPService.verify_otp(db, body.phone_number, body.otp):
        raise HTTPException(status_code=400, detail="Invalid or expired OTP")
    user.is_phone_verified = True
    db.commit()
    _issue(response, db, str(user.id), IP_PAIR, ADMIN_PAIR)
    return MeResponse.from_principal(Principal(kind="ip", user=user, supervisor_ids=None))


@router.post("/refresh")
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    for pair, other in ((ADMIN_PAIR, IP_PAIR), (IP_PAIR, ADMIN_PAIR)):
        raw = request.cookies.get(pair[1])
        if not raw:
            continue
        token = strip_bearer_prefix(raw)
        payload = decode_refresh_token(token)
        subject = (payload or {}).get("sub")
        if not subject or not consume_refresh_token(db, token):
            raise HTTPException(status_code=401, detail="Invalid or expired refresh token")
        _issue(response, db, subject, pair, other)
        return {"message": "Session refreshed"}
    raise HTTPException(status_code=401, detail="No refresh token provided")


@router.get("/me", response_model=MeResponse)
def me(p: Principal = Depends(current_principal)):
    return MeResponse.from_principal(p)


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    # No auth dependency: an expired access cookie must still be able to end the
    # session, so the subject comes from whichever refresh cookie is present.
    for name in (settings.ADMIN_REFRESH_COOKIE_NAME, settings.IP_REFRESH_COOKIE_NAME):
        subject = (decode_refresh_token(request.cookies.get(name)) or {}).get("sub")
        if subject:
            revoke_refresh_tokens(db, str(subject))
    for key in ADMIN_PAIR + IP_PAIR:
        clear_cookie(response, key=key)
    return {"message": "Logged out"}
