from datetime import date, datetime, time
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.crud.ip import unassign_ip
from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.routes.roster import get_admin_roster, get_my_roster
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def test_job_assignment_is_the_same_persisted_schedule_in_both_rosters():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        supervisor = User(
            email="supervisor@example.com", is_active=True, is_approved=True
        )
        worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
        customer = Customer(name="Customer")
        db.add_all([supervisor, worker, customer])
        db.flush()
        job = Job(
            customer_id=customer.id,
            admin_assigned=supervisor.id,
            assigned_ip_id=worker.id,
            job_type="installation",
            status="created",
            start_date=date(2026, 8, 25),
            delivery_date=date(2026, 8, 26),
        )
        db.add_all(
            [
                job,
                IPAdminAssignment(admin_id=supervisor.id, ip_id=worker.id),
                RosterSlotSetting(
                    slot_number=1, start_time=time(10), end_time=time(14)
                ),
                RosterSlotSetting(
                    slot_number=2, start_time=time(15), end_time=time(18)
                ),
            ]
        )
        db.flush()

        fixed_now = datetime(2026, 8, 24, 9, tzinfo=ATTENDANCE_TIMEZONE)
        for work_date in (date(2026, 8, 25), date(2026, 8, 26)):
            for number, (start, end) in enumerate(((time(10), time(14)), (time(15), time(18))), 1):
                db.add(JobRosterEntry(
                    job_id=job.id, ip_user_id=worker.id, work_date=work_date, slot_number=number,
                    slot_start=start, slot_end=end, created_by_admin_id=supervisor.id,
                    is_job_default=True,
                ))
        db.commit()
        with patch("app.routes.roster.now_ist", return_value=fixed_now):
            admin_roster = get_admin_roster(
                admin_id=None,
                date_from=date(2026, 8, 25),
                date_to=date(2026, 8, 26),
                current_user=supervisor,
                db=db,
            )
            ip_roster = get_my_roster(
                date_from=date(2026, 8, 25),
                date_to=date(2026, 8, 26),
                current_user=worker,
                db=db,
            )

        admin_entries = admin_roster["entries"]
        assert [entry["id"] for entry in admin_entries] == [
            entry["id"] for entry in ip_roster["entries"]
        ]
        assert len(admin_entries) == 4
        assert all(entry["is_job_default"] for entry in admin_entries)
        assert [
            (entry["slot_start"], entry["slot_end"]) for entry in admin_entries[:2]
        ] == [
            ("10:00", "14:00"),
            ("15:00", "18:00"),
        ]


def test_job_assignment_uses_date_and_slot_instead_of_global_ip_status():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        supervisor = User(
            email="supervisor@example.com", is_active=True, is_approved=True
        )
        worker = ip(phone_number="9000000001", is_id_verified=True, is_assigned=True)
        customer = Customer(name="Customer")
        db.add_all([supervisor, worker, customer])
        db.flush()
        jobs = [
            Job(
                customer_id=customer.id,
                admin_assigned=supervisor.id,
                assigned_ip_id=worker.id,
                job_type="measurement",
                status="created",
                start_date=date(2026, 8, 25),
                delivery_date=date(2026, 8, 25),
                slot_start=slot_start,
                slot_end=slot_end,
            )
            for slot_start, slot_end in (
                (time(10), time(14)),
                (time(15), time(18)),
                (time(10), time(14)),
            )
        ]
        db.add_all(
            [
                *jobs,
                IPAdminAssignment(admin_id=supervisor.id, ip_id=worker.id),
                RosterSlotSetting(
                    slot_number=1, start_time=time(10), end_time=time(14)
                ),
                RosterSlotSetting(
                    slot_number=2, start_time=time(15), end_time=time(18)
                ),
            ]
        )
        db.flush()

        for job, number in ((jobs[0], 1), (jobs[1], 2)):
            db.add(JobRosterEntry(
                job_id=job.id, ip_user_id=worker.id, work_date=date(2026, 8, 25),
                slot_number=number, slot_start=job.slot_start, slot_end=job.slot_end,
                created_by_admin_id=supervisor.id,
            ))
        db.flush()

        jobs[0].status = "in_progress"
        jobs[1].status = "in_progress"
        unassign_ip(
            db,
            worker.id,
            supervisor.id,
            commit=False,
            excluding_job_id=jobs[0].id,
        )
        assert worker.is_assigned is True

        jobs[0].status = "paused"
        unassign_ip(
            db,
            worker.id,
            supervisor.id,
            commit=False,
            excluding_job_id=jobs[1].id,
        )
        assert worker.is_assigned is False
