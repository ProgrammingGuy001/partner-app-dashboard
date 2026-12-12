from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import app.model  # noqa: F401 - register every referenced table
from app.core.security import get_current_user
from app.database import Base, get_db
from app.main import app
from app.model.user import User
from app.routes import sheets as sheets_routes
from app.routes.sheets import get_sheet_client
from app.services.sheets.rows import JOB_HEADERS, ROSTER_HEADERS


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


class FakeClient:
    def __init__(self):
        self.tabs = {"Jobs": [JOB_HEADERS], "Roster": [ROSTER_HEADERS]}

    def create_for(self, email, title):
        return "sheet-1"

    def read(self, spreadsheet_id, tab):
        return self.tabs[tab]

    def write(self, spreadsheet_id, tab, rows):
        self.tabs[tab] = rows


def _client(enabled):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = Session(engine)
    user = User(email="a@example.com", is_active=True, is_approved=True)
    db.add(user)
    db.commit()
    fake = FakeClient()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_sheet_client] = lambda: fake
    patcher = patch.object(sheets_routes, "sheets_enabled", return_value=enabled)
    patcher.start()
    return TestClient(app, client=("sheets-test", 50001)), patcher, user


def _done(patcher):
    patcher.stop()
    app.dependency_overrides.clear()


def test_status_when_disabled():
    c, p, _ = _client(False)
    try:
        r = c.get("/admin/sheets/me")
        assert r.status_code == 200
        assert r.json() == {"enabled": False, "url": None, "last_synced_at": None, "error_rows": 0, "last_error": None}
    finally:
        _done(p)


def test_sync_503_with_default_client_dependency():
    c, p, _ = _client(False)
    try:
        app.dependency_overrides.pop(get_sheet_client)  # the real dependency must not build a GspreadClient
        r = c.post("/admin/sheets/me/sync")
        assert r.status_code == 503
    finally:
        _done(p)


def test_sync_returns_counts():
    c, p, _ = _client(True)
    try:
        r = c.post("/admin/sheets/me/sync")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["enabled"] is True
        assert body["url"] == "https://docs.google.com/spreadsheets/d/sheet-1/edit"
        assert body["last_synced_at"] is not None
        assert {k: body[k] for k in ("created", "updated", "deleted", "restored", "errors")} == dict(
            created=0, updated=0, deleted=0, restored=0, errors=0)
    finally:
        _done(p)


def test_sync_503_when_disabled():
    c, p, _ = _client(False)
    try:
        r = c.post("/admin/sheets/me/sync")
        assert r.status_code == 503
        assert r.json()["detail"] == "Google Sheets sync is not configured"
    finally:
        _done(p)


def test_sync_409_when_already_running():
    c, p, user = _client(True)
    try:
        assert sheets_routes.try_begin_sync(user.id)
        r = c.post("/admin/sheets/me/sync")
        assert r.status_code == 409
        assert r.json()["detail"] == "A sync is already running"
        sheets_routes.end_sync(user.id)
        assert c.post("/admin/sheets/me/sync").status_code == 200
    finally:
        _done(p)
