"""Attendance fixes: midnight sweep, auto check-out reports, check-in rules, mark-for rules,
closed-job reports and double submits."""

import asyncio
from datetime import date, datetime, time, timedelta
from io import BytesIO
from unittest.mock import patch

import pytest
from fastapi import HTTPException, UploadFile
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from starlette.datastructures import Headers

import app.model  # noqa: F401 - register all models
from app.api.v1.attendance import record_independent_attendance
from app.database import Base
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry
from app.model.user import User
from app.routes.approval import MarkForSomeoneRequest, mark_attendance_for_someone
from app.services.attendance_autoclose import auto_close_open_checkins
from app.utils.attendance_policy import attendance_business_date


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


TODAY = date(2026, 8, 19)
NOW = datetime(2026, 8, 19, 9)


def _seed(status="in_progress", job_type="measurement", roster=True, verified=True):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@example.com", is_active=True, is_approved=True)
    customer = Customer(name="Acme")
    worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=verified)
    db.add_all([boss, sup, customer, worker])
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=sup.id, status=status, assigned_ip_id=worker.id,
              started_on=TODAY if status == "in_progress" else None,
              job_type=job_type, latitude=12.9, longitude=77.6)
    db.add(job)
    db.flush()
    entry = None
    if roster:
        entry = JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=TODAY, slot_number=1,
                               slot_start=time(10), slot_end=time(14), created_by_admin_id=sup.id)
        db.add(entry)
    db.commit()
    return db, boss, sup, worker, job, entry


def _row(db, worker, job, day, kind, entry=None, source=None, report=None):
    row = DailyAttendance(
        job_id=job.id if job else None, roster_entry_id=entry.id if entry else None,
        ip_user_id=worker.id, attendance_date=day, phone=worker.phone_number,
        attendance_type=kind, latitude=1.0, longitude=2.0, manual_location="x",
        checkout_source=source, report_document_url=report,
    )
    db.add(row)
    db.commit()
    return row


# ---- F9 -------------------------------------------------------------------------------------

def test_sweep_closes_on_the_db_key_and_one_clash_does_not_block_the_rest():
    db, _boss, _sup, worker, job, entry = _seed()
    day = TODAY - timedelta(days=1)
    # Roster-less check-in plus a check-out on a roster slot: same DB key, different roster ids.
    _row(db, worker, job, day, "check_in")
    _row(db, worker, job, day, "check_out", entry=entry, source="manual")
    other = TODAY - timedelta(days=2)
    _row(db, worker, job, other, "check_in")
    with patch("app.services.attendance_autoclose.attendance_business_date", return_value=TODAY):
        assert auto_close_open_checkins(db) == 1
        assert auto_close_open_checkins(db) == 0
    autos = db.query(DailyAttendance).filter_by(checkout_source="auto").all()
    assert [a.attendance_date for a in autos] == [other]


def test_sweep_skips_a_row_the_db_rejects_and_closes_the_others():
    db, _boss, _sup, worker, job, _entry = _seed()
    a, b = TODAY - timedelta(days=1), TODAY - timedelta(days=2)
    _row(db, worker, job, a, "check_in")
    _row(db, worker, job, b, "check_in")
    # Hide the first day's check-out from the closure lookup by inserting it after the lookup.
    real_add = db.add
    state = {"sneaked": False}

    def add(obj):
        if not state["sneaked"] and getattr(obj, "attendance_date", None) == a:
            state["sneaked"] = True
            db.execute(DailyAttendance.__table__.insert().values(
                job_id=job.id, ip_user_id=worker.id, attendance_date=a, phone="9", attendance_type="check_out",
                latitude=1.0, longitude=2.0, manual_location="x", checkout_source="manual"))
        real_add(obj)

    with patch.object(db, "add", add), patch(
        "app.services.attendance_autoclose.attendance_business_date", return_value=TODAY
    ):
        assert auto_close_open_checkins(db) == 1
    assert db.query(DailyAttendance).filter_by(checkout_source="auto").one().attendance_date == b


def test_sweep_only_looks_back_seven_days():
    db, _boss, _sup, worker, job, _entry = _seed()
    _row(db, worker, job, TODAY - timedelta(days=7), "check_in")
    _row(db, worker, job, TODAY - timedelta(days=8), "check_in")
    with patch("app.services.attendance_autoclose.attendance_business_date", return_value=TODAY):
        assert auto_close_open_checkins(db) == 1
    assert db.query(DailyAttendance).filter_by(checkout_source="auto").one().attendance_date == TODAY - timedelta(days=7)


# ---- installer submit helpers ---------------------------------------------------------------

def _photo():
    return UploadFile(filename="p.jpg", file=BytesIO(b"\xff\xd8\xff x"), headers=Headers({"content-type": "image/jpeg"}))


def _submit(db, worker, entry, kind, report_file=None):
    async def fake_upload(*_a, **_k):
        return "https://files.example/x"

    async def fake_read(_f, **_k):
        return type("U", (), {"content": b"pdf", "filename": "r.pdf", "content_type": "application/pdf"})()

    with (
        patch("app.api.v1.attendance.attendance_business_date", return_value=TODAY),
        patch("app.crud.job.now_ist", return_value=NOW),
        patch("app.api.v1.attendance.async_upload_file_to_s3", fake_upload),
        patch("app.api.v1.attendance.ensure_attendance_window_open"),
        patch("app.api.v1.attendance.read_validated_upload", fake_read),
    ):
        return asyncio.run(record_independent_attendance(
            job_id=None, roster_entry_id=entry.id, phone=None, latitude=12.5, longitude=77.5,
            manual_location="Site", photo=_photo(), attendance_type=kind, report_data=None,
            report_file=report_file, progress_photos=None, sunday_reason=None, notes=None,
            current_user=worker, db=db,
        ))


# ---- F10 ------------------------------------------------------------------------------------

def test_report_can_be_added_to_an_auto_check_out_and_it_stays_auto():
    db, _boss, _sup, worker, job, entry = _seed("in_progress")
    _row(db, worker, job, TODAY, "check_in", entry=entry)
    auto = _row(db, worker, job, TODAY, "check_out", entry=entry, source="auto")
    result = _submit(db, worker, entry, "check_out", report_file=_photo())
    assert result["message"] == "Daily report added to the check-out"
    db.refresh(auto)
    assert auto.report_document_url == "https://files.example/x"
    assert auto.checkout_source == "auto"


# ---- F11 ------------------------------------------------------------------------------------

def test_check_in_on_a_paused_or_unstarted_job_is_refused():
    db, _boss, _sup, worker, job, entry = _seed("paused")
    with pytest.raises(HTTPException) as err:
        _submit(db, worker, entry, "check_in")
    assert err.value.status_code == 409
    assert err.value.detail == "This job is paused. Ask your supervisor to resume it before you check in."
    assert db.query(DailyAttendance).count() == 0
    # D2: a job nobody has started today is blocked too, whether it is new or old.
    job.status = "created"
    db.commit()
    with pytest.raises(HTTPException) as err:
        _submit(db, worker, entry, "check_in")
    assert err.value.status_code == 409 and "not started this job today" in err.value.detail
    job.status, job.started_on = "in_progress", TODAY
    db.commit()
    assert _submit(db, worker, entry, "check_in")["job_status"] == "in_progress"


# ---- F17 ------------------------------------------------------------------------------------

def _mark(db, actor, today=TODAY, **body):
    with (
        patch("app.routes.approval.attendance_business_date", return_value=today),
        patch("app.crud.job.now_ist", return_value=NOW),
    ):
        return mark_attendance_for_someone(MarkForSomeoneRequest(notes="Phone was dead", **body), actor, db)


def _refused(db, actor, **body):
    with pytest.raises(HTTPException) as err:
        _mark(db, actor, **body)
    assert err.value.status_code == 409
    return err.value.detail


def test_mark_for_refuses_an_installer_who_is_not_assigned_or_rostered():
    db, boss, _sup, worker, job, _entry = _seed(roster=False)
    job.assigned_ip_id = None
    db.commit()
    assert "not assigned or rostered" in _refused(db, boss, job_id=job.id, ip_user_id=worker.id)


def test_mark_for_accepts_an_assigned_installer_with_no_roster():
    db, boss, _sup, worker, job, _entry = _seed(roster=False)
    _mark(db, boss, job_id=job.id, ip_user_id=worker.id)
    assert db.query(DailyAttendance).one().roster_entry_id is None


def test_mark_for_refuses_an_unverified_installer():
    db, boss, _sup, worker, job, _entry = _seed(verified=False)
    assert "ID is not approved" in _refused(db, boss, job_id=job.id, ip_user_id=worker.id)


def test_mark_for_refuses_a_paused_job():
    db, boss, _sup, worker, job, _entry = _seed("paused")
    assert "paused" in _refused(db, boss, job_id=job.id, ip_user_id=worker.id)


def test_a_second_supervisor_mark_the_same_day_is_refused():
    db, boss, sup, _worker, job, _entry = _seed()
    today = attendance_business_date()  # marked_at is stamped by the DB clock, so use the real day
    job.started_on = today
    db.commit()
    _mark(db, boss, today=today, job_id=job.id, admin_id=sup.id)
    with pytest.raises(HTTPException) as err:
        _mark(db, boss, today=today, job_id=job.id, admin_id=sup.id)
    assert err.value.status_code == 409


def test_mark_for_clashing_with_the_installers_own_rosterless_check_in_is_409_not_500():
    db, boss, _sup, worker, job, _entry = _seed()
    _row(db, worker, job, TODAY, "check_in")  # their own roster-less check-in
    assert "already checked in" in _refused(db, boss, job_id=job.id, ip_user_id=worker.id)


# ---- F12 ------------------------------------------------------------------------------------

def test_check_out_with_a_report_on_a_completed_job_keeps_the_closing_report():
    db, _boss, _sup, worker, job, entry = _seed("completed")
    job.site_report_document_link = "https://files.example/original"
    db.commit()
    _row(db, worker, job, TODAY, "check_in", entry=entry)
    _submit(db, worker, entry, "check_out", report_file=_photo())
    db.refresh(job)
    assert job.site_report_document_link == "https://files.example/original"
    assert db.query(DailyAttendance).filter_by(attendance_type="check_out").one().report_document_url


# ---- F15 ------------------------------------------------------------------------------------

def test_a_double_insert_returns_the_existing_record():
    db, _boss, _sup, worker, job, entry = _seed("in_progress")
    # A roster-less check-in already holds the DB key; the roster-slot pre-check cannot see it.
    existing = _row(db, worker, job, TODAY, "check_in")
    # Simulate the race: the DB-key pre-check misses, then the insert hits the unique key.
    with patch("app.api.v1.attendance._existing_record", side_effect=[None, existing]):
        result = _submit(db, worker, entry, "check_in")
    assert result["message"] == "Already recorded"
    assert result["attendance"]["id"] == existing.id
    assert db.query(DailyAttendance).count() == 1


def test_stale_job_blocks_check_ins_even_before_midnight_task_runs():
    from app.routes.roster import _entry_status

    db, boss, sup, worker, job, entry = _seed("in_progress")
    job.started_on = TODAY - timedelta(days=1)
    db.commit()
    with patch("app.routes.roster.now_ist", return_value=NOW):
        assert _entry_status(entry, [], [entry]) == "blocked"
    with pytest.raises(HTTPException) as err:
        _submit(db, worker, entry, "check_in")
    assert err.value.status_code == 409 and "not started this job today" in err.value.detail
    assert "not been started today" in _refused(db, boss, job_id=job.id, ip_user_id=worker.id)
    assert "not been started today" in _refused(db, boss, job_id=job.id, admin_id=sup.id)
    job.started_on = TODAY
    db.commit()
    assert _submit(db, worker, entry, "check_in")["job_status"] == "in_progress"
