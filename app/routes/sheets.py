import threading

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.database import get_db
from app.model.admin_sheet import AdminSheet
from app.model.user import User
from app.services.sheets.client import GspreadClient, SheetClient, sheet_url, sheets_enabled
from app.services.sheets.sync import sync_admin_sheet
from app.utils.rate_limiter import limiter

router = APIRouter(prefix="/admin/sheets", tags=["Admin Sheets"])

# ponytail: in-process lock only; move to a DB advisory lock if the API runs multiple workers.
_guard = threading.Lock()
_running: set[int] = set()


def try_begin_sync(user_id: int) -> bool:
    with _guard:
        if user_id in _running:
            return False
        _running.add(user_id)
        return True


def end_sync(user_id: int) -> None:
    with _guard:
        _running.discard(user_id)


def get_sheet_client() -> SheetClient | None:
    return GspreadClient() if sheets_enabled() else None


def _status(db: Session, user: User) -> dict:
    sheet = db.get(AdminSheet, user.id)
    return {
        "enabled": sheets_enabled(),
        "url": sheet_url(sheet.spreadsheet_id) if sheet else None,
        "last_synced_at": sheet.last_synced_at.isoformat() if sheet and sheet.last_synced_at else None,
        "error_rows": sheet.error_rows if sheet else 0,
        "last_error": sheet.last_error if sheet else None,
    }


@router.get("/me")
def my_sheet(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return _status(db, user)


@router.post("/me/sync")
@limiter.limit("6/minute")
def sync_my_sheet(
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    client: SheetClient | None = Depends(get_sheet_client),
):
    if client is None or not sheets_enabled():
        raise HTTPException(503, "Google Sheets sync is not configured")
    if not try_begin_sync(user.id):
        raise HTTPException(409, "A sync is already running")
    try:
        res = sync_admin_sheet(db, user, client)
    finally:
        end_sync(user.id)
    db.expire_all()
    return {
        "created": res.created, "updated": res.updated, "deleted": res.deleted,
        "restored": res.restored, "errors": res.errors, **_status(db, user),
    }
