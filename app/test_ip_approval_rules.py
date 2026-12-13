"""Masked PAN/bank for non-global admins, ID required to approve, superadmin-only internal flag."""

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register all models
from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.media_document import MediaDocument
from app.model.user import User
from app.routes.approval import (
    InternalRequest,
    VerifyIPRequest,
    _serialize_ip_user,
    set_ip_internal,
    verify_ip,
)


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


PHONE = "919000000001"


def _seed():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@example.com", is_active=True, is_approved=True)
    worker = ip(phone_number=PHONE, first_name="Raju", is_verified=True,
                pan_number="ABCDE1234F", account_number="123456789012", ifsc_code="HDFC0001234")
    db.add_all([boss, sup, worker])
    db.commit()
    return db, boss, sup, worker


def _add_id(db, worker):
    db.add(MediaDocument(owner_type="ip_user", owner_id=worker.id,
                         status="id_document_pending_review", doc_link="x"))
    db.commit()


def _approve(db, user, admin_ids):
    return verify_ip(phone_number=PHONE, request=VerifyIPRequest(admin_ids=admin_ids), db=db, current_user=user)


def test_supervisor_sees_masked_values_superadmin_sees_full():
    _db, boss, sup, worker = _seed()
    masked = _serialize_ip_user(worker, sup)
    assert masked["pan_number"] == "••••234F"
    assert masked["account_number"].endswith("9012") and "5678" not in masked["account_number"]
    assert masked["ifsc_code"].endswith("1234") and "HDFC" not in masked["ifsc_code"]
    assert masked["first_name"] == "Raju"
    full = _serialize_ip_user(worker, boss)
    assert full["pan_number"] == "ABCDE1234F" and full["account_number"] == "123456789012"
    worker.pan_number = None
    assert _serialize_ip_user(worker, sup)["pan_number"] is None


def test_approval_without_an_id_document_is_refused_and_changes_nothing():
    db, boss, sup, worker = _seed()
    with pytest.raises(HTTPException) as err:
        _approve(db, boss, [sup.id])
    assert err.value.status_code == 409
    assert err.value.detail == "This installer has not uploaded an ID yet."
    db.refresh(worker)
    assert not worker.is_id_verified
    assert db.query(IPAdminAssignment).count() == 0


def test_approval_with_an_id_document_writes_the_mapping():
    db, boss, sup, worker = _seed()
    _add_id(db, worker)
    result = _approve(db, boss, [sup.id])
    assert result["assigned_admin_ids"] == [sup.id]
    db.refresh(worker)
    assert worker.is_id_verified and worker.verified_at is not None


def test_only_a_superadmin_can_set_internal():
    db, boss, sup, worker = _seed()
    with pytest.raises(HTTPException) as err:
        set_ip_internal(worker.id, InternalRequest(is_internal=True), db, sup)
    assert err.value.status_code == 403
    db.refresh(worker)
    assert not worker.is_internal
    assert set_ip_internal(worker.id, InternalRequest(is_internal=True), db, boss)["is_internal"] is True
    with pytest.raises(HTTPException) as missing:
        set_ip_internal(9999, InternalRequest(is_internal=True), db, boss)
    assert missing.value.status_code == 404
