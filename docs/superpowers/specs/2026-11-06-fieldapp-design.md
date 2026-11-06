# Field app design (`fieldapp/` + `fieldapi/`)

Date: 2026-11-06. Status: approved.

A new Modula-styled web app for supervisors, managers (superadmin / city ops / dev) and IPs, limited to seven screens, backed by a new thin FastAPI service that shares the existing Postgres database. The existing `app/` API, `admin_dashboard/`, `partnerfrontend/` and `expo-mobile/` stay untouched and keep running.

## Goals

- Supervisor: Jobs, Documents pending, Roster (deployment map), Attendance, IPs, Requisite, GRN.
- IP: Attendance, Requisite, GRN.
- Manager: same seven screens as supervisor, scoped across all supervisors with a supervisor filter; may approve "create anyway" on duplicate jobs and manage EC locations.
- Geofenced attendance that is actually enforced, with "At site", "Working at EC" and "Leave" modes; no valid record by day end means absent.
- Daily "which sites are active today" gate that counts man-days and forces a job location before attendance.
- Modula design system (tokens, logo, shadcn conventions) with the four-state rule from `CLAUDE.md`.

## Non-goals

- Replacing `admin_dashboard` (mappings, rate cards, analytics, approvals queue, dev tools stay there).
- Rebuilding Odoo, OTP, verification, roster scheduler or S3 code. The new service imports it.
- PAN/bank verification gates for IPs in this app. External IPs have none; OTP-verified is enough here.
- Migrating old `daily_attendance` / `admin_attendance` data. `field_attendance` is the source of truth for this app only.
- Nightly absent sweep. Absent is computed on read.

## Architecture

```
browser ── fieldapp (Vite SPA, cookies) ──▶ fieldapi (FastAPI, /field/*) ──▶ Postgres (shared)
                                                 │ imports
                                                 └── app.model, app.core.security, app.services.{odoo,requisite,...}, app.utils.{geo,job_documents}
```

- `fieldapi/` runs with repo root on `PYTHONPATH` (same as `app/Dockerfile` sets `PYTHONPATH=/code`). It imports models and services from `app/`; it never redefines a table.
- New tables are added as models in `app/model/` and migrated by one Alembic revision in `app/alembic` so there is one metadata and one migrator.
- Auth reuses the existing cookies (`admin_access_token`, `ip_access_token`, refresh cookies) and JWT secret, so a session is valid across old and new APIs. `fieldapi` re-exposes login so the SPA talks to one origin.
- `fieldapp` origin is added to `CORS_ORIGINS` of both APIs (the old origin check rejects cookie mutations from unknown origins).
- `fieldapi` mounts at `/field`. Deployed as a second uvicorn process from the same image: `uvicorn fieldapi.main:app`.

## Stack

**fieldapp**: Vite 7, React 19, TypeScript, Tailwind v4, shadcn (radix-nova style, Lucide), TanStack Query v5, react-router-dom v7, react-hook-form + zod, axios (withCredentials, one silent refresh on 401), react-leaflet + OSM tiles, sonner. Geist Sans/Mono via Google Fonts. PWA manifest + icons (no service worker caching of API). Mobile-first; sidebar collapses to bottom nav under `md`.

Copied from `admin_dashboard`: `src/App.css` tokens (verified against the Modula skill `theme.css`), `components/ui/*`, `StatusBadge`, `PageHeader`, `LocationPicker`, axios setup, requisite + GRN pages. Logo copied unchanged from the Modula skill asset.

**fieldapi**: FastAPI, SQLAlchemy 2 (existing `app.database` session), Pydantic v2, Python 3.12+. Tests with pytest on SQLite like the existing `app/test_*.py`.

## Roles

`GET /field/auth/me` returns `{kind, id, name, is_manager, supervisor_ids}` where:

- `kind = "ip"` for `ip_user` rows (OTP-verified required).
- `kind = "supervisor"` for an approved, active `admin` row with no elevated flag.
- `kind = "manager"` for `is_superadmin || is_city_ops || is_dev`. `supervisor_ids` follows `app.utils.admin_scope.supervisor_ids` (`None` = all).

Scoping helper `visible_supervisor_ids(user, requested_supervisor_id)`: supervisor → own id only; manager → requested id if allowed, else all allowed.

## Data model (new tables)

```
job_active_days
  id PK, job_id FK jobs, work_date date, supervisor_id FK admin, created_at
  UNIQUE (job_id, work_date)

ec_locations
  id PK, name text, latitude float, longitude float, radius_m int default 100, is_active bool default true

field_attendance
  id PK, subject_type enum('ip','admin'), subject_id int, work_date date,
  mode enum('site','ec','leave'), job_id FK jobs NULL, ec_id FK ec_locations NULL,
  latitude float NULL, longitude float NULL, distance_m float NULL,
  photo_url text NULL, created_at
  UNIQUE (subject_type, subject_id, work_date)
  CHECK ((mode='site' AND job_id IS NOT NULL) OR (mode='ec' AND ec_id IS NOT NULL) OR (mode='leave'))
```

Man-days for a job = `count(job_active_days where job_id)`.

External IPs remain `ip_user(is_internal=false)` + `ip_user_admin_assignments` row. No new job columns.

## Flows

### Daily gate (supervisor only)

On first app open each day (`GET /field/active-days?date=today` returns empty), a dialog lists the supervisor's non-completed jobs, pre-ticked with yesterday's active set. Any ticked job without `latitude/longitude` shows an inline LocationPicker (GPS, Google Maps link via `resolve-map-url`, or manual lat/long) and cannot be saved without it. `POST /field/active-days {work_date, job_ids[]}` upserts (unique index makes it idempotent) and removes unticked rows for that date. The dialog can be dismissed, re-prompts on next navigation, and the Attendance screen shows a blocking notice until it is done. Managers are never prompted.

### Jobs

- List: status badge, type, customer, assigned IP, active-today dot, supervisor column for managers. Filter by status/search.
- Create:
  - CRM search input. Numeric input → `GET /field/jobs/lookup-lead/{id}`; text → `GET /field/jobs/search-leads?q=` then lookup on select. Lookup returns `stage_id`; job type is preselected from `STAGE_JOB_TYPES` (`crm_webhook.py`) and stays editable.
  - Customer/address prefilled from Odoo; editable.
  - Location required: LocationPicker with geofence radius (default 100 m).
  - IP: select from IPs mapped to the supervisor, or inline "External IP" (name + phone) which creates the `ip_user` and mapping on submit.
  - Duplicate check: server returns `409 {matches: [...]}` when another non-completed job shares `crm_lead_id` or customer phone. UI lists matches; "Create anyway" sends `force=true` and is accepted only for managers.
  - Submit → `POST /field/jobs` (delegates to `app.crud.job.create_job`; supervisor jobs still land `pending_approval` as today).
- Detail: fields, status, start/pause/finish (existing crud validators), edit location, man-days count.

### Documents pending

`GET /field/jobs/documents-pending` → for each visible non-completed job: missing closure documents (`closure_documents(job_type)` vs `*_document_link`), missing drawing when required, pending checklist item count (`checklist_items_pending`). Upload inline via `POST /field/jobs/{id}/documents/{slot}` (reuses the existing upload/S3 service). Informational only; nothing is gated.

### Roster (deployment map)

`GET /field/deployment?date=` → active jobs for the date with lat/long, radius, customer, assigned IP, and the IP's `field_attendance` row for that date (or `absent`). Leaflet map with pins coloured by attendance; tapping opens a bottom sheet with site and IP details. Jobs without coordinates appear in a list below the map with a "Set location" action.

### Attendance

Same screen for IP and supervisor. Mode buttons:

- **At site**: pick a job from today's active jobs (IP: only jobs assigned to them that are active today). GPS fix (high accuracy, 10 s, network fallback) + selfie → `POST /field/attendance` multipart `{mode, job_id, latitude, longitude, photo}`.
- **Working at EC**: pick an active EC, same GPS + selfie, `{mode: ec, ec_id, ...}`.
- **Leave**: `{mode: leave}`, no location or photo.

Server computes haversine (`app.utils.geo`) against the job's `geofence_radius` or the EC's `radius_m` and returns `422 {distance_m, radius_m}` when outside. One record per subject per day (409 on repeat). Supervisors must have completed the daily gate (400 otherwise).

Screen shows today's status, 14-day history (`GET /field/attendance?days=14`), and for supervisors a read-only list of their IPs' status today (present at site X / EC / leave / absent).

### IPs

List of IPs mapped to the supervisor (manager: filtered by supervisor): name, phone, internal/external, verified flag, today's status. "Add external IP" → `POST /field/ips/external {name, phone_number}` creates or reuses the `ip_user(is_internal=false, is_id_verified=true)` and the mapping. Supervisors may do this (lifting the manager-only rule in `_resolve_external_ip`), limited to their own mapping.

### Requisite and GRN

Ported from `admin_dashboard` (supervisor flow: `pages/SiteRequisite*.tsx`, `BOMHistory.tsx`, `SiteGRN.tsx`, `CreateGRNModal.tsx`) and `partnerfrontend` (IP flow) into one component set. The API base is role-aware: `fieldapi` exposes `/field/bom/*` and `/field/grn/*` for both kinds of user, calling the existing `requisite_service` and GRN functions. For IPs `sr_poc` is forced to the IP name as today. GRN list/get/submit are scoped to jobs under the caller's visible supervisors (closes the current open-scope hole).

### EC locations (manager)

Small settings page: list, add, edit, deactivate. `GET/POST/PUT /field/ec-locations`.

## Endpoint summary (`/field`)

| Area | Endpoints |
| --- | --- |
| auth | `POST login` (email/pw), `POST otp`, `POST verify-otp`, `POST refresh`, `POST logout`, `GET me` |
| jobs | `GET jobs`, `POST jobs`, `GET jobs/{id}`, `PUT jobs/{id}`, `POST jobs/{id}/start|pause|finish`, `GET jobs/search-leads`, `GET jobs/lookup-lead/{id}` (+`stage_id`), `POST jobs/resolve-map-url`, `GET jobs/documents-pending`, `POST jobs/{id}/documents/{slot}` |
| active days | `GET active-days?date`, `POST active-days` |
| deployment | `GET deployment?date&supervisor_id` |
| attendance | `GET attendance?days`, `POST attendance`, `GET attendance/team?date` |
| ips | `GET ips`, `POST ips/external` |
| ec | `GET/POST ec-locations`, `PUT ec-locations/{id}` |
| bom | mirrors existing `/bom/*` and `/api/v1/dashboard/bom/*` |
| grn | `GET grn`, `GET grn/{id}`, `POST grn`, `POST grn/{id}/submit`, `GET grn/lookup/{doc}`, `GET grn/job/{job_id}` |

## UI rules

- Modula tokens only; no raw hex, no generic Tailwind palettes. Fonts loaded in `index.html`.
- Primitives: shadcn `ui/*`, `StatusBadge`, `PageHeader`, `StatCard`, `EmptyState`, `Loader` (Skeleton).
- Every API-backed screen renders loading (Skeleton), empty (EmptyState), error (Alert destructive with retry) and partial-data (banner naming the failed part while cached data stays visible).
- Forms: Label + Input, visible errors, disabled while pending, duplicate submit guarded.
- Map: contained height, list fallback, pins labelled with text not only colour.

## Error handling

- 401 → one silent refresh, then redirect to login. 403 → toast + stay. 409 on jobs → duplicate dialog. 422 on attendance → "You are {distance} m from {site}; allowed {radius} m" with retry.
- GPS failure → explain permission/timeout, allow retry; no manual coordinates for attendance (fence is the point).
- Odoo failures surface as partial-data banners (job list still shows local data).

## Testing

- `fieldapi/tests/` (pytest, SQLite): geofence accept/reject for site and EC; leave needs no location; one record per day; supervisor blocked before daily gate; active-days idempotent upsert and man-days count; absent computed for IPs without a row; duplicate job 409 and manager force; supervisor external IP creates mapping and is scoped; GRN scoping; `me` role mapping.
- `fieldapp`: `vitest` on attendance mode reducer and documents-pending derivation; `npm run build` and `lint` clean.
- Manual: both services up, walk all screens at 390 px and desktop as supervisor, manager and IP; verify light/dark tokens match `theme.css`; logo unchanged.

## Phases

1. Scaffold `fieldapp` + `fieldapi`, auth, shell/nav, Jobs (list, create with CRM + location + IP + duplicate check, detail), daily gate + active days + migration.
2. Attendance (three modes, enforcement), EC locations, IPs screen.
3. Roster map, Documents pending.
4. Requisite + GRN port with role-aware API.

Each phase gets its own implementation plan under `docs/superpowers/plans/`.
