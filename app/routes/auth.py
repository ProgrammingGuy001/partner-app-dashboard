from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Response, status, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session
from datetime import datetime, timedelta, timezone

from jose import jwt
from pydantic import BaseModel
from app.database import get_db
from app.schemas.user import UserResponse, UserNameUpdate
from app.core.security import (
    clear_cookie,
    decode_token,
    consume_refresh_token,
    create_access_token,
    create_refresh_token,
    decode_refresh_token,
    get_current_user,
    hash_password,
    revoke_refresh_token,
    revoke_refresh_tokens,
    set_bearer_cookie,
    store_refresh_token,
    token_kind,
    strip_bearer_prefix,
    verify_hashed_password,
    verify_token as security_verify_token,
)
from app.core import hub
from app.crud.user import get_user_by_email
from app.model.user import User
from app.routes.dev import log_dev_action
from app.config import settings

from app.utils.rate_limiter import limiter

router = APIRouter(prefix="/auth", tags=["Auth"])

class LoginRequest(BaseModel):
    email: str
    password: str


class RefreshTokenRequest(BaseModel):
    refresh_token: str | None = None


class TokenResponse(BaseModel):
    message: str
    access_token: str
    refresh_token: str | None = None
    token_type: str = "bearer"

def _issue_session(response: Response, db: Session, email: str, kc_refresh: str | None = None) -> tuple[str, str]:
    """Sets the dashboard's access and refresh cookies. A Google session (kc_refresh) gets a short
    access token, so each refresh re-checks the person with Keycloak."""
    minutes = settings.ACCESS_TOKEN_EXPIRE_MINUTES
    refresh_claims = {"sub": email, "kind": "admin"}
    if kc_refresh:
        minutes = min(minutes, hub.SSO_ACCESS_MINUTES)
        refresh_claims["kc"] = hub.seal(kc_refresh)
    access_token = create_access_token(data={"sub": email, "kind": "admin"}, expires_delta=timedelta(minutes=minutes))
    refresh_token = create_refresh_token(data=refresh_claims)
    store_refresh_token(db, email, refresh_token)
    set_bearer_cookie(response, key=settings.ADMIN_AUTH_COOKIE_NAME, token=access_token, max_age=minutes * 60)
    set_bearer_cookie(
        response,
        key=settings.ADMIN_REFRESH_COOKIE_NAME,
        token=refresh_token,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )
    return access_token, refresh_token


_HUB_FLOW_COOKIE = "hub_flow"


def _to_login(code: str) -> RedirectResponse:
    return RedirectResponse(f"{settings.ADMIN_DASHBOARD_URL.rstrip('/')}/login?{urlencode({'sso': code})}", status_code=303)


@router.get("/hub/enabled")
def hub_enabled():
    """Whether the login page shows "Continue with Google"."""
    return {"enabled": hub.enabled()}


@router.get("/hub/start")
@limiter.limit("20/minute")
def hub_start(request: Request):
    if not hub.enabled():
        return _to_login("unavailable")
    try:
        url, flow = hub.start()
    except hub.HubUnavailable:
        return _to_login("unavailable")
    response = RedirectResponse(url, status_code=303)
    # The flow values ride in a signed, 10-minute cookie scoped to the callback.
    expires = datetime.now(timezone.utc) + timedelta(minutes=10)
    token = jwt.encode({**flow, "type": "hub_flow", "exp": expires}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    response.set_cookie(
        _HUB_FLOW_COOKIE, token, max_age=600, httponly=True, path="/auth/hub",
        secure=settings.is_secure_cookie_environment, samesite="lax",
    )
    return response


@router.get("/hub/callback")
def hub_callback(request: Request, db: Session = Depends(get_db)):
    flow = decode_token(request.cookies.get(_HUB_FLOW_COOKIE), expected_type="hub_flow")
    params = request.query_params
    if params.get("error"):
        code = "cancelled" if params.get("error") == "access_denied" else "failed"
    elif not flow or not params.get("code") or params.get("state") != flow.get("state"):
        code = "failed"
    else:
        try:
            claims, kc_refresh = hub.finish(params["code"], flow)
            user = hub.sign_in(db, claims)
            response = RedirectResponse(f"{settings.ADMIN_DASHBOARD_URL.rstrip('/')}/dashboard", status_code=303)
            _issue_session(response, db, user.email, kc_refresh)
            response.delete_cookie(_HUB_FLOW_COOKIE, path="/auth/hub")
            return response
        except hub.HubRefused as refused:
            code = refused.code
        except hub.HubUnavailable:
            code = "unavailable"
    response = _to_login(code)
    response.delete_cookie(_HUB_FLOW_COOKIE, path="/auth/hub")
    return response


@router.post("/login")
@limiter.limit("5/minute")
def login(request: Request, response: Response, login_data: LoginRequest, db: Session = Depends(get_db)):
    user = get_user_by_email(db, login_data.email)
    if user and user.sso_sub:
        # Google decides who may sign in. A password must not outlive their access there.
        raise HTTPException(status_code=403, detail="Sign in with Google for this account.")
    if not user or not verify_hashed_password(login_data.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="That email or password is not right.")
    if not user.isApproved or not user.isActive:
        raise HTTPException(status_code=401, detail="This account is not active yet. Ask a manager to approve it.")
    access_token, refresh_token = _issue_session(response, db, user.email)

    return {
        "message": "Login successful",
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
    }


@router.get("/verify-token")
def verify_access_token(email: str = Depends(security_verify_token)):
    return {"valid": True, "email": email}


@router.post("/refresh-token")
def refresh_token(
    request: Request,
    response: Response,
    refresh_data: RefreshTokenRequest | None = None,
    db: Session = Depends(get_db),
):
    refresh_token_value = request.cookies.get(settings.ADMIN_REFRESH_COOKIE_NAME)
    if not refresh_token_value:
        refresh_token_value = refresh_data.refresh_token if refresh_data else None

    normalized_refresh_token = strip_bearer_prefix(refresh_token_value)
    payload = decode_refresh_token(normalized_refresh_token)
    if payload is not None and token_kind(payload) != "admin":
        payload = None  # an installer token: reject without consuming it
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token" if refresh_token_value else "No refresh token provided",
        )

    email: str | None = payload.get("sub")
    if email is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
        )

    # Single-use rotation backed by the server-side token store.
    if not consume_refresh_token(db, normalized_refresh_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    kc_refresh = None
    if payload.get("kc"):
        # Google session: Keycloak decides whether it continues (role, suspension, logout).
        sealed = hub.unseal(payload["kc"])
        try:
            result = hub.refresh(sealed) if sealed else None
            if result is None:
                raise hub.HubRefused("ended")
            claims, kc_refresh = result
            email = hub.sign_in(db, claims).email
        except hub.HubRefused:
            revoke_refresh_tokens(db, email)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your Google sign-in has ended. Sign in again.")
        except hub.HubUnavailable:
            # Fail closed: the person stays signed out until Keycloak answers.
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Sign-in service is unavailable. Try again shortly.")

    access_token, new_refresh_token = _issue_session(response, db, email, kc_refresh)

    return {
        "message": "Token refreshed successfully",
        "access_token": access_token,
        "refresh_token": new_refresh_token,
        "token_type": "bearer",
    }


@router.get("/me", response_model=UserResponse)
def read_users_me(current_user: UserResponse = Depends(get_current_user)):
    return current_user


@router.put("/me", response_model=UserResponse)
def update_my_profile(
    data: UserNameUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Let an admin set their own display name (used wherever they're shown as job supervisor)."""
    current_user.name = data.name.strip()
    if data.phone_number is not None:
        current_user.phone_number = data.phone_number.strip() or None
    db.commit()
    db.refresh(current_user)
    return current_user


class ResetPasswordRequest(BaseModel):
    email: str
    new_password: str


@router.post("/admin/reset-password")
@limiter.limit("10/minute")
def reset_password(
    request: Request,
    reset_data: ResetPasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Superadmin or dev: reset another admin's password.

    Only updates the target admin's password column — no other data touched.
    """
    if not (current_user.is_superadmin or current_user.is_dev):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a manager can reset passwords.",
        )

    if len(reset_data.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The password must be at least 8 characters.",
        )

    target = get_user_by_email(db, reset_data.email)
    if not target:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="We could not find that account.",
        )

    # Same rule as team._require_can_manage for global actors: only a dev may touch a dev.
    if target.is_dev and not current_user.is_dev:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You cannot manage this account")

    target.password = hash_password(reset_data.new_password)
    log_dev_action(db, current_user, "reset_password", target.email)
    db.commit()

    # Kill any live sessions issued before the reset.
    revoke_refresh_tokens(db, target.email)

    return {
        "message": "Password reset successfully",
        "email": target.email,
    }


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    """Clear auth cookies and revoke this session's refresh token."""
    clear_cookie(response, key=settings.ADMIN_AUTH_COOKIE_NAME)
    clear_cookie(response, key="access_token")
    clear_cookie(response, key=settings.ADMIN_REFRESH_COOKIE_NAME)

    # Only this device's session: other devices keep their own refresh tokens.
    token = strip_bearer_prefix(request.cookies.get(settings.ADMIN_REFRESH_COOKIE_NAME))
    if token:
        revoke_refresh_token(db, token)

    return {"message": "Logged out successfully"}
