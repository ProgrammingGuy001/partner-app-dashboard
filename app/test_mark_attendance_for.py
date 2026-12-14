"""A superadmin marks today's attendance at a site for an installer or a supervisor."""

from datetime import date, datetime, time
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register all models
from app.database import Base
from app.model.admin_attendance import AdminAttendance
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry
from app.model.user import User
from app.routes.approval import MarkForSomeoneRequest, mark_attendance_for_someone


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


TODAY = date(2026, 8, 19)


def _seed():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@example.com", is_active=True, is_approved=True)
    customer = Customer(name="Acme")
    worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
    db.add_all([boss, sup, customer, worker])
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=sup.id, status="in_progress",
              started_on=TODAY, assigned_ip_id=worker.id, job_type="measurement", latitude=12.9, longitude=77.6)
    db.add(job)
    db.flush()
    entry = JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=TODAY, slot_number=1,
                           slot_start=time(10), slot_end=time(14), created_by_admin_id=sup.id)
    db.add(entry)
    db.commit()
    return db, boss, sup, worker, job, entry


def _mark(db, actor, **body):
    with (
        patch("app.routes.approval.attendance_business_date", return_value=TODAY),
        patch("app.crud.job.now_ist", return_value=datetime(2026, 8, 19, 9)),
    ):
        return mark_attendance_for_someone(MarkForSomeoneRequest(notes="Phone was dead", **body), actor, db)


def test_superadmin_checks_an_installer_in_and_out_at_the_site_pin():
    db, boss, _sup, worker, job, entry = _seed()
    _mark(db, boss, job_id=job.id, ip_user_id=worker.id)
    with pytest.raises(HTTPException) as again:
        _mark(db, boss, job_id=job.id, ip_user_id=worker.id)
    assert again.value.status_code == 409
    _mark(db, boss, job_id=job.id, ip_user_id=worker.id, attendance_type="check_out")

    rows = db.query(DailyAttendance).order_by(DailyAttendance.id).all()
    assert [r.attendance_type for r in rows] == ["check_in", "check_out"]
    assert all(r.marked_by_admin_id == boss.id and r.roster_entry_id == entry.id for r in rows)
    assert (rows[0].latitude, rows[0].longitude, rows[0].notes) == (12.9, 77.6, "Phone was dead")
    assert rows[1].checkout_source == "manual"
    db.refresh(job)
    assert job.status == "in_progress"


def test_check_out_needs_a_check_in_first():
    db, boss, _sup, worker, job, _entry = _seed()
    with pytest.raises(HTTPException) as exc:
        _mark(db, boss, job_id=job.id, ip_user_id=worker.id, attendance_type="check_out")
    assert exc.value.status_code == 409


def test_superadmin_marks_a_supervisor_present_at_the_site():
    db, boss, sup, _worker, job, _entry = _seed()
    _mark(db, boss, job_id=job.id, admin_id=sup.id)
    row = db.query(AdminAttendance).one()
    assert (row.admin_id, row.matched_job_id, row.marked_by_admin_id) == (sup.id, job.id, boss.id)


def test_only_a_superadmin_can_mark_for_someone():
    db, _boss, sup, worker, job, _entry = _seed()
    with pytest.raises(HTTPException) as exc:
        _mark(db, sup, job_id=job.id, ip_user_id=worker.id)
    assert exc.value.status_code == 403
    assert db.query(DailyAttendance).count() == 0


def test_exactly_one_person_is_chosen():
    db, boss, sup, worker, job, _entry = _seed()
    with pytest.raises(HTTPException) as exc:
        _mark(db, boss, job_id=job.id, ip_user_id=worker.id, admin_id=sup.id)
    assert exc.value.status_code == 422
