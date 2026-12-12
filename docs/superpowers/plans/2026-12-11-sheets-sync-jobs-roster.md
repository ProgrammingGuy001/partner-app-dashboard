# Google Sheets editing for Jobs and Roster — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Supervisors, city ops and superadmins add, edit and delete jobs and roster entries in their own Google Sheet; the backend syncs those rows into Postgres through the existing rules.

**Architecture:** Each admin gets one spreadsheet (tabs `Jobs`, `Roster`) created by a service account and shared with them. A sync (every 5 min, or "Sync now") reads both tabs, classifies each row with a hidden row hash, applies changes through the existing crud / roster functions acting as the sheet's owner, then writes the canonical rows and a per-row `Sync note` back. Postgres stays the system of record the apps read; the sheet is where these two tables are edited.

**Tech Stack:** FastAPI, SQLAlchemy, Alembic, APScheduler (already installed), `gspread` (new — wraps Google auth + Sheets API), React admin dashboard.

**Spec:** this plan (the design was settled in conversation, 2026-12-11; decisions are under "Decisions").

## Decisions

- **One spreadsheet per admin.** Ownership gives identity: rows from a sheet are applied as that admin, so supervisor/city-ops scoping and the superadmin approval rule work unchanged. A supervisor's new row becomes `pending_approval`, exactly as in the dashboard.
- **Deleting = tick the `Delete` checkbox,** not removing the row. `delete_job` can refuse (work recorded → 409); a removed row cannot be refused. A row that disappears from the sheet while its job/entry still exists in scope is re-appended with note `Restored — tick Delete to remove`.
- **Three-way edit detection via hidden `_hash`:** `_hash` = sha1 of the editable cells as last written by sync. Row hash ≠ `_hash` → user edited → push to DB. Equal → refresh row from DB (picks up app/dashboard changes).
- **Errors never overwrite user input:** a failed row keeps the user's values, gets the error in `Sync note`, and keeps its old `_hash` so it is retried next sync.
- **Lost-edit guard:** just before writing, re-read the tab; any row whose values changed since the first read is left as is and picked up by the next sync.
- **Roster window:** today → today + 13 days. Past dates are read-only in the DB already.
- **Existing roster rows:** only `IP phone` is editable (→ swap). Changing date/slot/job of an existing entry is refused with note `Delete this row and add a new one`.
- **Out of scope here:** the Excel-like dashboard redesign. Separate plan after this ships.

## Global Constraints

- Do not commit. The working tree carries unrelated uncommitted work on `feat/partner-pwa`; touch only the files your task lists.
- Work in the main checkout, never a worktree (uncommitted code your task depends on lives only there).
- Run backend tests from `app/`: `venv/bin/python -m pytest -q <file>`. Tests use in-memory SQLite like `app/test_roster_sync.py` (copy its ARRAY→JSON `@compiles` shim).
- No real Google calls in tests. Everything Google-facing goes through the `SheetClient` protocol (Task 2) so tests pass a fake.
- Dashboard follows `CLAUDE.md`: approved primitives only, tokens only, explicit loading/empty/error/partial states.
- Env vars: `GOOGLE_SERVICE_ACCOUNT_JSON` (the key file's JSON, as a string), `GOOGLE_SHEETS_FOLDER_ID` (a Shared Drive folder; service accounts have no My Drive quota). Both default to `""`; sync is disabled and the API says so when either is empty.

## Sheet layout (exact headers, row 1)

`Jobs`: `Job ID` · `Status` · `Customer` · `Phone` · `Address 1` · `Address 2` · `City` · `State` · `Pincode` · `Type` · `Area` · `Start date` · `Delivery date` · `Supervisor email` · `IP phone` · `Delete` · `Sync note` · `_hash`

`Roster`: `Entry ID` · `Job ID` · `Customer` · `Date` · `Slot` · `IP phone` · `Delete` · `Sync note` · `_hash`

Read-only (excluded from hash, overwritten from DB): `Job ID`, `Status`, `Entry ID`, Roster `Customer`, `Sync note`, `_hash`. Dates are `YYYY-MM-DD`. `Slot` is `1` or `2`. `Delete` is a checkbox (`TRUE`/`FALSE`).

## Review Focus

1. A supervisor's sheet contains a `Job ID` outside their scope (pasted from someone else) → row gets `Not in your scope`, nothing changes in DB. Test in Task 3.
2. Delete ticked on a job with attendance → 409 text lands in `Sync note`, row stays, `Delete` is unticked. Test in Task 3.
3. User sorts or filters the sheet → rows are keyed by ID, not position; nothing is created twice. Test in Task 3.
4. Two rows with the same `Job ID` → second gets `Duplicate row`, ignored. Test in Task 1.
5. Phone typed as number loses leading formatting (`9.19E+11`, `"+91 90000 00001"`) → normalise to last 10 digits; unknown phone → `No IP with phone …`. Test in Task 1.

---

### Task 1: Row codec and classifier (pure, no DB, no Google)

**Files:**
- Create: `app/services/sheets/__init__.py` (empty), `app/services/sheets/rows.py`
- Test: `app/test_sheets_rows.py`

**Interfaces:**
- Produces:
  - `JOB_HEADERS: list[str]`, `ROSTER_HEADERS: list[str]` (exact lists above)
  - `JOB_EDITABLE`, `ROSTER_EDITABLE: list[str]` (headers that feed the hash)
  - `row_hash(row: dict[str, str], editable: list[str]) -> str` — sha1 hex of `"\x1f".join(row.get(h, "").strip() for h in editable)`
  - `parse_rows(values: list[list[str]], headers: list[str]) -> list[dict[str, str]]` — row 1 must equal `headers` else `ValueError("Header row changed")`; pads short rows; drops fully blank rows; adds `"_row": str(index)` (1-based sheet row).
  - `classify(row, id_header, editable) -> Literal["create","delete","update","refresh"]` — no ID → create; `Delete` truthy (`TRUE`/`true`/`1`/`yes`) → delete; hash differs from `_hash` → update; else refresh.
  - `find_duplicates(rows, id_header) -> set[str]` — `_row` of every repeat after the first.
  - `normalise_phone(value: str) -> str | None` — digits only, last 10; `None` if fewer than 10.
  - `parse_date(value: str) -> date | None` — ISO or `DD/MM/YYYY`; raises `ValueError("Bad date: …")`.

- [ ] **Step 1: Write failing tests** — `test_classify_cases` (one per outcome), `test_hash_ignores_readonly_columns` (changing `Status` or `Sync note` keeps hash), `test_header_change_rejected`, `test_duplicate_ids_flagged` (IDs `7,8,7` at sheet rows 2,3,4 → `find_duplicates` returns `{"4"}`), `test_normalise_phone` (`"+91 90000 00001"`→`"9000000001"`, `"919000000001"`→`"9000000001"`, `"123"`→`None`), `test_parse_date` (`"2026-12-20"` and `"20/12/2026"` → `date(2026,12,20)`; `""` → `None`).
- [ ] **Step 2:** `venv/bin/python -m pytest -q test_sheets_rows.py` → FAIL (import error).
- [ ] **Step 3:** Implement `rows.py`.
- [ ] **Step 4:** Same command → PASS.

### Task 2: Storage, config and Google client

**Files:**
- Create: `app/model/admin_sheet.py`, `app/alembic/versions/0027_admin_sheets.py`, `app/services/sheets/client.py`
- Modify: `app/model/__init__.py` (register model), `app/config.py` (two env vars), `app/requirements.txt` (`gspread==6.*`, pin the exact version installed)
- Test: `app/test_admin_sheet_model.py`

**Interfaces:**
- Produces:
  - `AdminSheet` table `admin_sheets`: `user_id BigInteger FK admin.id PK`, `spreadsheet_id String NOT NULL`, `last_synced_at DateTime(tz) NULL`, `last_error Text NULL`, `error_rows Integer NOT NULL default 0`.
  - Migration `revision="0027"`, `down_revision="0026"`, creates/drops that table.
  - `settings.GOOGLE_SERVICE_ACCOUNT_JSON: str = ""`, `settings.GOOGLE_SHEETS_FOLDER_ID: str = ""`; `sheets_enabled() -> bool` in `client.py`.
  - `class SheetClient(Protocol)`: `create_for(email: str, title: str) -> str` (spreadsheet id; creates tabs with headers, hides `_hash`, sets `Delete` checkbox validation, shares as writer with `email`, no notification email), `read(spreadsheet_id: str, tab: str) -> list[list[str]]` (formatted values), `write(spreadsheet_id: str, tab: str, rows: list[list[str]]) -> None` (clears then writes from A1).
  - `GspreadClient()` implementing it, using `gspread.service_account_from_dict(json.loads(settings.GOOGLE_SERVICE_ACCOUNT_JSON))`; create in `GOOGLE_SHEETS_FOLDER_ID`.
  - `sheet_url(spreadsheet_id) -> str` = `https://docs.google.com/spreadsheets/d/{id}/edit`.

- [ ] **Step 1: Failing test** `test_admin_sheet_roundtrip` (create table in SQLite, insert, read back, `error_rows == 0`) and `test_sheets_disabled_without_env` (`sheets_enabled()` is `False` with defaults).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; `venv/bin/pip install gspread` and pin it.
- [ ] **Step 4:** Run → PASS. Also `venv/bin/python -c "import app.services.sheets.client"` from repo root succeeds.

### Task 3: Sync engine

Depends on Tasks 1 and 2.

**Files:**
- Create: `app/services/sheets/sync.py`
- Test: `app/test_sheets_sync.py`

**Interfaces:**
- Consumes: Task 1 functions; `SheetClient`, `AdminSheet`; `create_job`, `update_job`, `delete_job` (`app/crud/job.py`) called as `(db, …, admin_id=user.id, is_superadmin=is_manager(user))` / `create_job(db, payload, user_id=user.id, is_superadmin=…)`; roster handlers `create_roster_entry`, `replace_roster_entry_ip`, `delete_roster_entry` from `app/routes/roster.py` called directly with `current_user=user, db=db`; job scope `_job_query(db, user)` from `app/routes/roster.py`; `is_manager` from `app/utils/admin_scope.py`.
- Produces: `@dataclass SyncResult(created: int, updated: int, deleted: int, restored: int, errors: int)` and `sync_admin_sheet(db: Session, user: User, client: SheetClient) -> SyncResult`. Creates the spreadsheet (via `client.create_for(user.workspace_email or user.email, f"Modula — {user.name or user.email}")`) and the `AdminSheet` row if missing. Writes `last_synced_at`, `error_rows`, `last_error` (header change etc.).

Behaviour (per tab: Jobs first, so a new job's ID exists before Roster rows reference it):
- Catch `HTTPException` and `ValueError` per row → `Sync note` = detail; keep user values and old `_hash`. Call `db.rollback()` after a failed crud call (they commit internally).
- Job row → payload: `Customer`→`customer_name`, `Phone`→`customer_phone`, address/city/state/pincode, `Type`→`type`, `Area`→`size`, dates, `Supervisor email`→`admin_assigned` (lookup `User` by `email` or `workspace_email`; unknown → `No admin with email …`), `IP phone`→`assigned_ip_id` (lookup `ip.phone_number`).
- Job ID not in `_job_query(db, user)` → `Not in your scope`.
- Roster row create → `RosterEntryCreate(job_id, ip_user_id, work_date, slot_number)`; update only when `IP phone` changed → `replace_roster_entry_ip`; date/slot/job changed → `Delete this row and add a new one`.
- After applying: build output = every DB job in scope (most recent 500 by `created_at`; `ponytail: cap at 500, paginate tabs if a superadmin needs more`) and every roster entry in scope for the window, plus failed rows as the user left them. Missing-from-sheet IDs get the `Restored` note.
- Lost-edit guard: re-read; rows whose raw values differ from the first read are written back as the newly read values, untouched.

- [ ] **Step 1: Failing tests** with a `FakeClient` holding `dict[(sheet_id, tab), list[list[str]]]`:
  - `test_new_row_creates_job_and_writes_id` — superadmin; after sync, `Job ID` filled, `Status` = `created`, `_hash` set.
  - `test_supervisor_row_goes_pending_approval`.
  - `test_edited_row_updates_db` / `test_unedited_row_refreshes_from_db` (change customer name in DB, sheet shows it).
  - `test_delete_tick_removes_job_and_row`.
  - `test_delete_refused_keeps_row_with_note` (add a `DailyAttendance` for the job; note contains `Close it instead`; `Delete` = `FALSE`).
  - `test_removed_row_is_restored`.
  - `test_out_of_scope_id_rejected` (supervisor sheet with another supervisor's job ID).
  - `test_sorted_rows_do_not_duplicate` (reverse row order, sync twice, job count unchanged).
  - `test_roster_row_creates_entry` and `test_roster_ip_change_swaps`.
  - `test_concurrent_edit_kept` (FakeClient returns different values on second read for one row; that row is written as the second-read values).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS; also `venv/bin/python -m pytest -q test_roster_sync.py test_roster_swap.py` still PASS.

### Task 4: API and scheduler

Depends on Task 3.

**Files:**
- Create: `app/routes/sheets.py`
- Modify: `app/main.py` (include router), `app/core/scheduler.py` (job `sheets_sync`, `CronTrigger(minute='*/5', timezone=ATTENDANCE_TIMEZONE)`, loops over `AdminSheet` rows, one session per admin, logs and continues on error)
- Test: `app/test_sheets_routes.py`

**Interfaces:**
- Produces (prefix `/admin/sheets`, cookie auth via `get_current_user`, any active admin):
  - `GET /admin/sheets/me` → `{"enabled": bool, "url": str|null, "last_synced_at": str|null, "error_rows": int, "last_error": str|null}`
  - `POST /admin/sheets/me/sync` → `{"created","updated","deleted","restored","errors"}` plus the fields above. `503` with `"Google Sheets sync is not configured"` when disabled. Rate-limit with the existing `limiter` at `"6/minute"`.
  - Client is obtained via `get_sheet_client()` dependency (returns `GspreadClient()`) so tests override it.

- [ ] **Step 1: Failing tests** — `test_status_when_disabled` (`enabled` false, `url` null), `test_sync_returns_counts` (override dependency with FakeClient; settings patched enabled), `test_sync_503_when_disabled`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.

### Task 5: Dashboard "Google Sheet" card

Independent of backend code; codes against Task 4's contract.

**Files:**
- Create: `admin_dashboard/src/components/SheetSyncCard.tsx`
- Modify: `admin_dashboard/src/api/services.ts` (`sheetsService.status()`, `sheetsService.sync()`), `admin_dashboard/src/pages/Jobs.tsx` and `admin_dashboard/src/pages/Roster.tsx` (render the card above the table)

**Interfaces:**
- Consumes: Task 4 endpoints.
- Produces: `<SheetSyncCard />` built from `components/ui/card`, `components/ui/button`, `components/ui/badge`, `components/ui/skeleton`, `sonner` toasts; follow existing service style in `services.ts`.

States: loading → skeleton; disabled (`enabled:false` or 503) → "Google Sheets isn't set up yet" notice; ready → `Open sheet` (new tab) · `Sync now` · "Last synced 3 min ago" · error badge `N rows need attention — see Sync note column`; sync error → toast plus inline message, keeping last known status visible (partial-data rule). After a successful sync, invalidate the page's jobs/roster query so the table refreshes.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `cd admin_dashboard && npx tsc --noEmit` and `npm run lint` → no new errors in touched files.
- [ ] **Step 3:** Run the dashboard (port 5174) against the test API and check all four states render (disabled is the default without env vars).

## Execution order

Wave 1 in parallel: Task 1, Task 2, Task 5. Wave 2: Task 3. Wave 3: Task 4. Then one whole-change review.

## Setup Ayush does once (not code)

1. Google Cloud: create a service account, enable Sheets API + Drive API, make a JSON key.
2. Create a Shared Drive folder, add the service account as Content manager.
3. Set `GOOGLE_SERVICE_ACCOUNT_JSON` and `GOOGLE_SHEETS_FOLDER_ID` on the API.
