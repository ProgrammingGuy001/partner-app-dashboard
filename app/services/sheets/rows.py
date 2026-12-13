"""Pure row codec and classifier for the Jobs/Roster Google Sheets sync."""
import hashlib
import re
from datetime import date, datetime
from typing import Literal

JOB_HEADERS = [
    "Job ID", "Status", "Customer", "Phone", "Address 1", "Address 2", "City", "State",
    "Pincode", "Type", "Area", "Start date", "Delivery date", "Visit slot",
    "Supervisor email",
    "IP phone", "Delete", "Sync note", "_hash",
]
ROSTER_HEADERS = ["Entry ID", "Job ID", "Customer", "Date", "Slot", "IP phone", "Delete", "Sync note", "_hash"]

JOB_EDITABLE = JOB_HEADERS[2:JOB_HEADERS.index("Delete")]  # Customer..IP phone
ROSTER_EDITABLE = ["Job ID", "Date", "Slot", "IP phone"]

_TRUTHY = {"true", "1", "yes"}


def row_hash(row: dict[str, str], editable: list[str]) -> str:
    return hashlib.sha1("\x1f".join(row.get(h, "").strip() for h in editable).encode()).hexdigest()


def parse_rows(values: list[list[str]], headers: list[str]) -> list[dict[str, str]]:
    if not values or [c.strip() for c in values[0]] != headers:
        raise ValueError("Header row changed")
    out = []
    for i, cells in enumerate(values[1:], start=2):
        if not any(c.strip() for c in cells):
            continue
        padded = (list(cells) + [""] * len(headers))[: len(headers)]
        out.append({**dict(zip(headers, padded)), "_row": str(i)})
    return out


def classify(
    row: dict[str, str], id_header: str, editable: list[str]
) -> Literal["create", "delete", "update", "refresh"]:
    if not row.get(id_header, "").strip():
        return "create"
    if row.get("Delete", "").strip().lower() in _TRUTHY:
        return "delete"
    if row_hash(row, editable) != row.get("_hash", "").strip():
        return "update"
    return "refresh"


def find_duplicates(rows: list[dict[str, str]], id_header: str) -> set[str]:
    seen: set[str] = set()
    dupes: set[str] = set()
    for r in rows:
        key = r.get(id_header, "").strip()
        if not key:
            continue
        (dupes if key in seen else seen).add(r["_row"] if key in seen else key)
    return dupes


def normalise_phone(value: str) -> str | None:
    digits = re.sub(r"\D", "", value or "")
    return digits[-10:] if len(digits) >= 10 else None


def parse_date(value: str) -> date | None:
    v = (value or "").strip()
    if not v:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(v, fmt).date()
        except ValueError:
            pass
    raise ValueError(f"Bad date: {value}")
