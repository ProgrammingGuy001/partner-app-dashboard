"""Default installer assignments never move or create dated visits."""
from datetime import date, datetime, time
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.crud.job import update_job
from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.schemas.job import JobUpdate
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


TODAY = date(2026, 12, 12)
NOW = datetime(2026, 12, 12, 9, tzinfo=ATTENDANCE_TIMEZONE)


@pytest.mark.parametrize("is_superadmin", [False, True])
def test_assigning_busy_installer_preserves_manual_roster(is_superadmin):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db, patch("app.crud.job.now_ist", return_value=NOW):
        sup = User(email="sup@example.com", is_active=True, is_approved=True)
        happy = ip(phone_number="9000000001", first_name="Happy", is_id_verified=True)
        old_site, new_site = Customer(name="Old"), Customer(name="New")
        db.add_all([sup, happy, old_site, new_site])
        db.flush()
        old_job = Job(customer_id=old_site.id, admin_assigned=sup.id, assigned_ip_id=happy.id,
                      job_type="installation", status="created", start_date=TODAY,
                      delivery_date=TODAY)
        new_job = Job(customer_id=new_site.id, admin_assigned=sup.id, job_type="installation",
                      status="created", start_date=TODAY, delivery_date=date(2026, 12, 13))
        db.add_all([
            old_job, new_job,
            IPAdminAssignment(admin_id=sup.id, ip_id=happy.id),
            RosterSlotSetting(slot_number=1, start_time=time(10), end_time=time(14)),
        ])
        db.flush()
        db.add(JobRosterEntry(job_id=old_job.id, ip_user_id=happy.id, work_date=TODAY,
                              slot_number=1, slot_start=time(10), slot_end=time(14)))
        db.commit()

        update_job(db, new_job.id, JobUpdate(assigned_ip_id=happy.id), admin_id=sup.id,
                   is_superadmin=is_superadmin)
        assert new_job.assigned_ip_id == happy.id
        visit = db.query(JobRosterEntry).one()
        assert (visit.job_id, visit.work_date, visit.ip_user_id) == (old_job.id, TODAY, happy.id)
