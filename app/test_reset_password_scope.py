"""Only a dev may reset a dev's password, and every reset is audited: python -m pytest app/test_reset_password_scope.py -q."""
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from starlette.requests import Request

import app.model  # noqa: F401 - register every referenced table
from app.core.security import hash_password, verify_hashed_password
from app.database import Base
from app.model.dev_audit_log import DevAuditLog
from app.model.user import User
from app.routes.auth import ResetPasswordRequest, reset_password


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        for email, flags in {
            "dev@x.in": {"is_dev": True, "is_superadmin": True},
            "dev2@x.in": {"is_dev": True, "is_superadmin": True},
            "boss@x.in": {"is_superadmin": True},
            "sup@x.in": {},
        }.items():
            s.add(User(email=email, password=hash_password("old-password"), is_active=True, is_approved=True, **flags))
        s.commit()
        yield s


def _reset(db, actor, target):
    request = Request({"type": "http", "method": "POST", "path": "/", "headers": [], "client": ("1.2.3.4", 1),
                       "scheme": "http", "server": ("t", 80)})
    request.state.view_rate_limit = None
    # .__wrapped__ skips the rate-limit decorator; the check under test is the handler body.
    return reset_password.__wrapped__(request, ResetPasswordRequest(email=target, new_password="new-password-1"),
                                      db, db.query(User).filter_by(email=actor).one())


def _password_changed(db, email):
    db.expire_all()
    return verify_hashed_password("new-password-1", db.query(User).filter_by(email=email).one().password)


def test_superadmin_cannot_reset_a_dev(db):
    with pytest.raises(HTTPException) as e:
        _reset(db, "boss@x.in", "dev@x.in")
    assert e.value.status_code == 403 and e.value.detail == "You cannot manage this account"
    assert not _password_changed(db, "dev@x.in")
    assert db.query(DevAuditLog).count() == 0


def test_dev_can_reset_a_dev(db):
    _reset(db, "dev@x.in", "dev2@x.in")
    assert _password_changed(db, "dev2@x.in")
    assert db.query(DevAuditLog).one().action == "reset_password"


def test_superadmin_reset_of_supervisor_is_audited(db):
    _reset(db, "boss@x.in", "sup@x.in")
    assert _password_changed(db, "sup@x.in")
    row = db.query(DevAuditLog).one()
    boss = db.query(User).filter_by(email="boss@x.in").one()
    assert (row.actor_id, row.action, row.target_email) == (boss.id, "reset_password", "sup@x.in")
