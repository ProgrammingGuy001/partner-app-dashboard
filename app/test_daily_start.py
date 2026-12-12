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
