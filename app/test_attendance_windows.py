"""Check-in windows and the slot requirement, the two rules that gate a day's work."""
from datetime import datetime, time
from unittest.mock import patch
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.schemas.job import validate_job_slot
from app.utils.attendance_policy import (
    ATTENDANCE_TIMEZONE,
    check_in_window,
    ensure_attendance_window_open,
)


def at(hour, minute):
    return datetime(2026, 8, 25, hour, minute, tzinfo=ATTENDANCE_TIMEZONE)


def test_installation_checks_in_until_1030_whatever_its_slot_says():
    assert check_in_window("installation", time(9, 0)) == (time.min, time.max)
    assert check_in_window(None, None) == (time.min, time.max)


def test_slotted_job_gets_thirty_minutes_from_its_start():
    assert check_in_window("measurement", time(14, 0)) == (time.min, time.max)


@pytest.mark.parametrize(
    "job_type,slot_start,now,opens",
    [
        ("installation", time(9, 0), at(10, 29), True),
        ("installation", time(9, 0), at(10, 31), True),
        ("measurement", time(14, 0), at(14, 30), True),
        ("measurement", time(14, 0), at(14, 31), True),
        ("measurement", time(14, 0), at(13, 59), True),
    ],
)
def test_check_in_window_enforced(job_type, slot_start, now, opens):
    with patch("app.utils.attendance_policy.now_ist", return_value=now):
        if opens:
            ensure_attendance_window_open("check_in", job_type=job_type, slot_start=slot_start)
        else:
            with pytest.raises(HTTPException):
                ensure_attendance_window_open("check_in", job_type=job_type, slot_start=slot_start)


def test_check_out_is_never_gated():
    with patch("app.utils.attendance_policy.now_ist", return_value=at(0, 1)):
        ensure_attendance_window_open("check_out", job_type="measurement", slot_start=time(14, 0))


@pytest.mark.parametrize("job_type,slot_start,hour,minute,expected", [
    ("installation", time(9), 8, 0, "check_in_open"),
    ("installation", time(9), 10, 15, "check_in_open"),
    ("installation", time(9), 10, 31, "check_in_open"),
    ("measurement", time(14), 13, 59, "check_in_open"),
    ("measurement", time(14), 14, 30, "check_in_open"),
    ("measurement", time(14), 14, 31, "check_in_open"),
])
def test_roster_next_action_matches_attendance_acceptance(job_type, slot_start, hour, minute, expected):
    from app.routes.roster import _entry_status

    now = at(hour, minute)
    entry = SimpleNamespace(
        job=SimpleNamespace(type=job_type, status="in_progress", started_on=now.date()),
        work_date=now.date(), slot_start=slot_start, slot_end=time(18),
    )
    with patch("app.routes.roster.now_ist", return_value=now):
        assert _entry_status(entry, [], [entry]) == expected


def test_job_can_be_scheduled_later_but_partial_times_are_invalid():
    validate_job_slot("installation", None, None)
    validate_job_slot("GRN", None, None)
    validate_job_slot("Site Readiness", time(9, 0), time(13, 0))
    for job_type in ("measurement", "site_validation", "site_readiness"):
        validate_job_slot(job_type, None, None)
        with pytest.raises(ValueError):
            validate_job_slot(job_type, time(9), None)
    with pytest.raises(ValueError):
        validate_job_slot("installation", time(9, 0), time(13, 0))
