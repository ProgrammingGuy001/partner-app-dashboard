from datetime import timedelta
from io import BytesIO

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.database import Base
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job
from app.model.attendance import DailyAttendance
from app.model.roster import JobRosterEntry, RosterVisit, SupervisorRosterEntry
from app.model.user import User
from app.routes.roster import (
    save_visits,
    get_admin_roster,
    get_my_roster,
    export_admin_roster,
)
from app.services.roster_visits import VisitChanges
from app.test_roster_clear_and_conflict import compile_array_for_sqlite  # noqa: F401
from app.utils.attendance_policy import now_ist


def test_custom_crew_overlap_scope_and_undo():
    db = Session(create_engine("sqlite:///:memory:"), autoflush=False)
    Base.metadata.create_all(db.get_bind())
    day = now_ist().date() + timedelta(days=1)
    admin = User(is_superadmin=True, is_approved=True)
    one, two = [User(name=n, is_approved=True) for n in ("A", "B")]
    a, b, c = [
        ip(first_name=str(n), phone_number=f"900000000{n}", is_id_verified=True)
        for n in range(3)
    ]
    customer = Customer(name="Site")
    db.add_all([admin, one, two, a, b, c, customer])
    db.flush()
    jobs = [
        Job(
            customer_id=customer.id,
            admin_assigned=one.id,
            status="created",
            job_type="installation",
        )
        for _ in range(2)
    ]
    db.add_all(
        jobs + [IPAdminAssignment(ip_id=i.id, admin_id=one.id) for i in (a, b, c)]
    )
    db.commit()
    vendor = dict(name="Cabinet team", phone_number="9898989898")
    plan = dict(
        job_id=jobs[0].id,
        work_date=day,
        slot_start="08:15",
        slot_end="10:45",
        supervisor_ids=[one.id, two.id],
        ip_ids=[a.id, b.id],
        vendors=[vendor],
    )

    def save(user=admin, **changes):
        return save_visits(VisitChanges(**changes), False, user, db)

    assert save_visits(VisitChanges(add=[plan]), True, admin, db)["checked"] == 1
    assert db.query(RosterVisit).count() == 0
    undo = save(add=[plan])
    first = db.query(JobRosterEntry).filter_by(ip_user_id=a.id).one()
    first.notified_status = "sent"
    db.commit()
    entry_id = first.id
    undo = save(one, remove=undo["remove"], add=[dict(plan, vendors=[])])
    assert db.get(JobRosterEntry, entry_id).notified_status == "sent"
    undo = save(**undo)
    undo["add"] = []
    assert db.get(JobRosterEntry, entry_id).visit_id == undo["remove"][0]
    assert jobs[0].assigned_ip_id is None and jobs[0].admin_assigned == one.id
    assert db.query(SupervisorRosterEntry).count() == 2 and db.query(ip).count() == 3
    assert get_my_roster(day, day, a, db)["entries"][0]["slot_start"] == "08:15"
    roster = get_admin_roster(None, day, day, admin, db)
    assert len(roster["visits"][0]["installers"]) == 2
    assert not get_admin_roster(None, day, day, two, db)["visits"]
    book = load_workbook(
        BytesIO(export_admin_roster(None, day, day, None, admin, db).body)
    )
    assert book["Assignments"].max_row == 6
    other = dict(job_id=jobs[1].id, work_date=day, slot_start="10:00", slot_end="12:00")
    for crew in (
        dict(ip_ids=[a.id]),
        dict(supervisor_ids=[two.id]),
        dict(vendors=[vendor]),
        dict(vendors=[dict(vendor, phone_number="9000000000")]),
    ):
        with pytest.raises(HTTPException) as err:
            save(add=[dict(other, **crew)])
        assert err.value.status_code == 409
    with pytest.raises(HTTPException):
        save(two, **undo)
    with pytest.raises(HTTPException):
        save(one, add=[dict(other, supervisor_ids=[two.id])])
    save(one, add=[dict(other, ip_ids=[c.id])])
    save(add=[dict(other, slot_start="10:45", ip_ids=[a.id])])
    before = db.query(RosterVisit).count()
    with pytest.raises(HTTPException):
        save(remove=undo["remove"], add=[dict(plan, slot_end="11:00")])
    assert db.query(RosterVisit).count() == before
    redo = save(**undo)
    with pytest.raises(HTTPException):
        save(**undo)
    undo = save(**redo)
    entry = db.query(JobRosterEntry).filter_by(job_id=jobs[0].id, ip_user_id=a.id).one()
    db.add(
        DailyAttendance(
            ip_user_id=a.id,
            phone=a.phone_number,
            job_id=entry.job_id,
            roster_entry_id=entry.id,
            attendance_date=day,
            attendance_type="check_in",
            latitude=0,
            longitude=0,
        )
    )
    db.commit()
    with pytest.raises(HTTPException):
        save(**undo)
    assert db.get(JobRosterEntry, entry.id)
    db.close()
