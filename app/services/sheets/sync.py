"""Two-way sync of an admin's Jobs and Roster tabs through the existing crud/roster rules."""
import logging
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

from fastapi import HTTPException
from gspread.exceptions import APIError, SpreadsheetNotFound
from pydantic import ValidationError
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.crud.job import create_job, delete_job, update_job
from app.model.admin_sheet import AdminSheet
from app.model.ip import ip
from app.model.job import Job, JobRate
from app.model.roster import JobRosterEntry, RosterSlotSetting
from app.model.user import User
from app.routes.roster import (
    RosterEntryCreate, RosterEntryUpdate, _job_query, create_roster_entry,
    delete_roster_entry, replace_roster_entry_ip,
)
from app.schemas.job import JobCreate, JobUpdate
from app.services.sheets.client import SheetClient
from app.services.sheets.rows import (
    _TRUTHY, JOB_EDITABLE, JOB_HEADERS, ROSTER_EDITABLE, ROSTER_HEADERS, classify,
    find_duplicates, normalise_phone, parse_date, parse_rows, row_hash,
)
from app.utils.admin_scope import is_manager, require_supervisor
from app.utils.attendance_policy import now_ist

logger = logging.getLogger(__name__)

ADDED = "Added from the app — tick Delete to remove"
ROSTER_DAYS = 14  # today .. today + 13
JOB_CAP = 500


@dataclass
class SyncResult:
    created: int = 0
    updated: int = 0
    deleted: int = 0
    restored: int = 0
    errors: int = 0


def _canonical(values: dict, editable: list[str]) -> dict[str, str]:
    row = {k: "" if v is None else v.isoformat() if isinstance(v, date) else str(v) for k, v in values.items()}
    row.update({"Delete": "", "Sync note": ""})
    row["_hash"] = row_hash(row, editable)
    return row


def _job_row(job: Job) -> dict[str, str]:
    sup = job.user
    return _canonical({
        "Job ID": job.id, "Status": job.status, "Customer": job.customer_name, "Phone": job.customer_phone,
        "Address 1": job.address_line_1, "Address 2": job.address_line_2, "City": job.city,
        "State": job.state, "Pincode": job.pincode, "Type": job.type, "Area": job.size,
        "Start date": job.start_date, "Delivery date": job.delivery_date,
        "Visit slot": f"{job.slot_start:%H:%M}-{job.slot_end:%H:%M}" if job.slot_start and job.slot_end else None,
        "Supervisor email": sup and (sup.email or sup.workspace_email),
        "IP phone": job.assigned_ip and job.assigned_ip.phone_number,
    }, JOB_EDITABLE)


def _roster_row(entry: JobRosterEntry) -> dict[str, str]:
    return _canonical({
        "Entry ID": entry.id, "Job ID": entry.job_id, "Customer": entry.job.customer_name,
        "Date": entry.work_date, "Slot": entry.slot_number, "IP phone": entry.ip_user.phone_number,
    }, ROSTER_EDITABLE)


def _text(row: dict, header: str) -> str | None:
    return row.get(header, "").strip() or None


def _int(row: dict, header: str) -> int | None:
    value = _text(row, header)
    if value is None:
        return None
    try:
        return int(value)
    except ValueError:
        raise ValueError(f"{header} must be a number") from None


def _admin_id(db: Session, email: str | None) -> int | None:
    if not email:
        return None
    e = email.lower()
    admin = db.query(User).filter(or_(func.lower(User.email) == e, func.lower(User.workspace_email) == e)).first()
    if not admin:
        raise ValueError(f"No admin with email {email}")
    return admin.id


def _ip_id(db: Session, phone: str | None, required: bool = False) -> int | None:
    if not phone:
        if required:
            raise ValueError("IP phone is required")
        return None
    digits = normalise_phone(phone)
    match = digits and next(
        (w for w in db.query(ip).filter(ip.phone_number.like(f"%{digits}")) if normalise_phone(w.phone_number) == digits),
        None,
    )
    if not match:
        raise ValueError(f"No IP with phone {phone}")
    return match.id


def _slot(db: Session, value: str | None) -> tuple[time | None, time | None]:
    """"10:00-14:00", or "1"/"2" for that roster slot's times; blank means no slot."""
    if not value:
        return None, None
    if value in ("1", "2"):
        slot = db.get(RosterSlotSetting, int(value))
        if not slot:
            raise ValueError(f"Roster slot {value} is not set up")
        return slot.start_time, slot.end_time
    m = re.fullmatch(r"(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})", value)
    try:
        if not m:
            raise ValueError
        return time(int(m[1]), int(m[2])), time(int(m[3]), int(m[4]))
    except ValueError:
        raise ValueError(f"Visit slot must look like 10:00-14:00, or 1 / 2 (got {value})") from None


def _job_fields(db: Session, row: dict) -> dict:
    slot_start, slot_end = _slot(db, _text(row, "Visit slot"))
    return {
        "slot_start": slot_start, "slot_end": slot_end,
        "customer_name": _text(row, "Customer"), "customer_phone": _text(row, "Phone"),
        "address_line_1": _text(row, "Address 1"), "address_line_2": _text(row, "Address 2"),
        "city": _text(row, "City"), "state": _text(row, "State"), "pincode": _int(row, "Pincode"),
        "type": _text(row, "Type"), "size": _int(row, "Area"),
        "start_date": parse_date(row.get("Start date", "")), "delivery_date": parse_date(row.get("Delivery date", "")),
        "admin_assigned": _admin_id(db, _text(row, "Supervisor email")),
        "assigned_ip_id": _ip_id(db, _text(row, "IP phone")),
    }


def _message(exc: Exception) -> str:
    if isinstance(exc, HTTPException):
        return str(exc.detail)
    if isinstance(exc, ValidationError):
        err = exc.errors()[0]
        msg = err["msg"].removeprefix("Value error, ")
        loc = ".".join(str(p) for p in err["loc"])
        return f"{loc}: {msg}" if loc else msg
    return str(exc)


def _rate_card_for(db: Session, job_type: str | None, city: str | None):
    """The rate card for this type: the one for the job's city, or the only one there is."""
    if not job_type:
        return None
    cards = db.query(JobRate).filter(func.lower(JobRate.job_type_name) == job_type.strip().lower()).all()
    local = [card for card in cards if city and card.location.strip().lower() == city.strip().lower()]
    return (local or cards)[0] if len(local or cards) == 1 else None


def _job_handler(db: Session, user: User):
    manager = is_manager(user)

    def handle(row: dict, action: str):
        if action == "create":
            fields = {k: v for k, v in _job_fields(db, row).items() if v is not None}
            # The sheet has no rate column: a new job takes the rate card of its type.
            card = _rate_card_for(db, fields.get("type"), fields.get("city"))
            if card is not None:
                fields["job_rate_id"] = card.id
            return _job_row(create_job(db, JobCreate(**fields), user_id=user.id, is_superadmin=manager))
        job = _job_query(db, user).filter(Job.id == _int(row, "Job ID")).first()
        if job is None:
            if action == "refresh":
                return None  # deleted or moved out of scope elsewhere
            raise ValueError("Not in your scope")
        if action == "delete":
            delete_job(db, job.id, admin_id=user.id, is_superadmin=manager)
            return None
        if action == "update":
            # Blank cells leave the stored value alone; a blank IP phone or slot clears it.
            # Unchanged fields are left out so legacy jobs stay editable (crud re-validates
            # the slot whenever type or slot is sent).
            fields = {
                k: v for k, v in _job_fields(db, row).items()
                if (v is not None or k in ("assigned_ip_id", "slot_start", "slot_end")) and v != getattr(job, k)
            }
            if "type" in fields:
                card = _rate_card_for(db, fields["type"], fields.get("city") or job.city)
                if card is not None:
                    fields["job_rate_id"] = card.id
                    del fields["type"]
            if fields.get("admin_assigned") is not None:
                require_supervisor(db, user, fields["admin_assigned"])
            job = update_job(db, job.id, JobUpdate(**fields), admin_id=user.id, is_superadmin=manager)
        return _job_row(job)

    return handle


def _roster_handler(db: Session, user: User):
    def handle(row: dict, action: str):
        if action == "create":
            payload = RosterEntryCreate(
                job_id=_int(row, "Job ID"), ip_user_id=_ip_id(db, _text(row, "IP phone"), required=True),
                work_date=parse_date(row.get("Date", "")), slot_number=_int(row, "Slot"),
            )
            created = create_roster_entry(payload, current_user=user, db=db)
            return _roster_row(db.get(JobRosterEntry, created["id"]))
        entry = db.get(JobRosterEntry, _int(row, "Entry ID"))
        if entry is None or not _job_query(db, user).filter(Job.id == entry.job_id).first():
            if action == "refresh":
                return None
            raise ValueError("Not in your scope")
        if action == "delete":
            delete_roster_entry(entry.id, current_user=user, db=db)
            return None
        if action == "update":
            if (_int(row, "Job ID"), parse_date(row.get("Date", "")), _int(row, "Slot")) != (
                entry.job_id, entry.work_date, entry.slot_number
            ):
                raise ValueError("Delete this row and add a new one")
            replace_roster_entry_ip(
                entry.id, RosterEntryUpdate(ip_user_id=_ip_id(db, _text(row, "IP phone"), required=True)),
                current_user=user, db=db,
            )
            db.refresh(entry)
        return _roster_row(entry)

    return handle


def _apply(db: Session, rows: list[dict], id_header: str, editable: list[str], handle, res: SyncResult):
    """Returns ({sheet value index: output row}, IDs present in the sheet,
    {index: (new ID, hash of the values it was created from)})."""
    dupes = find_duplicates(rows, id_header)
    out: dict[int, dict] = {}
    created: dict[int, tuple[str, str]] = {}
    seen: set[str] = set()
    for row in rows:
        pos, key = int(row["_row"]) - 1, row.get(id_header, "").strip()
        seen.add(key)
        if row["_row"] in dupes:
            out[pos], res.errors = {**row, "Sync note": "Duplicate row"}, res.errors + 1
            continue
        ticked = row.get("Delete", "").strip().lower() in _TRUTHY
        if not key and ticked:
            continue  # never saved, nothing to delete
        action = classify(row, id_header, editable)
        try:
            new = handle(row, action)
        except (HTTPException, ValueError) as exc:  # ValidationError is a ValueError
            db.rollback()
            out[pos] = {**row, "Sync note": _message(exc), **({"Delete": ""} if action == "delete" else {})}
            res.errors += 1
            continue
        except Exception:  # one bad row must not abort the sync
            db.rollback()
            logger.exception("Sheet sync failed on %s row %s", id_header, row["_row"])
            out[pos], res.errors = {**row, "Sync note": "Unexpected error — see server logs"}, res.errors + 1
            continue
        if new is not None:
            out[pos] = new
            seen.add(new[id_header])  # created this run, so not "missing"
            if action == "create":
                created[pos] = (new[id_header], row_hash(row, editable))
        if action != "refresh":
            field = {"create": "created", "update": "updated", "delete": "deleted"}[action]
            setattr(res, field, getattr(res, field) + 1)
    return out, seen - {""}, created


def _write(client: SheetClient, sid: str, tab: str, headers: list[str], identity: tuple[str, ...],
           first: list[list[str]], out: dict[int, dict], extra: list[dict],
           created: dict[int, tuple[str, str]]) -> None:
    """Lost-edit guard: rows the user changed while we synced are written back as they now are."""
    second = client.read(sid, tab)

    def cells(values, i):
        return (list(values[i]) + [""] * len(headers))[: len(headers)] if i < len(values) else [""] * len(headers)

    # ponytail: matched by position; a row moved (sorted) mid-sync is kept as read, not re-keyed.
    span = range(1, max(len(first), len(second)))
    changed = {i for i in span if cells(first, i) != cells(second, i)}
    kept_ids = {cells(second, i)[0].strip() for i in changed} - {""}

    def ident(row):
        return tuple(row[headers.index(h)].strip() for h in identity)

    # Rows created this sync that the user touched meanwhile, keyed by what they looked like.
    pending = {p: (*created[p], ident(cells(first, p))) for p in created if p in changed}
    rows = []
    for i in span:
        if i in changed:
            row = cells(second, i)
            if not any(c.strip() for c in row):
                continue
            match = None if row[0].strip() else next((p for p, c in pending.items() if c[2] == ident(row)), None)
            if match is not None:
                # Same new row, edited again: stamp its ID and the hash of what was saved,
                # so the later edit is an update next sync, not a second create.
                row[0], row[-1] = pending.pop(match)[:2]
            rows.append(row)
        elif i in out:
            rows.append([out[i].get(h, "") for h in headers])
    # Created rows the user removed or reshaped mid-sync come back from the DB.
    rows += [[out[p].get(h, "") for h in headers] for p in pending]
    rows += [[r[h] for h in headers] for r in extra if r[headers[0]] not in kept_ids]
    client.write(sid, tab, [headers] + rows)


def _scope_jobs(db: Session, user: User) -> list[dict]:
    # ponytail: cap at 500, paginate tabs if a superadmin needs more
    jobs = _job_query(db, user).order_by(Job.created_at.desc(), Job.id.desc()).limit(JOB_CAP).all()
    return [_job_row(j) for j in jobs]


def _scope_roster(db: Session, user: User) -> list[dict]:
    today = now_ist().date()
    job_ids = _job_query(db, user).with_entities(Job.id).scalar_subquery()
    q = db.query(JobRosterEntry).filter(
        JobRosterEntry.visit_id.is_(None),
        JobRosterEntry.job_id.in_(job_ids),
        JobRosterEntry.work_date.between(today, today + timedelta(days=ROSTER_DAYS - 1)),
    )
    return [_roster_row(e) for e in q.order_by(JobRosterEntry.work_date, JobRosterEntry.slot_number, JobRosterEntry.id)]


def _sheet_gone(exc: Exception) -> bool:
    return isinstance(exc, SpreadsheetNotFound) or (
        isinstance(exc, APIError) and getattr(exc.response, "status_code", None) in (403, 404)
    )


def retire_admin_sheet(db: Session, user_id: int, client: SheetClient) -> None:
    """Deactivated or removed admin: delete their sheet so it stops exposing data."""
    sheet = db.get(AdminSheet, user_id)
    if sheet is None:
        return
    try:
        client.delete(sheet.spreadsheet_id)
    except SpreadsheetNotFound:
        pass
    db.delete(sheet)
    db.commit()
    logger.info("Deleted the Google Sheet of inactive admin %s", user_id)


def sync_admin_sheet(db: Session, user: User, client: SheetClient) -> SyncResult:
    sheet = db.get(AdminSheet, user.id)
    if sheet is None:
        sid = client.create_for(user.workspace_email or user.email, f"Modula — {user.name or user.email}")
        sheet = AdminSheet(user_id=user.id, spreadsheet_id=sid)
        db.add(sheet)
        try:
            db.commit()
        except Exception:
            db.rollback()
            client.delete(sid)  # no orphan sheet without a row pointing at it
            raise
    sid = sheet.spreadsheet_id
    res, problems = SyncResult(), []
    tabs = (
        ("Jobs", JOB_HEADERS, "Job ID", JOB_EDITABLE, ("Customer", "Phone"), _job_handler(db, user), _scope_jobs),
        ("Roster", ROSTER_HEADERS, "Entry ID", ROSTER_EDITABLE, ("Job ID", "Date", "Slot"),
         _roster_handler(db, user), _scope_roster),
    )
    for tab, headers, id_header, editable, identity, handle, scope in tabs:
        stage = "read"
        try:
            first = client.read(sid, tab)
            try:
                rows = parse_rows(first, headers)
            except ValueError as exc:
                problems.append(f"{tab} tab: {exc}. Put row 1 back to: {', '.join(headers)}")
                continue
            out, seen, created = _apply(db, rows, id_header, editable, handle, res)
            extra = [{**r, "Sync note": ADDED} for r in scope(db, user) if r[id_header] not in seen]
            res.restored += len(extra)
            stage = "write"
            for attempt in (1, 2):
                try:
                    _write(client, sid, tab, headers, identity, first, out, extra, created)
                    break
                except Exception as exc:  # DB already changed: say so rather than lose the sync record
                    logger.exception("Writing the %s tab failed (attempt %s)", tab, attempt)
                    if _sheet_gone(exc):
                        raise
                    if attempt == 2:
                        problems.append(
                            f"{tab} tab: could not write the sheet ({type(exc).__name__}). "
                            "New rows may be created again next sync"
                        )
        except Exception as exc:
            logger.exception("Syncing the %s tab failed", tab)
            if _sheet_gone(exc):
                db.rollback()
                db.query(AdminSheet).filter(AdminSheet.user_id == user.id).delete()
                db.commit()
                logger.warning("Sheet of admin %s is gone; it will be recreated on the next sync", user.id)
                return res  # ponytail: row is gone, so the message is only logged; add a SyncResult note if the UI needs it
            problems.append(f"{tab} tab: couldn't {stage} the sheet ({type(exc).__name__})")
    sheet = db.get(AdminSheet, user.id)
    sheet.last_synced_at = datetime.now(timezone.utc)
    sheet.error_rows = res.errors
    sheet.last_error = "; ".join(problems) or None
    db.commit()
    return res
