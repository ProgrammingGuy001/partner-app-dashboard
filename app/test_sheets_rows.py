from datetime import date

import pytest

from app.services.sheets.rows import (
    JOB_EDITABLE, JOB_HEADERS, classify, find_duplicates, normalise_phone,
    parse_date, parse_rows, row_hash,
)


def _job(**kw):
    row = {h: "" for h in JOB_HEADERS}
    row.update(kw)
    return row


def test_classify_cases():
    assert classify(_job(), "Job ID", JOB_EDITABLE) == "create"
    assert classify(_job(**{"Job ID": "7", "Delete": "yes"}), "Job ID", JOB_EDITABLE) == "delete"
    assert classify(_job(**{"Job ID": "7", "Customer": "A", "_hash": "stale"}), "Job ID", JOB_EDITABLE) == "update"
    r = _job(**{"Job ID": "7", "Customer": "A"})
    r["_hash"] = row_hash(r, JOB_EDITABLE)
    assert classify(r, "Job ID", JOB_EDITABLE) == "refresh"


def test_hash_ignores_readonly_columns():
    r = _job(Customer="A")
    h = row_hash(r, JOB_EDITABLE)
    assert row_hash({**r, "Status": "done", "Sync note": "x"}, JOB_EDITABLE) == h
    assert row_hash({**r, "Customer": "B"}, JOB_EDITABLE) != h
    assert row_hash({**r, "Visit slot": "10:00-14:00"}, JOB_EDITABLE) != h


def test_header_change_rejected():
    with pytest.raises(ValueError, match="Header row changed"):
        parse_rows([["Job ID", "Oops"]], ["Job ID", "Status"])


def test_parse_rows_pads_and_drops_blank():
    rows = parse_rows([["A", "B"], ["1"], ["", " "], ["2", "x"]], ["A", "B"])
    assert rows == [{"A": "1", "B": "", "_row": "2"}, {"A": "2", "B": "x", "_row": "4"}]


def test_duplicate_ids_flagged():
    rows = [{"Job ID": i, "_row": str(n)} for n, i in enumerate(["7", "8", "7"], start=2)]
    assert find_duplicates(rows, "Job ID") == {"4"}


def test_normalise_phone():
    assert normalise_phone("+91 90000 00001") == "9000000001"
    assert normalise_phone("919000000001") == "9000000001"
    assert normalise_phone("123") is None


def test_parse_date():
    assert parse_date("2026-12-20") == date(2026, 12, 20)
    assert parse_date("20/12/2026") == date(2026, 12, 20)
    assert parse_date("") is None
    with pytest.raises(ValueError, match="Bad date"):
        parse_date("tomorrow")
