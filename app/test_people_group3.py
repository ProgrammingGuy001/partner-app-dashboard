"""F7 centralauth owns roles, F18 verify-ip supervisor rules, F34 per-device logout: python -m pytest app/test_people_group3.py -q."""
from datetime import time

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from starlette.requests import Request
from starlette.responses import Response

import app.model  # noqa: F401 - register every referenced table
from app.api.v1.auth import logout as ip_logout
from app.config import settings
from app.core import hub
from app.core.security import consume_refresh_token, create_refresh_token, store_refresh_token
from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job
from app.model.media_document import MediaDocument
from app.model.user import User
from app.routes.approval import VerifyIPRequest, verify_ip
from app.routes.auth import logout as admin_logout
from app.routes.dev import DevUserUpdate, update_user
from app.test_hub_sso import claims
from app.utils.seed import seed_dev_account


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


def _user(db, email, **flags):
    u = User(**{"email": email, "is_active": True, "is_approved": True, **flags})
    db.add(u)
    db.commit()
    return u


# ---- F7 ----
def test_deactivated_sso_admin_is_refused_and_stays_deactivated(db):
    _user(db, "muhammed.aslah@ayena.in", sso_sub="kc-1", is_active=False)
    with pytest.raises(hub.HubRefused) as e:
        hub.sign_in(db, claims())  # the refresh path calls the same function
    assert e.value.code == "inactive"
    assert db.query(User).one().is_active is False


def test_existing_admin_is_not_re_approved_but_new_one_is(db):
    old = _user(db, "muhammed.aslah@ayena.in", sso_sub="kc-1", is_approved=False)
    assert hub.sign_in(db, claims()).is_approved is False
    assert old.id
    new = hub.sign_in(db, claims(sub="kc-2", email="new.person@ayena.in"))
    assert new.is_approved is True and new.is_active is True


def test_dev_cannot_change_roles_of_sso_linked_user_but_can_deactivate(db):
    dev = _user(db, "dev@x.in", is_dev=True, is_superadmin=True)
    target = _user(db, "t@x.in", sso_sub="kc-9")
    with pytest.raises(HTTPException) as e:
        update_user(target.id, DevUserUpdate(is_superadmin=True), db, dev)
    assert e.value.status_code == 409 and e.value.detail == "Roles for this person are set in centralauth."
    out = update_user(target.id, DevUserUpdate(isActive=False), db, dev)
    assert out["isActive"] is False and out["sso_linked"] is True


def test_seed_does_not_regrant_or_reactivate(db, monkeypatch):
    monkeypatch.setattr(settings, "DEV_EMAIL", "dev@x.in")
    monkeypatch.setattr(settings, "DEV_PASSWORD", "dev-password-1")
    seed_dev_account(db)
    dev = db.query(User).one()
    assert dev.is_dev and dev.is_active
    dev.is_dev = dev.is_superadmin = dev.is_active = dev.is_approved = False
    db.commit()
    seed_dev_account(db)
    db.refresh(dev)
    assert not (dev.is_dev or dev.is_superadmin or dev.is_active or dev.is_approved)


# ---- F18 ----
def _approval_world(db):
    boss = _user(db, "boss@x.in", is_superadmin=True)
    sup = _user(db, "sup@x.in")
    sup2 = _user(db, "sup2@x.in")
    ops = _user(db, "ops@x.in", is_city_ops=True)
    worker = ip(phone_number="919000000001", first_name="Raju", is_verified=True)
    customer = Customer(name="Acme")
    db.add_all([worker, customer])
    db.commit()
    db.add(MediaDocument(owner_type="ip_user", owner_id=worker.id, status="id_document_pending_review", doc_link="x"))
    db.add(IPAdminAssignment(ip_id=worker.id, admin_id=sup.id))
    db.commit()
    return boss, sup, sup2, ops, worker, customer


def _approve(db, user, ids):
    return verify_ip(phone_number="919000000001", request=VerifyIPRequest(admin_ids=ids), db=db, current_user=user)


def test_city_ops_cannot_be_chosen_as_supervisor(db):
    boss, _sup, _sup2, ops, *_ = _approval_world(db)
    with pytest.raises(HTTPException) as e:
        _approve(db, boss, [ops.id])
    assert e.value.status_code == 400 and e.value.detail == "Choose a supervisor, not a manager."


def test_mapping_removal_blocked_by_active_job_and_approval_rolled_back(db):
    boss, sup, sup2, _ops, worker, customer = _approval_world(db)
    db.add(Job(customer_id=customer.id, admin_assigned=sup.id, status="in_progress", assigned_ip_id=worker.id,
               job_type="measurement", slot_start=time(10), slot_end=time(14)))
    db.commit()
    with pytest.raises(HTTPException) as e:
        _approve(db, boss, [sup2.id])
    assert e.value.status_code == 409
    db.expire_all()
    assert [a.admin_id for a in db.query(IPAdminAssignment).all()] == [sup.id]
    assert not db.get(ip, worker.id).is_id_verified
    _approve(db, boss, [sup.id, sup2.id])  # keeping the busy supervisor is fine
    assert db.query(IPAdminAssignment).count() == 2


# ---- F34 ----
def _request(token, cookie):
    return Request({"type": "http", "method": "POST", "path": "/", "headers": [(b"cookie", f"{cookie}={token}".encode())]})


def _issue(db, sub, kind):
    token = create_refresh_token(data={"sub": sub, "kind": kind})
    store_refresh_token(db, sub, token)
    return token


def test_admin_logout_keeps_other_devices_signed_in(db):
    a, b = _issue(db, "boss@x.in", "admin"), _issue(db, "boss@x.in", "admin")
    admin_logout(_request(a, settings.ADMIN_REFRESH_COOKIE_NAME), Response(), db)
    assert consume_refresh_token(db, b) and not consume_refresh_token(db, a)


def test_installer_logout_keeps_other_devices_signed_in(db):
    worker = ip(phone_number="919000000001", first_name="Raju")
    db.add(worker)
    db.commit()
    a, b = _issue(db, str(worker.id), "installer"), _issue(db, str(worker.id), "installer")
    ip_logout(_request(a, settings.IP_REFRESH_COOKIE_NAME), Response(), worker, db)
    assert consume_refresh_token(db, b) and not consume_refresh_token(db, a)
