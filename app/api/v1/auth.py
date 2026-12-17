from datetime import UTC, datetime
from typing import Union

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.api.cookie_security import cookie_bearer
from app.api.deps import get_current_user
from app.config import settings
from app.core.security import (
    clear_cookie,
    consume_refresh_token,
    create_access_token,
    create_refresh_token,
    decode_access_token,
    decode_refresh_token,
    revoke_refresh_token,
    set_bearer_cookie,
    store_refresh_token,
    strip_bearer_prefix,
    token_kind,
)
from app.database import get_db
from app.model.ip import ip
from app.model.user import User
from app.schemas.ip import (
    LoginRequest,
    MobileAuthResponse,
    OTPVerification,
    RefreshTokenRequest,
    RefreshTokenResponse,
    UserRegistration,
    UserResponse,
)
from app.schemas.ip import UserResponse as IPUserResponse
from app.schemas.user import UserResponse as AdminUserResponse
from app.services.otp_service import OTPRateLimited, OTPService
from app.utils.rate_limiter import limiter

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _check_send_limit(request: Request, phone_number: str) -> None:
    """Same answer for every number: known or not, the 4th request is refused."""
    try:
        OTPService.check_send_allowed(
            request.client.host if request.client else "unknown", phone_number
        )
    except OTPRateLimited as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)
        ) from exc


def _send_login_otp(db: Session, phone_number: str, first_name: str) -> dict:
    try:
        return OTPService.send_otp(db, phone_number, first_name)
    except OTPRateLimited as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)
        ) from exc


def _sign_in(db: Session, response: Response, user: ip) -> dict:
    # Update user verification status
    user.is_verified = True
    # Naive UTC, like created_at: an aware value is shifted to IST by the DB session.
    user.verified_at = datetime.now(UTC).replace(tzinfo=None)
    db.commit()
    db.refresh(user)

    # Generate access token
    access_token = create_access_token(data={"sub": str(user.id), "kind": "ip"})
    refresh_token = create_refresh_token(data={"sub": str(user.id), "kind": "ip"})
    store_refresh_token(db, str(user.id), refresh_token)
    set_bearer_cookie(response, key=settings.IP_AUTH_COOKIE_NAME, token=access_token)
    set_bearer_cookie(
        response,
        key=settings.IP_REFRESH_COOKIE_NAME,
        token=refresh_token,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    # Return user with tokens for mobile app (cookies don't work well on mobile)
    return {
        **UserResponse.model_validate(user).model_dump(),
        "access_token": access_token,
        "refresh_token": refresh_token,
    }


def _get_or_create_test_user(db: Session, phone_number: str) -> ip:
    """Approved partner for the test login, so the dashboard opens without KYC."""
    user = db.query(ip).filter(ip.phone_number == phone_number).first()
    if not user:
        user = ip(
            phone_number=phone_number,
            first_name="Test",
            last_name="Partner",
            city="Bengaluru",
            pincode=560001,
            is_id_verified=True,
            is_internal=False,
        )
        db.add(user)
    return user


@router.post(
    "/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED
)
@limiter.limit("5/minute")
def register_user(
    request: Request, user_data: UserRegistration, db: Session = Depends(get_db)
):
    """Register a new user"""

    # Check if user already exists
    existing_user = (
        db.query(ip).filter(ip.phone_number == user_data.phone_number).first()
    )
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="We could not create an account with these details. If you already registered, go back and log in.",
        )

    # Create new ip
    new_user = ip(
        phone_number=user_data.phone_number,
        first_name=user_data.first_name,
        last_name=user_data.last_name,
        city=user_data.city,
        pincode=int(user_data.pincode),
        is_phone_verified=False,
        is_internal=False,  # self-registration is always an external installer
    )

    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    return new_user


@router.post("/login")
@limiter.limit("5/minute")  # Max 5 login attempts per minute per IP
def login(
    request: Request,
    login_data: LoginRequest,
    response: Response,
    db: Session = Depends(get_db),
):
    """Login user and send OTP"""

    # Normalize phone_number number
    phone_number = login_data.phone_number
    if not phone_number.startswith("91") and len(phone_number) == 10:
        phone_number = "91" + phone_number

    if settings.is_test_login_phone(phone_number):
        return _sign_in(db, response, _get_or_create_test_user(db, phone_number))

    # Uniform response whether or not the phone is registered — prevents
    # attackers probing which numbers have accounts (no SMS sent for unknown numbers).
    _check_send_limit(request, phone_number)
    user = db.query(ip).filter(ip.phone_number == phone_number).first()
    if user:
        first_name = user.first_name.split()[0] if user.first_name else "User"
        otp_result = _send_login_otp(db, phone_number, first_name)
        if not otp_result["success"]:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="We could not send the code. Wait a moment and tap 'Send code again'.",
            )

    return {
        "message": "If this number is registered, an OTP has been sent.",
        "phone_number": phone_number,
    }


@router.post("/verify-otp", response_model=MobileAuthResponse)
@limiter.limit("10/minute")  # Max 10 OTP verification attempts per minute per IP
def verify_otp(
    request: Request,
    otp_data: OTPVerification,
    response: Response,
    db: Session = Depends(get_db),
):
    """Verify OTP and authenticate user"""

    # Normalize phone_number number
    phone_number = otp_data.phone_number
    if not phone_number.startswith("91") and len(phone_number) == 10:
        phone_number = "91" + phone_number

    # Same error for unknown phone and wrong OTP — prevents phone enumeration.
    user = db.query(ip).filter(ip.phone_number == phone_number).first()
    if user:
        is_valid = OTPService.verify_otp(db, phone_number, otp_data.otp)
    else:
        OTPService.burn_verify_time(otp_data.otp)  # same hashing cost as a known number
        is_valid = False

    if not is_valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="That code is wrong or has expired. Check the SMS and type it again, or tap 'Send code again'.",
        )

    return _sign_in(db, response, user)


@router.post("/resend-otp")
@limiter.limit(
    "3/minute"
)  # Max 3 resend attempts per minute per IP (stricter to prevent SMS bombing)
def resend_otp(
    request: Request, login_data: LoginRequest, db: Session = Depends(get_db)
):
    """Resend OTP to user"""

    # Normalize phone_number number
    phone_number = login_data.phone_number
    if not phone_number.startswith("91") and len(phone_number) == 10:
        phone_number = "91" + phone_number

    # Uniform response — see login().
    _check_send_limit(request, phone_number)
    user = db.query(ip).filter(ip.phone_number == phone_number).first()
    if user:
        first_name = user.first_name.split()[0] if user.first_name else "User"
        otp_result = _send_login_otp(db, phone_number, first_name)
        if not otp_result["success"]:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="We could not send the code. Wait a moment and tap 'Send code again'.",
            )

    return {
        "message": "If this number is registered, an OTP has been sent.",
        "phone_number": phone_number,
    }


@router.get("/verify-token")
def verify_access_token(token: str | None = Depends(cookie_bearer)):
    if not token:
        raise HTTPException(status_code=401, detail="No token provided")

    payload = decode_access_token(strip_bearer_prefix(token))
    if not payload or "sub" not in payload:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    return {"valid": True, "user_id": payload["sub"]}


@router.post("/refresh-token", response_model=RefreshTokenResponse)
def refresh_token(
    request: Request,
    response: Response,
    refresh_data: RefreshTokenRequest | None = None,
    db: Session = Depends(get_db),
):
    refresh_token_cookie = request.cookies.get(settings.IP_REFRESH_COOKIE_NAME)
    provided_refresh_token = refresh_data.refresh_token if refresh_data else None
    refresh_token_value = refresh_token_cookie or provided_refresh_token

    if not refresh_token_value:
        raise HTTPException(status_code=401, detail="No refresh token provided")

    refresh_token_value = strip_bearer_prefix(refresh_token_value)

    payload = decode_refresh_token(refresh_token_value)
    # An admin's refresh token must go to the admin endpoint (Keycloak re-check); not consumed here.
    if not payload or "sub" not in payload or token_kind(payload) != "ip":
        raise HTTPException(status_code=401, detail="Invalid or expired refresh token")

    # Single-use rotation: the presented token must exist server-side and is
    # deleted here, so tokens stolen after logout (or already rotated) are dead.
    if not consume_refresh_token(db, refresh_token_value):
        raise HTTPException(status_code=401, detail="Invalid or expired refresh token")

    sub = payload["sub"]
    access_token = create_access_token(data={"sub": sub, "kind": "ip"})
    new_refresh_token = create_refresh_token(data={"sub": sub, "kind": "ip"})
    store_refresh_token(db, sub, new_refresh_token)
    set_bearer_cookie(response, key=settings.IP_AUTH_COOKIE_NAME, token=access_token)
    set_bearer_cookie(
        response,
        key=settings.IP_REFRESH_COOKIE_NAME,
        token=new_refresh_token,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    return {
        "access_token": access_token,
        "refresh_token": new_refresh_token,
        "token_type": "bearer",
    }


@router.get("/me", response_model=Union[IPUserResponse, AdminUserResponse])
def read_users_me(current_user: ip | User = Depends(get_current_user)):
    """Get current user"""
    return current_user


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    """End this device's session. Needs no live access token: an expired one must still
    be able to log out, so the refresh token in the cookie is what gets revoked."""
    clear_cookie(response, key=settings.IP_AUTH_COOKIE_NAME)
    # Legacy cleanup for older cookie name.
    clear_cookie(response, key="access_token")
    clear_cookie(response, key=settings.IP_REFRESH_COOKIE_NAME)

    # Revoke only this device's refresh token; other devices stay signed in.
    token = strip_bearer_prefix(request.cookies.get(settings.IP_REFRESH_COOKIE_NAME))
    if token:
        revoke_refresh_token(db, token)

    # Do NOT reset is_phone_verified: that flag records a permanent one-time check.
    return {"message": "Logged out successfully."}
