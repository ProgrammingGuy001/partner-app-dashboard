"""Team (admin account) management for managers.

Superadmin and dev manage everyone (only dev touches dev accounts); city ops
manage only the supervisors mapped to them. Account lifecycle logic is shared
with the dev routes (audit log, session revocation, email lookup).
"""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy.orm import Session

from app.core.security import get_current_user, hash_password, revoke_refresh_tokens
from app.crud.user import get_user_by_email
from app.database import get_db
from app.model.user import CityOpsSupervisor, User
from app.routes.dev import _get_target, _remaining_dev_count, log_dev_action
from app.utils.admin_scope import is_global, is_manager, supervisor_ids
from app.utils.rate_limiter import limiter

router = APIRouter(prefix="/team", tags=["Team"])

Role = Literal["dev", "superadmin", "city_ops", "supervisor"]


def require_manager(current_user: User = Depends(get_current_user)) -> User:
    if not is_manager(current_user):
        raise HTTPException(status_code=403, detail="Only managers can manage the team")
    return current_user


def _role(user: User) -> str:
    if user.is_dev:
        return "dev"
    if user.is_superadmin:
        return "superadmin"
    if user.is_city_ops:
        return "city_ops"
    return "supervisor"


class TeamMember(BaseModel):
    id: int
    name: str | None = None
    email: str | None = None
    phone_number: str | None = None
    role: Role
    is_active: bool
    sso_linked: bool = False


def _serialize(user: User) -> TeamMember:
    return TeamMember(
        id=user.id, name=user.name, email=user.email, phone_number=user.phone_number,
        role=_role(user), is_active=bool(user.is_active), sso_linked=bool(user.sso_sub),
    )


def _require_can_manage(db: Session, actor: User, target: User) -> None:
    """Server-side scope check shared by every mutation."""
    if is_global(actor):
        allowed = actor.is_dev or not target.is_dev
    else:  # city ops: only plain supervisors mapped to them
        allowed = _role(target) == "supervisor" and target.id in supervisor_ids(db, actor)
    if not allowed:
        raise HTTPException(status_code=403, detail="You cannot manage this account")


@router.get("", response_model=list[TeamMember])
def list_team(db: Session = Depends(get_db), actor: User = Depends(require_manager)):
    query = db.query(User).order_by(User.name.asc(), User.id.asc())
    ids = supervisor_ids(db, actor)
    if ids is not None:
        query = query.filter(User.id.in_(ids))
    return [_serialize(u) for u in query.all()]


class TeamCreate(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=255)
    phone_number: str | None = Field(default=None, max_length=20)
    password: str = Field(min_length=8, max_length=128)
    role: Literal["supervisor", "city_ops", "superadmin"] = "supervisor"

    @field_validator("email", mode="before")
    @classmethod
    def normalise_email(cls, v):
        return v.lower().strip() if isinstance(v, str) else v


@router.post("", response_model=TeamMember, status_code=201)
@limiter.limit("20/minute")
def create_member(
    request: Request,
    body: TeamCreate,
    db: Session = Depends(get_db),
    actor: User = Depends(require_manager),
):
    if body.role != "supervisor" and not is_global(actor):
        raise HTTPException(status_code=403, detail="Only a superadmin can create this role")
    if get_user_by_email(db, body.email):
        raise HTTPException(status_code=400, detail="Email already registered")
    user = User(
        email=body.email, name=body.name.strip(),
        phone_number=(body.phone_number or "").strip() or None,
        password=hash_password(body.password),
        is_active=True, is_approved=True,
        is_superadmin=body.role == "superadmin", is_city_ops=body.role == "city_ops", is_dev=False,
    )
    db.add(user)
    db.flush()
    if actor.is_city_ops and not is_global(actor):  # so the creator can see them
        db.add(CityOpsSupervisor(city_ops_id=actor.id, supervisor_id=user.id))
    log_dev_action(db, actor, "team_create", body.email, body.role)
    db.commit()
    db.refresh(user)
    return _serialize(user)


class ActiveBody(BaseModel):
    is_active: bool


@router.patch("/{user_id}/active", response_model=TeamMember)
def set_active(
    user_id: int,
    body: ActiveBody,
    db: Session = Depends(get_db),
    actor: User = Depends(require_manager),
):
    target = _get_target(db, user_id)
    if target.id == actor.id and not body.is_active:
        raise HTTPException(status_code=400, detail="You cannot disable your own account")
    _require_can_manage(db, actor, target)
    if target.is_dev and not body.is_active and _remaining_dev_count(db, target.id) == 0:
        raise HTTPException(status_code=400, detail="Cannot deactivate the last active dev account")
    target.is_active = body.is_active
    log_dev_action(db, actor, "team_enable" if body.is_active else "team_disable", target.email)
    db.commit()
    db.refresh(target)
    if not body.is_active:
        revoke_refresh_tokens(db, target.email)
    return _serialize(target)


class TeamReset(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)


@router.post("/{user_id}/reset-password")
@limiter.limit("10/minute")
def reset_member_password(
    request: Request,
    user_id: int,
    body: TeamReset,
    db: Session = Depends(get_db),
    actor: User = Depends(require_manager),
):
    target = _get_target(db, user_id)
    _require_can_manage(db, actor, target)
    target.password = hash_password(body.new_password)
    log_dev_action(db, actor, "team_reset_password", target.email)
    db.commit()
    revoke_refresh_tokens(db, target.email)
    return {"message": "Password reset successfully", "email": target.email}
