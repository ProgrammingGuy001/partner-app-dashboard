from datetime import date

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.database import Base
from app.model.job import Customer, Job
from app.model.job_active_day import JobActiveDay
from app.model.user import User


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def test_active_day_is_unique_per_job_and_date():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        supervisor = User(email="s@example.com", is_active=True, is_approved=True)
        customer = Customer(name="Customer")
        db.add_all([supervisor, customer])
        db.flush()
        job = Job(customer_id=customer.id, job_type="installation", status="created")
        db.add(job)
        db.flush()
        day = date(2026, 12, 12)
        db.add(JobActiveDay(job_id=job.id, work_date=day, supervisor_id=supervisor.id))
        db.flush()
        db.add(JobActiveDay(job_id=job.id, work_date=day, supervisor_id=supervisor.id))
        with pytest.raises(IntegrityError):
            db.flush()


# ---- Task 2: daily Start, Pause from created, man-days, supervisor-only start ---------------

from datetime import datetime, time, timedelta
from unittest.mock import patch

from fastapi import HTTPException

from app.api.v1.jobs import start_assigned_job
from app.crud.job import count_man_days, pause_job, pause_overnight_jobs, start_job, update_job
from app.model.attendance import DailyAttendance
from app.model.ip import IPAdminAssignment, ip
from app.model.job_status_log import JobStatusLog
from app.schemas.job import JobUpdate
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.test_attendance_group2 import TODAY, _seed, _submit
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE

DAY1 = datetime(2026, 8, 24, 9, tzinfo=ATTENDANCE_TIMEZONE)


def _world(status="created"):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = Session(engine)
    sup = User(email="s@example.com", is_active=True, is_approved=True)
    customer = Customer(name="Customer")
    worker_a = ip(phone_number="9000000001", first_name="A", is_id_verified=True)
    worker_b = ip(phone_number="9000000002", first_name="B", is_id_verified=True)
    db.add_all([sup, customer, worker_a, worker_b, RosterSlotSetting(slot_number=1, start_time=time(10), end_time=time(14)),
                RosterSlotSetting(slot_number=2, start_time=time(15), end_time=time(18))])
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=sup.id, job_type="installation", status=status,
              assigned_ip_id=worker_a.id)
    db.add(job)
    db.commit()
    return db, sup, job, worker_a, worker_b


def _start(db, job, sup, now=DAY1):
    with patch("app.crud.job.now_ist", return_value=now):
        return start_job(db, job.id, admin_id=sup.id, is_superadmin=True)


def _rows(db, job):
    return db.query(JobActiveDay).filter_by(job_id=job.id).count()


def _logs(db, job):
    return db.query(JobStatusLog).filter_by(job_id=job.id).count()


def test_start_records_today_and_sets_in_progress():
    db, sup, job, *_ = _world()
    started = _start(db, job, sup)
    assert started.status == "in_progress"
    assert started.started_on == DAY1.date()
    assert _rows(db, job) == 1


def test_start_twice_same_day_is_one_row():
    db, sup, job, *_ = _world()
    _start(db, job, sup)
    logs = _logs(db, job)
    _start(db, job, sup)
    assert _rows(db, job) == 1
    assert _logs(db, job) == logs


def test_in_progress_job_next_day_start_adds_a_day():
    db, sup, job, *_ = _world()
    _start(db, job, sup, DAY1)
    _start(db, job, sup, DAY1 + timedelta(days=1))
    assert _rows(db, job) == 2
    assert db.query(JobStatusLog).filter_by(job_id=job.id).order_by(JobStatusLog.id.desc()).first().notes.startswith(
        "Started for today"
    )


def test_pause_created_job_sets_paused():
    db, sup, job, *_ = _world()
    assert pause_job(db, job.id, admin_id=sup.id, is_superadmin=True).status == "paused"


def _roster(db, job, worker, day, slot):
    db.add(JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=day, slot_number=slot,
                          slot_start=time(10) if slot == 1 else time(15),
                          slot_end=time(14) if slot == 1 else time(18)))


def _check_in(db, job, worker, day):
    db.add(DailyAttendance(job_id=job.id, ip_user_id=worker.id, attendance_date=day, phone=worker.phone_number,
                           attendance_type="check_in", latitude=1.0, longitude=2.0, manual_location="x"))
    db.commit()


def test_man_days_count_distinct_installer_days_with_a_check_in_on_a_started_day():
    # D3: not roster-based. A directly assigned installer who checked in counts; a rostered
    # no-show does not; a check-in on a day nobody started the job does not.
    db, sup, job, a, b = _world()
    day2 = DAY1.date() + timedelta(days=1)
    _roster(db, job, b, DAY1.date(), 1)  # scheduled, never came
    db.commit()
    _start(db, job, sup)
    _check_in(db, job, a, DAY1.date())  # no roster entry at all
    assert count_man_days(db, job.id) == 1
    _check_in(db, job, b, day2)  # job not started on day 2 yet
    assert count_man_days(db, job.id) == 1
    _start(db, job, sup, DAY1 + timedelta(days=1))
    assert count_man_days(db, job.id) == 2


def test_man_days_zero_when_started_day_has_no_check_in():
    db, sup, job, *_ = _world()
    _start(db, job, sup)
    assert count_man_days(db, job.id) == 0


def test_check_in_does_not_start_job():
    # D2: an unstarted job refuses check-in, and nothing about the refusal starts it.
    db, _boss, _sup, worker, job, entry = _seed("created")
    with pytest.raises(HTTPException) as err:
        _submit(db, worker, entry, "check_in")
    assert err.value.status_code == 409
    db.refresh(job)
    assert job.status == "created"
    assert db.query(DailyAttendance).filter_by(job_id=job.id).count() == 0


def test_installer_start_route_is_refused():
    with pytest.raises(HTTPException) as err:
        start_assigned_job(job_id=1)
    assert err.value.status_code == 403
    assert err.value.detail == "Your supervisor starts the job. Tell them when you are on site."


def test_job_edit_writes_no_roster_rows():
    db, sup, job, _a, worker_b = _world()
    job.start_date, job.delivery_date = DAY1.date(), DAY1.date() + timedelta(days=3)
    db.add(IPAdminAssignment(admin_id=sup.id, ip_id=worker_b.id))
    db.commit()
    update_job(db, job.id, JobUpdate(assigned_ip_id=worker_b.id), admin_id=sup.id, is_superadmin=True)
    assert db.query(JobRosterEntry).count() == 0


def test_resume_writes_no_roster_rows():
    db, sup, job, *_ = _world()
    job.start_date = DAY1.date()
    db.commit()
    pause_job(db, job.id, admin_id=sup.id, is_superadmin=True)
    _start(db, job, sup)
    assert db.query(JobRosterEntry).count() == 0


def test_midnight_pause_preserves_visits_and_man_days_until_supervisor_resumes():
    db, sup, job, worker, _ = _world()
    midnight = (DAY1 + timedelta(days=1)).replace(hour=0)
    _roster(db, job, worker, DAY1.date(), 1)
    _roster(db, job, worker, midnight.date(), 1)
    _start(db, job, sup)
    _check_in(db, job, worker, DAY1.date())
    with patch("app.crud.job.now_ist", return_value=midnight - timedelta(seconds=1)):
        assert pause_overnight_jobs(db) == 0
    with patch("app.crud.job.now_ist", return_value=midnight):
        assert pause_overnight_jobs(db) == 1
        assert pause_overnight_jobs(db) == 0
        assert job.status == "paused" and job.assigned_ip_id == worker.id
        assert not worker.is_assigned
        assert _logs(db, job) == 2
        assert db.query(JobRosterEntry).count() == 2
        assert count_man_days(db, job.id) == 1
        _start(db, job, sup, midnight)
        _check_in(db, job, worker, midnight.date())
        assert pause_overnight_jobs(db) == 0
        assert worker.is_assigned and job.status == "in_progress"
        assert count_man_days(db, job.id) == 2


def test_catch_up_pauses_undated_work_only_and_keeps_shared_installer_busy():
    db, sup, job, worker, _ = _world()
    _start(db, job, sup)
    legacy = Job(status="in_progress", assigned_ip_id=worker.id)
    unchanged = ["paused", "created", "completed", "pending_approval", "creation_rejected"]
    others = [Job(status=status) for status in unchanged]
    db.add_all([legacy, *others])
    db.commit()
    with patch("app.crud.job.now_ist", return_value=DAY1):
        assert pause_overnight_jobs(db) == 1
    assert legacy.status == "paused"
    assert [other.status for other in others] == unchanged
    assert worker.is_assigned


def test_midnight_schedule_uses_ist():
    from app.core.scheduler import scheduler

    trigger = scheduler.get_job("overnight_job_pause").trigger
    assert trigger.get_next_fire_time(None, DAY1) == (DAY1 + timedelta(days=1)).replace(hour=0)
