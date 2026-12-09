"""Google sign-in through centralauth's Keycloak (realm modula, client partner-dashboard).

Authorization code flow with PKCE, state and nonce; the ID token's signature, issuer, audience and
nonce are checked here. The person must hold one of this client's roles (granted in the Access Hub)
and sign in with a Google Workspace account from HUB_WORKSPACE_DOMAINS (the hd claim, which Keycloak
copies from Google). Password login is untouched.

A Google session re-checks Keycloak at every dashboard token refresh (at most every
SSO_ACCESS_MINUTES), so a role removed or a person suspended in the hub loses access within that
time. Keycloak's refresh token travels inside our refresh-token cookie, encrypted with a key derived
from the client secret.
"""

import base64
import hashlib
import secrets
from functools import lru_cache
from urllib.parse import urlencode

import requests
from cryptography.fernet import Fernet, InvalidToken
from jose import jwt, JWTError
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import settings
from app.model.user import User

SSO_ACCESS_MINUTES = 5
# Highest first: a person holds one role per app in the hub.
ROLES = ("dev", "superadmin", "city-ops", "supervisor")


class HubUnavailable(Exception):
    """Keycloak did not answer, or answered with something other than a verdict on the person."""


class HubRefused(Exception):
    """The sign-in is not allowed. `code` is shown to the dashboard's login page."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def enabled() -> bool:
    return bool(settings.HUB_ISSUER and settings.HUB_CLIENT_SECRET and settings.HUB_REDIRECT_URI)


def _get(url: str) -> dict:
    try:
        res = requests.get(url, timeout=10)
        res.raise_for_status()
        return res.json()
    except (requests.RequestException, ValueError) as exc:
        raise HubUnavailable(str(exc)) from exc


@lru_cache(maxsize=1)
def _discovery() -> dict:
    return _get(f"{settings.HUB_ISSUER.rstrip('/')}/.well-known/openid-configuration")


@lru_cache(maxsize=1)
def _jwks() -> dict:
    return _get(_discovery()["jwks_uri"])


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def start() -> tuple[str, dict]:
    """The Keycloak authorization URL and the flow values to keep until the callback."""
    flow = {k: secrets.token_urlsafe(32) for k in ("state", "nonce", "verifier")}
    query = urlencode({
        "response_type": "code",
        "client_id": settings.HUB_CLIENT_ID,
        "redirect_uri": settings.HUB_REDIRECT_URI,
        "scope": "openid email profile",
        "state": flow["state"],
        "nonce": flow["nonce"],
        "code_challenge": _b64(hashlib.sha256(flow["verifier"].encode()).digest()),
        "code_challenge_method": "S256",
    })
    return f"{_discovery()['authorization_endpoint']}?{query}", flow


def _token_request(data: dict) -> dict | None:
    """Keycloak's token response, or None when Keycloak refuses (invalid_grant: logged out,
    suspended, code reused). Anything else is an outage."""
    try:
        res = requests.post(
            _discovery()["token_endpoint"],
            data=data,
            auth=(settings.HUB_CLIENT_ID, settings.HUB_CLIENT_SECRET),
            timeout=10,
        )
    except requests.RequestException as exc:
        raise HubUnavailable(str(exc)) from exc
    if res.status_code == 400 and res.headers.get("content-type", "").startswith("application/json"):
        if res.json().get("error") == "invalid_grant":
            return None
    if not res.ok:
        raise HubUnavailable(f"token endpoint answered {res.status_code}")
    return res.json()


def _claims(tokens: dict, nonce: str | None) -> dict:
    def decode() -> dict:
        return jwt.decode(
            tokens["id_token"],
            _jwks(),
            algorithms=["RS256"],
            audience=settings.HUB_CLIENT_ID,
            issuer=settings.HUB_ISSUER.rstrip("/"),
            access_token=tokens.get("access_token"),
        )

    try:
        try:
            claims = decode()
        except JWTError:
            _jwks.cache_clear()  # Keycloak may have rotated its signing key.
            claims = decode()
    except (JWTError, KeyError) as exc:
        raise HubRefused("failed") from exc
    if nonce is not None and claims.get("nonce") != nonce:
        raise HubRefused("failed")
    return claims


def finish(code: str, flow: dict) -> tuple[dict, str]:
    """Exchanges the callback's code; returns verified ID-token claims and Keycloak's refresh token."""
    tokens = _token_request({
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": settings.HUB_REDIRECT_URI,
        "code_verifier": flow["verifier"],
    })
    if tokens is None:
        raise HubRefused("failed")
    return _claims(tokens, flow["nonce"]), tokens["refresh_token"]


def refresh(kc_refresh_token: str) -> tuple[dict, str] | None:
    """New claims and refresh token, or None when the Keycloak session has ended."""
    tokens = _token_request({"grant_type": "refresh_token", "refresh_token": kc_refresh_token})
    if tokens is None:
        return None
    return _claims(tokens, None), tokens["refresh_token"]


def role_of(claims: dict) -> str | None:
    roles = (claims.get("resource_access") or {}).get(settings.HUB_CLIENT_ID, {}).get("roles") or []
    return next((role for role in ROLES if role in roles), None)


def workspace_email(claims: dict) -> str:
    """The verified email of a Workspace account from an allowed domain, else HubRefused."""
    email = claims.get("email")
    if claims.get("email_verified") is not True or not isinstance(email, str):
        raise HubRefused("not_workspace")
    domains = {d.strip().lower() for d in settings.HUB_WORKSPACE_DOMAINS.split(",") if d.strip()}
    # hd is present only for Google Workspace accounts; a Gmail account never carries it.
    if str(claims.get("hd", "")).lower() not in domains:
        raise HubRefused("not_workspace")
    return email.lower()


def _apply_role(user: User, role: str) -> None:
    user.is_dev = role == "dev"
    user.is_superadmin = role in ("dev", "superadmin")
    user.is_city_ops = role == "city-ops"


def sign_in(db: Session, claims: dict) -> User:
    """The admin these claims belong to, linked by Keycloak subject (or once, by email) and given
    the hub's role. Creates the admin when the hub granted someone new. Commits."""
    email = workspace_email(claims)
    role = role_of(claims)
    if role is None:
        raise HubRefused("no_access")
    sub = claims["sub"]
    user = db.query(User).filter(User.sso_sub == sub).one_or_none()
    if user is None:
        # The Workspace address recorded for a password admin wins over a plain email match.
        user = (
            db.query(User).filter(func.lower(User.workspace_email) == email).one_or_none()
            or db.query(User).filter(func.lower(User.email) == email).one_or_none()
        )
        if user is not None and user.sso_sub and user.sso_sub != sub:
            # The address now belongs to a different Google account (recycled email).
            raise HubRefused("conflict")
        if user is None:
            user = User(email=email, is_active=True)
            db.add(user)
        user.sso_sub = sub
    if not user.is_active:
        raise HubRefused("inactive")  # Deactivated here; the dashboard's own switch still wins.
    user.is_approved = True
    if not (user.name or "").strip() and isinstance(claims.get("name"), str):
        user.name = claims["name"]
    _apply_role(user, role)
    db.commit()
    db.refresh(user)
    return user


def _fernet() -> Fernet:
    key = hashlib.sha256(f"partner-dashboard sso:{settings.HUB_CLIENT_SECRET}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def seal(kc_refresh_token: str) -> str:
    return _fernet().encrypt(kc_refresh_token.encode()).decode()


def unseal(value: str) -> str | None:
    """None when tampered with or sealed under another client secret."""
    try:
        return _fernet().decrypt(value.encode()).decode()
    except (InvalidToken, ValueError):
        return None
