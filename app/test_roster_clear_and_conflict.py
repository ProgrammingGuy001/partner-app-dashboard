from datetime import date, datetime, time
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.crud.job import extend_open_job_rosters, sync_job_roster_defaults
from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, RosterClearedSlot, RosterSlotSetting
from app.model.user import User
from app.routes.roster import (
    RosterClear,
    RosterEntryCreate,
    RosterEntryUpdate,
    clear_roster,
    create_roster_entry,
    replace_roster_entry_ip,
)
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


NOW = datetime(2026, 8, 24, 9, tzinfo=ATTENDANCE_TIMEZONE)


def _slots(db: Session, job_id: int, day: date) -> set[int]:
    return {
        e.slot_number
        for e in db.query(JobRosterEntry).filter_by(job_id=job_id, work_date=day)
    }


def test_clear_stays_empty_and_conflict_can_move_installer():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db, patch("app.crud.job.now_ist", return_value=NOW), patch(
        "app.routes.roster.now_ist", return_value=NOW
    ):
        supervisor = User(email="supervisor@example.com", is_active=True, is_approved=True)
        asha = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
        ravi = ip(phone_number="9000000002", first_name="Ravi", is_id_verified=True)
        site_a, site_b = Customer(name="Site A"), Customer(name="Site B")
        db.add_all([supervisor, asha, ravi, site_a, site_b])
        db.flush()
        # Open-ended job: the nightly run keeps refilling its default schedule.
        job_a = Job(customer_id=site_a.id, admin_assigned=supervisor.id, assigned_ip_id=asha.id,
                    job_type="installation", status="created", start_date=date(2026, 8, 24))
        job_b = Job(customer_id=site_b.id, admin_assigned=supervisor.id, assigned_ip_id=ravi.id,
                    job_type="installation", status="created", start_date=date(2026, 8, 24),
                    delivery_date=date(2026, 9, 30))
        db.add_all([
            job_a, job_b,
            IPAdminAssignment(admin_id=supervisor.id, ip_id=asha.id),
            IPAdminAssignment(admin_id=supervisor.id, ip_id=ravi.id),
            RosterSlotSetting(slot_number=1, start_time=time(10), end_time=time(14)),
            RosterSlotSetting(slot_number=2, start_time=time(15), end_time=time(18)),
        ])
        db.flush()
        sync_job_roster_defaults(db, job_a, supervisor.id)
        sync_job_roster_defaults(db, job_b, supervisor.id)
        db.commit()
        assert _slots(db, job_a.id, date(2026, 8, 25)) == {1, 2}

        # Clear one week: rows go, and the refill leaves them gone.
        result = clear_roster(RosterClear(date_from=date(2026, 8, 24), date_to=date(2026, 8, 30)),
                              current_user=supervisor, db=db)
        assert result["removed"] == 28 and result["kept"] == 0  # 2 jobs x 7 days x 2 slots
        extend_open_job_rosters(db)
        assert _slots(db, job_a.id, date(2026, 8, 25)) == set()
        assert _slots(db, job_a.id, date(2026, 8, 31)) == {1, 2}  # outside the cleared week

        # Asha is on Site A on 31 Aug slot 1. Swapping her in for Ravi on Site B is a conflict...
        ravi_slot = db.query(JobRosterEntry).filter_by(
            job_id=job_b.id, work_date=date(2026, 8, 31), slot_number=1).one().id
        with pytest.raises(HTTPException) as caught:
            replace_roster_entry_ip(ravi_slot, RosterEntryUpdate(ip_user_id=asha.id),
                                    current_user=supervisor, db=db)
        assert caught.value.status_code == 409
        conflict = caught.value.detail["conflict"]
        assert conflict["job_name"] == "Site A" and conflict["can_move"] is True
        db.rollback()

        # ...that the admin resolves on the spot by moving her.
        moved = replace_roster_entry_ip(ravi_slot, RosterEntryUpdate(ip_user_id=asha.id, move_from_conflict=True),
                                        current_user=supervisor, db=db)
        assert moved["ip_user_id"] == asha.id
        assert _slots(db, job_a.id, date(2026, 8, 31)) == {2}
        extend_open_job_rosters(db)  # Site A's freed slot is not refilled
        assert _slots(db, job_a.id, date(2026, 8, 31)) == {2}

        # Adding her to a new slot reports the same movable clash.
        with pytest.raises(HTTPException) as caught:
            create_roster_entry(RosterEntryCreate(job_id=job_b.id, ip_user_id=asha.id,
                                                  work_date=date(2026, 9, 1), slot_number=2),
                                current_user=supervisor, db=db)
        assert caught.value.detail["conflict"]["can_move"] is True
        db.rollback()

        # A job with no installer yet: moving Asha there makes her its default, and the
        # days she is busy on Site A stay open instead of refusing the assignment.
        site_c = Customer(name="Site C")
        db.add(site_c)
        db.flush()
        job_c = Job(customer_id=site_c.id, admin_assigned=supervisor.id, job_type="installation",
                    status="created", start_date=date(2026, 9, 2), delivery_date=date(2026, 9, 4))
        db.add(job_c)
        db.commit()
        create_roster_entry(RosterEntryCreate(job_id=job_c.id, ip_user_id=asha.id, work_date=date(2026, 9, 2),
                                              slot_number=1, move_from_conflict=True),
                            current_user=supervisor, db=db)
        assert job_c.assigned_ip_id == asha.id
        assert _slots(db, job_c.id, date(2026, 9, 2)) == {1}  # slot 2 that day: still on Site A
        assert _slots(db, job_a.id, date(2026, 9, 3)) == {1, 2} and _slots(db, job_c.id, date(2026, 9, 3)) == set()

        # Assigning someone into a cleared slot lifts the "keep empty" marker.
        create_roster_entry(RosterEntryCreate(job_id=job_a.id, ip_user_id=asha.id,
                                              work_date=date(2026, 8, 25), slot_number=1),
                            current_user=supervisor, db=db)
        assert not db.query(RosterClearedSlot).filter_by(
            job_id=job_a.id, work_date=date(2026, 8, 25), slot_number=1).first()
