from datetime import date, datetime, time
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from fastapi import HTTPException
import pytest

import app.model  # noqa: F401 - register all models
from app.database import Base
from app.crud.job import (
    delete_job,
    get_ip_job_by_id,
    get_jobs_for_ip,
    update_job,
    validate_job_start,
)
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Checklist, Customer, Job, JobChecklist
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.routes.approval import AdminIPAssignmentUpdate, assign_ips_to_admin
from app.routes.roster import (
    RosterEntryCreate,
    create_roster_entry,
    delete_roster_entry,
    get_admin_roster,
)
from app.schemas.job import JobUpdate
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def test_roster_uses_the_supervisor_mapping_and_syncs_the_job_ip():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        admin = User(email="boss@example.com", name="Boss", is_superadmin=True)
        supervisor = User(
            email="supervisor@example.com", name="Sam", is_active=True, is_approved=True
        )
        customer = Customer(name="Acme", city="Navi Mumbai")
        workers = [
            ip(
                phone_number="9000000001",
                first_name="Asha",
                city=" NAVI   MUMBAI ",
                is_id_verified=True,
            ),
            ip(
                phone_number="9000000002",
                first_name="Ravi",
                city="navi mumbai",
                is_id_verified=True,
            ),
        ]
        checklist = Checklist(name="Installation")
        db.add_all([admin, supervisor, customer, checklist, *workers])
        db.flush()
        job = Job(
            customer_id=customer.id,
            admin_assigned=supervisor.id,
            status="in_progress",
            start_date=date(2026, 8, 13),
            delivery_date=date(2026, 8, 31),
        )
        db.add_all(
            [
                job,
                RosterSlotSetting(
                    slot_number=1, start_time=time(10), end_time=time(14)
                ),
                RosterSlotSetting(
                    slot_number=2, start_time=time(15), end_time=time(18)
                ),
                IPAdminAssignment(ip_id=workers[0].id, admin_id=supervisor.id),
                IPAdminAssignment(ip_id=workers[1].id, admin_id=supervisor.id),
            ]
        )
        db.flush()
        db.add(JobChecklist(job_id=job.id, checklist_id=checklist.id))
        db.commit()

        fixed_now = datetime(2026, 8, 13, 9, tzinfo=ATTENDANCE_TIMEZONE)
        with patch("app.routes.roster.now_ist", return_value=fixed_now):
            first = create_roster_entry(
                RosterEntryCreate(
                    job_id=job.id,
                    ip_user_id=workers[0].id,
                    work_date=date(2026, 8, 13),
                    slot_number=1,
                ),
                current_user=admin,
                db=db,
            )
            with pytest.raises(HTTPException) as error:
                create_roster_entry(
                    RosterEntryCreate(
                        job_id=job.id,
                        ip_user_id=workers[1].id,
                        work_date=date(2026, 8, 13),
                        slot_number=1,
                    ),
                    current_user=admin,
                    db=db,
                )

        assert first["ip"]["name"] == "Asha"
        assert first["slot_start"] == "10:00"
        assert error.value.status_code == 409
        assert db.get(Job, job.id).assigned_ip_id == workers[0].id
        assert [item.id for item in get_jobs_for_ip(db, workers[0].id)] == [job.id]
        with pytest.raises(HTTPException):
            get_ip_job_by_id(db, job.id, workers[1].id)
        job.status = "created"
        db.commit()
        assert (
            validate_job_start(db, job.id, admin_id=admin.id, is_superadmin=True).id
            == job.id
        )


def test_changing_a_job_default_ip_keeps_dated_roster_rows():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        supervisor = User(
            email="supervisor@example.com", name="Sam", is_active=True, is_approved=True
        )
        customer = Customer(name="Acme", city="Pune")
        pune_ip = ip(
            phone_number="9000000001",
            first_name="Asha",
            city="Pune",
            is_id_verified=True,
        )
        delhi_ip = ip(
            phone_number="9000000002",
            first_name="Ravi",
            city="Delhi",
            is_id_verified=True,
        )
        db.add_all([supervisor, customer, pune_ip, delhi_ip])
        db.flush()
        job = Job(
            customer_id=customer.id,
            admin_assigned=supervisor.id,
            assigned_ip_id=pune_ip.id,
            status="created",
            start_date=date(2026, 8, 1),
            delivery_date=date(2026, 8, 31),
        )
        db.add_all(
            [
                job,
                IPAdminAssignment(ip_id=pune_ip.id, admin_id=supervisor.id),
                IPAdminAssignment(ip_id=delhi_ip.id, admin_id=supervisor.id),
                RosterSlotSetting(
                    slot_number=1, start_time=time(10), end_time=time(14)
                ),
                RosterSlotSetting(
                    slot_number=2, start_time=time(15), end_time=time(18)
                ),
            ]
        )
        db.flush()
        yesterday = JobRosterEntry(
            job_id=job.id,
            ip_user_id=pune_ip.id,
            work_date=date(2026, 8, 12),
            slot_number=1,
            slot_start=time(10),
            slot_end=time(14),
            created_by_admin_id=supervisor.id,
        )
        tomorrow = JobRosterEntry(
            job_id=job.id,
            ip_user_id=pune_ip.id,
            work_date=date(2026, 8, 14),
            slot_number=1,
            slot_start=time(10),
            slot_end=time(14),
            created_by_admin_id=supervisor.id,
        )
        keeps_matching = JobRosterEntry(
            job_id=job.id,
            ip_user_id=delhi_ip.id,
            work_date=date(2026, 8, 15),
            slot_number=2,
            slot_start=time(15),
            slot_end=time(18),
            created_by_admin_id=supervisor.id,
        )
        db.add_all([yesterday, tomorrow, keeps_matching])
        db.commit()

        fixed_now = datetime(2026, 8, 13, 9, tzinfo=ATTENDANCE_TIMEZONE)
        with patch("app.crud.job.now_ist", return_value=fixed_now):
            updated = update_job(
                db,
                job.id,
                JobUpdate(assigned_ip_id=delhi_ip.id),
                admin_id=supervisor.id,
            )

        assert updated.assigned_ip_id == delhi_ip.id
        db.refresh(tomorrow)
        db.refresh(keeps_matching)
        assert tomorrow.ip_user_id == pune_ip.id
        assert keeps_matching.ip_user_id == delhi_ip.id
        defaults = db.query(JobRosterEntry).filter_by(is_job_default=True).all()
        assert not defaults
        assert db.query(JobRosterEntry).count() == 3


def test_superadmin_roster_is_scoped_by_the_selected_supervisor_mapping():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        superadmin = User(
            email="boss@example.com",
            is_superadmin=True,
            is_active=True,
            is_approved=True,
        )
        first_admin = User(
            email="first@example.com", name="First", is_active=True, is_approved=True
        )
        second_admin = User(
            email="second@example.com", name="Second", is_active=True, is_approved=True
        )
        first_ip = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
        second_ip = ip(
            phone_number="9000000002", first_name="Ravi", is_id_verified=True
        )
        first_customer = Customer(name="First job")
        second_customer = Customer(name="Second job")
        db.add_all(
            [
                superadmin,
                first_admin,
                second_admin,
                first_ip,
                second_ip,
                first_customer,
                second_customer,
            ]
        )
        db.flush()
        db.add_all(
            [
                Job(
                    customer_id=first_customer.id,
                    admin_assigned=first_admin.id,
                    assigned_ip_id=first_ip.id,
                    status="created",
                ),
                Job(
                    customer_id=second_customer.id,
                    admin_assigned=second_admin.id,
                    status="created",
                ),
                IPAdminAssignment(ip_id=first_ip.id, admin_id=first_admin.id),
                IPAdminAssignment(ip_id=second_ip.id, admin_id=second_admin.id),
            ]
        )
        db.commit()

        assign_ips_to_admin(
            first_admin.id,
            AdminIPAssignmentUpdate(ip_ids=[first_ip.id]),
            db=db,
            current_user=superadmin,
        )
        roster = get_admin_roster(
            admin_id=first_admin.id,
            date_from=date(2026, 8, 18),
            date_to=date(2026, 8, 24),
            current_user=superadmin,
            db=db,
        )

        assert roster["selected_admin_id"] == first_admin.id
        # Open jobs show without a roster entry, scoped to the selected supervisor.
        assert [item["id"] for item in roster["jobs"]] == [
            db.query(Job.id).filter_by(admin_assigned=first_admin.id).scalar()
        ]
        assert [item["id"] for item in roster["ips"]] == [first_ip.id]
        # "All supervisors" offers every mapped installer, tagged with who may roster them.
        everyone = get_admin_roster(
            admin_id=None,
            date_from=date(2026, 8, 18),
            date_to=date(2026, 8, 24),
            current_user=superadmin,
            db=db,
        )
        assert {item["id"]: item["admin_ids"] for item in everyone["ips"]} == {
            first_ip.id: [first_admin.id],
            second_ip.id: [second_admin.id],
        }
        assert {item["admin_assigned"] for item in everyone["jobs"]} == {
            first_admin.id,
            second_admin.id,
        }
        assert (
            db.query(IPAdminAssignment).filter_by(admin_id=second_admin.id).count() == 1
        )
        with pytest.raises(HTTPException, match="Reassign Job"):
            assign_ips_to_admin(
                first_admin.id,
                AdminIPAssignmentUpdate(ip_ids=[]),
                db=db,
                current_user=superadmin,
            )


def test_the_grid_can_reassign_an_unstarted_job_and_deleting_the_job_clears_the_roster():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        supervisor = User(
            email="supervisor@example.com", name="Sam", is_active=True, is_approved=True
        )
        customer = Customer(name="Acme", city="Pune")
        worker = ip(
            phone_number="9000000001",
            first_name="Asha",
            city="Pune",
            is_id_verified=True,
        )
        stand_in = ip(
            phone_number="9000000002",
            first_name="Ravi",
            city="Pune",
            is_id_verified=True,
        )
        db.add_all([supervisor, customer, worker, stand_in])
        db.flush()
        job = Job(
            customer_id=customer.id,
            admin_assigned=supervisor.id,
            status="created",
            start_date=date(2026, 8, 13),
            delivery_date=date(2026, 8, 31),
        )
        db.add_all(
            [
                job,
                RosterSlotSetting(
                    slot_number=1, start_time=time(10), end_time=time(14)
                ),
                RosterSlotSetting(
                    slot_number=2, start_time=time(15), end_time=time(18)
                ),
                IPAdminAssignment(ip_id=worker.id, admin_id=supervisor.id),
                IPAdminAssignment(ip_id=stand_in.id, admin_id=supervisor.id),
            ]
        )
        db.commit()

        fixed_now = datetime(2026, 8, 13, 9, tzinfo=ATTENDANCE_TIMEZONE)
        with patch("app.routes.roster.now_ist", return_value=fixed_now):
            entry = create_roster_entry(
                RosterEntryCreate(
                    job_id=job.id,
                    ip_user_id=worker.id,
                    work_date=date(2026, 8, 14),
                    slot_number=1,
                ),
                current_user=supervisor,
                db=db,
            )
            assert db.get(Job, job.id).assigned_ip_id == worker.id

            # Narrowing the job's dates must not hide a booking that still holds the slot.
            job.delivery_date = date(2026, 8, 13)
            db.commit()
            roster = get_admin_roster(
                admin_id=None,
                date_from=date(2026, 8, 13),
                date_to=date(2026, 8, 19),
                current_user=supervisor,
                db=db,
            )
            assert [item["id"] for item in roster["jobs"]] == [job.id]
            assert [item["id"] for item in roster["entries"]] == [entry["id"]]

            # Unscheduling a day does not unassign the job - it just has no days booked.
            delete_roster_entry(entry["id"], current_user=supervisor, db=db)
            assert db.get(Job, job.id).assigned_ip_id == worker.id

            # A job that has not started can still be handed to a different IP here.
            create_roster_entry(
                RosterEntryCreate(
                    job_id=job.id,
                    ip_user_id=stand_in.id,
                    work_date=date(2026, 8, 13),
                    slot_number=1,
                ),
                current_user=supervisor,
                db=db,
            )
            assert db.get(Job, job.id).assigned_ip_id == worker.id

        # jobs.id is referenced by job_roster_entries with no cascade, so the rows have
        # to be cleared with the job or Postgres refuses the delete.
        delete_job(db, job.id, admin_id=supervisor.id)
        assert db.query(JobRosterEntry).count() == 0
