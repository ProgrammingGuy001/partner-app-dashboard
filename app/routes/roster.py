from app.utils.admin_scope import is_global, is_manager, supervisor_ids, require_supervisor
from datetime import date, time, timedelta
from types import SimpleNamespace
from io import BytesIO

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_fully_verified_user
from app.core.security import get_current_user
from app.database import get_db
from app.model.attendance import DailyAttendance
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Job
from app.model.roster import JobRosterEntry, RosterSlotSetting, SupervisorRosterEntry
from app.model.user import User
from app.utils.attendance_policy import now_ist, check_in_window, check_in_block_reason
from app.utils.ip_assignment import is_admin_allowed_for_ip
from app.utils.roster_day import roster_entry_window
from app.services.roster_visits import VisitChanges, apply_changes, schedule, lock_roster, check_availability
from app.model.roster import RosterVisit
from app.utils.spreadsheet import escape_workbook

admin_router = APIRouter(prefix="/admin/roster", tags=["Admin Roster"])
ip_router = APIRouter(prefix="/dashboard/roster", tags=["Dashboard Roster"])


class RosterEntryCreate(BaseModel):
    job_id: int = Field(gt=0)
    ip_user_id: int = Field(gt=0)
    work_date: date
    slot_number: int = Field(ge=1, le=2)
    # Take the IP off whichever other job holds them in this day and slot.
    move_from_conflict: bool = False


class RosterEntryUpdate(BaseModel):
    ip_user_id: int = Field(gt=0)
    move_from_conflict: bool = False


class RosterClear(BaseModel):
    date_from: date
    date_to: date
    admin_id: int | None = Field(default=None, gt=0)


class RosterSlotUpdate(BaseModel):
    start_time: time
    end_time: time

    @model_validator(mode="after")
    def validate_order(self):
        if self.end_time <= self.start_time:
            raise ValueError("Slot end must be after slot start")
        return self


def _date_range(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    start = date_from or now_ist().date()
    end = date_to or start + timedelta(days=6)
    if end < start:
        raise HTTPException(
            status_code=422, detail="The end date cannot be before the start date."
        )
    if (end - start).days > 41:
        raise HTTPException(
            status_code=422, detail="Pick a range of 6 weeks or less."
        )
    return start, end


def _job_query(db: Session, current_user: User):
    query = db.query(Job).options(joinedload(Job.customer))
    ids = supervisor_ids(db, current_user)
    if ids is not None:
        query = query.filter(Job.admin_assigned.in_(ids))
    return query


def _slot_payload(slot: RosterSlotSetting) -> dict:
    return {
        "slot_number": slot.slot_number,
        "start_time": slot.start_time.isoformat(timespec="minutes"),
        "end_time": slot.end_time.isoformat(timespec="minutes"),
    }


def _job_payload(job: Job) -> dict:
    return {
        "id": job.id,
        "name": job.name or f"Job #{job.id}",
        "type": job.type,
        "status": job.status,
        "customer_city": job.city,
        "start_date": job.start_date,
        "delivery_date": job.delivery_date,
        "slot_start": job.slot_start.isoformat(timespec="minutes")
        if job.slot_start
        else None,
        "slot_end": job.slot_end.isoformat(timespec="minutes")
        if job.slot_end
        else None,
        "admin_assigned": job.admin_assigned,
        "paused_on": job.paused_on,
        "assigned_ip_id": job.assigned_ip_id,
        "assigned_ip_name": (
            " ".join(
                part
                for part in (job.assigned_ip.first_name, job.assigned_ip.last_name)
                if part
            )
            or job.assigned_ip.phone_number
        )
        if job.assigned_ip
        else None,
        "supervisor_name": (job.user.name or job.user.email) if job.user else None,
        "supervisor_phone": job.user.phone_number if job.user else None,
    }


def _ip_payload(ip_user: ip) -> dict:
    return {
        "id": ip_user.id,
        "name": " ".join(
            part for part in (ip_user.first_name, ip_user.last_name) if part
        )
        or ip_user.phone_number,
        "phone_number": ip_user.phone_number,
        "city": ip_user.city,
    }


def _validated_roster_ip(db: Session, job: Job, ip_user_id: int) -> ip:
    ip_user = db.get(ip, ip_user_id)
    if not ip_user:
        raise HTTPException(status_code=404, detail="IP not found")
    if not ip_user.is_id_verified:
        raise HTTPException(status_code=409, detail="Only verified IPs can be rostered")
    if not job.admin_assigned or not is_admin_allowed_for_ip(
        db, ip_user.id, job.admin_assigned
    ):
        raise HTTPException(
            status_code=409,
            detail="The IP is not mapped to this job's supervisor",
        )
    return ip_user


def _legacy_availability(db, day, start, end, group, person, exclude=None):
    visits = schedule(db, day, day)
    candidate = dict(key="", work_date=day, slot_start=start.strftime("%H:%M"),
                     slot_end=end.strftime("%H:%M"), installers=[], supervisors=[], vendors=[])
    candidate[group].append(dict(id=person.id, phone_number=person.phone_number))
    check_availability([candidate, *(v for v in visits.values()
                         if not any(p["entry_id"] == exclude for p in v["installers"]))])


def _resolve_ip_conflict(
    db: Session,
    current_user: User,
    ip_user: ip,
    work_date: date,
    slot_number: int,
    *,
    exclude_entry_id: int | None,
    move: bool,
) -> None:
    """Raise a 409 the admin can act on, or free the IP from the other job when move=True."""
    query = (
        db.query(JobRosterEntry)
        .options(joinedload(JobRosterEntry.job))
        .filter(
            JobRosterEntry.ip_user_id == ip_user.id,
            JobRosterEntry.work_date == work_date,
            JobRosterEntry.slot_number == slot_number,
        )
    )
    if exclude_entry_id is not None:
        query = query.filter(JobRosterEntry.id != exclude_entry_id)
    other = query.first()
    if not other:
        return
    ip_name = _ip_payload(ip_user)["name"]
    job_name = other.job.name or f"Job #{other.job_id}"
    in_scope = is_global(current_user) or other.job.admin_assigned in (supervisor_ids(db, current_user) or [])
    has_attendance = bool(
        db.query(DailyAttendance.id).filter(DailyAttendance.roster_entry_id == other.id).first()
    )
    blocker = (
        f"{ip_name} has already checked in on {job_name} for this slot."
        if has_attendance
        else f"{job_name} belongs to another supervisor. Ask them to free {ip_name} first."
        if not in_scope
        else None
    )
    if not move or blocker:
        raise HTTPException(
            status_code=409,
            detail={
                "message": blocker or f"{ip_name} is already on {job_name} in this day and slot.",
                "conflict": {
                    "entry_id": other.id,
                    "job_id": other.job_id,
                    "job_name": job_name,
                    "ip_name": ip_name,
                    "work_date": other.work_date.isoformat(),
                    "slot_number": other.slot_number,
                    "can_move": blocker is None,
                },
            },
        )
    db.delete(other)
    db.flush()  # the unique (ip, day, slot) row must be gone before the new one is written


def _entry_status(
    entry: JobRosterEntry,
    attendance: list[DailyAttendance],
    span: list[JobRosterEntry],
) -> str:
    """Status of the DAY this entry belongs to. A job holding both slots is one visit:
    the IP checks in during the first half, so the second half mirrors it rather than
    reporting its own missed check-in."""
    check_in = next(
        (row for row in attendance if row.attendance_type == "check_in"), None
    )
    check_out = next(
        (row for row in attendance if row.attendance_type == "check_out"), None
    )
    now = now_ist()
    today = now.date()
    span_start, span_end = span[0].slot_start, span[-1].slot_end
    if check_out:
        return "auto_closed" if check_out.checkout_source == "auto" else "completed"
    if check_in:
        # The slot end only reads as "not yet" on the day itself; an older open check-in
        # is always overdue, whatever the clock says right now.
        overdue = entry.work_date < today or now.time() >= span_end
        return "report_due" if overdue else "checked_in"
    if entry.job.status not in {"created", "in_progress", "paused"}:
        return "blocked"
    if entry.work_date < today:
        return "missed"
    if entry.work_date > today:
        return "scheduled"
    if check_in_block_reason(entry.job, today):
        return "blocked"
    window_start, window_end = check_in_window(entry.job.type, span_start)
    if window_start <= now.time() <= window_end:
        return "check_in_open"
    return "scheduled" if now.time() < window_start else "missed"


def _serialize_entries(db: Session, entries: list[JobRosterEntry]) -> list[dict]:
    entry_ids = [entry.id for entry in entries]
    attendance_by_entry: dict[int, list[DailyAttendance]] = {}
    if entry_ids:
        for row in db.query(DailyAttendance).filter(
            DailyAttendance.roster_entry_id.in_(entry_ids)
        ):
            attendance_by_entry.setdefault(row.roster_entry_id, []).append(row)
    # One IP on one job for one date is a single visit however many slots it spans, so
    # the whole span shares the attendance recorded against its first half.
    spans: dict[tuple[int, int, date], list[JobRosterEntry]] = {}
    for entry in entries:
        spans.setdefault((entry.ip_user_id, entry.job_id, entry.work_date), []).append(
            entry
        )
    for span in spans.values():
        span.sort(key=lambda item: (item.slot_start, item.id))
    result = [
        {
            "id": entry.id,
            "job_id": entry.job_id,
            "ip_user_id": entry.ip_user_id,
            "work_date": entry.work_date,
            "slot_number": entry.slot_number,
            "visit_id": entry.visit_id,
            "slot_start": entry.slot_start.isoformat(timespec="minutes"),
            "slot_end": entry.slot_end.isoformat(timespec="minutes"),
            "is_job_default": entry.is_job_default,
            # The whole day marks attendance once, on this entry, in the first half.
            "attendance_entry_id": spans[
                (entry.ip_user_id, entry.job_id, entry.work_date)
            ][0].id,
            "status": _entry_status(
                entry,
                attendance_by_entry.get(
                    spans[(entry.ip_user_id, entry.job_id, entry.work_date)][0].id, []
                ),
                spans[(entry.ip_user_id, entry.job_id, entry.work_date)],
            ),
            "job": _job_payload(entry.job),
            "ip": _ip_payload(entry.ip_user),
            "source": "roster",
        }
        for entry in entries
    ]
    for item, entry in zip(result, entries):
        item["blocked_reason"] = _blocked_reason(item["status"], entry.job)
    return result


def _blocked_reason(status: str, job: Job) -> str | None:
    """Why a blocked day is blocked; null for every other status."""
    if status != "blocked":
        return None
    return check_in_block_reason(job, now_ist().date()) or "closed"


def _assigned_entries(
    db: Session, installer: ip, start: date, end: date
) -> list[dict]:
    """Days the installer may work on a job they are directly assigned to, with no
    schedule entry. Same shape as a schedule entry; id, slot and visit are null."""
    jobs = (
        db.query(Job)
        .options(joinedload(Job.customer), joinedload(Job.user), joinedload(Job.assigned_ip))
        .filter(
            Job.assigned_ip_id == installer.id,
            Job.status.in_(("created", "in_progress", "paused")),
        )
        .all()
    )
    if not jobs:
        return []
    job_ids = [job.id for job in jobs]
    scheduled = {
        (row.job_id, row.work_date)
        for row in db.query(JobRosterEntry.job_id, JobRosterEntry.work_date).filter(
            JobRosterEntry.ip_user_id == installer.id,
            JobRosterEntry.job_id.in_(job_ids),
            JobRosterEntry.work_date.between(start, end),
        )
    }
    attendance: dict[tuple, list[DailyAttendance]] = {}
    for row in db.query(DailyAttendance).filter(
        DailyAttendance.ip_user_id == installer.id,
        DailyAttendance.job_id.in_(job_ids),
        DailyAttendance.roster_entry_id.is_(None),
        DailyAttendance.attendance_date.between(start, end),
    ):
        attendance.setdefault((row.job_id, row.attendance_date), []).append(row)
    entries = []
    for job in jobs:
        # A job with no start date is open from the day it was created.
        first_day = job.start_date or (job.created_at.date() if job.created_at else start)
        day = max(start, first_day)
        last_day = min(end, job.delivery_date) if job.delivery_date else end
        while day <= last_day:
            if (job.id, day) not in scheduled:
                day_span = [SimpleNamespace(
                    slot_start=job.slot_start or time.min, slot_end=job.slot_end or time.max
                )]
                holder = SimpleNamespace(work_date=day, job=job)
                status = _entry_status(holder, attendance.get((job.id, day), []), day_span)
                entries.append({
                    "id": None,
                    "job_id": job.id,
                    "ip_user_id": installer.id,
                    "work_date": day,
                    "slot_number": None,
                    "visit_id": None,
                    "slot_start": job.slot_start.isoformat(timespec="minutes") if job.slot_start else None,
                    "slot_end": job.slot_end.isoformat(timespec="minutes") if job.slot_end else None,
                    "is_job_default": False,
                    "attendance_entry_id": None,
                    "status": status,
                    "job": _job_payload(job),
                    "ip": _ip_payload(installer),
                    "source": "assigned",
                    "blocked_reason": _blocked_reason(status, job),
                })
            day += timedelta(days=1)
    return entries


@admin_router.get("")
def get_admin_roster(
    admin_id: int | None = Query(default=None, gt=0),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    start, end = _date_range(date_from, date_to)
    supervisors = (
        db.query(User)
        .filter(
            User.is_superadmin.is_(False),
            User.is_dev.is_(False),
            User.is_city_ops.is_(False),
            User.is_active.is_(True),
            User.is_approved.is_(True),
        )
        .order_by(User.name, User.email)
        .all()
    )
    allowed_ids = supervisor_ids(db, current_user)
    if allowed_ids is not None:
        supervisors = [item for item in supervisors if item.id in allowed_ids]
    if is_manager(current_user):
        selected_admin_id = admin_id
        if selected_admin_id and not any(
            item.id == selected_admin_id for item in supervisors
        ):
            raise HTTPException(status_code=404, detail="Supervisor not found")
    else:
        if admin_id is not None and admin_id != current_user.id:
            raise HTTPException(
                status_code=403, detail="Admins can only view their own roster"
            )
        selected_admin_id = current_user.id

    jobs_query = (
        db.query(Job)
        .options(
            joinedload(Job.customer), joinedload(Job.assigned_ip), joinedload(Job.user)
        )
    )
    if allowed_ids is not None:
        jobs_query = jobs_query.filter(Job.admin_assigned.in_(allowed_ids))
    if selected_admin_id:
        jobs_query = jobs_query.filter(Job.admin_assigned == selected_admin_id)
    # Finished jobs stay off the grid unless they were worked in this date range.
    jobs_query = jobs_query.filter(
        or_(
            Job.status != "completed",
            Job.id.in_(select(RosterVisit.job_id).where(RosterVisit.work_date.between(start, end))),
            Job.id.in_(select(SupervisorRosterEntry.job_id).where(SupervisorRosterEntry.work_date.between(start, end))),
            Job.id.in_(
                select(JobRosterEntry.job_id).where(
                    JobRosterEntry.work_date.between(start, end)
                )
            ),
        )
    )
    jobs = jobs_query.all()
    # Each installer carries the supervisors they are mapped to, so the screen can offer
    # every job exactly the people its supervisor may roster, even with "All supervisors".
    scope = [selected_admin_id] if selected_admin_id else [item.id for item in supervisors]
    mapped_ips: dict[int, tuple[ip, list[int]]] = {}
    for ip_user, mapped_admin in (
        db.query(ip, IPAdminAssignment.admin_id)
        .join(IPAdminAssignment)
        .filter(ip.is_id_verified.is_(True), IPAdminAssignment.admin_id.in_(scope or [-1]))
        .order_by(ip.first_name, ip.last_name, ip.id)
    ):
        mapped_ips.setdefault(ip_user.id, (ip_user, []))[1].append(mapped_admin)

    entries = (
        db.query(JobRosterEntry)
        .options(
            joinedload(JobRosterEntry.job).joinedload(Job.customer),
            joinedload(JobRosterEntry.ip_user),
        )
        .filter(
            JobRosterEntry.job_id.in_([job.id for job in jobs] or [-1]),
            JobRosterEntry.work_date.between(start, end),
        )
        .order_by(JobRosterEntry.work_date, JobRosterEntry.slot_start, JobRosterEntry.id)
        .all()
    )
    # A job already booked in this window stays on the grid even when its dates no longer
    # overlap it, otherwise the booking is invisible but still holds the IP's slot.
    visits = schedule(db, start, end, [job.id for job in jobs])
    scheduled_job_ids = {v["job_id"] for v in visits.values()}
    roster_jobs = [
        job
        for job in jobs
        if job.id in scheduled_job_ids
        or (
            # Open jobs show for everyone, IP or not; delivery dates are mostly gone,
            # so the status check is what keeps finished jobs off the grid.
            job.status in {"created", "in_progress", "paused"}
            and (job.start_date is None or job.start_date <= end)
            and (job.delivery_date is None or job.delivery_date >= start)
        )
    ]
    return {
        "date_from": start,
        "date_to": end,
        "admins": [
            {"id": item.id, "name": item.name or item.email, "email": item.email}
            for item in supervisors
        ]
        if is_manager(current_user)
        else [],
        "selected_admin_id": selected_admin_id,
        "slots": [
            _slot_payload(slot)
            for slot in db.query(RosterSlotSetting).order_by(
                RosterSlotSetting.slot_number
            )
        ],
        "jobs": [_job_payload(job) for job in roster_jobs],
        "visits": list(visits.values()),
        "supervisors": [{"id": u.id, "name": u.name or u.email, "phone_number": u.phone_number} for u in supervisors],
        "ips": [
            {**_ip_payload(ip_user), "admin_ids": sorted(set(admin_ids))}
            for ip_user, admin_ids in mapped_ips.values()
        ],
        "entries": _serialize_entries(db, entries),
    }


@admin_router.post("/visits")
def save_visits(payload: VisitChanges, preview: bool = False,
                current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        return apply_changes(db, current_user, payload, _job_query(db, current_user), now_ist().date(), preview)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A booking changed or has attendance. Refresh and try again.") from exc
    except HTTPException:
        db.rollback()
        raise


@admin_router.get("/export")
def export_admin_roster(
    admin_id: int | None = Query(default=None, gt=0),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    job_id: int | None = Query(default=None, gt=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Use the same scope, date validation and attendance state as the screen.
    data = get_admin_roster(admin_id, date_from, date_to, current_user, db)
    entries = [
        entry
        for entry in data["entries"]
        if job_id is None or entry["job_id"] == job_id
    ]
    visits = [v for v in data["visits"] if job_id is None or v["job_id"] == job_id]
    scheduled = {v["job_id"] for v in visits}
    jobs = [
        job
        for job in data["jobs"]
        if (job_id is None or job["id"] == job_id)
        and (
            job["status"] in {"created", "paused", "in_progress"}
            or job["id"] in scheduled
        )
    ]
    days = [
        data["date_from"] + timedelta(days=offset)
        for offset in range((data["date_to"] - data["date_from"]).days + 1)
    ]
    by_day = {}
    for visit in sorted(visits, key=lambda v: v["slot_start"]):
        group = by_day.setdefault((visit["job_id"], visit["work_date"]), [])
        names = [p["name"] for kind in ("installers", "supervisors", "vendors") for p in visit[kind]]
        group.append(f"{visit['slot_start']}–{visit['slot_end']} · {', '.join(names) or 'Unassigned'}")
    book = Workbook()
    sheet = book.active
    sheet.title = "Roster"
    sheet.append(
        [
            "Job ID",
            "Job",
            "Type",
            "Job status",
            "City",
            "Start date",
            "Delivery date",
            "Default partner",
        ]
        + [f"{day:%d %b %Y}" for day in days]
    )
    for job in jobs:
        row = [
            job[key]
            for key in (
                "id",
                "name",
                "type",
                "status",
                "customer_city",
                "start_date",
                "delivery_date",
                "assigned_ip_name",
            )
        ]
        for day in days:
            row.append("\n".join(by_day.get((job["id"], day), [])) or "—")
        sheet.append(row)
    details = book.create_sheet("Assignments")
    details.append(
        [
            "Entry ID",
            "Date",
            "Slot",
            "Start",
            "End",
            "Job ID",
            "Job",
            "Partner ID",
            "Partner",
            "Phone",
            "Visit status",
            "Assignment source",
        ]
    )
    for entry in entries:
        details.append(
            [
                entry["id"],
                entry["work_date"],
                entry["slot_number"],
                entry["slot_start"],
                entry["slot_end"],
                entry["job_id"],
                entry["job"]["name"],
                entry["ip_user_id"],
                entry["ip"]["name"],
                entry["ip"]["phone_number"],
                entry["status"],
                "Job default" if entry["is_job_default"] else "Dated assignment",
            ]
        )
    names = {j["id"]: j["name"] for j in jobs}
    for visit in visits:
        for kind, label in (("supervisors", "Supervisor"), ("vendors", "External vendor")):
            for person in visit[kind]:
                details.append([None, visit["work_date"], None, visit["slot_start"], visit["slot_end"],
                                visit["job_id"], names[visit["job_id"]], person.get("id"), person["name"],
                                person["phone_number"], "scheduled", label])
    partners = book.create_sheet("Partner pool")
    partners.append(["Partner ID", "Name", "Phone", "City"])
    for partner in data["ips"]:
        partners.append(
            [partner[key] for key in ("id", "name", "phone_number", "city")]
        )
    for page in book:
        page.freeze_panes = "C2" if page == sheet else "A2"
        page.auto_filter.ref = page.dimensions
        for row in page:
            for cell in row:
                # Names and phones are literal data, including values starting with '='.
                if isinstance(cell.value, str):
                    cell.data_type = "s"
                if isinstance(cell.value, date):
                    cell.number_format = "dd mmm yyyy"
                cell.alignment = Alignment(vertical="top", wrap_text=True)
        for cell in page[1]:
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="234E52")
            page.column_dimensions[cell.column_letter].width = 25
        page.row_dimensions[1].height = 36
    escape_workbook(book)
    output = BytesIO()
    book.save(output)
    return Response(
        content=output.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="roster-{data["selected_admin_id"]}-{data["date_from"]}-{data["date_to"]}.xlsx"'
        },
    )


@admin_router.post("/entries", status_code=201)
def create_roster_entry(
    payload: RosterEntryCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lock_roster(db)
    job = _job_query(db, current_user).filter(Job.id == payload.job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found in your admin scope")
    ip_user = _validated_roster_ip(db, job, payload.ip_user_id)
    if job.status not in {"created", "in_progress", "paused"}:
        raise HTTPException(
            status_code=409,
            detail="This job cannot be scheduled right now. Check its status.",
        )
    if payload.work_date < now_ist().date():
        raise HTTPException(
            status_code=409, detail="Past roster dates cannot be changed"
        )
    if job.start_date and payload.work_date < job.start_date:
        raise HTTPException(
            status_code=409, detail="Roster date is before the job start date"
        )
    if job.delivery_date and payload.work_date > job.delivery_date:
        raise HTTPException(
            status_code=409, detail="Roster date is after the job delivery date"
        )
    slot = db.get(RosterSlotSetting, payload.slot_number)
    if not slot:
        raise HTTPException(
            status_code=409, detail="Roster slot settings are incomplete"
        )

    _resolve_ip_conflict(
        db, current_user, ip_user, payload.work_date, payload.slot_number,
        exclude_entry_id=None, move=payload.move_from_conflict,
    )

    slot_start, slot_end = roster_entry_window(job, slot)
    _legacy_availability(db, payload.work_date, slot_start, slot_end, "installers", ip_user)
    entry = JobRosterEntry(
        **payload.model_dump(exclude={"move_from_conflict"}),
        slot_start=slot_start,
        slot_end=slot_end,
        created_by_admin_id=current_user.id,
    )
    # The direct job assignment is the default IP. A dated roster row may deliberately
    # override it for one visit without reassigning every other day on the job.
    assigned_default = job.assigned_ip_id is None
    if assigned_default:
        job.assigned_ip_id = ip_user.id
        if job.status == "in_progress":
            ip_user.is_assigned = True
    db.add(entry)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="That IP or job is already assigned in this day and slot.",
        ) from exc
    entry = (
        db.query(JobRosterEntry)
        .options(
            joinedload(JobRosterEntry.job).joinedload(Job.customer),
            joinedload(JobRosterEntry.ip_user),
        )
        .filter(JobRosterEntry.id == entry.id)
        .one()
    )
    return _serialize_entries(db, [entry])[0]


@admin_router.put("/entries/{entry_id}")
def replace_roster_entry_ip(
    entry_id: int,
    payload: RosterEntryUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lock_roster(db)
    """Swap one stored day/slot without changing the job's default IP."""
    entry = (
        db.query(JobRosterEntry)
        .options(
            joinedload(JobRosterEntry.job).joinedload(Job.customer),
            joinedload(JobRosterEntry.ip_user),
        )
        .filter(JobRosterEntry.id == entry_id)
        .first()
    )
    if not entry or (
        not is_global(current_user) and entry.job.admin_assigned not in supervisor_ids(db, current_user)
    ):
        raise HTTPException(
            status_code=404, detail="Roster entry not found in your admin scope"
        )
    if entry.visit_id:
        raise HTTPException(409, "Edit this custom visit in the work schedule.")
    if entry.ip_user_id == payload.ip_user_id:
        return _serialize_entries(db, [entry])[0]
    if entry.job.status not in {"created", "in_progress", "paused"}:
        raise HTTPException(
            status_code=409,
            detail="This job cannot be rescheduled right now. Check its status.",
        )
    if entry.work_date < now_ist().date():
        raise HTTPException(
            status_code=409, detail="Past roster entries cannot be changed"
        )
    if (
        db.query(DailyAttendance.id)
        .filter(DailyAttendance.roster_entry_id == entry.id)
        .first()
    ):
        raise HTTPException(
            status_code=409,
            detail="This slot cannot be swapped after attendance has been recorded",
        )

    ip_user = _validated_roster_ip(db, entry.job, payload.ip_user_id)
    _resolve_ip_conflict(
        db, current_user, ip_user, entry.work_date, entry.slot_number,
        exclude_entry_id=entry.id, move=payload.move_from_conflict,
    )

    _legacy_availability(db, entry.work_date, entry.slot_start, entry.slot_end, "installers", ip_user, entry.id)
    entry.ip_user_id = payload.ip_user_id
    entry.is_job_default = False
    entry.notified_at = None
    entry.reminder_sent_at = None
    entry.notified_status = None
    entry.reminder_status = None
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="That IP is already assigned in this day and slot.",
        ) from exc
    entry = (
        db.query(JobRosterEntry)
        .options(
            joinedload(JobRosterEntry.job).joinedload(Job.customer),
            joinedload(JobRosterEntry.ip_user),
        )
        .filter(JobRosterEntry.id == entry_id)
        .one()
    )
    return _serialize_entries(db, [entry])[0]


@admin_router.delete("/entries/{entry_id}", status_code=204)
def delete_roster_entry(
    entry_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lock_roster(db)
    entry = (
        db.query(JobRosterEntry)
        .options(joinedload(JobRosterEntry.job))
        .filter(JobRosterEntry.id == entry_id)
        .first()
    )
    if not entry or (
        not is_global(current_user) and entry.job.admin_assigned not in supervisor_ids(db, current_user)
    ):
        raise HTTPException(
            status_code=404, detail="Roster entry not found in your admin scope"
        )
    if entry.visit_id:
        raise HTTPException(409, "Remove this visit from the work schedule.")
    if entry.work_date < now_ist().date():
        raise HTTPException(
            status_code=409, detail="Past roster entries cannot be removed"
        )
    if (
        db.query(DailyAttendance.id)
        .filter(DailyAttendance.roster_entry_id == entry.id)
        .first()
    ):
        raise HTTPException(
            status_code=409, detail="Attendance already exists for this roster entry"
        )
    # The job keeps its IP: dated rows mirror the assignment, they do not own it.
    # Dropping the last day means "nothing scheduled yet", not "unassigned".
    db.delete(entry)
    db.commit()


@admin_router.post("/clear")
def clear_roster(
    payload: RosterClear,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Clear legacy slots without changing the default installer."""
    lock_roster(db)
    start, end = _date_range(payload.date_from, payload.date_to)
    start = max(start, now_ist().date())
    if end < start:
        return {"removed": 0, "kept": 0, "visits_removed": 0}
    admin_id = payload.admin_id
    if not is_manager(current_user):
        if admin_id is not None and admin_id != current_user.id:
            raise HTTPException(status_code=403, detail="Admins can only clear their own roster")
        admin_id = current_user.id
    job_ids = _job_query(db, current_user).with_entities(Job.id)
    if admin_id is not None:
        job_ids = job_ids.filter(Job.admin_assigned == admin_id)
    job_ids = [row.id for row in job_ids.all()]
    if not job_ids:
        return {"removed": 0, "kept": 0, "visits_removed": 0}

    entries = (
        db.query(JobRosterEntry)
        .filter(
            JobRosterEntry.job_id.in_(job_ids),
            JobRosterEntry.work_date.between(start, end),
        )
        .all()
    )
    if db.query(RosterVisit.id).filter(RosterVisit.job_id.in_(job_ids), RosterVisit.work_date.between(start, end)).first():
        raise HTTPException(409, "Use the work schedule to review and clear custom visits.")
    attended = {
        row.roster_entry_id
        for row in db.query(DailyAttendance.roster_entry_id)
        .filter(DailyAttendance.roster_entry_id.in_([e.id for e in entries] or [0]))
        .all()
    }
    removed = 0
    for entry in entries:
        if entry.id in attended:
            continue
        db.delete(entry)
        removed += 1
    visits_removed = (
        db.query(SupervisorRosterEntry)
        .filter(
            SupervisorRosterEntry.job_id.in_(job_ids),
            SupervisorRosterEntry.work_date.between(start, end),
        )
        .delete(synchronize_session=False)
    )
    db.commit()
    return {"removed": removed, "kept": len(attended), "visits_removed": visits_removed}


@admin_router.put("/slots/{slot_number}")
def update_roster_slot(
    slot_number: int,
    payload: RosterSlotUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lock_roster(db)
    if not current_user.is_superadmin:
        raise HTTPException(
            status_code=403, detail="Only a superadmin can change global roster hours"
        )
    if slot_number not in (1, 2):
        raise HTTPException(status_code=404, detail="Only roster slots 1 and 2 exist")
    slot = db.get(RosterSlotSetting, slot_number)
    other = db.get(RosterSlotSetting, 2 if slot_number == 1 else 1)
    if not slot or not other:
        raise HTTPException(
            status_code=409, detail="Roster slot settings are incomplete"
        )
    if (slot_number == 1 and payload.end_time > other.start_time) or (
        slot_number == 2 and payload.start_time < other.end_time
    ):
        raise HTTPException(
            status_code=409, detail="The two roster slots cannot overlap"
        )
    if db.query(SupervisorRosterEntry.id).filter(
        SupervisorRosterEntry.slot_number == slot_number,
        SupervisorRosterEntry.work_date >= now_ist().date(),
    ).first() and (slot.start_time, slot.end_time) != (payload.start_time, payload.end_time):
        raise HTTPException(409, "Move upcoming supervisor visits before changing these hours.")
    slot.start_time = payload.start_time
    slot.end_time = payload.end_time
    slot.updated_by_admin_id = current_user.id
    db.commit()
    db.refresh(slot)
    return _slot_payload(slot)


@ip_router.get("")
def get_my_roster(
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    current_user: ip = Depends(get_fully_verified_user),
    db: Session = Depends(get_db),
):
    start, end = _date_range(date_from, date_to)
    entries = (
        db.query(JobRosterEntry)
        .options(
            joinedload(JobRosterEntry.job).joinedload(Job.customer),
            joinedload(JobRosterEntry.job).joinedload(Job.user),
            joinedload(JobRosterEntry.ip_user),
        )
        .filter(
            JobRosterEntry.ip_user_id == current_user.id,
            JobRosterEntry.work_date.between(start, end),
        )
        .order_by(JobRosterEntry.work_date, JobRosterEntry.slot_start, JobRosterEntry.id)
        .all()
    )
    return {
        "date_from": start,
        "date_to": end,
        "slots": [
            _slot_payload(slot)
            for slot in db.query(RosterSlotSetting).order_by(
                RosterSlotSetting.slot_number
            )
        ],
        "entries": sorted(
            [*_serialize_entries(db, entries), *_assigned_entries(db, current_user, start, end)],
            key=lambda item: (
                item["work_date"],
                item["slot_start"] is None,
                item["slot_start"] or "",
                item["job_id"],
            ),
        ),
    }


class SupervisorVisitCreate(BaseModel):
    supervisor_id: int = Field(gt=0)
    job_id: int = Field(gt=0)
    work_date: date
    slot_number: int = Field(ge=1, le=2)


@admin_router.get("/supervisors")
def get_supervisor_roster(date_from: date | None = None, date_to: date | None = None,
                          current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    start, end = _date_range(date_from, date_to)
    ids = supervisor_ids(db, current_user)
    users = db.query(User).filter(User.is_active.is_(True), User.is_approved.is_(True),
                                 User.is_superadmin.is_(False), User.is_dev.is_(False), User.is_city_ops.is_(False))
    entries = db.query(SupervisorRosterEntry).filter(SupervisorRosterEntry.work_date.between(start, end))
    if ids is not None:
        users = users.filter(User.id.in_(ids))
        entries = entries.filter(SupervisorRosterEntry.supervisor_id.in_(ids))
    jobs = _job_query(db, current_user).filter(Job.status.in_(["created", "in_progress", "paused"])).all()
    return {
        "supervisors": [{"id": u.id, "name": u.name or u.email} for u in users],
        "jobs": [{"id": j.id, "name": j.name, "admin_assigned": j.admin_assigned} for j in jobs],
        "entries": [{"id": e.id, "supervisor_id": e.supervisor_id, "job_id": e.job_id,
                     "work_date": e.work_date, "slot_number": e.slot_number} for e in entries],
    }


@admin_router.post("/supervisors", status_code=201)
def create_supervisor_visit(payload: SupervisorVisitCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    lock_roster(db)
    require_supervisor(db, current_user, payload.supervisor_id)
    supervisor = db.get(User, payload.supervisor_id)
    if not supervisor or is_manager(supervisor) or not supervisor.is_active or not supervisor.is_approved:
        raise HTTPException(status_code=422, detail="Select an active supervisor")
    job = _job_query(db, current_user).filter(Job.id == payload.job_id).first()
    if not job or job.admin_assigned != payload.supervisor_id:
        raise HTTPException(status_code=403, detail="Select a job mapped to this supervisor")
    if job.status not in {"created", "in_progress", "paused"}:
        raise HTTPException(status_code=409, detail="This job cannot be scheduled")
    if payload.work_date < now_ist().date() or (job.start_date and payload.work_date < job.start_date) or (job.delivery_date and payload.work_date > job.delivery_date):
        raise HTTPException(status_code=422, detail="Select a future or current date within the job dates")
    if not db.get(RosterSlotSetting, payload.slot_number):
        raise HTTPException(status_code=409, detail="Roster slot settings are incomplete")
    slot = db.get(RosterSlotSetting, payload.slot_number)
    _legacy_availability(db, payload.work_date, slot.start_time, slot.end_time, "supervisors", supervisor)
    entry = SupervisorRosterEntry(**payload.model_dump(), created_by_admin_id=current_user.id)
    db.add(entry)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Supervisor already rostered in this slot") from exc
    return {"id": entry.id}


@admin_router.delete("/supervisors/{entry_id}", status_code=204)
def delete_supervisor_visit(entry_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    lock_roster(db)
    entry = db.get(SupervisorRosterEntry, entry_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Supervisor visit not found")
    require_supervisor(db, current_user, entry.supervisor_id)
    if entry.visit_id:
        raise HTTPException(409, "Edit this custom visit in the work schedule.")
    if entry.work_date < now_ist().date():
        raise HTTPException(status_code=409, detail="Past visits cannot be removed")
    db.delete(entry)
    db.commit()
