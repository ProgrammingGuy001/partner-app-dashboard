# Flow map: partner-app-dashboard

Scope: the API (`app/`), the admin dashboard (`admin_dashboard/`) and the installer web app (`partnerfrontend/`). The Expo mobile app is out of scope.

Paths are repo-relative. Line numbers are as of commit `d8c539d`.

Status: Phase 1 draft. The map was built by reading the code. It has not been confirmed with the product owner.

## 0. System overview

```mermaid
flowchart LR
  subgraph Actors
    IP[Installer / IP]
    SUP[Supervisor]
    CO[City ops]
    SA[Superadmin]
    DEV[Dev]
    CUST[Customer]
  end
  PF[partnerfrontend<br/>React web] -->|/api/v1/* + /dashboard/roster<br/>IP cookies| API
  AD[admin_dashboard<br/>React + TS] -->|/auth /jobs /admin /team /dev ...<br/>admin cookies| API
  IP --> PF
  SUP & CO & SA & DEV --> AD
  API[(FastAPI app/main.py)] --> PG[(Postgres)]
  API --> S3[(S3)]
  API --> KC[Keycloak / centralauth]
  API --> ODOO[Odoo XML-RPC]
  API --> RML[RML SMS OTP]
  API --> ATT[Attestr PAN / bank]
  API --> INT[Interakt WhatsApp]
  API --> OLA[Ola Maps / Nominatim]
  INT -->|webhook status| API
  ODOO -->|CRM lead webhook| API
  INT --> CUST
  SCHED[APScheduler in-process<br/>+ PG LISTEN thread] --> API
```

**Actors**

| Actor | App | Identity | Role flag |
|---|---|---|---|
| Installer (IP) | partnerfrontend, expo | phone + OTP, `sub` = ip id | `ip_user`; `is_internal` splits staff from external |
| Supervisor | admin dashboard | email + password or Google SSO, `sub` = email | no flag |
| City ops | admin dashboard | same | `is_city_ops`; scoped to mapped supervisors |
| Superadmin | admin dashboard | same | `is_superadmin` |
| Dev | admin dashboard | same | `is_dev` (also superadmin) |
| Customer | none | — | gets WhatsApp visit notices |
| Odoo CRM, Interakt | webhooks | shared secret | — |

**Scope helpers** (`app/utils/admin_scope.py`):
- `is_global` = superadmin or dev (`:8`)
- `is_manager` = global or city ops (`:12`)
- `supervisor_ids` returns `None` for global users (they see everything), the mapped supervisors for city ops, and `[self]` for everyone else (`:16`)

---

## 1. Platform: boot, middleware, background jobs

```mermaid
flowchart TD
  boot[lifespan app/main.py:54] --> mig[upgrade_to_head utils/migrate.py:61<br/>fail = no start]
  mig --> seed[sync_checklist_templates + seed_dev_account<br/>main.py:66-73]
  seed --> sch[scheduler.start core/scheduler.py]
  sch --> lis[start_visit_listener PG LISTEN roster_visit]
  sch --> j1[00:05 IST auto check-out<br/>services/attendance_autoclose.py]
  sch --> j2[every 5 min visit notifications<br/>services/visit_notifications.py]
  sch --> j3[00:15 IST + boot: extend open-job rosters<br/>crud/job.py:1543]
  req[request] --> PX[ProxyHeaders] --> GZ[GZip] --> CORS --> CSRF[Origin check on mutations<br/>main.py:130] --> PT[ProcessTime] --> R[routers]
```

- **Rate limits:** slowapi, in memory, keyed by client IP (`utils/rate_limiter.py`).
- **Scheduler:** there is no leader lock, so every process or replica runs every job.
- **Default environment:** `ENVIRONMENT` defaults to `test` (`config.py:52`). In test mode cookies are not Secure, `/docs` is exposed, and SMS sending is a no-op that still reports success.

## 2. Admin auth (password + Google SSO)

```mermaid
sequenceDiagram
  participant U as Admin browser
  participant D as admin_dashboard Login.tsx
  participant A as API /auth
  participant K as Keycloak (centralauth)
  U->>D: open /login
  D->>A: GET /auth/hub/enabled
  alt Google
    U->>A: GET /auth/hub/start (signed hub_flow cookie: PKCE, state, nonce)
    A->>K: redirect authorize
    K->>A: /auth/hub/callback?code
    A->>K: token exchange, JWKS verify, check hd domain
    A->>A: hub.sign_in: link by sso_sub, then workspace_email, then email; overwrite role flags
    A->>U: session cookies (access <= 5 min, refresh holds sealed KC token), redirect /dashboard
  else Password
    D->>A: POST /auth/login (5/min)
    A->>U: session cookies
  end
  U->>A: any call returns 401, so POST /auth/refresh-token
  A->>K: if kc claim: refresh at Keycloak (fail closed: 401 or 503)
  A->>U: rotated tokens (single-use refresh, hashed in refresh_tokens)
```

- **Session expiry on the client:** `admin_dashboard/src/api/axios.ts:65-96` refreshes once, but there is no global redirect when the refresh fails. Pages show their own error, and `ProtectedRoute` redirects only when `['auth','user']` refetches (`App.tsx:47-82`).
- **Logout** revokes every refresh token for that email, so every device is signed out (`routes/auth.py:285`).
- **Password reset** has two paths: `/auth/admin/reset-password` (by email) and `/team/{id}/reset-password`.

## 3. Installer onboarding and auth

```mermaid
stateDiagram-v2
  [*] --> Registered: POST /api/v1/auth/register
  Registered --> PhoneVerified: OTP verify (/login, /verify-otp)
  PhoneVerified --> IdUploaded: POST /verification/verify_document (media_documents id_document_pending_review)
  IdUploaded --> IdApproved: admin POST /admin/verify-ip/{phone} (needs a mapped supervisor)
  IdApproved --> PanVerified: POST /verification/pan (Attestr)
  PanVerified --> BankVerified: POST /verification/bank (Attestr)
  IdApproved --> Registered: DELETE /verification/data (self wipe)
  note right of IdApproved: get_fully_verified_user = is_verified AND is_id_verified, which unlocks jobs and attendance
```

| Gate | API | Web |
|---|---|---|
| Jobs, attendance, checklist | `get_fully_verified_user` (`app/api/deps.py:89`) | `PrivateRoute` + `isAccountReady` = `is_id_verified` (`partnerfrontend/src/utils/account.js:3`) |
| `/login` redirect | — | `PublicRoute` wants all 4 flags (`partnerfrontend/src/routes/PublicRoute.jsx:17-29`), so it disagrees with `PrivateRoute` |
| Payouts | PAN + bank | no payouts UI exists |

Web session handling (`partnerfrontend/src/api/axiosConfig.js`):
- Cookies plus a single shared refresh.
- If the refresh returns 401, the user is logged out.
- If the refresh fails on the network, the user sees "could not reconnect".

## 4. People, roles, mappings

```mermaid
flowchart LR
  DEV -->|/dev/users CRUD, roles, revoke sessions, delete accounts| ADMIN[admin rows]
  DEV -->|/dev/users/id/supervisors| COMAP[city_ops_supervisors]
  MGR[Manager] -->|/team create, activate, reset pw| ADMIN
  MGR -->|PUT /admin/admin-users/id/ips<br/>POST /admin/ips/id/assign-admins| MAP[ip_user_admin_assignments]
  SUPx[Supervisor in scope or superadmin] -->|POST /admin/verify-ip/phone| IPROW[ip_user.is_id_verified = true]
  KC[Keycloak roles] -->|every SSO sign-in and refresh overwrites| ADMIN
```

- An installer's supervisor mapping controls which supervisor sees them, who can roster them and who can approve them.
- Removing a mapping is blocked if an active job pairs that supervisor with that installer (`routes/approval.py:183-194`). Approving an installer does not run this check (`:295`).

## 5. Jobs

```mermaid
stateDiagram-v2
  [*] --> pending_approval: supervisor creates / CRM webhook
  [*] --> created: manager creates
  pending_approval --> created: manager approve-creation
  pending_approval --> creation_rejected: manager reject (reason)
  created --> in_progress: start (supervisor scope) or IP check-in or superadmin mark-for
  paused --> in_progress: start or IP check-in
  in_progress --> paused: pause (deletes future roster rows)
  in_progress --> completed: supervisor finish (closure docs required, releases IP, deletes future roster)
  creation_rejected --> [*]
  completed --> [*]
  note right of in_progress: pause-today sets paused_on, keeps status, deletes today's roster, refused after any check-in
  note left of created: manager PUT /jobs/{id} can set ANY status (crud/job.py:898-914), bypassing this machine
```

- **Closure documents** (`app/utils/job_documents.py:52-60`):
  - measurement, site_readiness and site_validation need a site report
  - every other type needs handover, NCR and project report
  - `grn` jobs also need a submitted SiteGRN
- **Closing** is done by the supervisor only (`crud/job.py:finish_job`). The installer finish and upload routes return 403.
- **Side effects of create:**
  - customer upsert
  - checklists copied from the job-type mapping
  - default roster rows
  - status log entry
  - Nominatim pin lookup (synchronous)
- **Admin UI:**
  - Jobs and Dashboard: create, edit, approve, reject, start, pause, pause-today, close (`CloseJobDialog`)
  - JobWorkspace and JobActionsModal: checklist review, files, billing
- **Installer UI:** `JobDetailPage` shows the checklist and check-in/check-out links, plus "tell your supervisor when done".

## 6. Checklists

```mermaid
flowchart LR
  XLS[workbook] -->|boot sync overwrites| TPL[checklists + items]
  SA[superadmin] -->|/checklists CRUD| TPL
  SA -->|PUT /checklists/job-types/type| MAPJT[job-type to checklist mapping]
  MAPJT -->|on job create| JCL[jobs_checklists]
  IP -->|PUT items/id/status checked, comment, photo| ST[item status, review_status=pending]
  IP -->|upload paper PDF| DONE[completed_by_pdf]
  SUP -->|approve / reject item| ST
  ST -->|IP edits an approved item| ST
```

- Unapproved items do not block closing a job. They are listed as warnings.
- The installer web app shows the checklist only while the job is `in_progress`.

## 7. Attendance

```mermaid
sequenceDiagram
  participant I as Installer (web)
  participant A as API
  I->>A: GET /dashboard/roster today (pick visit)
  Note over I: check-in = live selfie (getUserMedia) then location + notes<br/>check-out = site photo, optional report, location + notes
  I->>A: POST /api/v1/dashboard/attendance (multipart)
  A->>A: roster entry belongs to IP and is today? first slot of a two-slot day?
  A->>A: check-in only if job is created, paused or in_progress; duplicate check
  A->>A: geofence recorded, never enforced; Sunday: auto-file a pending request
  A->>A: S3 photo / report; site-report types become the job closure link
  A->>A: insert daily_attendance; check-in auto-starts a created or paused job
  A-->>I: warnings[] (far from site, Sunday, no report, checklist pending)
  Note over A: 00:05 IST auto check-out for open check-ins (checkout_source=auto)
```

| Who | How | Endpoint |
|---|---|---|
| Installer | selfie + GPS, optional report | `POST /api/v1/dashboard/attendance` (`app/api/v1/attendance.py:89`) |
| Supervisor, city ops, dev | photo + GPS, matched to the nearest pinned job, no check-out | `POST /admin/my-attendance` (`app/routes/approval.py:754`) |
| Superadmin on someone's behalf | site pin, reason, no photo, `marked_by_admin_id` | `POST /admin/attendance/mark-for` (`approval.py:882`) |
| Sunday | auto-files a request; a manager approves or rejects, which has no effect on the record | `routes/sunday_work_request.py` |
| Reports | missing or overdue reports: installer view uses slot end + 30 min; admin view uses 19:00 | `attendance.py:456`, `approval.py:606` |
| Export | rostered deployment sheet XLSX | `GET /admin/attendance/export`, `services/attendance_export.py` |

## 8. Roster and visit notifications

```mermaid
flowchart TD
  JOB[job create / sync] -->|fill_job_roster_defaults<br/>installation=both slots, else nearest slot<br/>open-ended = 42 days| RE[job_roster_entries]
  NIGHT[00:15 IST extend] --> RE
  ADM[supervisor scope] -->|POST/PUT/DELETE /admin/roster/entries<br/>POST /admin/roster/clear| RE
  SA[superadmin] -->|PUT /admin/roster/slots/n| SLOTS[slot hours, new rows only]
  RE -->|INSERT or IP change fires PG NOTIFY| LIS[visit_listener]
  LIS --> NOTE[claim notified_at, then Interakt WhatsApp to customer]
  CRON5[every 5 min] --> NOTE
  INTWH[Interakt webhook] -->|notified_status / reminder_status| RE
  RE -->|today| IPAPP[installer TodayCard and attendance]
```

- A roster row that has attendance cannot be swapped, deleted or cleared.
- When a job is already rostered for that day and slot, the supervisor has to confirm the move (`move_from_conflict`).

## 9. Materials: requisite, BOM, PO, GRN

```mermaid
flowchart LR
  SUP[admin] -->|SO lookup, BOM, POST /bom/submit| REQ[so_detail + site_requisite]
  REQ -->|commit then Odoo repair order, sync key| ODOO[(Odoo)]
  REQ -.fail.-> RETRY[odoo_sync_status=failed, retry-sync]
  ADM[any admin] -->|POST /admin/purchase-orders| PO[pending]
  PO -->|manager approve, row lock, create Odoo RFQ| APP[approved]
  PO -->|reject with reason| REJ[rejected]
  APP -->|request bill: Odoo state purchase + to invoice| BILL[bill pending]
  BILL -->|approve / reject| BILLD[bill approved / rejected]
  ADM -->|GRN lookup + create from Odoo picking| GRN[pending]
  GRN -->|submit, Odoo writeback errors swallowed| GRNS[submitted]
  GRNS -->|required to close a grn-type job| JOB[job finish]
```

## 10. Money: rates, payouts, invoices

```mermaid
flowchart LR
  SA[superadmin] -->|POST /job-rates type+location| RATE[job_rates]
  RATE -->|picked on job| JR[job.rate]
  JR -->|rate x area, completed jobs| PAY[analytics payout, manager only]
  EXTIP[external IP] -->|POST invoice-request| INV[pending, one per job]
  ADM[admin] -->|POST invoice-request| INV
  INV -->|manager approve, not the requester| INVA[approved, invoice download]
  INV -->|reject| INVR[rejected]
```

## 11. Documents

```mermaid
flowchart LR
  ADM -->|POST /jobs/id/documents/project-ncr, project-report| GEN[render PDF]
  GEN --> S3 --> MD[MediaDocument job_completion + job link]
  ADM -->|/jobs/documents/monthly, ncr| DL[download only]
  IP -->|check-out report| MD
  ADM -->|POST /jobs/upload-file| MD
  MD -->|finish_job checks slots| JOB[close]
```

## 12. Client apps at a glance

**admin_dashboard** (`admin_dashboard/src/App.tsx:116-148`):
- Every page is lazy-loaded.
- The only route guard is `ProtectedRoute`, which checks you are logged in. Role checks happen inside each page.
- Pages: Dashboard, Jobs, JobWorkspace, JobHistory, Workers, Mappings, Checklists, BOM, Site requisite (3 steps), Attendance, Roster, Site GRN, Purchase orders, Document automation, Profile, Team, Dev.

**partnerfrontend** (`partnerfrontend/src/routes/AppRoutes.jsx`):
- Routes: `/register`, `/login`, `/verify-otp`, `/verification`, `/dashboard`, `/dashboard/jobs/:id`, the checklist, `/attendance`.
- There are no profile, payouts or schedule screens.
- Attendance drafts are kept in sessionStorage, and the photo in IndexedDB.
