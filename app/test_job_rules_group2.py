"""Job rules: no status edits, rate cards for supervisors, closed jobs read-only, reopen, delete."""

import asyncio
from datetime import date, time
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register all models
from app.api.v1.jobs import update_checklist_item_status
from app.crud.job import create_job, delete_job, update_job
from app.database import Base
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Customer, Job, JobRate
from app.model.job_status_log import JobStatusLog
from app.model.user import User
from app.routes.job import JobReopen, reopen_existing_job, upload_job_file
from app.schemas.checklist import JobChecklistItemStatusUpdate
from app.schemas.job import JobCreate, JobUpdate


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


def _seed(status="created"):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@example.com", is_active=True, is_approved=True)
    customer = Customer(name="Acme")
    worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
    db.add_all([boss, sup, customer, worker])
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=sup.id, status=status,
              assigned_ip_id=worker.id, job_type="measurement", slot_start=time(10), slot_end=time(14))
    db.add(job)
    db.commit()
    return db, boss, sup, worker, job


def _payload(sup, **kw):
    return JobCreate(
        customer_name="Acme", address_line_1="1 Main", city="Pune", state="MH",
        pincode=411001, delivery_date=date(2026, 9, 1), slot_start="10:00",
        slot_end="14:00", type="repair", admin_assigned=sup.id, **kw,
    )


def _code(exc):
    return exc.value.status_code


# F4
def test_edit_cannot_change_status_but_the_same_value_is_ignored():
    db, boss, _sup, _w, job = _seed("created")
    with pytest.raises(HTTPException) as exc:
        update_job(db, job.id, JobUpdate(status="completed"), boss.id, True)
    assert _code(exc) == 422 and "Start, Pause or Close" in exc.value.detail
    update_job(db, job.id, JobUpdate(status="created", sales_order="SO-1"), boss.id, True)
    db.refresh(job)
    assert (job.status, job.sales_order) == ("created", "SO-1")


# F5, C8
def test_rate_is_optional_on_create_but_only_a_manager_may_type_one():
    db, boss, sup, _w, _job = _seed()
    assert create_job(db, _payload(sup, rate=Decimal("99.00")), sup.id, False).rate_amount is None
    card = JobRate(job_type_name="repair", base_rate=Decimal("300.00"), location="Pune")
    db.add(card)
    db.commit()
    mine = create_job(db, _payload(sup, job_rate_id=card.id), sup.id, False)
    assert mine.rate_amount == Decimal("300.00") and mine.job_type == "repair"
    theirs = create_job(db, _payload(sup, rate=Decimal("99.00")), boss.id, True)
    assert theirs.rate_amount == Decimal("99.00")
    assert create_job(db, _payload(sup), boss.id, True).rate_amount is None


def test_supervisor_can_edit_a_job_without_a_rate():
    db, _boss, sup, _w, _job = _seed()
    mine = create_job(db, _payload(sup), sup.id, False)
    # The form always posts the type, so the same type must be accepted.
    update_job(db, mine.id, JobUpdate(type=mine.job_type, sales_order="SO-9"), sup.id, False)
    update_job(db, mine.id, JobUpdate(type="measurement"), sup.id, False)
    db.refresh(mine)
    assert (mine.sales_order, mine.job_type, mine.rate_amount) == ("SO-9", "measurement", None)


def test_supervisor_cannot_change_the_type_of_a_priced_job_without_a_rate_card():
    db, _boss, sup, _w, job = _seed()
    job.rate_amount = Decimal("10")
    db.commit()
    with pytest.raises(HTTPException) as exc:
        update_job(db, job.id, JobUpdate(type="site_readiness"), sup.id, False)
    assert _code(exc) == 403


def test_a_closed_job_cannot_be_edited():
    db, boss, _sup, _w, job = _seed("completed")
    with pytest.raises(HTTPException) as exc:
        update_job(db, job.id, JobUpdate(sales_order="X"), boss.id, True)
    assert _code(exc) == 409 and exc.value.detail == "This job is closed."


def test_supervisor_cannot_type_a_rate_on_edit_but_can_pick_a_card():
    db, boss, sup, _w, job = _seed()
    with pytest.raises(HTTPException) as exc:
        update_job(db, job.id, JobUpdate(rate=Decimal("50")), sup.id, False)
    assert _code(exc) == 403
    update_job(db, job.id, JobUpdate(rate=Decimal("50")), boss.id, True)
    card = JobRate(job_type_name="measurement", base_rate=Decimal("300.00"), location="Pune")
    db.add(card)
    db.commit()
    update_job(db, job.id, JobUpdate(job_rate_id=card.id), sup.id, False)
    db.refresh(job)
    assert job.rate_amount == Decimal("300.00")


# F12
def test_installer_cannot_edit_checklist_on_a_closed_job():
    db, _boss, _sup, worker, job = _seed("completed")
    with pytest.raises(HTTPException) as exc:
        update_checklist_item_status(
            job.id, 1, JobChecklistItemStatusUpdate(checked=True), current_user=worker, db=db
        )
    assert _code(exc) == 409 and exc.value.detail == "This job is closed."


def test_admin_upload_to_a_closed_job_is_refused():
    db, boss, _sup, _w, job = _seed("completed")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(upload_job_file(file=None, job_id=job.id, document_type="handover",
                                    db=db, current_user=boss))
    assert _code(exc) == 409


def test_superadmin_reopens_a_closed_job_and_it_is_logged():
    db, boss, _sup, _w, job = _seed("completed")
    out = reopen_existing_job(job.id, JobReopen(reason="Wrong close"), db=db, current_user=boss)
    assert out.status == "in_progress"
    log = db.query(JobStatusLog).filter_by(job_id=job.id).one()
    assert (log.status, log.actor_id) == ("in_progress", boss.id)
    assert "Wrong close" in log.notes


def test_only_a_superadmin_reopens_and_only_a_closed_job():
    db, boss, sup, _w, job = _seed("completed")
    with pytest.raises(HTTPException) as exc:
        reopen_existing_job(job.id, JobReopen(reason="Wrong close"), db=db, current_user=sup)
    assert _code(exc) == 403
    db2, boss2, _s, _w2, live = _seed("in_progress")
    with pytest.raises(HTTPException) as exc:
        reopen_existing_job(live.id, JobReopen(reason="Wrong close"), db=db2, current_user=boss2)
    assert _code(exc) == 409
    with pytest.raises(ValueError):
        JobReopen(reason="no")


# F13
def test_delete_refuses_a_job_with_work_and_allows_an_untouched_one():
    db, boss, _sup, _w, job = _seed("in_progress")
    with pytest.raises(HTTPException) as exc:
        delete_job(db, job.id, boss.id, True)
    assert _code(exc) == 409 and "Close it instead" in exc.value.detail

    job.status = "created"
    db.add(DailyAttendance(job_id=job.id, ip_user_id=job.assigned_ip_id, attendance_type="check_in", phone="9000000001", latitude=1.0, longitude=1.0))
    db.commit()
    with pytest.raises(HTTPException) as exc:
        delete_job(db, job.id, boss.id, True)
    assert _code(exc) == 409

    db.query(DailyAttendance).delete()
    db.commit()
    delete_job(db, job.id, boss.id, True)
    assert db.get(Job, job.id) is None


def test_supervisor_editing_a_rejected_job_sends_it_again_manager_edit_does_not():
    from app.crud.job import attach_rejection_reasons
    from app.model.job_status_log import JobStatusLog

    db, boss, sup, _w, job = _seed("creation_rejected")
    db.add(JobStatusLog(job_id=job.id, status="creation_rejected", notes="Wrong address"))
    db.commit()
    attach_rejection_reasons(db, [job])
    assert job.rejection_reason == "Wrong address"
    update_job(db, job.id, JobUpdate(sales_order="SO-9"), boss.id, True)
    db.refresh(job)
    assert job.status == "creation_rejected"
    update_job(db, job.id, JobUpdate(sales_order="SO-10"), sup.id, False)
    db.refresh(job)
    assert job.status == "pending_approval"
    note = db.query(JobStatusLog).filter_by(job_id=job.id).order_by(JobStatusLog.id.desc()).first()
    assert (note.status, note.notes) == ("pending_approval", "Sent again for approval")
    attach_rejection_reasons(db, [job])
    assert job.rejection_reason is None
