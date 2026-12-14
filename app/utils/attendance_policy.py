from datetime import datetime, time, timezone
from zoneinfo import ZoneInfo


ATTENDANCE_TIMEZONE = ZoneInfo("Asia/Kolkata")
CHECK_OUT_CUTOFF = time(19, 0)


def now_ist() -> datetime:
    return datetime.now(ATTENDANCE_TIMEZONE)


def ist_midnight(day, *, naive_utc: bool = False) -> datetime:
    """The instant an IST day starts, as UTC. A day's end is the next day's midnight
    (use `<`). naive_utc=True for columns written with datetime.utcnow()."""
    moment = datetime.combine(day, time.min, ATTENDANCE_TIMEZONE).astimezone(timezone.utc)
    return moment.replace(tzinfo=None) if naive_utc else moment


def attendance_business_date():
    return now_ist().date()


def check_in_block_reason(job, business_date) -> str | None:
    """Why an installer cannot check in to this job today, or None when they can.

    One rule for every status: the supervisor must have started the job today.
    "closed" is any status that is not live (waiting for approval, rejected, done).
    """
    if job.status not in {"created", "in_progress", "paused"}:
        return "closed"
    if job.status == "paused":
        return "paused"
    if getattr(job, "paused_on", None) == business_date:
        return "paused_today"
    if getattr(job, "started_on", None) != business_date:
        return "not_started_today"
    return None


CHECK_IN_BLOCK_MESSAGES = {
    "paused": "This job is paused. Ask your supervisor to resume it before you check in.",
    "paused_today": "Your supervisor paused this job for today. You can check in tomorrow.",
    "not_started_today": "Your supervisor has not started this job today. Call them. You can check in after they start it.",
}


def job_paused_for_check_in(job, business_date) -> bool:
    """True when a live job is blocked today (paused, paused today or not started today)."""
    return check_in_block_reason(job, business_date) in CHECK_IN_BLOCK_MESSAGES


def is_sunday(business_date) -> bool:
    return business_date.weekday() == 6


def check_in_window(job_type: str | None, slot_start: time | None) -> tuple[time, time]:
    """Attendance is available throughout the scheduled business day."""
    return time.min, time.max


def ensure_attendance_window_open(
    attendance_type: str = "check_in",
    job_type: str | None = None,
    slot_start: time | None = None,
) -> None:
    """No time-of-day restriction; callers still enforce assignment and date rules."""
    return None


def filter_attendance_time(query, column, time_from: time | None, time_to: time | None):
    """Filter recorded time in IST, including ranges crossing midnight."""
    from sqlalchemy import Time, cast, func, or_

    if time_from is None and time_to is None:
        return query
    if query.session.get_bind().dialect.name == "sqlite":
        local_time = func.strftime("%H:%M:%S", column, "+5 hours", "+30 minutes")
        start = time_from.isoformat(timespec="seconds") if time_from else None
        end = time_to.isoformat(timespec="seconds") if time_to else None
    else:
        local_time = cast(func.timezone("Asia/Kolkata", column), Time)
        start, end = time_from, time_to
    if start is not None and end is not None and start > end:
        return query.filter(or_(local_time >= start, local_time <= end))
    if start is not None:
        query = query.filter(local_time >= start)
    if end is not None:
        query = query.filter(local_time <= end)
    return query


def to_ist_date(value: datetime):
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(ATTENDANCE_TIMEZONE).date()


def build_attendance_completion(
    registered_at: datetime | None, attendance_times: list[datetime]
) -> dict:
    start = registered_at or now_ist()
    if attendance_times:
        earliest_attendance = min(attendance_times)
        if to_ist_date(earliest_attendance) < to_ist_date(start):
            start = earliest_attendance

    start_date = to_ist_date(start)
    today = now_ist().date()
    if start_date > today:
        start_date = today

    total_days = (today - start_date).days + 1
    completed_dates = {
        to_ist_date(marked_at)
        for marked_at in attendance_times
        if start_date <= to_ist_date(marked_at) <= today
    }
    completed_days = len(completed_dates)
    missing_days = max(total_days - completed_days, 0)
    percentage = round((completed_days / total_days) * 100, 2) if total_days else 0.0

    return {
        "registered_at": start.isoformat(),
        "total_days": total_days,
        "completed_days": completed_days,
        "missing_days": missing_days,
        "completion_percentage": percentage,
    }
