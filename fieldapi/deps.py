"""Who is calling: one principal type for IPs, supervisors and managers."""

from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import decode_access_token, strip_bearer_prefix
from app.database import get_db
from app.model.ip import ip as IP
from app.model.user import User
from app.utils.admin_scope import is_manager, supervisor_ids

Kind = Literal["ip", "supervisor", "manager"]


@dataclass
class Principal:
    kind: Kind
    user: IP | User
    supervisor_ids: list[int] | None  # None means every supervisor (manager scope)

    @property
    def id(self) -> int:
        return self.user.id

    @property
    def is_staff(self) -> bool:
        return self.kind != "ip"


def _raw_token(request: Request) -> str | None:
    # Cookie-only by design: no Authorization header fallback.
    # Admin cookie first: a supervisor who also tests as an IP on one browser is the
    # rarer case, and login clears the other pair anyway.
    for name in (settings.ADMIN_AUTH_COOKIE_NAME, settings.IP_AUTH_COOKIE_NAME):
        if token := request.cookies.get(name):
            return token
    return None


def current_principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    payload = decode_access_token(strip_bearer_prefix(_raw_token(request)))
    sub = (payload or {}).get("sub")
    if not sub:
        raise HTTPException(status_code=401, detail="Not authenticated")

    if str(sub).isdigit():
        row = db.get(IP, int(sub))
        if row is None:
            raise HTTPException(status_code=401, detail="Not authenticated")
        return Principal(kind="ip", user=row, supervisor_ids=None)

    user = db.scalar(select(User).where(User.email == sub))
    if user is None or not user.is_active or not user.is_approved:
        raise HTTPException(status_code=401, detail="Not authenticated")
    kind: Kind = "manager" if is_manager(user) else "supervisor"
    return Principal(kind=kind, user=user, supervisor_ids=supervisor_ids(db, user))


def require_staff(p: Principal = Depends(current_principal)) -> Principal:
    if not p.is_staff:
        raise HTTPException(status_code=403, detail="Supervisors and managers only")
    return p


def scoped_supervisor_ids(p: Principal, requested: int | None) -> list[int] | None:
    """Which supervisors' data the caller may see, narrowed by an optional filter."""
    if requested is None:
        return p.supervisor_ids
    if p.supervisor_ids is None or requested in p.supervisor_ids:
        return [requested]
    raise HTTPException(status_code=403, detail="Supervisor is outside your mapped scope")
