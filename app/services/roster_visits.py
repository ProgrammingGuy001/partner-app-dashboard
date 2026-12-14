"""Dated crew scheduling. Numbered bookings remain editable until attendance starts."""

from collections import defaultdict
from datetime import date, time, datetime, timedelta, timezone
from typing import Annotated
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.orm import joinedload

from app.model.admin_attendance import AdminAttendance
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE, to_ist_date
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Job
from app.model.roster import (
    JobRosterEntry,
    RosterSlotSetting,
    RosterVisit,
    SupervisorRosterEntry,
)
from app.model.user import User
from app.schemas.job import ExternalIPCreate
from app.utils.admin_scope import is_manager, require_supervisor
from app.utils.ip_assignment import is_admin_allowed_for_ip


class VisitPlan(BaseModel):
    job_id: int = Field(gt=0)
    work_date: date
    slot_start: time
    slot_end: time
    ip_ids: list[int] = Field(default_factory=list, max_length=100)
    supervisor_ids: list[int] = Field(default_factory=list, max_length=100)
    vendors: list[ExternalIPCreate] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def check_times(self):
        if (
            any(
                t.tzinfo or t.second or t.microsecond
                for t in (self.slot_start, self.slot_end)
            )
            or self.slot_end <= self.slot_start
        ):
            raise ValueError("Choose an end time after the start, on the same day")
        return self


class VisitChanges(BaseModel):
    remove: list[
        Annotated[
            str, Field(pattern=r"^(?:[0-9a-f]{32}|[is]:[0-9]{1,10}:[0-9]{1,10})$")
        ]
    ] = Field(default_factory=list, max_length=500)
    add: list[VisitPlan] = Field(default_factory=list, max_length=500)


def lock_roster(db):
    # Legacy Sheets writes and batch edits must not both pass the same availability check.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(817209)"))


def schedule(db, start, end, job_ids=None):
    def rows(model):
        q = db.query(model).filter(model.work_date.between(start, end))
        return q if job_ids is None else q.filter(model.job_id.in_(job_ids))

    slots = {s.slot_number: s for s in db.query(RosterSlotSetting)}
    visits = {}

    def add(key, row, begin, finish, vendors):
        visits[key] = dict(
            key=key,
            job_id=row.job_id,
            work_date=row.work_date,
            slot_start=begin.strftime("%H:%M"),
            slot_end=finish.strftime("%H:%M"),
            vendors=vendors,
            installers=[],
            supervisors=[],
            locked=False,
        )

    for v in rows(RosterVisit):
        add(v.id, v, v.slot_start, v.slot_end, v.vendors)
    attendance = (
        db.query(
            DailyAttendance.job_id,
            DailyAttendance.ip_user_id,
            DailyAttendance.attendance_date,
            DailyAttendance.roster_entry_id,
        )
        .filter(DailyAttendance.attendance_date.between(start, end))
        .all()
    )
    attended = {(a.job_id, a.ip_user_id, a.attendance_date) for a in attendance}
    marked = {a.roster_entry_id for a in attendance}

    def midnight(day):
        return datetime.combine(day, time.min, ATTENDANCE_TIMEZONE).astimezone(
            timezone.utc
        )

    supervisors_present = {
        (a.matched_job_id, a.admin_id, to_ist_date(a.marked_at))
        for a in db.query(
            AdminAttendance.matched_job_id,
            AdminAttendance.admin_id,
            AdminAttendance.marked_at,
        ).filter(
            AdminAttendance.marked_at >= midnight(start),
            AdminAttendance.marked_at < midnight(end + timedelta(days=1)),
        )
    }
    for e in rows(JobRosterEntry).options(joinedload(JobRosterEntry.ip_user)):
        key = e.visit_id or f"i:{e.id}:{e.ip_user_id}"
        if e.visit_id and key not in visits:
            raise HTTPException(409, "The schedule changed. Refresh and try again.")
        if not e.visit_id:
            add(key, e, e.slot_start, e.slot_end, [])
        person = e.ip_user
        visit = visits[key]
        visit["installers"].append(
            dict(
                id=e.ip_user_id,
                entry_id=e.id,
                phone_number=person.phone_number,
                name=" ".join(filter(None, [person.first_name, person.last_name]))
                or person.phone_number,
            )
        )
        if e.id in marked or (e.job_id, e.ip_user_id, e.work_date) in attended:
            visit["locked"] = True
    for e, person in (
        rows(SupervisorRosterEntry)
        .add_entity(User)
        .join(User, User.id == SupervisorRosterEntry.supervisor_id)
    ):
        key = e.visit_id or f"s:{e.id}:{e.supervisor_id}"
        if e.visit_id and key not in visits:
            raise HTTPException(409, "The schedule changed. Refresh and try again.")
        if not e.visit_id:
            slot = slots[e.slot_number]
            add(key, e, slot.start_time, slot.end_time, [])
        if (e.job_id, person.id, e.work_date) in supervisors_present:
            visits[key]["locked"] = True
        visits[key]["supervisors"].append(
            dict(
                id=person.id,
                name=person.name or person.email,
                phone_number=person.phone_number,
            )
        )
    return visits


def identities(visit):
    for group in ("installers", "supervisors", "vendors"):
        for person in visit[group]:
            if group != "vendors":
                yield group, person["id"]
            digits = "".join(c for c in person["phone_number"] or "" if c.isdigit())
            if len(digits) >= 10:
                yield "phone", digits[-10:]


def check_availability(visits):
    busy = defaultdict(list)
    for visit in visits:
        for identity in identities(visit):
            key = visit["work_date"], identity
            busy[key].append((visit["slot_start"], visit["slot_end"], visit["key"]))
    for (day, _), times in busy.items():
        latest = pending = ""
        for start, end, key in sorted(times):
            if start < (pending if key else latest):
                raise HTTPException(
                    409,
                    f"Someone is already booked on {day} at {start}. Choose another person or time.",
                )
            latest = max(end, latest)
            if not key:
                pending = max(end, pending)


def apply_changes(db, actor, changes, jobs, today, preview):
    lock_roster(db)
    # Only resolve deletion keys inside the caller's job scope.
    keys = set(changes.remove)
    if len(keys) != len(changes.remove) or not (keys or changes.add):
        raise HTTPException(422, "Choose visits to change")
    dates = {v.work_date for v in changes.add}
    for model, prefix in (
        (RosterVisit, ""),
        (JobRosterEntry, "i:"),
        (SupervisorRosterEntry, "s:"),
    ):
        ids = [
            int(k.split(":")[1]) if prefix else k
            for k in keys
            if k.startswith(prefix) and bool(prefix) == (":" in k)
        ]
        if ids:
            dates.update(
                d
                for (d,) in db.query(model.work_date).filter(
                    model.id.in_(ids),
                    model.job_id.in_(jobs.with_entities(Job.id).statement),
                )
            )
    if not dates or min(dates) < today or (max(dates) - min(dates)).days > 41:
        raise HTTPException(
            409,
            "Choose current or future visits within six weeks. Refresh if the schedule changed.",
        )
    current = schedule(db, min(dates), max(dates))
    if not keys.issubset(current):
        raise HTTPException(409, "The schedule changed. Refresh and try again.")
    removing = [current.pop(key) for key in keys]
    job_ids = {v.job_id for v in changes.add} | {v["job_id"] for v in removing}
    allowed = {
        j.id: j
        for j in jobs.filter(Job.id.in_(job_ids))
        .order_by(Job.id)
        .with_for_update(of=Job)
    }
    if set(allowed) != job_ids:
        raise HTTPException(403, "Select a job you manage.")
    if any(v["locked"] for v in removing):
        raise HTTPException(409, "A visit with attendance cannot be changed.")
    # An existing co-supervisor can stay while the primary edits other crew.
    previous_supervisors = {
        (v["job_id"], v["work_date"], v["slot_start"], v["slot_end"], person["id"])
        for v in removing
        for person in v["supervisors"]
    }
    new = []
    occupied = {
        (v["job_id"], v["work_date"], v["slot_start"], v["slot_end"])
        for v in current.values()
        if ":" not in v["key"]
    }
    for plan in changes.add:
        job = allowed[plan.job_id]
        day = plan.work_date
        if (
            job.status not in {"created", "paused", "in_progress"}
            or job.paused_on == day
            or (job.start_date and day < job.start_date)
            or (job.delivery_date and day > job.delivery_date)
        ):
            raise HTTPException(
                409,
                f"{job.name} cannot be scheduled on {day}. Check the job dates and status.",
            )
        start, end = plan.slot_start.strftime("%H:%M"), plan.slot_end.strftime("%H:%M")
        interval = job.id, day, start, end
        if interval in occupied:
            raise HTTPException(
                409, f"This visit already exists on {day}. Edit its team instead."
            )
        occupied.add(interval)
        visit = dict(
            key="",
            job_id=job.id,
            work_date=day,
            slot_start=start,
            slot_end=end,
            installers=[],
            supervisors=[],
            vendors=[v.model_dump() for v in plan.vendors],
        )
        for uid in plan.supervisor_ids:
            if (*interval, uid) not in previous_supervisors:
                require_supervisor(db, actor, uid)
            user = db.get(User, uid)
            if (
                not user
                or is_manager(user)
                or not user.is_active
                or not user.is_approved
            ):
                raise HTTPException(422, "Choose an active supervisor.")
            visit["supervisors"].append(dict(id=uid, phone_number=user.phone_number))
        for uid in plan.ip_ids:
            person = db.get(ip, uid)
            if (
                not person
                or not person.is_id_verified
                or not job.admin_assigned
                or not is_admin_allowed_for_ip(db, uid, job.admin_assigned)
            ):
                raise HTTPException(
                    409,
                    "Choose verified installers mapped to the job's primary supervisor.",
                )
            if (
                db.query(DailyAttendance.id)
                .filter_by(job_id=job.id, ip_user_id=uid, attendance_date=day)
                .first()
            ):
                raise HTTPException(
                    409, "Attendance is already recorded for this installer and job."
                )
            visit["installers"].append(dict(id=uid, phone_number=person.phone_number))
        new.append(visit)
    check_availability([*current.values(), *new])
    if preview:
        return {"checked": len(new) + len(removing)}

    previous = {}
    # Keep unchanged assignment IDs and notification receipts across team edits.
    retained = {}
    requested = {
        (p.job_id, p.work_date, p.slot_start, p.slot_end, uid)
        for p in changes.add
        for uid in p.ip_ids
    }
    for v in removing:
        key = v["key"]
        interval = v["job_id"], v["work_date"], v["slot_start"], v["slot_end"]
        prior = previous.setdefault(
            interval,
            dict(
                job_id=v["job_id"],
                work_date=v["work_date"],
                slot_start=v["slot_start"],
                slot_end=v["slot_end"],
                vendors=v["vendors"],
                ip_ids=[],
                supervisor_ids=[],
            ),
        )
        prior["supervisor_ids"].extend(u["id"] for u in v["supervisors"])
        for installer in v["installers"]:
            prior["ip_ids"].append(installer["id"])
            row = db.get(JobRosterEntry, installer["entry_id"])
            ref = (
                row.job_id,
                row.work_date,
                row.slot_start,
                row.slot_end,
                row.ip_user_id,
            )
            if ref in requested:
                row.visit_id = row.slot_number = None
                row.is_job_default = False
                retained[ref] = row
            else:
                db.delete(row)
        if key.startswith("s:"):
            db.delete(db.get(SupervisorRosterEntry, int(key.split(":")[1])))
        elif ":" not in key:
            db.query(SupervisorRosterEntry).filter_by(visit_id=key).delete(
                synchronize_session=False
            )
            db.delete(db.get(RosterVisit, key))
    db.flush()
    created = []
    for plan, v in zip(changes.add, new):
        key = uuid4().hex
        created.append(key)
        common = dict(
            job_id=plan.job_id, work_date=plan.work_date, created_by_admin_id=actor.id
        )
        hours = dict(slot_start=plan.slot_start, slot_end=plan.slot_end)
        parent = RosterVisit(id=key, vendors=v["vendors"], **common, **hours)
        db.add(parent)
        for uid in plan.ip_ids:
            row = retained.get(
                (plan.job_id, plan.work_date, plan.slot_start, plan.slot_end, uid)
            )
            if row is None:
                row = JobRosterEntry(ip_user_id=uid, **hours, **common)
                db.add(row)
            row.visit = parent
        for uid in plan.supervisor_ids:
            db.add(SupervisorRosterEntry(visit_id=key, supervisor_id=uid, **common))
    db.commit()
    return {"remove": created, "add": list(previous.values())}
