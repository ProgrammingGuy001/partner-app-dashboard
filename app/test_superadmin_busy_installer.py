"""A superadmin can give a job an installer who is busy elsewhere today.

The busy slots are skipped; anyone else still gets the 409.
"""
from datetime import date, datetime, time
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.crud.job import sync_job_roster_defaults, update_job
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


def test_superadmin_moves_a_busy_installer_and_busy_slots_are_skipped():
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
        sync_job_roster_defaults(db, old_job, sup.id)
        db.commit()

        with pytest.raises(HTTPException) as caught:
            update_job(db, new_job.id, JobUpdate(assigned_ip_id=happy.id), admin_id=sup.id)
        assert caught.value.status_code == 409
        db.rollback()

        update_job(db, new_job.id, JobUpdate(assigned_ip_id=happy.id), admin_id=sup.id,
                   is_superadmin=True, skip_roster_conflicts=True)
        days = {e.work_date for e in db.query(JobRosterEntry).filter_by(job_id=new_job.id)}
        assert new_job.assigned_ip_id == happy.id
        assert days == {date(2026, 12, 13)}  # today stays on the old site
