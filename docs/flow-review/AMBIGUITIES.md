# Ambiguities log

| # | Where | Possible readings | Decision | Why |
|---|---|---|---|---|
| A1 | Admin roles: `app/core/hub.py:171-204`, `/team`, `/dev` | (a) Keycloak is the truth and `/team` and `/dev` role edits are meaningless for SSO users. (b) The database is the truth and the hub should not overwrite it. | **(a) Keycloak is the only source of roles.** For Google-linked admins, the Team and Dev pages stop offering role changes; deactivating someone still works. The dev seed must not re-grant roles either. | Owner, 2026-12-10 |
| A2 | An installer checks in on a paused job: `app/api/v1/attendance.py:149, 368` | (a) A check-in resumes the job. (b) A pause should block check-in. | **(b) A pause blocks check-in.** The auto-resume is not expected; fix it. | Owner, 2026-12-10: same as A1 |
| A3 | A Sunday request is rejected: `app/routes/sunday_work_request.py` | (a) Information only. (b) It should void or flag that day's attendance and pay. | **Move Sunday requests to their own page**, out of Attendance, to cut clutter. A rejected day keeps its attendance, and the export and attendance view mark it "Sunday: not approved". | Owner, 2026-12-10 |
| A4 | Checklist templates: workbook vs superadmin edits, `app/main.py:66-68` | (a) The workbook wins, so remove the edit UI. (b) The database wins, so seed only once. | **(b) Superadmins edit templates.** The workbook only seeds what is missing and never overwrites. | Owner, 2026-12-10 |
| A5 | Overdue report cutoff: slot end + 30 min (installer view) vs 19:00 (admin view), `app/api/v1/attendance.py:456`, `app/routes/approval.py:606` | Which cutoff applies? | **Neither. Remove the cutoff.** Record the time of deployment only; no overdue or late status. | Owner, 2026-12-10 |
| A7 | Daily start and the 00:00 overnight pause (commits 48ce478, b0e031b) | (a) The first check-in starts the day. (b) The supervisor starts each job each day. | **(b) Keep the supervisor's daily Start.** Add "Start today's jobs" on Home, and tell installers clearly why they wait. | Owner, 2026-12-14 |
| A8 | Automatic schedule rows retired (a563fbf) | (a) Revive them. (b) Direct assignment is a first-class path. | **(b)** The installer app lists directly assigned jobs; attendance, export and man-days count them. | Audit default, 2026-12-14 |
| A9 | Man-days | (a) Scheduled installer-days. (b) Checked-in installer-days. | **(b) Installers who checked in on started days.** | Owner, 2026-12-14 |
| A10 | Closing a job paused overnight | (a) Start first. (b) Close from paused. | **(b)** | Audit default, 2026-12-14 |
| A11 | Pause-today and direct check-ins | Block scheduled only, or all | **All check-ins.** | Audit default, 2026-12-14 |
| A12 | Check-in on a never-started job | Allowed, or needs today's Start | **Needs today's Start**, same as a started job (follows A7). | Audit default, 2026-12-14 |
| A13 | City ops rights | Limit to SPEC, or keep code | **Keep current rights:** incentive, custom rate, installer approval and mapping in scope. | Owner, 2026-12-14 |
| A14 | Missing reports | Chase, or information only | **Information only.** | Owner, 2026-12-14 |
| A6 | `grn` job closure: `app/crud/job.py:1246`, `app/utils/job_documents.py:52-60` | (a) A GRN job needs only the SiteGRN. (b) It needs the GRN plus handover, NCR and project report. | **Neither (a) nor (b): no documents.** A GRN only has to be created (it doesn't have to be submitted) to close the job. | Owner, 2026-12-10 |
