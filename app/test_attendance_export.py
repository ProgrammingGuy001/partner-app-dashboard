from datetime import date, time

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.database import Base
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.services.attendance_export import deployment_rows


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def test_export_lists_rostered_sites_and_unscheduled_check_ins():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    day = date(2026, 12, 9)
    with Session(engine) as db:
        boss = User(email="s@example.com", is_active=True, is_approved=True)
        worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
        rostered_site, other_site = Customer(name="Rostered"), Customer(name="Other")
        db.add_all([boss, worker, rostered_site, other_site,
                    RosterSlotSetting(slot_number=1, start_time=time(10), end_time=time(14))])
        db.flush()
        jobs = [Job(customer_id=c.id, admin_assigned=boss.id, job_type="installation", status="created")
                for c in (rostered_site, other_site)]
        db.add_all(jobs)
        db.flush()
        db.add_all([
            JobRosterEntry(job_id=jobs[0].id, ip_user_id=worker.id, work_date=day,
                           slot_number=1, slot_start=time(10), slot_end=time(14)),
            # Checked in at the unrostered site only.
            DailyAttendance(job_id=jobs[1].id, ip_user_id=worker.id, phone=worker.phone_number,
                            attendance_date=day, attendance_type="check_in", latitude=0, longitude=0),
        ])
        db.commit()

        rows = deployment_rows(db, date_from=day, date_to=day, ip_ids=None,
                               include_supervisors=False, supervisor_scope=None, today=day)

    # Every recorded check-in appears, planned or not; a day nobody started the job is labelled.
    assert [(r[4], r[7], r[13]) for r in rows] == [
        ("Other", "Checked in without schedule (job not started that day)", ""),
        ("Rostered", "At another site", "Other"),
    ]
