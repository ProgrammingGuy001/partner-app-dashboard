import json
from typing import Protocol

import gspread

from app.config import settings
from app.services.sheets.rows import JOB_HEADERS, ROSTER_HEADERS

TABS = {"Jobs": JOB_HEADERS, "Roster": ROSTER_HEADERS}


def sheets_enabled() -> bool:
    return bool(settings.GOOGLE_SERVICE_ACCOUNT_JSON and settings.GOOGLE_SHEETS_FOLDER_ID)


def sheet_url(spreadsheet_id: str) -> str:
    return f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit"


class SheetClient(Protocol):
    def create_for(self, email: str, title: str) -> str: ...
    def read(self, spreadsheet_id: str, tab: str) -> list[list[str]]: ...
    def write(self, spreadsheet_id: str, tab: str, rows: list[list[str]]) -> None: ...
    def delete(self, spreadsheet_id: str) -> None: ...


class GspreadClient:
    def __init__(self):
        self.gc = gspread.service_account_from_dict(json.loads(settings.GOOGLE_SERVICE_ACCOUNT_JSON))

    def create_for(self, email: str, title: str) -> str:
        sh = self.gc.create(title, folder_id=settings.GOOGLE_SHEETS_FOLDER_ID)
        try:
            for i, (tab, headers) in enumerate(TABS.items()):
                if i == 0:
                    ws = sh.sheet1
                    ws.update_title(tab)
                else:
                    ws = sh.add_worksheet(tab, rows=1000, cols=len(headers))
                ws.update([headers], "A1")
                ws.freeze(rows=1)
                hash_col = len(headers) - 1
                delete_col = headers.index("Delete")
                sh.batch_update({"requests": [
                    {"updateDimensionProperties": {
                        "range": {"sheetId": ws.id, "dimension": "COLUMNS", "startIndex": hash_col, "endIndex": hash_col + 1},
                        "properties": {"hiddenByUser": True}, "fields": "hiddenByUser"}},
                    {"setDataValidation": {
                        "range": {"sheetId": ws.id, "startRowIndex": 1, "startColumnIndex": delete_col, "endColumnIndex": delete_col + 1},
                        "rule": {"condition": {"type": "BOOLEAN"}, "strict": True}}},
                ]})
            sh.share(email, perm_type="user", role="writer", notify=False)
        except Exception:
            self.gc.del_spreadsheet(sh.id)  # no orphans in the folder
            raise
        return sh.id

    def read(self, spreadsheet_id: str, tab: str) -> list[list[str]]:
        return self.gc.open_by_key(spreadsheet_id).worksheet(tab).get_all_values()

    def write(self, spreadsheet_id: str, tab: str, rows: list[list[str]]) -> None:
        ws = self.gc.open_by_key(spreadsheet_id).worksheet(tab)
        ws.clear()
        if rows:
            # Keep 1000+ rows so users have room to type and the Delete checkbox validation stays.
            ws.resize(rows=max(len(rows) + 200, 1000), cols=max(len(r) for r in rows))
            ws.update(rows, "A1")

    def delete(self, spreadsheet_id: str) -> None:
        self.gc.del_spreadsheet(spreadsheet_id)
