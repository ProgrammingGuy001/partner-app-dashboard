from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.database import Base
from app.model.admin_sheet import AdminSheet
from app.model.user import User


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def test_admin_sheet_roundtrip():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(AdminSheet(user_id=1, spreadsheet_id="abc"))
        db.commit()
        row = db.get(AdminSheet, 1)
        assert row.spreadsheet_id == "abc"
        assert row.error_rows == 0
        assert row.last_synced_at is None and row.last_error is None


def test_sheets_disabled_without_env():
    from app.services.sheets.client import sheets_enabled
    assert sheets_enabled() is False
