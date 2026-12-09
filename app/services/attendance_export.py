"""Attendance workbook: one file, one sheet per subject (IPs, supervisors).

Carries the geofence columns the check-in paths record, which is the whole point of
the export — the app never blocks an out-of-fence check-in, so this is where an
out-of-fence day actually gets seen.
"""

import io
from datetime import date, datetime, time as dtime, timedelta, timezone

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.model.admin_attendance import AdminAttendance
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.job import Customer, Job
from app.model.roster import JobRosterEntry, SupervisorRosterEntry
from app.model.user import User
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE, filter_attendance_time, to_ist_date

IP_HEADERS = [
    "Date",
    "Type",
    "Name",
    "Phone",
    "Job",
    "Manual location",
    "Latitude",
    "Longitude",
    "Distance from site (m)",
    "Inside geofence",
    "Report status",
    "Recorded at (IST)",
    "Photo URL",
    "Report URL",
]

SUPERVISOR_HEADERS = [
    "Date",
    "Supervisor",
    "Manual location",
    "Latitude",
    "Longitude",
    "Nearest site",
    "Distance from site (m)",
    "Inside geofence",
    "Notes",
    "Marked at (IST)",
    "Photo URL",
]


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


def _ist_text(value: datetime | None) -> str:
    return _ist(value).isoformat(timespec="seconds") if value else ""


def _hhmm(value: datetime | None) -> str:
    return _ist(value).strftime("%H:%M") if value else ""


def _fence_label(within: bool | None) -> str:
    """Blank-ish middle state matters: the site may simply have no pin to measure against."""
    if within is None:
        return "No geofence set"
    return "Inside" if within else "Outside"


def _end_of_day(value: date) -> datetime:
    return datetime.combine(value, dtime(23, 59, 59))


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


def _ip_records(
    db: Session,
    *,
    visible_phones: list[str] | None,
    job_id: int | None,
    phone: str | None,
    date_from: date | None,
    date_to: date | None,
    time_from: dtime | None = None,
    time_to: dtime | None = None,
) -> list[DailyAttendance]:
    query = db.query(DailyAttendance)
    # visible_phones is None for a superadmin (no scoping); an empty list means the
    # caller supervises nobody, which must export nothing rather than everything.
    if visible_phones is not None:
        if not visible_phones:
            return []
        query = query.filter(DailyAttendance.phone.in_(visible_phones))
    if job_id is not None:
        query = query.filter(DailyAttendance.job_id == job_id)
    if phone:
        query = query.filter(DailyAttendance.phone.ilike(f"%{phone.strip()}%"))
    # attendance_date is the IST business day the row belongs to, so the range never
    # depends on the database session's timezone.
    if date_from:
        query = query.filter(DailyAttendance.attendance_date >= date_from)
    if date_to:
        query = query.filter(DailyAttendance.attendance_date <= date_to)

    query = filter_attendance_time(query, DailyAttendance.recorded_at, time_from, time_to)
    return query.order_by(DailyAttendance.recorded_at.desc()).all()


def _ip_rows(records: list[DailyAttendance], db: Session, *, phone_to_name: dict, report_status) -> list[list]:
    job_ids = {r.job_id for r in records if r.job_id}
    job_names = {job_id: site[0] for job_id, site in _site_names(db, job_ids).items()}

    rows = []
    for r in records:
        rows.append([
            r.attendance_date.isoformat() if r.attendance_date else "",
            "Check out" if r.attendance_type == "check_out" else "Check in",
            phone_to_name.get(r.phone, ""),
            r.phone,
            job_names.get(r.job_id) or (f"Job #{r.job_id}" if r.job_id else "Independent"),
            r.manual_location or "",
            r.latitude,
            r.longitude,
            r.distance_meters,
            _fence_label(r.within_geofence),
            report_status(r) or "",
            _ist_text(r.recorded_at),
            r.photo_url or "",
            r.report_document_url or "",
        ])
    return rows


SUMMARY_HEADERS = [
    "Installer",
    "Phone",
    "Days present",
    "Days with check-out",
    "Missing reports",
    "Check-ins outside site area",
    "Sunday days",
]


def _summary_rows(records: list[DailyAttendance], phone_to_name: dict) -> list[list]:
    """One row per installer over the whole range. A day counts once however many jobs
    the installer checked in at; a check-in is outside the site area only when a
    geofence was measured and failed."""
    people: dict[str, dict] = {}
    for r in records:
        p = people.setdefault(
            r.phone, {"in": set(), "out": set(), "missing": 0, "outside": 0, "sunday": set()}
        )
        if r.attendance_type == "check_in":
            p["in"].add(r.attendance_date)
            p["outside"] += r.within_geofence is False
            if r.attendance_date and r.attendance_date.weekday() == 6:
                p["sunday"].add(r.attendance_date)
        elif r.attendance_type == "check_out":
            p["out"].add(r.attendance_date)
            p["missing"] += not r.report_document_url
    return [
        [phone_to_name.get(phone, ""), phone, len(p["in"]), len(p["out"]), p["missing"], p["outside"], len(p["sunday"])]
        for phone, p in sorted(people.items(), key=lambda kv: (phone_to_name.get(kv[0], "") or kv[0]).lower())
    ]


def _supervisor_rows(
    db: Session,
    *,
    admin_id: int | None,
    date_from: date | None,
    date_to: date | None,
    supervisor_scope: list[int] | None = None,
    time_from: dtime | None = None,
    time_to: dtime | None = None,
) -> list[list]:
    query = db.query(AdminAttendance)
    if supervisor_scope is not None:
        query = query.filter(AdminAttendance.admin_id.in_(supervisor_scope))
    if admin_id is not None:
        query = query.filter(AdminAttendance.admin_id == admin_id)
    # Pad by a day, then keep exact IST days in Python: the DB session timezone is not ours.
    if date_from:
        query = query.filter(AdminAttendance.marked_at >= datetime.combine(date_from - timedelta(days=1), dtime.min))
    if date_to:
        query = query.filter(AdminAttendance.marked_at <= _end_of_day(date_to + timedelta(days=1)))

    query = filter_attendance_time(query, AdminAttendance.marked_at, time_from, time_to)
    records = [
        r
        for r in query.order_by(AdminAttendance.marked_at.desc()).all()
        if (date_from is None or to_ist_date(r.marked_at) >= date_from)
        and (date_to is None or to_ist_date(r.marked_at) <= date_to)
    ]
    admin_ids = {r.admin_id for r in records}
    admins = {
        row.id: (row.name or row.email)
        for row in db.query(User.id, User.name, User.email).filter(User.id.in_(admin_ids)).all()
    } if admin_ids else {}
    job_ids = {r.matched_job_id for r in records if r.matched_job_id}
    job_names = {job_id: site[0] for job_id, site in _site_names(db, job_ids).items()}

    rows = []
    for r in records:
        nearest = job_names.get(r.matched_job_id) or (
            f"Job #{r.matched_job_id}" if r.matched_job_id else ""
        )
        rows.append([
            to_ist_date(r.marked_at).isoformat() if r.marked_at else "",
            admins.get(r.admin_id, f"admin#{r.admin_id}"),
            r.manual_location or "",
            r.latitude,
            r.longitude,
            nearest,
            r.distance_meters,
            _fence_label(r.within_geofence),
            r.notes or "",
            _ist_text(r.marked_at),
            r.photo_url or "",
        ])
    return rows


def build_attendance_workbook(
    db: Session,
    *,
    visible_phones: list[str] | None,
    phone_to_name: dict,
    include_supervisors: bool,
    report_status,
    job_id: int | None = None,
    phone: str | None = None,
    admin_id: int | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    supervisor_scope: list[int] | None = None,
    time_from: dtime | None = None,
    time_to: dtime | None = None,
    deployment: list[list] | None = None,
) -> bytes:
    """Summary, Deployment, Installer attendance and (managers with data only) Supervisor
    Attendance. All times are IST."""
    workbook = Workbook()
    first = workbook.active
    first.title = "Summary"
    records = _ip_records(
        db,
        visible_phones=visible_phones,
        job_id=job_id,
        phone=phone,
        date_from=date_from,
        date_to=date_to,
        time_from=time_from,
        time_to=time_to,
    )
    _write_sheet(first, SUMMARY_HEADERS, _summary_rows(records, phone_to_name))
    if deployment is not None:
        # Who went where is what a supervisor opens the file for.
        _write_sheet(workbook.create_sheet("Deployment"), DEPLOYMENT_HEADERS, deployment)
    _write_sheet(
        workbook.create_sheet("Installer attendance"),
        IP_HEADERS,
        _ip_rows(records, db, phone_to_name=phone_to_name, report_status=report_status),
    )

    supervisor_rows = (
        _supervisor_rows(db, admin_id=admin_id, date_from=date_from, date_to=date_to, time_from=time_from, time_to=time_to, supervisor_scope=supervisor_scope)
        if include_supervisors
        else []
    )
    if supervisor_rows:  # no empty header-only sheet for people with no supervisor data
        _write_sheet(workbook.create_sheet("Supervisor Attendance"), SUPERVISOR_HEADERS, supervisor_rows)

    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _status(planned: bool, checked_in: bool, elsewhere: bool, day: date, today: date) -> str:
    if planned and checked_in:
        return "Present"
    if not planned:
        return "Checked in without roster"
    if elsewhere:
        return "At another site"
    if day > today:
        return "Scheduled"
    return "Not checked in yet" if day == today else "Absent"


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
        # Pad by a day, then keep exact IST days: the DB session timezone is not ours.
        marks = db.query(AdminAttendance).filter(
            AdminAttendance.marked_at >= datetime.combine(date_from - timedelta(days=1), dtime.min),
            AdminAttendance.marked_at <= _end_of_day(date_to + timedelta(days=1)),
        )
        admins = db.query(User)
        if supervisor_scope is not None:
            visits = visits.filter(SupervisorRosterEntry.supervisor_id.in_(supervisor_scope))
            marks = marks.filter(AdminAttendance.admin_id.in_(supervisor_scope))
            admins = admins.filter(User.id.in_(supervisor_scope))
        for visit in visits.order_by(SupervisorRosterEntry.slot_number).all():
            plan.setdefault(("supervisor", visit.supervisor_id, visit.work_date, visit.job_id), []).append(
                f"Slot {visit.slot_number}"
            )
        for mark in marks.order_by(AdminAttendance.marked_at).all():
            day = to_ist_date(mark.marked_at)
            if date_from <= day <= date_to:
                # A supervisor's mark is matched to the nearest open site, not chosen.
                actual.setdefault(("supervisor", mark.admin_id, day, mark.matched_job_id), {}).setdefault("in", mark)
        for u in admins.all():
            people[("supervisor", u.id)] = (u.name or u.email, u.phone_number or "")

    sites = _site_names(db, {key[3] for key in [*plan, *actual] if key[3]})

    def site_of(role: str, job_id: int | None) -> tuple[str, str]:
        return sites.get(job_id, ("No site nearby" if role == "supervisor" else "No job", ""))

    checked_in_at: dict[tuple, list[str]] = {}
    for (role, person, day, seen_job_id), seen in actual.items():
        if "in" in seen:
            checked_in_at.setdefault((role, person, day), []).append(site_of(role, seen_job_id)[0])

    rows = []
    for key in {*plan, *actual}:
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
            checked_out = "Auto at midnight" if check_out.checkout_source == "auto" else _hhmm(check_out.recorded_at)
        rows.append([
            day.isoformat(),
            "Installer" if role == "ip" else "Supervisor",
            people[(role, person)][0],
            people[(role, person)][1],
            site,
            city,
            ", ".join(plan.get(key, [])) or "Not rostered",
            _status(key in plan, check_in is not None, bool(elsewhere), day, today),
            _hhmm(when),
            check_in.distance_meters if check_in else None,
            _fence_label(check_in.within_geofence) if check_in else "",
            checked_out,
            report,
            ", ".join(elsewhere),
        ])
    rows.sort(key=lambda row: (row[0], row[1] != "Installer", row[4], row[2]))
    return rows
