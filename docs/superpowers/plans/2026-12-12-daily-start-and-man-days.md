# Daily job start, man-days, and manual-only roster: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A supervisor's daily Start marks a job's work day. Man-days come from the
installers rostered on started days. Nothing writes roster rows automatically any more.

**Architecture:**
- A new `job_active_days` table holds one row per job per started day.
- `jobs.started_on`, a date that mirrors the existing `paused_on`, lets list responses and
  the UI tell "started today" without a per-row query.
- Man-days are a read-time count on the job detail endpoint.
- Every automatic roster write is deleted.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, pytest on in-memory SQLite (the pattern
in `app/test_roster_sync.py`), React + TanStack Query (`admin_dashboard`), and Expo
(`expo-mobile`).

**Spec:** `docs/superpowers/specs/2026-12-12-daily-start-and-man-days-design.md`

## Global Constraints

- "Today" is always `now_ist().date()` on the backend and `todayIST()` from
  `admin_dashboard/src/lib/jobStatus.ts` on the frontend.
- Use the shared UI words: "Start", "Pause", "Mark as done" (the End action), "Not started
  today", "Man-days". Never say "roster" or "slot" in installer-facing text.
- The admin UI uses only approved primitives and tokens (`components/ui/button`,
  `StatusBadge`). No hex values or magic pixel numbers.
- Man-days count distinct (`work_date`, `ip_user_id`) from `job_roster_entries` on days in
  `job_active_days`. Supervisor visits never count.
- There is no backfill. Counting starts on the go-live day.
- Run tests from the repo root, for example `python -m pytest -q app/test_daily_start.py`.

## Review Focus

1. **Start twice on one day.** The second Start must be a no-op: no duplicate-row error and
   no second status log. Covered in Task 2, `test_start_twice_same_day_is_one_row`.
2. **Start on a job rostered with nobody.** Man-days for that day are 0, not an error.
   Covered in Task 2, `test_man_days_zero_when_started_day_has_no_roster`.
3. **The same installer in both slots of a day.** That is 1 man-day. Covered in Task 2,
   `test_man_days_count_distinct_installers`.
4. **An installer checks in on a `created` job.** The job stays `created` and the check-in
   saves. Covered in Task 2, `test_check_in_does_not_start_job`.
5. **Editing a job's installer or dates.** No roster rows appear. Covered in Task 3,
   `test_job_edit_writes_no_roster_rows`.

---

### Task 1: Work-day table, `started_on` column, one-time cleanup

**Files:**
- Create: `app/model/job_active_day.py`
- Modify: `app/model/__init__.py` (register the model)
- Modify: `app/model/job.py:121` (add `started_on` next to `paused_on`)
- Modify: `app/schemas/job.py:241` (add `started_on: Optional[date] = None` and
  `man_days: Optional[int] = None` to `JobResponse`)
- Create: `app/alembic/versions/0028_daily_start.py` (`down_revision = "0027"`)
- Test: `app/test_daily_start.py`

**Interfaces:**
- Produces: `JobActiveDay` (`__tablename__ = "job_active_days"`), with columns `id`,
  `job_id` (FK `jobs.id`, ondelete CASCADE, indexed), `work_date` (Date, indexed),
  `supervisor_id` (BigInteger FK `admin.id`), and `created_at`. It has a unique constraint
  `uq_job_active_day` on (`job_id`, `work_date`).
- Produces: `Job.started_on: Mapped[Optional[date]]`.

- [ ] **Step 1: Write the failing test.** In `test_daily_start.py`, use the SQLite and ARRAY
  shim from `test_roster_sync.py`. Write
  `test_active_day_is_unique_per_job_and_date`: add two `JobActiveDay` rows with the same
  job and date. `pytest.raises(IntegrityError)` on flush.
- [ ] **Step 2:** Run `python -m pytest -q app/test_daily_start.py`. It should FAIL with an
  ImportError.
- [ ] **Step 3: Add the model, the column and the schema fields.** The migration does three
  things:
  - creates the table with both indexes;
  - adds `jobs.started_on` (Date, nullable);
  - runs this cleanup:
    ```sql
    DELETE FROM job_roster_entries r
    WHERE r.is_job_default
      AND r.work_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
      AND NOT EXISTS (SELECT 1 FROM daily_attendance a WHERE a.roster_entry_id = r.id)
    ```
  Downgrade drops the column and the table. It doesn't restore deleted rows: say so in
  the docstring.
- [ ] **Step 4:** Run the test again. It should PASS. Then run `alembic upgrade head`
  against the local test DB (from `.env.test`). It should exit 0.
- [ ] **Step 5: Commit** with the message `feat(jobs): job_active_days table and started_on; drop future auto roster rows`.

### Task 2: Daily Start, Pause from created, man-days, supervisor-only start

**Files:**
- Modify: `app/crud/job.py`: `validate_job_start` (~1040), `start_job` (~1077),
  `pause_job` (~1175)
- Add `count_man_days(db: Session, job_id: int) -> int` in `app/crud/job.py`
- Modify: `app/routes/job.py:452` (`read_job` sets `job.man_days`)
- Modify: `app/api/v1/jobs.py:123-131` (the installer start becomes a 403 stub)
- Modify: `app/api/v1/attendance.py:~384` and `app/routes/approval.py:~1021` (remove the
  auto-start on check-in)
- Test: `app/test_daily_start.py`

**Interfaces:**
- Consumes: `JobActiveDay` and `Job.started_on` from Task 1.
- Produces: `start_job(...)` with its current signature. It now accepts `in_progress` too.
- Produces: `count_man_days(db, job_id) -> int`.
- Produces: the job detail response with `man_days`, and every job response with
  `started_on`.

Behaviour:
- `start_job` sets `started_on = today`. It inserts a `JobActiveDay` for today if none
  exists, with `supervisor_id = admin_id`.
- A status of `created` or `paused` becomes `in_progress`, with the existing log note.
- An `in_progress` job that is not started today logs "Started for today".
- If it was already started today, return the job unchanged, with no new log.
- `ip_id` callers are no longer reachable.
- `validate_job_start` allows `created`, `paused` and `in_progress`.
- The `pause_job` guard allows `created` and `in_progress`.
- The installer route raises
  `HTTPException(403, "Your supervisor starts the job. Tell them when you are on site.")`.

- [ ] **Step 1: Write the failing tests:**
  - `test_start_records_today_and_sets_in_progress`: `status == "in_progress"`,
    `started_on == today`, and 1 `JobActiveDay` row.
  - `test_start_twice_same_day_is_one_row`: 1 row, and `JobStatusLog` count unchanged by
    the 2nd call.
  - `test_in_progress_job_next_day_start_adds_a_day`: patch `now_ist` to day 1 and start,
    then to day 2 and start. That gives 2 rows.
  - `test_pause_created_job_sets_paused`.
  - `test_man_days_count_distinct_installers`: on a started day, installer A in slots 1
    and 2 and installer B in slot 1 give `count_man_days == 2`. A rostered, un-started day
    adds 0.
  - `test_man_days_zero_when_started_day_has_no_roster`: 0.
  - `test_check_in_does_not_start_job`: call the installer check-in path on a `created`
    job. The status stays `created` and the attendance row exists. Follow the setup in
    `app/test_attendance_windows.py`.
  - `test_installer_start_route_is_refused`: `start_assigned_job` raises a 403.
- [ ] **Step 2:** Run them. They should FAIL.
- [ ] **Step 3: Implement** the behaviour above. `count_man_days` is one query: join
  `JobActiveDay` to `JobRosterEntry` on `job_id` and `work_date`, then
  `count(distinct(tuple_(work_date, ip_user_id)))`. SQLite can't count a distinct tuple,
  so select the distinct pairs and `len()` them instead.
- [ ] **Step 4:** Run `python -m pytest -q app/test_daily_start.py`. It should PASS. Then
  run the full `python -m pytest -q app`. Fix any test that asserted an auto-start on
  check-in, or that only `in_progress` can pause.
- [ ] **Step 5: Commit** with the message `feat(jobs): supervisor starts a job each day; man-days from started days`.

### Task 3: Remove every automatic roster write

**Files:**
- Modify: `app/crud/job.py`:
  - delete `sync_job_roster_defaults`, `fill_job_roster_defaults`,
    `extend_open_job_rosters` and `ROSTER_HORIZON_DAYS`;
  - delete their calls at ~739 (create), ~957 (edit), ~1099 (resume), ~1165
    (`resume_job_today`), ~1413 (`reopen_job`) and ~1467 (supervisor change).
- Modify: `app/routes/roster.py`: drop the `sync_job_roster_defaults` call at ~637 and the
  `RosterClearedSlot` writes in `_mark_cleared` and its callers. Keep the model and table.
- Modify: `app/core/scheduler.py:36-58` (delete the `extend_open_job_rosters` job).
- Modify tests: delete `test_job_without_delivery_date_stays_rostered_on_a_rolling_window`.
  Rewrite the two other tests in `app/test_roster_sync.py`, plus any failing test in
  `test_roster_clear_and_conflict.py`, `test_ops_group3.py` and
  `test_superadmin_busy_installer.py`, to create `JobRosterEntry` rows directly instead of
  calling the deleted functions.
- Test: `app/test_daily_start.py`

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing. After this task, the only writers of `JobRosterEntry` are the manual
  endpoints in `app/routes/roster.py` and the roster sheet sync, if it writes rows.

- [ ] **Step 1: Write the failing tests:**
  - `test_job_edit_writes_no_roster_rows`: create a job with an installer and dates via
    `create_job`, then change its installer via the update function. The
    `JobRosterEntry` count stays 0.
  - `test_resume_writes_no_roster_rows`: pause, then start. The count stays 0.
- [ ] **Step 2:** Run them. They should FAIL, because rows get created.
- [ ] **Step 3: Delete the code listed above.** If `resume_job_today` now only clears
  `paused_on` and logs, keep it that way.
- [ ] **Step 4:** Run `python -m pytest -q app`. Everything should PASS. Then run
  `grep -rn "fill_job_roster_defaults\|sync_job_roster_defaults\|extend_open_job_rosters" app`.
  It should print no matches.
- [ ] **Step 5: Commit** with the message `feat(roster): stop automatic rostering; supervisors roster by hand`.

### Task 4: Admin dashboard buttons and man-days

**Files:**
- Modify: `admin_dashboard/src/lib/jobStatus.ts`: add
  `isStartedToday(job: { status?: string | null; started_on?: string | null }): boolean`.
  It is true when `started_on === todayIST()` and `status === 'in_progress'`.
  `jobStatusLabel` returns `{ label: 'Not started today', tone: 'neutral' }` for
  `in_progress` jobs that are not started today.
- Modify: `admin_dashboard/src/api/services.ts`: add `started_on?: string | null` and
  `man_days?: number | null` to `Job`.
- Modify: `admin_dashboard/src/pages/Dashboard.tsx`: the today's-sites list (~455-480) and
  the table (~316). Remove "Pause today" from this page.
- Modify: `admin_dashboard/src/pages/JobWorkspace.tsx` (~103-172): the same rules, plus
  "Man-days: N" next to the dates (~138).
- Test: `npx tsc --noEmit -p tsconfig.app.json`, and a manual check on port 5174.

**Interfaces:**
- Consumes: `started_on` and `man_days` from Task 2. Start reuses `StartJobButton`. Pause
  calls the existing `jobAPI` pause method (add `pause(id)` to `services.ts` if missing,
  `POST /jobs/{id}/pause`). End reuses the existing "Mark as done" flow.

Button rules, from the spec:

| Job | Buttons |
|---|---|
| `created`, or `in_progress` and not started today | Start, Pause, Mark as done |
| started today | Pause, Mark as done |
| `paused` | Start |

"Mark as done" on a `created` job goes through the existing completion checks. Show the
server's error if it refuses.

Four states for man-days on the job page:
- loading: the existing job skeleton;
- empty: "Man-days: 0";
- error: the job page's existing error;
- partial: `man_days` null shows "Man-days could not load".

- [ ] **Step 1:** Implement the helpers and the type fields.
- [ ] **Step 2:** Implement the buttons on both pages and the man-days line.
- [ ] **Step 3:** Run `cd admin_dashboard && npx tsc --noEmit -p tsconfig.app.json`. It
  should exit 0.
- [ ] **Step 4: Manual check.**
  - Start an `in_progress` job: it shows Pause and Mark as done.
  - Reload: it still shows those buttons.
  - Pause it: it shows Start only.
  - After Start, the job page shows "Man-days: N", where N is the distinct installers
    rostered today.
- [ ] **Step 5: Commit** with the message `feat(dashboard): Start/Pause/Mark as done per job; man-days on job page`.

### Task 5: Installer app stops offering Start

**Files:**
- Modify: `expo-mobile/src/screens/dashboard/JobDetailScreen.js` (~155-280): remove the
  Start button and `startJob` call. Where the "Next: start the job" block was, show a
  `Notice` saying "Your supervisor starts the job. Tell them when you are on site." for
  `created`, `paused`, or `in_progress` not started today.
- Modify: `partnerfrontend/src/hooks/useQueryHooks.js:32`: delete `useStartJob` if nothing
  imports it.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** Run `grep -rn "startJob\|useStartJob" expo-mobile/src partnerfrontend/src | grep -v generated`.
  Only the api wrapper definitions should remain.
- [ ] **Step 3:** Run `cd expo-mobile && npx tsc --noEmit` if it has a tsconfig, otherwise
  `npx eslint src/screens/dashboard/JobDetailScreen.js`. There should be no errors.
- [ ] **Step 4: Commit** with the message `feat(mobile): installers no longer start jobs`.
