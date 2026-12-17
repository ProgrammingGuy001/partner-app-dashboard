# Partner app: flow specification

**Status:** agreed with the product owner on 2026-12-10. Updated 2026-12-14 for daily start, the midnight pause and retired automatic schedules (A7–A14).

This document describes how the system **must** behave. Where today's code differs, the rule is tagged with the approved fix, for example **(F4)**. Details of each fix are in `FIXES.md`. The decisions behind them are in `AMBIGUITIES.md` and `ASSUMPTIONS.md`.

**Scope:**
- API: `app/`
- Admin dashboard: `admin_dashboard/`
- Installer web app: `partnerfrontend/`
- The Expo mobile app is out of scope. It must follow the same rules before release.

---

## 1. Platform

1.1. One API process runs in production. It is on AWS, behind nginx on a single EC2 host. It must run in prod mode, so `/docs` is hidden, cookies are Secure, and SMS is really sent.

1.2. The API runs migrations at start-up. If they fail, the API must not start.

1.3. Scheduled jobs run inside the API process:
- **00:00 IST:** pause every running job overnight. A supervisor starts it again each working day (6.3, A7).
- **00:05 IST:** close yesterday's open check-ins (see 7.8).
- **Every 5 minutes, and on each schedule change:** send customer WhatsApp visit notices. Paused jobs get none (8.6).
- **Every 5 minutes:** sync each admin's Google Sheet, when Sheets is configured.

Schedules are no longer filled automatically (A8).

1.4. Rate limits are per client IP. The API must see the real client IP from nginx (config check **F33**).

1.5. At start-up the checklist workbook adds only the templates and items that are missing. It never renames, replaces or deletes anything (**F21**).

## 2. Roles

| Role | Who | Sees | Can additionally |
|---|---|---|---|
| Supervisor | Field supervisor | Own jobs, own installers | Create jobs (they wait for approval), roster, review checklists, close own jobs, mark own attendance |
| City ops | Manages a group of supervisors | Jobs and installers of mapped supervisors | Approve or reject jobs, Sunday requests and POs (not their own PO or bill, **F39**); manage mapped supervisors on Team; type a custom rate and incentive; approve and map installers in scope (A13) |
| Superadmin | Operations head | Everything | Rate cards, checklist templates, slot hours, installer approval and mapping, mark attendance for someone, see full installer KYC (**F2**), reopen a closed job (**F12**), approve own PO |
| Dev | Engineering | Everything | Dev page: accounts, sessions, audit log, attendance backfill, account removal |
| Installer (IP) | Field installer, internal or external | Own jobs, today's roster, own attendance | Check in and out, checklist evidence, requisites |

2.1. **Roles of Google-linked admins are set only in centralauth (Keycloak).**
- Each sign-in and refresh copies the Keycloak role.
- The Team and Dev pages do not offer role changes for these people. They can still deactivate them.
- A deactivated person stays deactivated even when Keycloak still lists them (**F7**).
- The dev seed does not re-grant roles (**F7**).

2.2. Only a dev manages a dev account. That includes password resets on every route. Every password reset is audit-logged (**F8**).

## 3. Admin sign-in

3.1. The login page leads with **Continue with Google**. Accounts must be @ayena.in or @modula.in. Email and password sign-in is folded underneath.

3.2. **Google sessions:**
- The access token lasts at most 5 minutes.
- Every refresh re-checks Keycloak.
- If Keycloak says no, the refresh returns 401.
- If Keycloak can't be reached, the refresh returns 503 (fail closed).

3.3. **Refresh tokens:**
- Each refresh token is single-use and stored hashed.
- Admin and installer tokens are separate kinds. Each refresh endpoint accepts only its own kind (**F1**).

3.4. When a refresh returns 401, the dashboard clears its cache and goes to `/login` with "Your session ended. Sign in again." (**F27**). A network failure doesn't redirect.

3.5. Logging out ends **this device's** session only (**F34**). These end every session for the account:
- a password reset
- deactivation
- the dev "revoke sessions" action

## 4. Installer onboarding

4.1. **Register** with phone, name, city and pincode. Every new installer is **external**. Only a superadmin (Workers page) or a dev can mark someone as internal staff (**F3**).

4.2. **Sign in:**
- Phone, then an OTP by SMS.
- At most 3 sends per 10 minutes.
- Failed attempts are counted; at the limit, the code stops working.

4.3. **Verification steps:**
1. Upload an ID document.
2. An admin approves it.
3. Optionally, verify PAN.
4. Then optionally verify the bank account (both through Attestr).

4.4. **Approving an installer:**
- An ID document must have been uploaded (**F36**).
- The approver must be a superadmin, or a supervisor already mapped to that installer.
- The installer must be mapped to at least one **plain supervisor**. City ops, superadmins and devs can't be chosen (**F18**).
- Replacing the mapping is refused if an active job pairs the old supervisor with this installer (**F18**).
- Approval and mapping happen in one transaction.

4.5. **Only the ID approval gates work** (jobs, attendance, checklists). PAN and bank are information only (S4).

4.6. The web app sends an ID-approved installer straight to their jobs, whatever their PAN or bank status (**F24**).

4.7. Installers may delete their own KYC data. That resets ID approval.

## 5. People and mappings

5.1. Each installer is mapped to one or more plain supervisors. The mapping decides:
- who sees the installer,
- who can roster them,
- who can approve them.

5.2. Removing a mapping is refused while an active job pairs that supervisor and installer.

5.3. City ops are mapped to supervisors by a dev.

5.4. **Who sees installer KYC:**
- Superadmins and devs see the full PAN, account number and IFSC.
- Everyone else sees only the last 4 characters and the verified ticks. Masking happens on the server (**F2**).

## 6. Jobs

### 6.1 Creating a job
- A **manager** creates the job as `created`, and must choose a supervisor and optionally an installer.
- A **supervisor** creates it as `pending_approval`, with themselves as supervisor.
- The **Odoo CRM webhook** creates it as `pending_approval`, parked on a superadmin.

### 6.2 Rate
- The rate is optional. A job can be created, approved and started without one, and counts as ₹0 in payouts until it is set (owner, 2026-12-17).
- Supervisors set a rate by picking a **rate card**. They cannot type a rate, or change the type of a priced job without a card (**F5**).
- Managers (city ops included) can pick a rate card or type a custom rate.
- Incentive is set by managers (A13).

### 6.3 Status machine
`created` and `paused` mean the job hasn't started or is on hold.

```mermaid
stateDiagram-v2
  [*] --> pending_approval
  [*] --> created
  pending_approval --> created: manager approves (picks a real supervisor if owned by a manager, F37)
  pending_approval --> creation_rejected: manager rejects with reason
  created --> in_progress: supervisor starts it (today)
  paused --> in_progress: supervisor starts it (today)
  in_progress --> paused: pause, or the 00:00 IST overnight pause
  in_progress --> completed: supervisor closes (6.4)
  paused --> completed: supervisor closes (6.4, A10)
  completed --> in_progress: superadmin reopens, with reason (F12)
```

- Status changes **only** through these actions. Editing a job cannot change its status (**F4**).
- **Daily start (A7):** only a supervisor starts a job, and must start it again on each working day. A check-in never starts a job. Home offers "Start today's jobs" to start every eligible job in scope at once.
- **Man-days (A9):** the number of distinct installers who checked in, per day the job was started.
- Pause-today:
  - marks today as paused and removes today's roster rows;
  - keeps the status;
  - blocks every check-in for today, with or without a schedule entry (A11);
  - is refused once anyone has checked in.

### 6.4 Closing a job
Only the supervisor (or anyone in their scope) closes a job. Installers cannot.

The required documents depend on the job type:

| Job type | Needs |
|---|---|
| measurement, site_readiness, site_validation | Site report |
| grn | **One created GRN; no documents** (**F32**) |
| every other type (installation …) | Handover, NCR, project report |

A job can be closed from `in_progress` or `paused` (A10).

Other rules when closing:
- Unapproved checklist items do not block closing. They are listed as warnings.
- Closing releases the installer and deletes future roster rows.

### 6.5 After closing
A completed job is read-only for everyone (**F12**):
- installer checklist edits are refused
- uploads are refused
- a check-out report stays on the attendance row only

To change a closed job, a superadmin reopens it.

### 6.6 Deleting a job
A job can be deleted only when:
- its status is `pending_approval`, `created` or `creation_rejected`, and
- it has no attendance, invoice request or GRN.

Otherwise the API returns 409 "This job has work recorded. Close it instead." (**F13**).

### 6.7 Generated documents
- The NCR and project report are uploaded to S3 and attached to the job.
- If S3 fails, the PDF still downloads, and the dashboard warns that it was **not** attached (**F42**).

## 7. Attendance

### 7.1 Installer check-in
1. A **live front-camera selfie**: no upload, no stored draft (**F26**).
2. GPS location.
3. Optional notes (up to 500 characters).

### 7.2 Installer check-out
1. A site photo.
2. Optionally, a daily report: the installation form with up to 12 photos, or one report file for measurement, readiness and validation jobs.
3. GPS location.
4. Optional notes.

### 7.3 Visit selection
- The installer checks in against today's schedule entry for that job.
- A job that holds several entries today is one visit, marked on the first.
- Without a schedule entry, the installer must be directly assigned to the job. The installer app lists those jobs too (A8).

### 7.4 Which jobs allow check-in
- Check-in is allowed only on an `in_progress` job that a supervisor started today (A7, A12).
- `created`, `paused`, `pending_approval`, paused-today and closed jobs refuse it. The installer app says why and offers a call to the supervisor.

### 7.5 Geofence
The distance from the site is recorded and shown, and a warning appears when it is far. A check-in is **never** refused for distance (S5).

### 7.6 Time
- There is no time window and no cutoff. The system records the check-in and check-out times only.
- There is no "late" or "overdue report" status (**F31**).

### 7.7 Reports
- A report is never required. Days without one are shown as information only, never as overdue or as needing attention (A14).
- A check-out without one can get a report later. This works on manual and automatic check-outs (**F10**, **F44**).

### 7.8 Midnight close
- At 00:05 IST, every check-in still open from earlier days gets a closing row (`auto`).
- These rows show as **"Did not check out"** with no time, and do not count toward hours (**F10**).
- The sweep looks back 7 days. It decides whether a day is closed using the database key (installer, job, date, type). One bad row can't block the others (**F9**).

### 7.9 Supervisors
- A supervisor marks **present** with a photo and GPS. There is no check-out.
- Marking more than once a day is allowed.
- The mark is matched to the nearest `created`, `in_progress` or `paused` job in the supervisor's own scope (S8).

### 7.10 Superadmin "Mark for someone"
- Marks today, at the site pin, with a required reason and no photo. The mark is labelled as superadmin-marked.
- The installer's rules apply (**F17**):
  - the installer is ID-approved;
  - the installer is assigned or rostered on that job;
  - the job is `created` or `in_progress`;
  - no duplicate per installer, job, day and type;
  - check-out only after check-in.
- A supervisor can be marked present once per day this way.

### 7.11 Sunday
- Sunday work is always recorded. A request is filed automatically, or ahead of time.
- Managers approve or reject requests on a **separate "Sunday requests" page** (**F16**, A3).
- A rejected or still-pending Sunday is labelled **"Sunday: not approved"** or **"pending"** in the attendance view and the export.

### 7.12 Repeated or uncertain sends
- Sending the same attendance twice never makes a 500 or a duplicate. It returns the first result or a clear 409 (**F15**).
- The app treats a send as confirmed only when it can prove it (**F46**).

### 7.13 Export
- The deployment sheet lists rostered installers and supervisors per day.
- It includes the check-in and check-out times, "Did not check out", and the Sunday labels.

## 8. Roster

8.1. Supervisors (in scope) roster installers onto jobs by date and slot. A roster entry is valid only when:
- the installer is verified and mapped to the job's supervisor;
- the job is `created`, `in_progress` or `paused`;
- the date is not in the past and falls within the job's dates.

8.2. **No automatic rows (A8):** schedules are entered by supervisors. The form pre-fills the slot hours and the job's assigned installer. A directly assigned installer can work without a schedule entry (7.3).

8.3. **Deleting a visit:**
- The entry is removed; nothing refills it.
- A row with attendance can't be swapped, deleted or cleared. This includes supervisor rows.

8.4. **Moving an installer:** if they are already rostered elsewhere in that slot, the move must be confirmed.

8.5. **Slot hours:**
- Only a superadmin changes slot hours.
- The change applies to new rows only.

8.6. **WhatsApp to the customer:**
- No notice is sent while the job is paused or paused today.
- New visit: a notice, then a reminder. Each is sent at most once and is claimed before sending, so a failed send is not retried.
- Swapping the installer sends a fresh notice, because the notice names the installer and their phone (S22).

## 9. Checklists

9.1. Superadmins edit checklist templates. The edits are permanent (**F21**).

9.2. **The job-type → checklist mapping:**
- It is copied onto a job when the job is created.
- Changing the mapping updates only jobs in `pending_approval` or `created`. Running and completed jobs keep their checklists (**F38**).

9.3. **Installers** tick items, with a photo and a note. Uploading a filled-in paper PDF completes the whole checklist, and that stays visible after a reload (**F45**). If an installer edits an approved item, it goes back to pending.

9.4. **Supervisors** approve or reject items. They may also fill an item in themselves, with no installer evidence (S20).

9.5. Checklists are frozen once the job is completed (**F12**).

## 10. Materials

10.1. **Site requisite:**
- An admin or an installer looks up a sales order and its BOM, then submits a requisite. That creates an Odoo repair order.
- **Installers may look up any SO, including its customer details** (S21: a known and accepted risk).
- A repeated submit does not create a second repair order (**F20**).
- If Odoo fails, the requisite is marked failed and can be retried.

10.2. **Purchase orders:**
- Any admin can request one.
- A manager approves or rejects it. Approving creates the Odoo RFQ under a row lock.
- City ops can't approve their own PO or bill. Superadmins can (**F39**).
- The bill flow: request (when Odoo is in `purchase` and `to invoice`), then approve or reject.

10.3. **GRN:**
- An admin creates a GRN from an Odoo picking. One GRN per picking.
- Submitting it writes back to Odoo once. A repeated submit is a no-op (**F15**).
- A created GRN is enough to close a `grn` job (**F32**).

## 11. Money

11.1. **Rate cards:**
- Superadmins manage rate cards, by job type and location.
- A job copies its card's rate when the job is created or edited.

11.2. **Payout report (managers):**
- Formula: `rate × area` for completed jobs.
- With no area, the rate is a flat per-job price (`rate × 1`) (**F41**).
- The incentive is reported separately.

11.3. **Installer invoicing is removed everywhere** (**F40**):
- the request, approval and PDF routes;
- the dashboard's Billing section;
- the pending-invoices list;
- the invoice waiting counts.

Existing `invoice_requests` data is kept.

11.4. Job rates are visible to external installers only.

## 12. Admin dashboard conventions

12.1. Role checks live on the server. The UI hides what a role can't do, but routes still check.

12.2. Every API-backed screen shows loading, empty, error and partial-data states (**F30**).

12.3. Approvals refresh the sidebar "waiting" badges straight away (**F28**).

12.4. Errors from file downloads show the server's message (**F29**).

## 13. Installer web app conventions

13.1. Routing:
- Logged out: sent to `/login`.
- Logged in but not ID-approved: sent to `/verification`.
- Otherwise: their jobs (**F24**).

13.2. The Today card and job page offer check-in only when the visit can actually be checked into (**F25**).

13.3. Sunday wording: "Sunday work is reviewed by your supervisor." The day is the IST date (**F43**).

13.4. Drafts:
- Site photo, report and notes drafts are kept per date.
- They are cleared on success, on logout and on account change.
- The selfie is never stored (**F26**).

## 14. Open items for the owner (config, not code)

- **F33:** Check the API access log. If every client IP is `172.x` or `127.x`, set `TRUSTED_PROXY_HOSTS` to the Docker gateway. Otherwise the login rate limits are shared by every visitor.
- **F23:** Prod mode is correctly on today. A start-up guard is optional.
