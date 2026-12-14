"""Ops rules: roster delete, checklist sync, GRN close, approve-creation, PO self-approval, payouts."""

from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register all models
from app.crud.analytics import get_payout_analytics
from app.crud.checklist import replace_job_type_checklist_mapping
from app.crud.job import approve_job_creation, validate_job_completion
from app.database import Base
from app.model.ip import ip
from app.model.job import Checklist, ChecklistItem, Customer, Job, JobChecklist, JobRate
from app.model.purchase_order_request import PurchaseOrderRequest
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.site_grn import SiteGRN
from app.model.user import User
from app.routes.purchase_order import approve_purchase_order_request, approve_vendor_bill_request
from app.routes.roster import delete_roster_entry
from app.services.checklist_template_service import (
    CHECKLIST_SPECS,
    sync_checklist_templates,
)
from app.utils.attendance_policy import now_ist
from app.utils.job_documents import closure_documents


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@example.com", is_active=True, is_approved=True)
    ops = User(email="ops@example.com", is_active=True, is_approved=True, is_city_ops=True)
    customer = Customer(name="Acme")
    worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
    db.add_all([boss, sup, ops, customer, worker])
    db.flush()
    return db, boss, sup, ops, customer, worker


def _job(db, customer, owner, worker=None, **kw):
    job = Job(customer_id=customer.id, admin_assigned=owner.id, assigned_ip_id=worker.id if worker else None, **kw)
    db.add(job)
    db.flush()
    return job


def test_f19_deleted_default_row_stays_deleted():
    db, boss, sup, _ops, customer, worker = _db()
    from datetime import time

    db.add(RosterSlotSetting(slot_number=1, start_time=time(9), end_time=time(13)))
    today = now_ist().date()
    job = _job(db, customer, sup, worker, status="created", job_type="installation",
               start_date=today + timedelta(days=1), delivery_date=today + timedelta(days=2))
    for day in (1, 2):
        db.add(JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=today + timedelta(days=day),
                              slot_number=1, slot_start=time(9), slot_end=time(13),
                              created_by_admin_id=boss.id, is_job_default=True))
    db.commit()
    entries = db.query(JobRosterEntry).filter_by(job_id=job.id).all()
    assert len(entries) == 2
    delete_roster_entry(entries[0].id, current_user=boss, db=db)
    assert db.query(JobRosterEntry).filter_by(job_id=job.id).count() == 1


def _workbook_item_count(name):
    return next(len(spec[4]) for spec in CHECKLIST_SPECS if spec[0] == name)


def test_f21_sync_adds_missing_but_never_overwrites():
    db, *_ = _db()
    sync_checklist_templates(db)
    spec = CHECKLIST_SPECS[1]
    checklist = db.query(Checklist).filter_by(name=spec[0]).one()
    first, last = checklist.checklist_items[0], checklist.checklist_items[-1]
    original_alias = checklist.name
    first.text = "Totally different wording by a superadmin"
    first_id, last_text = first.id, last.text
    db.delete(last)
    db.commit()
    sync_checklist_templates(db)
    db.expire_all()
    checklist = db.get(Checklist, checklist.id)
    assert checklist.name == original_alias
    assert db.get(ChecklistItem, first_id).text == "Totally different wording by a superadmin"
    assert db.get(ChecklistItem, first_id).position == 1
    texts = [item.text for item in checklist.checklist_items]
    # The deleted item is re-added; the heavily reworded one no longer matches, so its
    # workbook original is added back alongside it (documented edge case).
    assert last_text in texts and len(texts) == _workbook_item_count(spec[0]) + 1


def test_f32_grn_job_needs_a_grn_not_documents():
    db, boss, sup, _ops, customer, worker = _db()
    assert closure_documents("GRN") == ()
    job = _job(db, customer, sup, worker, status="in_progress", job_type="GRN")
    db.commit()
    with pytest.raises(HTTPException) as exc:
        validate_job_completion(db, job.id, boss.id, True)
    assert exc.value.status_code == 400 and "Site GRN" in exc.value.detail
    db.add(SiteGRN(source_document="SO1", job_id=job.id, status="pending"))
    db.commit()
    assert validate_job_completion(db, job.id, boss.id, True).id == job.id


def test_f37_approve_requires_supervisor_when_owner_is_manager():
    db, boss, sup, ops, customer, _worker = _db()
    job = _job(db, customer, boss, status="pending_approval", job_type="installation", rate_amount=10)
    db.commit()
    with pytest.raises(HTTPException) as exc:
        approve_job_creation(db, job.id, boss.id)
    assert exc.value.status_code == 422 and exc.value.detail == "Choose the supervisor for this job."
    with pytest.raises(HTTPException) as exc:
        approve_job_creation(db, job.id, boss.id, supervisor_id=ops.id)
    assert exc.value.status_code == 400
    approved = approve_job_creation(db, job.id, boss.id, supervisor_id=sup.id)
    assert approved.status == "created" and approved.admin_assigned == sup.id


def test_approving_a_job_without_a_rate_is_refused():
    db, boss, sup, _ops, customer, _worker = _db()
    job = _job(db, customer, sup, status="pending_approval", job_type="installation")
    db.commit()
    with pytest.raises(HTTPException) as exc:
        approve_job_creation(db, job.id, boss.id)
    assert exc.value.status_code == 422 and exc.value.detail == "Add a rate before approving this job."


def test_f37_supervisor_owned_job_approves_without_choice():
    db, boss, sup, _ops, customer, _worker = _db()
    job = _job(db, customer, sup, status="pending_approval", job_type="installation", rate_amount=10)
    db.commit()
    assert approve_job_creation(db, job.id, boss.id).admin_assigned == sup.id


def test_f38_mapping_change_skips_running_and_completed_jobs():
    db, _boss, sup, _ops, customer, _worker = _db()
    old, new = Checklist(name="Old"), Checklist(name="New")
    db.add_all([old, new])
    db.flush()
    jobs = {s: _job(db, customer, sup, status=s, job_type="installation")
            for s in ("created", "in_progress", "completed")}
    for job in jobs.values():
        db.add(JobChecklist(job_id=job.id, checklist_id=old.id))
    db.commit()
    result = replace_job_type_checklist_mapping(db, "installation", [new.id])
    assert result["updated_jobs"] == 1
    ids = lambda s: {r.checklist_id for r in db.query(JobChecklist).filter_by(job_id=jobs[s].id)}  # noqa: E731
    assert ids("created") == {new.id}
    assert ids("in_progress") == {old.id} and ids("completed") == {old.id}


def _po(db, requester, **kw):
    po = PurchaseOrderRequest(
        requested_by_id=requester.id, vendor_id=1, vendor_name="V", service_type="b2b",
        product_name="P", quantity=1, unit_price=10, odoo_sync_key=f"k{requester.id}{kw.get('status', '')}", **kw,
    )
    db.add(po)
    db.commit()
    return po


def test_f39_city_ops_cannot_approve_own_po_or_bill_but_superadmin_can():
    db, boss, _sup, ops, *_ = _db()
    po = _po(db, ops)
    with pytest.raises(HTTPException) as exc:
        approve_purchase_order_request(po.id, db=db, current_user=ops)
    assert exc.value.status_code == 403 and exc.value.detail == "Another manager must approve this."
    bill = _po(db, ops, status="approved", bill_status="pending", bill_requested_by_id=ops.id,
               odoo_purchase_order_id=5)
    with pytest.raises(HTTPException) as exc:
        approve_vendor_bill_request(bill.id, db=db, current_user=ops)
    assert exc.value.status_code == 403
    own = _po(db, boss)
    with patch("app.routes.purchase_order.OdooService.create_installation_service_rfq",
               return_value={"id": 9, "name": "P0009"}):
        assert approve_purchase_order_request(own.id, db=db, current_user=boss)["status"] == "approved"


def test_f41_payout_without_area_is_the_flat_rate():
    db, boss, sup, _ops, customer, _worker = _db()
    _job(db, customer, sup, status="completed", job_type="repair", rate_amount=Decimal("500"),
         area=None, start_date=date.today())
    db.commit()
    summary = get_payout_analytics(db, "year", year=date.today().year)
    assert summary.total_payout == Decimal("500")
    assert JobRate  # imported for completeness of the schema
