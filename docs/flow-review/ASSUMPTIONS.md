# Assumptions log

Each row is something the code assumes. Status is **unconfirmed** until the product owner answers.

| # | Assumption | Source | Status |
|---|---|---|---|
| S1 | The API runs as exactly one process or replica. Migrations at boot, in-process cron and in-memory rate limits all rely on this. | `app/utils/migrate.py:4-6`, `app/core/scheduler.py` | confirmed: one copy in production (owner) |
| S2 | Production sets `ENVIRONMENT=prod`. | `app/config.py:52`; checked 2026-12-10: `adminapi.modula.in/docs` returns 404, so prod mode is on | confirmed (checked) |
| S3 | Keycloak client roles are the source of truth for admin roles of SSO users. | `app/core/hub.py:171-204` | confirmed (A1) |
| S4 | Only the ID check gates work. PAN and bank are information only; since invoicing is removed (F40), they unlock nothing. | `app/api/deps.py:89-97`; owner 2026-12-10 | confirmed |
| S5 | The geofence is informational only and is never enforced. | `app/api/v1/attendance.py:159` | confirmed (owner) |
| S6 | There is no check-in time window. | `app/utils/attendance_policy.py:26-32` | unconfirmed |
| S7 | Sunday work is always recorded; approval is for review only. | `app/services/sunday_attendance.py`, `app/api/v1/attendance.py:327` | unconfirmed |
| S8 | Supervisors are only marked present; they never check out. Any number of marks per day is fine, and they are matched to the nearest open job anywhere. | `app/routes/approval.py:754-865` | confirmed (owner) |
| S9 | Payout = `rate × area` for completed jobs. With no area, the rate is a flat per-job price (rate × 1). | `app/crud/analytics.py:66`; owner 2026-12-10 | confirmed (the code differs; see F41) |
| S10 | One pending invoice request per job. Partial invoices are allowed by percentage. | `app/model/invoice_request.py:13` | obsolete: invoicing removed (F40) |
| S11 | The checklist workbook overrides database templates at boot. | `app/main.py:66-68` | rejected (A4): the database wins; the workbook only seeds what is missing |
| S12 | Unapproved checklist items do not block closing a job. | `app/crud/job.py:1266-1272` | unconfirmed |
| S13 | CRM jobs are parked on the lowest-id active superadmin until approved. | `app/routes/crm_webhook.py:141-149` | unconfirmed |
| S14 | Installers only see today's roster. There is no schedule, payouts or profile screen. | `partnerfrontend/src/routes/AppRoutes.jsx` | unconfirmed |
| S15 | Admin login: Google for supervisors on @ayena.in and @modula.in; password stays as a fallback. | `app/core/hub.py:159-168`, `admin_dashboard/src/pages/Login.tsx` | confirmed (earlier in the session) |
| S16 | Only a supervisor closes a job, and closing requires the closure documents. | `app/crud/job.py` `finish_job` | confirmed (earlier in the session) |
| S17 | Installer check-in requires a live selfie; check-out takes a site photo; the report is optional; notes are optional. | `partnerfrontend/src/components/dashboard/DailyAttendance.jsx` | confirmed (earlier in the session) |
| S18 | Production runs on AWS: nginx/1.28.0 on a single EC2 IP, in front of the API. Keycloak (centralauth) is on Coolify. | `curl -I adminapi.modula.in` (checked 2026-12-10); owner said "it's on AWS" | confirmed (checked) |
| S19 | Logging out ends only the session on that device. | owner, 2026-12-10 | confirmed (the code differs; see F34) |
| S20 | A supervisor may fill in and approve checklist items for the installer (tick, photo, approve) with no installer evidence. | `app/routes/job.py:618-634`; owner, 2026-12-10 | confirmed (intended) |
| S21 | Any ID-approved installer may look up any sales order's BOM and customer details and submit a requisite for it. | `app/api/v1/bom.py`; owner, 2026-12-10, after the enumeration risk was explained | confirmed (intended) |
| S22 | When a roster swap changes the installer, the customer gets a new WhatsApp visit notice, because the notice names the installer. | `app/routes/roster.py:709-713`, `app/services/visit_notifications.py:57-64` | confirmed by reading the code |
