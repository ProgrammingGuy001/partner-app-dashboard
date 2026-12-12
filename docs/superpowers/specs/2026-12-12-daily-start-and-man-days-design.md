# Daily job start, man-days, and manual-only roster

Date: 2026-12-12. Owner: Ayush.

## Intent

Supervisors decide which days of a job count as work. A counted day gives one man-day
per installer rostered on that job that day. Ayush wants man-days counted from the
supervisor's decision, not inferred from check-ins. The roster becomes something only
supervisors write, so man-days only count people a supervisor actually planned.

## Goals

- Each live job on the landing page (`admin_dashboard/src/pages/Dashboard.tsx`) and the
  job page (`JobWorkspace.tsx`) shows only these buttons:
  - **Not started today** (status `created`, or `in_progress` with no start today):
    Start, Pause, End.
  - **Started today**: Pause, End.
  - **Paused**: Start.
- Pressing Start marks today as a work day for that job.
- Every morning (IST), every live job reads "Not started today" again. Nothing runs at
  night to do this: it comes from today's date having no work-day row.
- Man-days for a job = the sum, over its work days, of the distinct installers rostered
  on that job on that day. An installer in both slots of one day counts once.
- Nothing writes roster rows automatically. Only supervisors do, on the Weekly roster.

## Non-goals

- Supervisor visits (`supervisor_roster_entries`) do not count as man-days.
- Check-ins do not affect man-days. A rostered installer counts even without checking in.
- No payroll or billing use of man-days in this change.

## Anti-goals

- "Paused" must keep meaning on hold. There is no nightly status change.
- Never delete a roster row that has a check-in, or a row a supervisor made by hand.

## Approaches considered

- **A. Real nightly pause.** A midnight job sets every `in_progress` job to `paused`, and
  the supervisor's Start each day marks the day. Rejected: paused jobs stop getting
  roster rows, and "Paused" would mean both "overnight" and "on hold".
- **B. Daily Start with a work-day record (chosen by Ayush).** The status stays as it is.
  A row per job per day records that the supervisor started it that day.

## Design

### Work-day record

- Bring back the `job_active_days` table, dropped in migration 0016, in a new Alembic
  migration (next number after 0027). Columns: `id`, `job_id` (FK `jobs.id`, ON DELETE
  CASCADE), `work_date` (date, IST), `supervisor_id` (FK `admin.id`, who pressed Start),
  `created_at`. Add a unique constraint on (`job_id`, `work_date`) and indexes on both
  columns. Add a matching SQLAlchemy model.
- Start on a job with no row for today inserts one, then sets the status to
  `in_progress` if it was `created` or `paused`. Start on a job already started today
  changes nothing (idempotent).
- Today is `now_ist().date()`, as used elsewhere.

### Buttons and their effects

- **Start**: the existing start endpoint (`POST /jobs/{id}/start`, `start_job` in
  `app/crud/job.py`), extended to insert today's work-day row. Its existing checks stay,
  such as pending approval and needing an installer or supervisor.
- **Pause**: the existing full pause (`POST /jobs/{id}/pause`). If today was already
  started, today stays counted. Pause also works on a job that is not started today.
- **End**: the existing "Mark as done" flow, with its existing completion checks. Today
  stays counted if it was started.
- "Pause today" (`pause-today`) leaves the landing page, which shows only the three
  buttons above. Its endpoint stays for now.
- Job API responses gain `started_on: date` (mirrors `paused_on`; "started today" means it equals today) and `man_days: int`, so the UI can choose
  the buttons and show the count.

### Who can start

- Only supervisors and managers press Start.
- Remove the auto-start on check-in in `app/api/v1/attendance.py` (around line 385) and
  `app/routes/approval.py` (around line 1022). Check-in itself is unchanged.
- Remove installer-initiated start (`app/api/v1/jobs.py:131`), and its button in the
  installer apps if one exists.
- This reverses the 2026-12-08 decision "check-in starts the job".

### Man-days

- Computed when read, not stored: join `job_active_days` to `job_roster_entries` on
  `job_id` and `work_date`, and count distinct (`work_date`, `ip_user_id`).
- Shown on the job page next to the job's dates, as "Man-days: N".
- Because it is computed when read, a roster edit on a started day changes the count.

### Stop auto-rostering

Remove every automatic roster write:

1. `fill_job_roster_defaults` and `sync_job_roster_defaults`, called on job create, job
   edit, IP change, resume, and undoing "Pause today" (`app/crud/job.py`, and
   `app/routes/roster.py:637`).
2. The nightly `extend_open_job_rosters` scheduler job (`app/core/scheduler.py`) and its
   function.
3. The resume refill in `start_job`.
4. The refill in `resume_job_today`.

Also remove what only served auto-fill: `ROSTER_HORIZON_DAYS`, and the
`RosterClearedSlot` writes and reads, since there is no refill to suppress. The table
can stay. The job's assigned installer stays: it still decides who may check in without
a roster row.

### One-time cleanup

In the same migration, delete `job_roster_entries` rows where:

- `is_job_default = true`,
- `work_date` is tomorrow (IST) or later, at the time the migration runs, and
- no `daily_attendance` row references the entry.

Deleted rows simply stop getting WhatsApp notices; no other notice state changes.

## Existing data (Ayush's decision)

There is no backfill. Man-days start counting on the go-live day. Every job's earlier days
read 0, and live jobs read "Not started today" until a supervisor presses Start.

## Calls made after the builder check (Claude's, for Ayush to check)

- **Check-in is always allowed.** It doesn't need a Start first and doesn't change the job
  status. A `created` job stays `created` after a check-in. "Started today" only drives
  the buttons and man-days. It doesn't gate attendance expectations, WhatsApp notices or
  auto clock-out.
- **Pause on a `created` job** sets it to `paused`. Loosen the `pause_job` guard to accept
  `created` and `in_progress`. Pause otherwise keeps its current behaviour, including
  clearing the installer's `is_assigned` flag. "The assigned installer stays" refers to
  `job.assigned_ip_id`.
- **Every automatic roster write goes**, including the ones not listed above:
  - `reopen_job`'s refill (`crud/job.py` ~1413),
  - the supervisor-change sync (~1467),
  - the first-installer sync on a manual roster add (`routes/roster.py:637`).
  A supervisor's first manual add fills only that one slot.
- **"Pause today"** still deletes today's rows when called. Man-days are computed when
  read, so that lowers today's count. That is correct.
- **Who presses Start:** supervisors of the job, plus superadmin, dev and city ops. The
  `supervisor_id` column records whoever pressed it.
- **The installer start route** (`app/api/v1/jobs.py`) stays as a stub. It returns 403 with
  "Your supervisor starts the job", following the existing `_SUPERHVISOR_CLOSES` pattern.
- **Data shape:** job list responses carry `started_on` only. The job detail response
  carries `man_days`. This avoids a per-row count on the landing page.

## Four-state rule

The man-days figure and the landing-page buttons must handle loading, empty (no work
days yet: "Man-days: 0"), error (keep the job visible and say the count could not load),
and partial data (jobs load but the count fails: show the jobs and say which data failed).

## Wording

Use the shared vocabulary: "job", "Start", "Pause", and "Mark as done" for End, with the
status "Done". "Not started today" is the new state label.

## Left to the builder

- Exact button layout, within the approved primitives and tokens.
- Test coverage. At minimum: Start is idempotent per day, man-days count distinct
  installers, the cleanup keeps rows with check-ins, and no code path writes roster rows.
