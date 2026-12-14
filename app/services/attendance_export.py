"""Attendance export: one Deployment sheet, rostered sites only.

Carries the geofence columns the check-in paths record — the app never blocks an
out-of-fence check-in, so this is where an out-of-fence day actually gets seen.
"""

import io
from datetime import date, datetime, timedelta, timezone

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.model.admin_attendance import AdminAttendance
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job_active_day import JobActiveDay
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, SupervisorRosterEntry
from app.model.sunday_work_request import SundayWorkRequest
from app.model.user import User
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE, ist_midnight, to_ist_date
from app.utils.spreadsheet import escape_workbook

DEPLOYMENT_HEADERS = [
    "Date",
    "Role",
    "Name",
    "Phone",
    "Site",
    "City",
    "Rostered",
    "Status",
    "Checked in (IST)",
    "Distance from site (m)",
    "Location check",
    "Checked out (IST)",
    "Report",
    "Also checked in at",
]


def _ist(value: datetime | None) -> datetime | None:
    """Stored times are timezone-aware; show them in IST whatever the DB session uses.
    A naive value (SQLite) is UTC, as func.now() writes it."""
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(ATTENDANCE_TIMEZONE)


def _hhmm(value: datetime | None) -> str:
    return _ist(value).strftime("%H:%M") if value else ""


def _fence_label(within: bool | None) -> str:
    """Blank-ish middle state matters: the site may simply have no pin to measure against."""
    if within is None:
        return "No geofence set"
    return "Inside" if within else "Outside"


def _write_sheet(sheet, headers: list[str], rows: list[list]) -> None:
    sheet.append(headers)
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    for row in rows:
        sheet.append(row)
    for index, header in enumerate(headers, start=1):
        sheet.column_dimensions[sheet.cell(row=1, column=index).column_letter].width = min(
            max(len(header) + 4, 12), 40
        )
    sheet.freeze_panes = "A2"


def build_deployment_workbook(rows: list[list]) -> bytes:
    """One sheet: each rostered person, day and site, and whether they turned up. IST."""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Deployment"
    _write_sheet(sheet, DEPLOYMENT_HEADERS, rows)
    escape_workbook(workbook)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _status(planned: bool, checked_in: bool, elsewhere: bool, day: date, today: date, started: bool = True) -> str:
    """started: a supervisor started the job that day (always true for a day with no job)."""
    suffix = "" if started else " (job not started that day)"
    if checked_in:
        return ("Present" if planned else "Checked in without schedule") + suffix
    if elsewhere:
        return "At another site"
    if day > today:
        return "Scheduled"
    if not started:
        return "Job not started"
    return "Not checked in yet" if day == today else "Absent"


SUNDAY_LABELS = {"rejected": "Sunday: not approved", "pending": "Sunday: pending"}


def sunday_labels(db: Session, date_from: date, date_to: date) -> dict[tuple, str]:
    """(role, person id, day) -> label for Sundays whose request is rejected or pending.
    Approved Sundays (and days without a request) get no label. Attendance itself stays."""
    labels = {}
    for req in db.query(SundayWorkRequest).filter(
        SundayWorkRequest.request_date.between(date_from, date_to),
        SundayWorkRequest.status.in_(tuple(SUNDAY_LABELS)),
    ):
        key = ("ip", req.ip_user_id, req.request_date) if req.ip_user_id else ("supervisor", req.admin_id, req.request_date)
        labels[key] = SUNDAY_LABELS[req.status]
    return labels


def _site_names(db: Session, job_ids: set) -> dict:
    if not job_ids:
        return {}
    # Job.name is a Python property (the customer's name), so the query reads Customer.
    return {
        row.id: (row.name or f"Job #{row.id}", getattr(row, "city", None) or "")
        for row in db.query(Job.id, Customer.name.label("name"), Customer.city.label("city"))
        .outerjoin(Customer, Job.customer_id == Customer.id)
        .filter(Job.id.in_(job_ids))
        .all()
    }


def deployment_rows(
    db: Session,
    *,
    date_from: date,
    date_to: date,
    ip_ids: list[int] | None,
    include_supervisors: bool,
    supervisor_scope: list[int] | None,
    today: date,
    job_id: int | None = None,
) -> list[list]:
    """One row per person, day and site: where they were rostered next to where they
    actually checked in. ip_ids / supervisor_scope of None mean everyone; [] means nobody."""
    plan: dict[tuple, list[str]] = {}
    actual: dict[tuple, dict] = {}
    people: dict[tuple, tuple[str, str]] = {}

    if ip_ids is None or ip_ids:
        roster = db.query(JobRosterEntry).filter(JobRosterEntry.work_date.between(date_from, date_to))
        ip_query = db.query(ip)
        if ip_ids is not None:
            roster = roster.filter(JobRosterEntry.ip_user_id.in_(ip_ids))
            ip_query = ip_query.filter(ip.id.in_(ip_ids))
        installers = {u.id: u for u in ip_query.all()}
        id_by_phone = {u.phone_number: u.id for u in installers.values() if u.phone_number}
        for entry in roster.order_by(JobRosterEntry.slot_start).all():
            plan.setdefault(("ip", entry.ip_user_id, entry.work_date, entry.job_id), []).append(
                f"{entry.slot_start.strftime('%H:%M')}–{entry.slot_end.strftime('%H:%M')}"
            )
        attendance = db.query(DailyAttendance).filter(
            DailyAttendance.attendance_date.between(date_from, date_to),
            DailyAttendance.attendance_type.in_(("check_in", "check_out")),
        )
        if ip_ids is not None:
            attendance = attendance.filter(
                or_(DailyAttendance.ip_user_id.in_(ip_ids), DailyAttendance.phone.in_(list(id_by_phone)))
            )
        for r in attendance.order_by(DailyAttendance.recorded_at).all():
            person = r.ip_user_id or id_by_phone.get(r.phone)
            if person is None:
                continue
            seen = actual.setdefault(("ip", person, r.attendance_date, r.job_id), {})
            if r.attendance_type == "check_in":
                seen.setdefault("in", r)  # earliest check-in of the day
            else:
                seen["out"] = r  # latest check-out of the day
        for person, u in installers.items():
            name = " ".join(part for part in (u.first_name, u.last_name) if part) or u.phone_number
            people[("ip", person)] = (name, u.phone_number or "")

    if include_supervisors and (supervisor_scope is None or supervisor_scope):
        visits = db.query(SupervisorRosterEntry).filter(
            SupervisorRosterEntry.work_date.between(date_from, date_to)
        )
        # Exact IST days as UTC instants: the DB session timezone is not ours.
        marks = db.query(AdminAttendance).filter(
            AdminAttendance.marked_at >= ist_midnight(date_from),
            AdminAttendance.marked_at < ist_midnight(date_to + timedelta(days=1)),
        )
        admins = db.query(User)
        if supervisor_scope is not None:
            visits = visits.filter(SupervisorRosterEntry.supervisor_id.in_(supervisor_scope))
            marks = marks.filter(AdminAttendance.admin_id.in_(supervisor_scope))
            admins = admins.filter(User.id.in_(supervisor_scope))
        for visit in visits.order_by(SupervisorRosterEntry.slot_number).all():
            plan.setdefault(("supervisor", visit.supervisor_id, visit.work_date, visit.job_id), []).append(
                f"{visit.visit.slot_start:%H:%M}–{visit.visit.slot_end:%H:%M}" if visit.visit else f"Slot {visit.slot_number}"
            )
        for mark in marks.order_by(AdminAttendance.marked_at).all():
            day = to_ist_date(mark.marked_at)
            if date_from <= day <= date_to:
                # A supervisor's mark is matched to the nearest open site, not chosen.
                actual.setdefault(("supervisor", mark.admin_id, day, mark.matched_job_id), {}).setdefault("in", mark)
        for u in admins.all():
            people[("supervisor", u.id)] = (u.name or u.email, u.phone_number or "")

    sunday = sunday_labels(db, date_from, date_to)
    sites = _site_names(db, {key[3] for key in [*plan, *actual] if key[3]})

    def site_of(role: str, job_id: int | None) -> tuple[str, str]:
        return sites.get(job_id, ("No site nearby" if role == "supervisor" else "No job", ""))

    checked_in_at: dict[tuple, list[str]] = {}
    for (role, person, day, seen_job_id), seen in actual.items():
        if "in" in seen:
            checked_in_at.setdefault((role, person, day), []).append(site_of(role, seen_job_id)[0])

    started_days = set()
    job_ids_in_play = {key[3] for key in [*plan, *actual] if key[3]}
    if job_ids_in_play:
        started_days = {
            (row.job_id, row.work_date)
            for row in db.query(JobActiveDay.job_id, JobActiveDay.work_date).filter(
                JobActiveDay.job_id.in_(job_ids_in_play),
                JobActiveDay.work_date.between(date_from, date_to),
            )
        }

    rows = []
    # Every planned day, then every check-in nobody planned (direct assignment, marked-for).
    unplanned = [key for key, seen in actual.items() if key not in plan and "in" in seen]
    for key in [*plan, *unplanned]:
        role, person, day, site_job_id = key
        if (role, person) not in people or (job_id is not None and site_job_id != job_id):
            continue
        seen = actual.get(key, {})
        check_in, check_out = seen.get("in"), seen.get("out")
        site, city = site_of(role, site_job_id)
        elsewhere = [] if check_in else checked_in_at.get((role, person, day), [])
        report = ""
        if check_out is not None:
            if check_out.report_document_url:
                report = "Filed"
            else:
                report = "Not filed (auto checked out)" if check_out.checkout_source == "auto" else "Not filed"
        when = None
        if check_in is not None:
            when = check_in.recorded_at if role == "ip" else check_in.marked_at
        checked_out = ""
        if check_out is not None:
            checked_out = "Did not check out" if check_out.checkout_source == "auto" else _hhmm(check_out.recorded_at)
        status = _status(
            key in plan,
            check_in is not None,
            bool(elsewhere),
            day,
            today,
            started=role != "ip" or not site_job_id or (site_job_id, day) in started_days,
        )
        if (role, person, day) in sunday:
            status = f"{status} ({sunday[(role, person, day)]})"
        rows.append([
            day.isoformat(),
            "Installer" if role == "ip" else "Supervisor",
            people[(role, person)][0],
            people[(role, person)][1],
            site,
            city,
            ", ".join(plan.get(key, [])) or "Not rostered",
            status,
            _hhmm(when),
            check_in.distance_meters if check_in else None,
            _fence_label(check_in.within_geofence) if check_in else "",
            checked_out,
            report,
            ", ".join(elsewhere),
        ])
    rows.sort(key=lambda row: (row[0], row[1] != "Installer", row[4], row[2]))
    return rows
