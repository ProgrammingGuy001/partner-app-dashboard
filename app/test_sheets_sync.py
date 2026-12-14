from datetime import time, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.database import Base
from app.model.admin_sheet import AdminSheet
from app.model.attendance import DailyAttendance
from app.model.ip import IPAdminAssignment, ip
from app.model.job import Customer, Job, JobRate
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.services.sheets.rows import JOB_EDITABLE, JOB_HEADERS, ROSTER_HEADERS, row_hash
from app.services.sheets import sync as sync_module
from app.services.sheets.sync import retire_admin_sheet, sync_admin_sheet
from app.utils.attendance_policy import now_ist


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


HEADERS = {"Jobs": JOB_HEADERS, "Roster": ROSTER_HEADERS}


class FakeClient:
    def __init__(self):
        self.tabs: dict[tuple[str, str], list[list[str]]] = {}
        self.after_first_read = {}  # tab -> callable(client), run once after that tab's first read

    def create_for(self, email, title):
        sid = f"sheet-{email}"
        for tab, headers in HEADERS.items():
            self.tabs[(sid, tab)] = [list(headers)]
        return sid

    def read(self, sid, tab):
        values = [list(r) for r in self.tabs[(sid, tab)]]
        hook = self.after_first_read.pop(tab, None)
        if hook:
            hook(self)
        return values

    def write(self, sid, tab, rows):
        self.tabs[(sid, tab)] = [list(r) for r in rows]

    def delete(self, sid):
        self.deleted = getattr(self, "deleted", []) + [sid]
        for key in [k for k in self.tabs if k[0] == sid]:
            del self.tabs[key]


def rows(client, user, tab):
    values = client.tabs[(f"sheet-{user.workspace_email or user.email}", tab)]
    return [dict(zip(HEADERS[tab], r)) for r in values[1:]]


def add_row(client, user, tab, **cells):
    cells = {k.replace("_", " "): v for k, v in cells.items()}
    client.tabs[(f"sheet-{user.workspace_email or user.email}", tab)].append(
        [cells.get(h, "") for h in HEADERS[tab]]
    )


def set_rows(client, user, tab, dict_rows):
    client.tabs[(f"sheet-{user.workspace_email or user.email}", tab)] = [list(HEADERS[tab])] + [
        [r.get(h, "") for h in HEADERS[tab]] for r in dict_rows
    ]


NEW_JOB = {"Customer": "Ravi", "Address 1": "1 MG Road", "City": "Bengaluru", "State": "KA",
           "Pincode": "560001", "Type": "installation"}


@pytest.fixture
def env():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        boss = User(email="boss@example.com", is_superadmin=True, is_active=True, is_approved=True)
        sup = User(email="sup@example.com", workspace_email="sup@work.com", is_active=True, is_approved=True)
        other = User(email="other@example.com", is_active=True, is_approved=True)
        w1 = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
        w2 = ip(phone_number="9000000002", first_name="Bina", is_id_verified=True)
        db.add_all([boss, sup, other, w1, w2,
                    RosterSlotSetting(slot_number=1, start_time=time(10), end_time=time(14)),
                    RosterSlotSetting(slot_number=2, start_time=time(15), end_time=time(18))])
        db.flush()
        db.add_all([JobRate(job_type_name=name, base_rate=100, location="") for name in ("installation", "measurement")])
        db.add_all([IPAdminAssignment(admin_id=sup.id, ip_id=w1.id),
                    IPAdminAssignment(admin_id=sup.id, ip_id=w2.id)])
        db.commit()
        yield db, FakeClient(), boss, sup, other, w1, w2


def make_job(db, admin, name="Old"):
    customer = Customer(name=name)
    db.add(customer)
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=admin.id, job_type="installation", status="created")
    db.add(job)
    db.commit()
    return job


def test_new_row_creates_job_and_writes_id(env):
    db, client, boss, sup, *_ = env
    sync_admin_sheet(db, boss, client)
    add_row(client, boss, "Jobs", **NEW_JOB, Supervisor_email="SUP@work.com")
    res = sync_admin_sheet(db, boss, client)
    [row] = rows(client, boss, "Jobs")
    job = db.get(Job, int(row["Job ID"]))
    assert res.created == 1 and res.errors == 0
    assert row["Status"] == "created" and job.admin_assigned == sup.id
    assert row["_hash"] == row_hash(row, JOB_EDITABLE) and row["Delete"] == ""


def test_supervisor_row_goes_pending_approval(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **NEW_JOB)
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert row["Status"] == "pending_approval"
    assert db.get(Job, int(row["Job ID"])).admin_assigned == sup.id


def test_bad_new_row_keeps_values_with_note(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", Customer="Ravi", Type="installation")
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert res.errors == 1 and row["Job ID"] == "" and row["Customer"] == "Ravi"
    assert "Missing customer fields" in row["Sync note"]
    assert db.get(AdminSheet, sup.id).error_rows == 1


def test_unsaved_row_with_delete_ticked_is_dropped(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **NEW_JOB, Delete="TRUE")
    sync_admin_sheet(db, sup, client)
    assert rows(client, sup, "Jobs") == [] and db.query(Job).count() == 0


def test_edited_row_updates_db(env):
    db, client, _, sup, *_ = env
    job = make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    set_rows(client, sup, "Jobs", [{**row, "Customer": "New name"}])
    res = sync_admin_sheet(db, sup, client)
    db.refresh(job)
    assert res.updated == 1 and job.customer.name == "New name"
    [row] = rows(client, sup, "Jobs")
    assert row["Sync note"] == "" and row["_hash"] == row_hash(row, JOB_EDITABLE)


def test_unedited_row_refreshes_from_db(env):
    db, client, _, sup, *_ = env
    job = make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    job.customer.name = "Changed in app"
    db.commit()
    res = sync_admin_sheet(db, sup, client)
    assert rows(client, sup, "Jobs")[0]["Customer"] == "Changed in app" and res.updated == 0


def test_delete_tick_removes_job_and_row(env):
    db, client, _, sup, *_ = env
    job_id = make_job(db, sup).id
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    set_rows(client, sup, "Jobs", [{**row, "Delete": "TRUE"}])
    res = sync_admin_sheet(db, sup, client)
    assert res.deleted == 1 and db.get(Job, job_id) is None
    assert rows(client, sup, "Jobs") == []


def test_delete_refused_keeps_row_with_note(env):
    db, client, _, sup, *_ = env
    job = make_job(db, sup)
    db.add(DailyAttendance(job_id=job.id, phone="9000000001", latitude=0, longitude=0,
                           attendance_date=now_ist().date()))
    db.commit()
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    set_rows(client, sup, "Jobs", [{**row, "Delete": "TRUE"}])
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert res.errors == 1 and "Close it instead" in row["Sync note"]
    assert row["Delete"] == ""  # unticked; "" rather than FALSE per the RAW-write ruling
    assert db.get(Job, job.id) is not None


def test_removed_row_is_restored(env):
    db, client, _, sup, *_ = env
    make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    set_rows(client, sup, "Jobs", [])
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert res.restored == 1 and row["Sync note"] == "Added from the app — tick Delete to remove"


def test_out_of_scope_id_rejected(env):
    db, client, _, sup, other, *_ = env
    theirs = make_job(db, other, name="Theirs")
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", Job_ID=str(theirs.id), Customer="Hijacked")
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    db.refresh(theirs)
    assert res.errors == 1 and row["Sync note"] == "Not in your scope"
    assert row["Customer"] == "Hijacked" and theirs.customer.name == "Theirs"


def test_sorted_rows_do_not_duplicate(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **NEW_JOB)
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Customer": "Second"})
    sync_admin_sheet(db, sup, client)
    set_rows(client, sup, "Jobs", list(reversed(rows(client, sup, "Jobs"))))
    sync_admin_sheet(db, sup, client)
    sync_admin_sheet(db, sup, client)
    assert db.query(Job).count() == 2 and len(rows(client, sup, "Jobs")) == 2


def test_roster_row_creates_entry(env):
    db, client, _, sup, _, w1, _ = env
    job = make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    day = (now_ist().date() + timedelta(days=2)).isoformat()
    add_row(client, sup, "Roster", Job_ID=str(job.id), Date=day, Slot="1", IP_phone="+91 90000 00001")
    res = sync_admin_sheet(db, sup, client)
    row = next(r for r in rows(client, sup, "Roster") if r["Date"] == day and r["Slot"] == "1")
    entry = db.get(JobRosterEntry, int(row["Entry ID"]))
    assert res.created == 1 and entry.ip_user_id == w1.id and row["Customer"] == "Old"


def test_roster_ip_change_swaps(env):
    db, client, _, sup, _, w1, w2 = env
    job = make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    day = (now_ist().date() + timedelta(days=2)).isoformat()
    add_row(client, sup, "Roster", Job_ID=str(job.id), Date=day, Slot="1", IP_phone="9000000001")
    sync_admin_sheet(db, sup, client)
    sheet = rows(client, sup, "Roster")
    target = next(r for r in sheet if r["Date"] == day and r["Slot"] == "1")
    entry_id = int(target["Entry ID"])
    edited = [{**r, "IP phone": "9000000002"} if r is target else r for r in sheet]
    set_rows(client, sup, "Roster", edited)
    res = sync_admin_sheet(db, sup, client)
    db.expire_all()
    assert res.updated == 1 and db.get(JobRosterEntry, entry_id).ip_user_id == w2.id

    sheet = rows(client, sup, "Roster")
    moved = [{**r, "Slot": "2"} if r["Entry ID"] == str(entry_id) else r for r in sheet]
    set_rows(client, sup, "Roster", moved)
    sync_admin_sheet(db, sup, client)
    row = next(r for r in rows(client, sup, "Roster") if r["Entry ID"] == str(entry_id))
    assert row["Sync note"] == "Delete this row and add a new one" and row["Slot"] == "2"


def test_concurrent_edit_kept(env):
    db, client, _, sup, *_ = env
    job = make_job(db, sup)
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    set_rows(client, sup, "Jobs", [{**row, "Customer": "First"}])

    def user_types_again(c):
        set_rows(c, sup, "Jobs", [{**row, "Customer": "Second"}])

    client.after_first_read["Jobs"] = user_types_again
    sync_admin_sheet(db, sup, client)
    [after] = rows(client, sup, "Jobs")
    assert after == {**row, "Customer": "Second"}  # newly read values, untouched (old _hash)
    sync_admin_sheet(db, sup, client)
    db.refresh(job)
    assert job.customer.name == "Second"


def test_header_change_skips_tab(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    key = ("sheet-sup@work.com", "Jobs")
    client.tabs[key] = [["Job", "Oops"], ["", "x"]]
    sync_admin_sheet(db, sup, client)
    assert client.tabs[key] == [["Job", "Oops"], ["", "x"]]
    assert "Jobs" in db.get(AdminSheet, sup.id).last_error


@pytest.mark.parametrize("slot,expected", [("10:00-14:00", "10:00-14:00"), ("2", "15:00-18:00")])
def test_slotted_job_created_with_visit_slot(env, slot, expected):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Type": "measurement"}, Visit_slot=slot)
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    job = db.get(Job, int(row["Job ID"]))
    assert res.created == 1 and row["Visit slot"] == expected
    assert f"{job.slot_start:%H:%M}-{job.slot_end:%H:%M}" == expected


def test_bad_visit_slot_noted(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Type": "measurement"}, Visit_slot="morning")
    res = sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert res.errors == 1 and "Visit slot must look like" in row["Sync note"]


def test_new_row_edited_mid_sync_is_not_created_twice(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **NEW_JOB)
    client.after_first_read["Jobs"] = lambda c: set_rows(c, sup, "Jobs", [{**NEW_JOB, "City": "Mysuru"}])
    sync_admin_sheet(db, sup, client)
    [row] = rows(client, sup, "Jobs")
    assert row["City"] == "Mysuru" and row["Job ID"] and row["_hash"] != row_hash(row, JOB_EDITABLE)
    res = sync_admin_sheet(db, sup, client)
    assert res.updated == 1 and res.created == 0 and db.query(Job).count() == 1
    assert db.get(Job, int(row["Job ID"])).customer.city == "Mysuru"


def test_row_deleted_mid_sync_does_not_misstamp(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Customer": "N1"})
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Customer": "N2"})
    # The user deletes N1 between our read and our write, so N2 moves up a position.
    client.after_first_read["Jobs"] = lambda c: set_rows(c, sup, "Jobs", [{**NEW_JOB, "Customer": "N2"}])
    sync_admin_sheet(db, sup, client)
    names = {j.id: j.customer.name for j in db.query(Job)}
    assert sorted(names.values()) == ["N1", "N2"]
    assert all(names[int(r["Job ID"])] == r["Customer"] for r in rows(client, sup, "Jobs"))
    sync_admin_sheet(db, sup, client)
    db.expire_all()
    assert {j.id: j.customer.name for j in db.query(Job)} == names
    assert sorted(r["Customer"] for r in rows(client, sup, "Jobs")) == ["N1", "N2"]


def test_failed_write_is_retried_then_recorded(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    real_write, calls = client.write, []

    def flaky(sid, tab, values, fail_times):
        calls.append(tab)
        if calls.count(tab) <= fail_times:
            raise RuntimeError("quota")
        real_write(sid, tab, values)

    add_row(client, sup, "Jobs", **NEW_JOB)
    client.write = lambda sid, tab, values: flaky(sid, tab, values, 1)
    sync_admin_sheet(db, sup, client)
    assert rows(client, sup, "Jobs")[0]["Job ID"] and db.get(AdminSheet, sup.id).last_error is None

    calls.clear()
    client.write = lambda sid, tab, values: flaky(sid, tab, values, 2)
    sync_admin_sheet(db, sup, client)
    sheet = db.get(AdminSheet, sup.id)
    assert "could not write the sheet" in sheet.last_error and sheet.last_synced_at is not None


def test_unexpected_row_error_does_not_abort(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    add_row(client, sup, "Jobs", **{**NEW_JOB, "Customer": "Boom"})
    add_row(client, sup, "Jobs", **NEW_JOB)
    real = sync_module.create_job

    def create(db_, payload, **kw):
        if payload.customer_name == "Boom":
            raise RuntimeError("bug")
        return real(db_, payload, **kw)

    with patch.object(sync_module, "create_job", create):
        res = sync_admin_sheet(db, sup, client)
    boom, ok = rows(client, sup, "Jobs")
    assert res.errors == 1 and res.created == 1
    assert boom["Sync note"] == "Unexpected error — see server logs" and ok["Job ID"]


def test_read_failure_is_recorded_and_other_tab_still_syncs(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    real_read = client.read

    def read(sid, tab):
        if tab == "Roster":
            raise RuntimeError("secret detail")
        return real_read(sid, tab)

    add_row(client, sup, "Jobs", **NEW_JOB)
    client.read = read
    res = sync_admin_sheet(db, sup, client)
    sheet = db.get(AdminSheet, sup.id)
    assert res.created == 1 and rows(client, sup, "Jobs")[0]["Job ID"]
    assert sheet.last_error == "Roster tab: couldn't read the sheet (RuntimeError)"
    assert sheet.last_synced_at is not None


def test_missing_sheet_row_is_dropped_then_recreated(env):
    from gspread.exceptions import SpreadsheetNotFound
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)

    def gone(sid, tab):
        raise SpreadsheetNotFound(None)

    client.read = gone
    sync_admin_sheet(db, sup, client)
    assert db.get(AdminSheet, sup.id) is None
    del client.read  # back to the class method
    sync_admin_sheet(db, sup, client)
    assert db.get(AdminSheet, sup.id) is not None


def test_retire_admin_sheet_deletes_sheet_and_row(env):
    db, client, _, sup, *_ = env
    sync_admin_sheet(db, sup, client)
    sid = db.get(AdminSheet, sup.id).spreadsheet_id
    retire_admin_sheet(db, sup.id, client)
    assert client.deleted == [sid] and db.get(AdminSheet, sup.id) is None
    retire_admin_sheet(db, sup.id, client)  # no row: no-op
    assert client.deleted == [sid]


def test_failed_sheet_row_commit_deletes_new_sheet(env):
    db, client, _, sup, *_ = env
    with patch.object(db, "commit", side_effect=RuntimeError("db down")):
        with pytest.raises(RuntimeError):
            sync_admin_sheet(db, sup, client)
    assert client.deleted == ["sheet-sup@work.com"]
