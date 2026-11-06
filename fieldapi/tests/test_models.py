from datetime import date

import pytest
from sqlalchemy.exc import IntegrityError

from app.model.field import ECLocation, FieldAttendance, JobActiveDay
from app.model.job import Customer, Job
from fieldapi.tests.conftest import make_supervisor


def _job(db, sup):
    c = Customer(name="Acme", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status="created")
    db.add(j)
    db.commit()
    return j


def test_active_day_unique_per_job_and_date(db):
    sup = make_supervisor(db)
    j = _job(db, sup)
    db.add(JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id))
    db.commit()
    db.add(JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_field_attendance_one_per_subject_per_day(db):
    db.add(ECLocation(name="EC Mumbai", latitude=19.07, longitude=72.87, radius_m=150))
    db.commit()
    db.add(FieldAttendance(subject_type="ip", subject_id=7, work_date=date(2026, 11, 6), mode="leave"))
    db.commit()
    db.add(FieldAttendance(subject_type="ip", subject_id=7, work_date=date(2026, 11, 6), mode="leave"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
