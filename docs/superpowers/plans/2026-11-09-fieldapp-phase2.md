# Field App Phase 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Self-marked, geofenced attendance for IPs, supervisors and managers (At site / Working at EC / Leave), manager-maintained EC locations, and the IPs screen (team status today + add external IP), on top of the Phase 1 `fieldapi`/`fieldapp` branch.

**Architecture:** No new tables: `ec_locations` and `field_attendance` already exist (`app/model/field.py`, migration 0015). `fieldapi` gains three routers (`ec_locations`, `attendance`, and `POST /ips/external`) plus one small service module for fence maths and "which sites may this caller mark at". `fieldapp` gains an Attendance page (mark form + 14-day history + team list), an IPs page (team list + add external IP dialog) and a manager-only EC locations page. GPS comes from `navigator.geolocation`; the selfie from `<input type="file" accept="image/*" capture="user">`; the photo is validated and stored with the same `read_validated_upload` + `async_upload_file_to_s3` pair the old attendance API uses.

**Tech Stack:** FastAPI, SQLAlchemy 2, pytest (SQLite). Vite 7, React 19, TypeScript, Tailwind v4, shadcn (new-york, Lucide), TanStack Query v5, react-router-dom v7, react-hook-form + zod v4, axios, react-leaflet, sonner, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-06-fieldapp-design.md` (sections "Attendance", "IPs", "EC locations (manager)", "Error handling", "Testing").

## Global Constraints

- Modula tokens only: never add hex colours or Tailwind palette classes (`bg-blue-500` etc.). Use `StatusBadge` tones (`success | warning | danger | info | neutral`) for status colour; the text label always carries the meaning.
- Every API-backed screen renders loading (Skeleton via `LoadingList`), empty (`EmptyState`), error (`ErrorState` with retry) and partial-data (`PartialBanner`) states. These live in `fieldapp/src/components/QueryState.tsx`.
- Phone numbers: `app.schemas.ip.normalize_phone_number` (returns `91XXXXXXXXXX`, raises `ValueError`).
- Dates are IST: backend `app.utils.attendance_policy.now_ist().date()`; frontend `todayISO()` from `fieldapp/src/lib/dailyGate.ts`.
- `fieldapi` never defines a table; models live in `app/model/`. No migration in this phase.
- Cookie-only auth (`fieldapi/deps.py`); never add an Authorization header path.
- Tests use `as_user(client, cookies)` from `fieldapi/tests/conftest.py`, never per-request `cookies=`.
- No manual coordinates for attendance: the fence is the point. GPS failure explains and offers retry only.
- No new npm dependencies. Camera via `<input type="file" accept="image/*" capture="user">`; GPS via `navigator.geolocation`.
- Run backend tests from the repo root: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`.
- Run frontend checks from `fieldapp/`: `npm run build && npm run lint && npx vitest run` — all exit 0.
- Commit after every task with explicit `git add` paths. Commit messages end with `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.

---

## File structure

**Backend (`fieldapi/`)**
- `fieldapi/schemas.py` — add `ECLocationIn`, `ECLocationOut`, `AttendanceRecord`, `AttendanceSummary`, `AttendanceSite`, `TeamMember`, `ExternalIPCreate`.
- `fieldapi/deps.py` — add `require_manager`.
- `fieldapi/services/attendance.py` — `subject_of`, `record_for`, `active_jobs_for`, `check_fence`, `to_records`.
- `fieldapi/routers/ec_locations.py` — `GET`, `POST`, `PUT /{id}`.
- `fieldapi/routers/attendance.py` — `GET ""` (mine), `GET /sites`, `GET /team`, `POST ""` (mark, multipart).
- `fieldapi/routers/ips.py` — add `POST /external`.
- `fieldapi/main.py` — register the two new routers.
- `fieldapi/tests/conftest.py` — add `make_job`, `activate`, `make_ec`, `photo`, `today`.
- `fieldapi/tests/test_ec_locations.py`, `fieldapi/tests/test_attendance.py`, `fieldapi/tests/test_team.py`; extend `test_ips.py`.
- `fieldapi/README.md` — endpoint table additions.

**Frontend (`fieldapp/src/`)**
- `api/types.ts` — attendance / EC / team types.
- `api/attendance.ts`, `api/ec.ts`; `api/ips.ts` gains `addExternal`.
- `lib/attendance.ts` (+ `lib/attendance.test.ts`) — status meta, `missingForMark`, `buildMarkForm`, `fenceError`, `dayRows`.
- `lib/geolocation.ts` — `getFix()`.
- `components/attendance/MarkForm.tsx` — the three-mode form.
- `components/TeamList.tsx` — IP status list shared by Attendance and IPs.
- `pages/Attendance.tsx`, `pages/IPs.tsx`, `pages/ECLocations.tsx`.
- `components/AppShell.tsx` — add `ManagerOnly`; `components/nav.ts` — manager gets "EC locations"; `App.tsx` — routes.

---

### Task 1: Backend schemas, `require_manager`, attendance service, test helpers

**Files:**
- Modify: `fieldapi/schemas.py` (append at end)
- Modify: `fieldapi/deps.py` (append at end)
- Create: `fieldapi/services/attendance.py`
- Modify: `fieldapi/tests/conftest.py` (append at end)
- Test: `fieldapi/tests/test_attendance_service.py`

**Interfaces:**
- Consumes: `Principal` (`fieldapi/deps.py`), `JobActiveDay`, `ECLocation`, `FieldAttendance` (`app/model/field.py`), `distance_meters`, `DEFAULT_GEOFENCE_RADIUS_M` (`app/utils/geo.py`).
- Produces: `subject_of(p) -> tuple[str, int]`; `record_for(db, subject_type, subject_id, work_date) -> FieldAttendance | None`; `active_jobs_for(db, p, work_date) -> list[Job]`; `check_fence(target_lat, target_lon, radius, lat, lon) -> tuple[float, int]`; `to_records(db, rows) -> list[AttendanceRecord]`; `require_manager` dependency; conftest helpers `make_job(db, sup, lat=19.0, lon=72.0, ip=None, status="in_progress", radius=100, name="Acme")`, `activate(db, job, sup, work_date=None)`, `make_ec(db, name="Andheri EC", lat=19.1, lon=72.8, radius=100, active=True)`, `photo()`, `today()`.

- [ ] **Step 1: Append schemas**

Append to `fieldapi/schemas.py` (add `from datetime import date, datetime` at the top, replacing the existing `from datetime import date`):

```python
class ECLocationIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    radius_m: int = Field(default=100, ge=10, le=5000)
    is_active: bool = True


class ECLocationOut(ECLocationIn):
    id: int

    model_config = ConfigDict(from_attributes=True)


AttendanceMode = Literal["site", "ec", "leave"]


class AttendanceRecord(BaseModel):
    id: int
    work_date: date
    mode: AttendanceMode
    job_id: Optional[int] = None
    ec_id: Optional[int] = None
    site_name: Optional[str] = None  # customer name for a site, EC name for an EC
    distance_m: Optional[float] = None
    photo_url: Optional[str] = None
    created_at: Optional[datetime] = None


class AttendanceSummary(BaseModel):
    work_date: date
    today: Optional[AttendanceRecord] = None
    history: list[AttendanceRecord]


class AttendanceSite(BaseModel):
    job_id: int
    customer_name: Optional[str] = None
    city: Optional[str] = None
    has_location: bool


class TeamMember(BaseModel):
    ip_id: int
    name: str
    phone_number: str
    is_internal: bool
    is_id_verified: bool
    status: Literal["site", "ec", "leave", "absent"]
    site_name: Optional[str] = None
    marked_at: Optional[datetime] = None


class ExternalIPCreate(PhoneLogin):
    name: str = Field(min_length=1, max_length=120)
```

- [ ] **Step 2: Append `require_manager` to `fieldapi/deps.py`**

```python
def require_manager(p: Principal = Depends(require_staff)) -> Principal:
    if p.kind != "manager":
        raise HTTPException(status_code=403, detail="Managers only")
    return p
```

- [ ] **Step 3: Append test helpers to `fieldapi/tests/conftest.py`**

Add imports at the top:

```python
from datetime import date

from app.model.field import ECLocation, JobActiveDay
from app.model.job import Customer, Job
from app.utils.attendance_policy import now_ist
```

Append:

```python
PNG = b"\x89PNG\r\n\x1a\n" + bytes(32)


def photo() -> dict:
    """A multipart `files=` payload that passes the PNG signature check."""
    return {"photo": ("selfie.png", PNG, "image/png")}


def today() -> date:
    return now_ist().date()


def make_job(db: Session, sup: User, lat=19.0, lon=72.0, ip: IP | None = None, status="in_progress", radius=100, name="Acme") -> Job:
    c = Customer(name=name, city="Mumbai", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(
        customer_id=c.id, admin_assigned=sup.id, job_type="installation", status=status,
        latitude=lat, longitude=lon, geofence_radius=radius, assigned_ip_id=ip.id if ip else None,
    )
    db.add(j)
    db.commit()
    return j


def activate(db: Session, job: Job, sup: User, work_date: date | None = None) -> None:
    db.add(JobActiveDay(job_id=job.id, work_date=work_date or today(), supervisor_id=sup.id))
    db.commit()


def make_ec(db: Session, name="Andheri EC", lat=19.1, lon=72.8, radius=100, active=True) -> ECLocation:
    e = ECLocation(name=name, latitude=lat, longitude=lon, radius_m=radius, is_active=active)
    db.add(e)
    db.commit()
    return e
```

- [ ] **Step 4: Write the failing service tests**

`fieldapi/tests/test_attendance_service.py`:

```python
from fieldapi.deps import Principal
from fieldapi.services.attendance import active_jobs_for, check_fence, subject_of, to_records
from fieldapi.tests.conftest import activate, make_ec, make_ip, make_job, make_supervisor, today
from app.model.field import FieldAttendance


def test_check_fence_uses_default_radius_when_missing():
    distance, radius = check_fence(19.0, 72.0, None, 19.0003, 72.0)
    assert radius == 100
    assert 30 < distance < 40


def test_check_fence_zero_radius_falls_back_to_default():
    assert check_fence(19.0, 72.0, 0, 19.0, 72.0)[1] == 100


def test_subject_of_maps_kinds(db):
    sup = make_supervisor(db)
    ip = make_ip(db)
    assert subject_of(Principal(kind="supervisor", user=sup, supervisor_ids=[sup.id])) == ("admin", sup.id)
    assert subject_of(Principal(kind="ip", user=ip, supervisor_ids=None)) == ("ip", ip.id)


def test_active_jobs_for_ip_is_assigned_and_active_only(db):
    sup = make_supervisor(db)
    ip, other = make_ip(db, "919000000001", supervisor=sup), make_ip(db, "919000000002", supervisor=sup)
    mine_active = make_job(db, sup, ip=ip)
    make_job(db, sup, ip=ip)  # not active
    theirs_active = make_job(db, sup, ip=other)
    activate(db, mine_active, sup)
    activate(db, theirs_active, sup)
    p = Principal(kind="ip", user=ip, supervisor_ids=None)
    assert [j.id for j in active_jobs_for(db, p, today())] == [mine_active.id]


def test_active_jobs_for_supervisor_is_own_active_only(db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    mine, theirs = make_job(db, sup), make_job(db, other)
    activate(db, mine, sup)
    activate(db, theirs, other)
    p = Principal(kind="supervisor", user=sup, supervisor_ids=[sup.id])
    assert [j.id for j in active_jobs_for(db, p, today())] == [mine.id]


def test_to_records_names_site_and_ec(db):
    sup = make_supervisor(db)
    job = make_job(db, sup, name="Bluebird Villa")
    ec = make_ec(db, name="Thane EC")
    rows = [
        FieldAttendance(subject_type="admin", subject_id=sup.id, work_date=today(), mode="site", job_id=job.id),
        FieldAttendance(subject_type="ip", subject_id=1, work_date=today(), mode="ec", ec_id=ec.id),
        FieldAttendance(subject_type="ip", subject_id=2, work_date=today(), mode="leave"),
    ]
    db.add_all(rows)
    db.commit()
    recs = to_records(db, rows)
    assert [r.site_name for r in recs] == ["Bluebird Villa", "Thane EC", None]
    assert [r.mode for r in recs] == ["site", "ec", "leave"]
```

- [ ] **Step 5: Run to verify failure**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests/test_attendance_service.py -q`
Expected: FAIL with `ModuleNotFoundError: No module named 'fieldapi.services.attendance'`

- [ ] **Step 6: Create `fieldapi/services/attendance.py`**

```python
"""Attendance helpers shared by the attendance router, the team view and (Phase 3) the roster."""

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.model.field import ECLocation, FieldAttendance, JobActiveDay
from app.model.job import Job
from app.utils.geo import DEFAULT_GEOFENCE_RADIUS_M, distance_meters
from fieldapi.deps import Principal
from fieldapi.schemas import AttendanceRecord


def subject_of(p: Principal) -> tuple[str, int]:
    """field_attendance stores who marked: ('ip', ip_user.id) or ('admin', admin.id)."""
    return ("ip" if p.kind == "ip" else "admin", p.id)


def record_for(db: Session, subject_type: str, subject_id: int, work_date: date) -> FieldAttendance | None:
    return db.scalar(
        select(FieldAttendance).where(
            FieldAttendance.subject_type == subject_type,
            FieldAttendance.subject_id == subject_id,
            FieldAttendance.work_date == work_date,
        )
    )


def active_jobs_for(db: Session, p: Principal, work_date: date) -> list[Job]:
    """Jobs the caller may mark 'at site' for: declared active that day, and theirs.
    IP: assigned to them. Supervisor: their own. Manager: every job in scope."""
    stmt = (
        select(Job)
        .options(selectinload(Job.customer))
        .join(JobActiveDay, JobActiveDay.job_id == Job.id)
        .where(JobActiveDay.work_date == work_date)
    )
    if p.kind == "ip":
        stmt = stmt.where(Job.assigned_ip_id == p.id)
    elif p.supervisor_ids is not None:
        stmt = stmt.where(Job.admin_assigned.in_(p.supervisor_ids))
    return list(db.scalars(stmt.order_by(Job.id.desc())).unique())


def check_fence(target_lat: float, target_lon: float, radius: int | None, lat: float, lon: float) -> tuple[float, int]:
    """(distance_m, radius_m) of a fix against a pin. Radius falls back like app.utils.geo does."""
    radius_m = radius if radius and radius > 0 else DEFAULT_GEOFENCE_RADIUS_M
    return round(distance_meters(lat, lon, target_lat, target_lon), 1), radius_m


def to_records(db: Session, rows: list[FieldAttendance]) -> list[AttendanceRecord]:
    job_ids = {r.job_id for r in rows if r.job_id is not None}
    ec_ids = {r.ec_id for r in rows if r.ec_id is not None}
    jobs = {j.id: j for j in db.scalars(select(Job).options(selectinload(Job.customer)).where(Job.id.in_(job_ids)))} if job_ids else {}
    ecs = {e.id: e for e in db.scalars(select(ECLocation).where(ECLocation.id.in_(ec_ids)))} if ec_ids else {}

    def name(r: FieldAttendance) -> str | None:
        if r.mode == "site":
            j = jobs.get(r.job_id)
            return (j.customer.name if j and j.customer else None) or f"Job #{r.job_id}"
        if r.mode == "ec":
            e = ecs.get(r.ec_id)
            return e.name if e else None
        return None

    return [
        AttendanceRecord(
            id=r.id, work_date=r.work_date, mode=r.mode, job_id=r.job_id, ec_id=r.ec_id, site_name=name(r),
            distance_m=r.distance_m, photo_url=r.photo_url, created_at=r.created_at,
        )
        for r in rows
    ]
```

- [ ] **Step 7: Run to verify pass**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`
Expected: all pass (68 existing + 6 new).

- [ ] **Step 8: Commit**

```bash
git add fieldapi/schemas.py fieldapi/deps.py fieldapi/services/attendance.py fieldapi/tests/conftest.py fieldapi/tests/test_attendance_service.py
git commit -m "feat(fieldapi): attendance schemas, fence maths and site visibility helpers

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: EC locations router

**Files:**
- Create: `fieldapi/routers/ec_locations.py`
- Modify: `fieldapi/main.py` (import + `include_router`)
- Test: `fieldapi/tests/test_ec_locations.py`

**Interfaces:**
- Consumes: `ECLocationIn`, `ECLocationOut` (Task 1), `require_manager` (Task 1), `current_principal`.
- Produces: `GET /field/ec-locations?include_inactive=` (any signed-in user; only managers may include inactive), `POST /field/ec-locations` (manager, 201), `PUT /field/ec-locations/{id}` (manager).

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_ec_locations.py`:

```python
from fieldapi.tests.conftest import admin_cookie, as_user, ip_cookie, make_ec, make_ip, make_manager, make_supervisor

BODY = {"name": "Powai EC", "latitude": 19.12, "longitude": 72.9, "radius_m": 150, "is_active": True}


def test_anyone_signed_in_lists_active_ecs_only(client, db):
    ip = make_ip(db)
    active, inactive = make_ec(db), make_ec(db, name="Old EC", active=False)
    as_user(client, ip_cookie(ip.id))
    assert [e["id"] for e in client.get("/field/ec-locations").json()] == [active.id]
    as_user(client, ip_cookie(ip.id))
    assert [e["id"] for e in client.get("/field/ec-locations?include_inactive=true").json()] == [active.id]
    assert inactive.is_active is False


def test_manager_can_include_inactive(client, db):
    boss = make_manager(db)
    make_ec(db), make_ec(db, name="Old EC", active=False)
    as_user(client, admin_cookie(boss.email))
    assert len(client.get("/field/ec-locations?include_inactive=true").json()) == 2


def test_supervisor_cannot_create(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/ec-locations", json=BODY).status_code == 403


def test_manager_creates_and_updates(client, db):
    boss = make_manager(db)
    as_user(client, admin_cookie(boss.email))
    r = client.post("/field/ec-locations", json=BODY)
    assert r.status_code == 201
    ec_id = r.json()["id"]
    as_user(client, admin_cookie(boss.email))
    r = client.put(f"/field/ec-locations/{ec_id}", json={**BODY, "name": "Powai EC 2", "is_active": False})
    assert r.status_code == 200 and r.json()["name"] == "Powai EC 2" and r.json()["is_active"] is False
    as_user(client, admin_cookie(boss.email))
    assert client.put("/field/ec-locations/9999", json=BODY).status_code == 404


def test_radius_bounds_are_validated(client, db):
    boss = make_manager(db)
    as_user(client, admin_cookie(boss.email))
    assert client.post("/field/ec-locations", json={**BODY, "radius_m": 5}).status_code == 422
```

- [ ] **Step 2: Run to verify failure**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests/test_ec_locations.py -q`
Expected: FAIL with 404s (route missing).

- [ ] **Step 3: Create the router**

`fieldapi/routers/ec_locations.py`:

```python
"""Experience-centre locations: anyone may list active ones (to mark attendance), managers maintain them."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.model.field import ECLocation
from fieldapi.deps import Principal, current_principal, require_manager
from fieldapi.schemas import ECLocationIn, ECLocationOut

router = APIRouter()


@router.get("", response_model=list[ECLocationOut])
def list_ecs(include_inactive: bool = False, p: Principal = Depends(current_principal), db: Session = Depends(get_db)):
    stmt = select(ECLocation).order_by(ECLocation.name)
    if not (include_inactive and p.kind == "manager"):
        stmt = stmt.where(ECLocation.is_active.is_(True))
    return list(db.scalars(stmt))


@router.post("", response_model=ECLocationOut, status_code=201)
def create_ec(body: ECLocationIn, _: Principal = Depends(require_manager), db: Session = Depends(get_db)):
    row = ECLocation(**body.model_dump())
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.put("/{ec_id}", response_model=ECLocationOut)
def update_ec(ec_id: int, body: ECLocationIn, _: Principal = Depends(require_manager), db: Session = Depends(get_db)):
    row = db.get(ECLocation, ec_id)
    if row is None:
        raise HTTPException(status_code=404, detail="EC location not found")
    for key, value in body.model_dump().items():
        setattr(row, key, value)
    db.commit()
    db.refresh(row)
    return row
```

In `fieldapi/main.py` change the routers import to `from fieldapi.routers import active_days, auth, ec_locations, ips, jobs` and add after the ips router:

```python
    app.include_router(ec_locations.router, prefix="/field/ec-locations", tags=["ec-locations"])
```

- [ ] **Step 4: Run to verify pass**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add fieldapi/routers/ec_locations.py fieldapi/main.py fieldapi/tests/test_ec_locations.py
git commit -m "feat(fieldapi): EC locations list and manager CRUD

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Attendance router — mine, sites, mark

**Files:**
- Create: `fieldapi/routers/attendance.py`
- Modify: `fieldapi/main.py`
- Test: `fieldapi/tests/test_attendance.py`

**Interfaces:**
- Consumes: Task 1 service + schemas; `gate_done(db, supervisor_id, work_date)` from `fieldapi/routers/active_days.py`; `read_validated_upload` (`app/services/upload_service.py`); `async_upload_file_to_s3(file_content, filename, content_type)` (`app/services/s3_service.py`).
- Produces: `GET /field/attendance?days=14` → `AttendanceSummary`; `GET /field/attendance/sites` → `list[AttendanceSite]`; `POST /field/attendance` multipart (`mode`, `job_id?`, `ec_id?`, `latitude?`, `longitude?`, `photo?`) → 201 `AttendanceRecord`; 422 body `{"detail", "distance_m", "radius_m", "site_name"}` when outside the fence; 409 when already marked; 400 for missing fix/selfie or supervisor gate; 403 when the site is not theirs/active; 404 inactive EC.

Rules (from spec + Phase 1 ledger ruling "Phase 2 attendance gates only mode=site on gate_done"):
- `work_date` is always today IST; one row per subject per day.
- `site`: job must be in `active_jobs_for(db, p, today)`; supervisors additionally need `gate_done`. Job without coordinates → 422.
- `ec`: EC must exist and be active.
- `leave`: no fix, no photo; any provided are ignored.
- Photo: `.jpg/.jpeg/.png`, `image/jpeg|image/png`, max 5 MB, signature checked (that is what `read_validated_upload` does).

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_attendance.py`:

```python
from datetime import timedelta
from unittest.mock import AsyncMock, patch

from app.model.field import FieldAttendance
from fieldapi.tests.conftest import (
    activate, admin_cookie, as_user, ip_cookie, make_ec, make_ip, make_job, make_manager, make_supervisor, photo, today,
)

UPLOAD = "fieldapi.routers.attendance.async_upload_file_to_s3"
NEAR = {"latitude": "19.0003", "longitude": "72.0"}  # ~33 m from (19.0, 72.0)
FAR = {"latitude": "19.01", "longitude": "72.0"}  # ~1.1 km


def _mark(client, data: dict, files=None):
    with patch(UPLOAD, new=AsyncMock(return_value="https://files.test/selfie.png")):
        return client.post("/field/attendance", data=data, files=files)


def test_ip_marks_at_active_assigned_site_inside_fence(client, db):
    sup = make_supervisor(db)
    ip = make_ip(db, supervisor=sup)
    job = make_job(db, sup, ip=ip, name="Bluebird Villa")
    activate(db, job, sup)
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo())
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["mode"] == "site" and body["site_name"] == "Bluebird Villa"
    assert 30 < body["distance_m"] < 40 and body["photo_url"] == "https://files.test/selfie.png"
    as_user(client, ip_cookie(ip.id))
    mine = client.get("/field/attendance").json()
    assert mine["today"]["id"] == body["id"] and mine["history"][0]["id"] == body["id"]


def test_outside_fence_is_422_with_distance_and_no_row(client, db):
    sup = make_supervisor(db)
    ip = make_ip(db, supervisor=sup)
    job = make_job(db, sup, ip=ip)
    activate(db, job, sup)
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "site", "job_id": str(job.id), **FAR}, photo())
    assert r.status_code == 422
    assert r.json()["distance_m"] > r.json()["radius_m"] == 100
    assert "allowed 100 m" in r.json()["detail"]
    assert db.query(FieldAttendance).count() == 0


def test_site_not_active_today_is_403(client, db):
    sup = make_supervisor(db)
    ip = make_ip(db, supervisor=sup)
    job = make_job(db, sup, ip=ip)
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo()).status_code == 403


def test_ip_cannot_mark_at_someone_elses_active_site(client, db):
    sup = make_supervisor(db)
    ip, other = make_ip(db, "919000000001", supervisor=sup), make_ip(db, "919000000002", supervisor=sup)
    job = make_job(db, sup, ip=other)
    activate(db, job, sup)
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo()).status_code == 403


def test_ec_inside_outside_and_inactive(client, db):
    ip = make_ip(db)
    ec = make_ec(db, lat=19.0, lon=72.0, radius=50)
    dead = make_ec(db, name="Closed", lat=19.0, lon=72.0, active=False)
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "ec", "ec_id": str(dead.id), **NEAR}, photo()).status_code == 404
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "ec", "ec_id": str(ec.id), **FAR}, photo())
    assert r.status_code == 422 and r.json()["radius_m"] == 50
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "ec", "ec_id": str(ec.id), **NEAR}, photo())
    assert r.status_code == 201 and r.json()["site_name"] == "Andheri EC"


def test_leave_needs_nothing_and_repeats_are_409(client, db):
    ip = make_ip(db)
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "leave"})
    assert r.status_code == 201 and r.json()["mode"] == "leave" and r.json()["photo_url"] is None
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "leave"}).status_code == 409


def test_site_requires_fix_and_selfie(client, db):
    sup = make_supervisor(db)
    ip = make_ip(db, supervisor=sup)
    job = make_job(db, sup, ip=ip)
    activate(db, job, sup)
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "site", "job_id": str(job.id)}, photo()).status_code == 400
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}).status_code == 400


def test_bad_photo_bytes_are_400(client, db):
    ip = make_ip(db)
    ec = make_ec(db, lat=19.0, lon=72.0)
    as_user(client, ip_cookie(ip.id))
    r = _mark(client, {"mode": "ec", "ec_id": str(ec.id), **NEAR}, {"photo": ("x.png", b"not a png", "image/png")})
    assert r.status_code == 400


def test_supervisor_blocked_at_site_until_gate_done_but_ec_is_fine(client, db):
    sup = make_supervisor(db)
    job = make_job(db, sup)
    ec = make_ec(db, lat=19.0, lon=72.0)
    as_user(client, admin_cookie(sup.email))
    r = _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo())
    assert r.status_code == 400 and "active sites" in r.json()["detail"]
    activate(db, job, sup)
    as_user(client, admin_cookie(sup.email))
    assert _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo()).status_code == 201
    other = make_supervisor(db, "o@example.com")
    as_user(client, admin_cookie(other.email))
    assert _mark(client, {"mode": "ec", "ec_id": str(ec.id), **NEAR}, photo()).status_code == 201


def test_manager_marks_at_any_active_site_in_scope(client, db):
    boss, sup = make_manager(db), make_supervisor(db)
    job = make_job(db, sup)
    activate(db, job, sup)
    as_user(client, admin_cookie(boss.email))
    assert _mark(client, {"mode": "site", "job_id": str(job.id), **NEAR}, photo()).status_code == 201


def test_sites_lists_what_the_caller_may_mark_at(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    ip = make_ip(db, supervisor=sup)
    mine = make_job(db, sup, ip=ip)
    unassigned = make_job(db, sup)
    theirs = make_job(db, other)
    for j, s in ((mine, sup), (unassigned, sup), (theirs, other)):
        activate(db, j, s)
    as_user(client, ip_cookie(ip.id))
    assert [s["job_id"] for s in client.get("/field/attendance/sites").json()] == [mine.id]
    as_user(client, admin_cookie(sup.email))
    assert sorted(s["job_id"] for s in client.get("/field/attendance/sites").json()) == sorted([mine.id, unassigned.id])


def test_history_window_and_unknown_mode(client, db):
    ip = make_ip(db)
    for offset in (1, 13, 14, 20):
        db.add(FieldAttendance(subject_type="ip", subject_id=ip.id, work_date=today() - timedelta(days=offset), mode="leave"))
    db.commit()
    as_user(client, ip_cookie(ip.id))
    r = client.get("/field/attendance?days=14").json()
    assert r["today"] is None and len(r["history"]) == 2
    as_user(client, ip_cookie(ip.id))
    assert client.get("/field/attendance?days=0").status_code == 422
    as_user(client, ip_cookie(ip.id))
    assert _mark(client, {"mode": "party"}).status_code == 422
```

- [ ] **Step 2: Run to verify failure**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests/test_attendance.py -q`
Expected: FAIL (404s; `patch` target missing raises `AttributeError`).

- [ ] **Step 3: Create the router**

`fieldapi/routers/attendance.py`:

```python
"""Self-marked attendance: one row per person per day, fenced to a site pin or an EC."""

from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.model.field import ECLocation, FieldAttendance
from app.services.s3_service import async_upload_file_to_s3
from app.services.upload_service import read_validated_upload
from app.utils.attendance_policy import now_ist
from fieldapi.deps import Principal, current_principal
from fieldapi.routers.active_days import gate_done
from fieldapi.schemas import AttendanceRecord, AttendanceSite, AttendanceSummary
from fieldapi.services.attendance import active_jobs_for, check_fence, record_for, subject_of, to_records

router = APIRouter()

PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png"}
PHOTO_CONTENT_TYPES = {"image/jpeg", "image/png"}
MODES = ("site", "ec", "leave")


def _today() -> date:
    return now_ist().date()


@router.get("", response_model=AttendanceSummary)
def my_attendance(days: int = Query(14, ge=1, le=60), p: Principal = Depends(current_principal), db: Session = Depends(get_db)):
    subject_type, subject_id = subject_of(p)
    today = _today()
    rows = list(
        db.scalars(
            select(FieldAttendance)
            .where(
                FieldAttendance.subject_type == subject_type,
                FieldAttendance.subject_id == subject_id,
                FieldAttendance.work_date > today - timedelta(days=days),
                FieldAttendance.work_date <= today,
            )
            .order_by(FieldAttendance.work_date.desc())
        )
    )
    records = to_records(db, rows)
    return AttendanceSummary(work_date=today, today=next((r for r in records if r.work_date == today), None), history=records)


@router.get("/sites", response_model=list[AttendanceSite])
def my_sites(p: Principal = Depends(current_principal), db: Session = Depends(get_db)):
    return [
        AttendanceSite(
            job_id=j.id,
            customer_name=j.customer.name if j.customer else None,
            city=j.customer.city if j.customer else None,
            has_location=j.latitude is not None and j.longitude is not None,
        )
        for j in active_jobs_for(db, p, _today())
    ]


@router.post("", response_model=AttendanceRecord, status_code=201)
async def mark(
    mode: Annotated[str, Form()],
    job_id: Annotated[int | None, Form()] = None,
    ec_id: Annotated[int | None, Form()] = None,
    latitude: Annotated[float | None, Form()] = None,
    longitude: Annotated[float | None, Form()] = None,
    photo: Annotated[UploadFile | None, File()] = None,
    p: Principal = Depends(current_principal),
    db: Session = Depends(get_db),
):
    if mode not in MODES:
        raise HTTPException(status_code=422, detail="Unknown attendance mode")
    today = _today()
    subject_type, subject_id = subject_of(p)
    if record_for(db, subject_type, subject_id, today) is not None:
        raise HTTPException(status_code=409, detail="Attendance is already marked for today")

    values: dict = {"subject_type": subject_type, "subject_id": subject_id, "work_date": today, "mode": mode}
    if mode != "leave":
        if latitude is None or longitude is None:
            raise HTTPException(status_code=400, detail="A GPS fix is required")
        if photo is None or not photo.filename:
            raise HTTPException(status_code=400, detail="A selfie is required")
        if mode == "site":
            if job_id is None:
                raise HTTPException(status_code=400, detail="Pick a site")
            if p.kind == "supervisor" and not gate_done(db, p.id, today):
                raise HTTPException(status_code=400, detail="Set today's active sites first")
            job = next((j for j in active_jobs_for(db, p, today) if j.id == job_id), None)
            if job is None:
                raise HTTPException(status_code=403, detail="That site is not active for you today")
            if job.latitude is None or job.longitude is None:
                raise HTTPException(status_code=422, detail="This site has no location yet")
            target = (job.latitude, job.longitude, job.geofence_radius, (job.customer.name if job.customer else None) or f"Job #{job.id}")
            values["job_id"] = job.id
        else:
            ec = db.get(ECLocation, ec_id) if ec_id is not None else None
            if ec is None or not ec.is_active:
                raise HTTPException(status_code=404, detail="EC location not found")
            target = (ec.latitude, ec.longitude, ec.radius_m, ec.name)
            values["ec_id"] = ec.id

        distance, radius = check_fence(target[0], target[1], target[2], latitude, longitude)
        if distance > radius:
            return JSONResponse(
                status_code=422,
                content={
                    "detail": f"You are {distance:.0f} m from {target[3]}; allowed {radius} m",
                    "distance_m": distance,
                    "radius_m": radius,
                    "site_name": target[3],
                },
            )
        upload = await read_validated_upload(
            photo, allowed_extensions=PHOTO_EXTENSIONS, allowed_content_types=PHOTO_CONTENT_TYPES, max_size_mb=5
        )
        values.update(
            latitude=latitude,
            longitude=longitude,
            distance_m=distance,
            photo_url=await async_upload_file_to_s3(upload.content, upload.filename, upload.content_type),
        )

    row = FieldAttendance(**values)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Attendance is already marked for today")
    return to_records(db, [row])[0]
```

In `fieldapi/main.py`: import `attendance` in the routers import line and add

```python
    app.include_router(attendance.router, prefix="/field/attendance", tags=["attendance"])
```

- [ ] **Step 4: Run to verify pass**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add fieldapi/routers/attendance.py fieldapi/main.py fieldapi/tests/test_attendance.py
git commit -m "feat(fieldapi): geofenced attendance mark, today/history and markable sites

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Team status endpoint and supervisor "add external IP"

**Files:**
- Modify: `fieldapi/routers/attendance.py` (add `/team`)
- Modify: `fieldapi/routers/ips.py` (add `POST /external`)
- Test: `fieldapi/tests/test_team.py`; extend `fieldapi/tests/test_ips.py`

**Interfaces:**
- Consumes: `TeamMember`, `ExternalIPCreate` (Task 1); `ensure_external_ip(db, name, phone_number, supervisor_id)` (`fieldapi/services/ips.py`); `scoped_supervisor_ids`, `require_staff`.
- Produces: `GET /field/attendance/team?date=&supervisor_id=` → `list[TeamMember]` (status `absent` when no row); `POST /field/ips/external {name, phone_number}` → 201 `IPListItem` (supervisor only; manager 403).

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_team.py`:

```python
from app.model.field import FieldAttendance
from fieldapi.tests.conftest import (
    activate, admin_cookie, as_user, ip_cookie, make_ec, make_ip, make_job, make_manager, make_supervisor, today,
)


def test_team_shows_status_and_absent(client, db):
    sup = make_supervisor(db)
    at_site, at_ec, nothing = (make_ip(db, f"91900000000{i}", supervisor=sup) for i in (1, 2, 3))
    job = make_job(db, sup, ip=at_site, name="Bluebird Villa")
    activate(db, job, sup)
    ec = make_ec(db, name="Thane EC")
    db.add_all([
        FieldAttendance(subject_type="ip", subject_id=at_site.id, work_date=today(), mode="site", job_id=job.id, distance_m=12.0),
        FieldAttendance(subject_type="ip", subject_id=at_ec.id, work_date=today(), mode="ec", ec_id=ec.id),
    ])
    db.commit()
    as_user(client, admin_cookie(sup.email))
    rows = {r["ip_id"]: r for r in client.get("/field/attendance/team").json()}
    assert rows[at_site.id]["status"] == "site" and rows[at_site.id]["site_name"] == "Bluebird Villa"
    assert rows[at_ec.id]["status"] == "ec" and rows[at_ec.id]["site_name"] == "Thane EC"
    assert rows[nothing.id]["status"] == "absent" and rows[nothing.id]["site_name"] is None
    assert rows[nothing.id]["is_id_verified"] is True


def test_team_is_scoped_and_filterable(client, db):
    boss, sup, other = make_manager(db), make_supervisor(db), make_supervisor(db, "o@example.com")
    mine = make_ip(db, "919000000001", supervisor=sup)
    theirs = make_ip(db, "919000000002", supervisor=other)
    as_user(client, admin_cookie(sup.email))
    assert [r["ip_id"] for r in client.get("/field/attendance/team").json()] == [mine.id]
    as_user(client, admin_cookie(sup.email))
    assert client.get(f"/field/attendance/team?supervisor_id={other.id}").status_code == 403
    as_user(client, admin_cookie(boss.email))
    assert sorted(r["ip_id"] for r in client.get("/field/attendance/team").json()) == sorted([mine.id, theirs.id])
    as_user(client, admin_cookie(boss.email))
    assert [r["ip_id"] for r in client.get(f"/field/attendance/team?supervisor_id={other.id}").json()] == [theirs.id]


def test_ips_cannot_see_the_team(client, db):
    ip = make_ip(db)
    as_user(client, ip_cookie(ip.id))
    assert client.get("/field/attendance/team").status_code == 403
```

Append to `fieldapi/tests/test_ips.py`:

```python
def test_supervisor_adds_external_ip_and_it_is_mapped(client, db):
    from app.model.ip import IPAdminAssignment

    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/ips/external", json={"name": "Ravi Kumar", "phone_number": "+91 98765 43210"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["phone_number"] == "919876543210" and body["is_internal"] is False and body["is_id_verified"] is True
    assert body["first_name"] == "Ravi" and body["last_name"] == "Kumar"
    assert db.query(IPAdminAssignment).filter_by(ip_id=body["id"], admin_id=sup.id).count() == 1
    as_user(client, admin_cookie(sup.email))
    assert [x["id"] for x in client.get("/field/ips").json()] == [body["id"]]


def test_manager_cannot_add_external_ip_here(client, db):
    boss = make_manager(db)
    as_user(client, admin_cookie(boss.email))
    assert client.post("/field/ips/external", json={"name": "X", "phone_number": "9876543210"}).status_code == 403


def test_external_ip_with_internal_number_is_409(client, db):
    sup = make_supervisor(db)
    make_ip(db, "919876543210", is_internal=True)
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/ips/external", json={"name": "X", "phone_number": "9876543210"}).status_code == 409


def test_external_ip_bad_phone_is_422(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/ips/external", json={"name": "X", "phone_number": "12"}).status_code == 422
```

Also change the first import line of `test_ips.py` to `from fieldapi.tests.conftest import admin_cookie, as_user, make_ip, make_manager, make_supervisor` (unchanged if already so).

- [ ] **Step 2: Run to verify failure**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests/test_team.py fieldapi/tests/test_ips.py -q`
Expected: FAIL with 404 / 405.

- [ ] **Step 3: Add `/team` to `fieldapi/routers/attendance.py`**

Add imports: `from app.model.ip import IPAdminAssignment, ip as IP`, `from fieldapi.deps import Principal, current_principal, require_staff, scoped_supervisor_ids`, and `TeamMember` to the schemas import. Append:

```python
@router.get("/team", response_model=list[TeamMember])
def team(
    date_: date = Query(default_factory=_today, alias="date"),
    supervisor_id: int | None = None,
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    """Today's status for every IP mapped to the caller's supervisors. No row = absent."""
    scope = scoped_supervisor_ids(p, supervisor_id)
    stmt = select(IP).order_by(IP.is_internal.desc(), IP.first_name)
    if scope is not None:
        stmt = stmt.where(IP.id.in_(select(IPAdminAssignment.ip_id).where(IPAdminAssignment.admin_id.in_(scope))))
    ips = list(db.scalars(stmt))
    rows = (
        list(
            db.scalars(
                select(FieldAttendance).where(
                    FieldAttendance.subject_type == "ip",
                    FieldAttendance.work_date == date_,
                    FieldAttendance.subject_id.in_([i.id for i in ips]),
                )
            )
        )
        if ips
        else []
    )
    by_ip = {row.subject_id: rec for row, rec in zip(rows, to_records(db, rows))}
    out = []
    for i in ips:
        rec = by_ip.get(i.id)
        out.append(
            TeamMember(
                ip_id=i.id,
                name=" ".join(x for x in (i.first_name, i.last_name) if x) or i.phone_number,
                phone_number=i.phone_number,
                is_internal=i.is_internal,
                is_id_verified=i.is_id_verified,
                status=rec.mode if rec else "absent",
                site_name=rec.site_name if rec else None,
                marked_at=rec.created_at if rec else None,
            )
        )
    return out
```

- [ ] **Step 4: Add `POST /external` to `fieldapi/routers/ips.py`**

Replace the imports with:

```python
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.model.ip import IPAdminAssignment, ip as IP
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import ExternalIPCreate, IPListItem
from fieldapi.services.ips import ensure_external_ip
```

Append:

```python
@router.post("/external", response_model=IPListItem, status_code=201)
def add_external(body: ExternalIPCreate, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    # Supervisors map external IPs to themselves; managers map anyone from the admin dashboard.
    if p.kind != "supervisor":
        raise HTTPException(status_code=403, detail="Managers map IPs from the admin dashboard")
    row = ensure_external_ip(db, body.name, body.phone_number, p.id)
    db.commit()
    db.refresh(row)
    return row
```

- [ ] **Step 5: Run to verify pass**

Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add fieldapi/routers/attendance.py fieldapi/routers/ips.py fieldapi/tests/test_team.py fieldapi/tests/test_ips.py
git commit -m "feat(fieldapi): team attendance status and supervisor external-IP add

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Frontend types, API modules, attendance and geolocation helpers

**Files:**
- Modify: `fieldapp/src/api/types.ts` (append)
- Create: `fieldapp/src/api/attendance.ts`, `fieldapp/src/api/ec.ts`
- Modify: `fieldapp/src/api/ips.ts`
- Create: `fieldapp/src/lib/attendance.ts`, `fieldapp/src/lib/geolocation.ts`
- Test: `fieldapp/src/lib/attendance.test.ts`

**Interfaces:**
- Consumes: `client` (`fieldapp/src/api/client.ts`, already strips `Content-Type` for `FormData`), `Status` type (`components/StatusBadge.tsx`), `getApiErrorMessage`.
- Produces: types `AttendanceMode`, `AttendanceStatus`, `AttendanceRecord`, `AttendanceSummary`, `AttendanceSite`, `TeamMember`, `ECLocation`, `ECLocationIn`; `attendanceAPI.{mine, sites, team, mark}`; `ecAPI.{list, create, update}`; `ipsAPI.addExternal`; `ATTENDANCE_STATUS`, `missingForMark(input) -> string | null`, `buildMarkForm(input) -> FormData`, `fenceError(e) -> FenceError | null`, `dayRows(summary, days, today) -> {date, record}[]`; `getFix() -> Promise<Fix>`.

- [ ] **Step 1: Append types to `fieldapp/src/api/types.ts`**

```ts
export type AttendanceMode = 'site' | 'ec' | 'leave'
export type AttendanceStatus = AttendanceMode | 'absent'
export interface AttendanceRecord {
  id: number
  work_date: string
  mode: AttendanceMode
  job_id?: number | null
  ec_id?: number | null
  site_name?: string | null
  distance_m?: number | null
  photo_url?: string | null
  created_at?: string | null
}
export interface AttendanceSummary { work_date: string; today: AttendanceRecord | null; history: AttendanceRecord[] }
export interface AttendanceSite { job_id: number; customer_name?: string | null; city?: string | null; has_location: boolean }
export interface TeamMember {
  ip_id: number
  name: string
  phone_number: string
  is_internal: boolean
  is_id_verified: boolean
  status: AttendanceStatus
  site_name?: string | null
  marked_at?: string | null
}
export interface ECLocation { id: number; name: string; latitude: number; longitude: number; radius_m: number; is_active: boolean }
export type ECLocationIn = Omit<ECLocation, 'id'>
```

- [ ] **Step 2: Write the failing helper tests**

`fieldapp/src/lib/attendance.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { buildMarkForm, dayRows, fenceError, missingForMark } from './attendance'
import type { AttendanceSummary } from '@/api/types'

const fix = { latitude: 19, longitude: 72, accuracy: 8 }
const photo = new File([new Uint8Array([1, 2, 3])], 'selfie.jpg', { type: 'image/jpeg' })

describe('missingForMark', () => {
  it('leave needs nothing', () => expect(missingForMark({ mode: 'leave' })).toBeNull())
  it('site needs a site, a fix and a selfie in that order', () => {
    expect(missingForMark({ mode: 'site' })).toBe('Pick a site')
    expect(missingForMark({ mode: 'site', job_id: 1 })).toBe('Get your location')
    expect(missingForMark({ mode: 'site', job_id: 1, fix })).toBe('Take a selfie')
    expect(missingForMark({ mode: 'site', job_id: 1, fix, photo })).toBeNull()
  })
  it('ec needs an EC', () => {
    expect(missingForMark({ mode: 'ec', fix, photo })).toBe('Pick an EC')
    expect(missingForMark({ mode: 'ec', ec_id: 2, fix, photo })).toBeNull()
  })
})

describe('buildMarkForm', () => {
  it('omits absent fields so the server never sees empty strings', () => {
    const f = buildMarkForm({ mode: 'leave' })
    expect([...f.keys()]).toEqual(['mode'])
  })
  it('sends numbers as strings and the photo as a file', () => {
    const f = buildMarkForm({ mode: 'site', job_id: 7, fix, photo })
    expect(f.get('job_id')).toBe('7')
    expect(f.get('latitude')).toBe('19')
    expect(f.get('photo')).toBeInstanceOf(File)
    expect(f.has('ec_id')).toBe(false)
  })
})

describe('fenceError', () => {
  it('recognises the 422 fence body', () => {
    const e = { response: { status: 422, data: { detail: 'far', distance_m: 340.2, radius_m: 100, site_name: 'Acme' } } }
    expect(fenceError(e)).toEqual({ distance_m: 340.2, radius_m: 100, site_name: 'Acme' })
  })
  it('ignores other 422s', () => {
    expect(fenceError({ response: { status: 422, data: { detail: 'no' } } })).toBeNull()
    expect(fenceError(new Error('x'))).toBeNull()
  })
})

describe('dayRows', () => {
  const summary: AttendanceSummary = {
    work_date: '2026-11-09',
    today: null,
    history: [{ id: 1, work_date: '2026-11-08', mode: 'leave' }, { id: 2, work_date: '2026-11-05', mode: 'site', site_name: 'Acme' }],
  }
  it('lists the previous N days newest first with absent gaps', () => {
    const rows = dayRows(summary, 4, '2026-11-09')
    expect(rows.map((r) => r.date)).toEqual(['2026-11-08', '2026-11-07', '2026-11-06', '2026-11-05'])
    expect(rows[0].record?.mode).toBe('leave')
    expect(rows[1].record).toBeNull()
    expect(rows[3].record?.site_name).toBe('Acme')
  })
})
```

- [ ] **Step 3: Run to verify failure**

Run: `cd fieldapp && npx vitest run src/lib/attendance.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Create `fieldapp/src/lib/attendance.ts`**

```ts
import type { Status } from '@/components/StatusBadge'
import type { AttendanceMode, AttendanceRecord, AttendanceStatus, AttendanceSummary } from '@/api/types'
import type { Fix } from '@/lib/geolocation'

export const ATTENDANCE_STATUS: Record<AttendanceStatus, { label: string; tone: Status }> = {
  site: { label: 'At site', tone: 'success' },
  ec: { label: 'At EC', tone: 'info' },
  leave: { label: 'On leave', tone: 'neutral' },
  absent: { label: 'Absent', tone: 'danger' },
}

export interface MarkInput { mode: AttendanceMode; job_id?: number; ec_id?: number; fix?: Fix; photo?: File }

/** First thing still missing before the form may submit, or null when complete. */
export function missingForMark(i: MarkInput): string | null {
  if (i.mode === 'leave') return null
  if (i.mode === 'site' && i.job_id == null) return 'Pick a site'
  if (i.mode === 'ec' && i.ec_id == null) return 'Pick an EC'
  if (!i.fix) return 'Get your location'
  if (!i.photo) return 'Take a selfie'
  return null
}

/** Multipart body; absent fields are omitted (an empty string would fail server-side int parsing). */
export function buildMarkForm(i: MarkInput): FormData {
  const f = new FormData()
  f.set('mode', i.mode)
  if (i.mode === 'leave') return f
  if (i.job_id != null) f.set('job_id', String(i.job_id))
  if (i.ec_id != null) f.set('ec_id', String(i.ec_id))
  if (i.fix) {
    f.set('latitude', String(i.fix.latitude))
    f.set('longitude', String(i.fix.longitude))
  }
  if (i.photo) f.set('photo', i.photo, i.photo.name)
  return f
}

export interface FenceError { distance_m: number; radius_m: number; site_name?: string }

/** The one 422 the attendance screen handles specially: outside the fence. */
export function fenceError(e: unknown): FenceError | null {
  const r = (e as { response?: { status?: number; data?: Record<string, unknown> } } | null)?.response
  const d = r?.data
  if (r?.status !== 422 || typeof d?.distance_m !== 'number' || typeof d?.radius_m !== 'number') return null
  return { distance_m: d.distance_m, radius_m: d.radius_m, site_name: typeof d.site_name === 'string' ? d.site_name : undefined }
}

const shiftISO = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The `days` days before `today`, newest first, each with its record or null (= absent). */
export function dayRows(summary: AttendanceSummary, days: number, today: string): { date: string; record: AttendanceRecord | null }[] {
  const byDate = new Map(summary.history.map((r) => [r.work_date, r]))
  return Array.from({ length: days }, (_, i) => {
    const date = shiftISO(today, -(i + 1))
    return { date, record: byDate.get(date) ?? null }
  })
}
```

- [ ] **Step 5: Create `fieldapp/src/lib/geolocation.ts`**

```ts
export interface Fix { latitude: number; longitude: number; accuracy: number }

const once = (opts: PositionOptions) =>
  new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, opts))

/** High-accuracy fix (10 s), then a network fallback (10 s). Rejects with user-facing copy. */
export async function getFix(): Promise<Fix> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) throw new Error('This device has no location service.')
  let pos: GeolocationPosition
  try {
    pos = await once({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 })
  } catch (e) {
    const err = e as GeolocationPositionError
    if (err.code === err.PERMISSION_DENIED) throw new Error('Location permission is blocked. Allow it for this site in your browser settings, then try again.')
    try {
      pos = await once({ enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 })
    } catch {
      throw new Error('Could not get a GPS fix. Move to open sky and try again.')
    }
  }
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy }
}
```

- [ ] **Step 6: API modules**

`fieldapp/src/api/attendance.ts`:

```ts
import client from './client'
import type { AttendanceRecord, AttendanceSite, AttendanceSummary, TeamMember } from './types'
import { buildMarkForm, type MarkInput } from '@/lib/attendance'

export const attendanceAPI = {
  mine: (days = 14) => client.get<AttendanceSummary>('/attendance', { params: { days } }).then((r) => r.data),
  sites: () => client.get<AttendanceSite[]>('/attendance/sites').then((r) => r.data),
  team: (params: { date?: string; supervisor_id?: number } = {}) => client.get<TeamMember[]>('/attendance/team', { params }).then((r) => r.data),
  mark: (input: MarkInput) => client.post<AttendanceRecord>('/attendance', buildMarkForm(input)).then((r) => r.data),
}
```

`fieldapp/src/api/ec.ts`:

```ts
import client from './client'
import type { ECLocation, ECLocationIn } from './types'

export const ecAPI = {
  list: (includeInactive = false) => client.get<ECLocation[]>('/ec-locations', { params: { include_inactive: includeInactive || undefined } }).then((r) => r.data),
  create: (body: ECLocationIn) => client.post<ECLocation>('/ec-locations', body).then((r) => r.data),
  update: (id: number, body: ECLocationIn) => client.put<ECLocation>(`/ec-locations/${id}`, body).then((r) => r.data),
}
```

Add to `ipsAPI` in `fieldapp/src/api/ips.ts`:

```ts
  addExternal: (body: { name: string; phone_number: string }) => client.post<IPListItem>('/ips/external', body).then((r) => r.data),
```

- [ ] **Step 7: Run checks**

Run: `cd fieldapp && npx vitest run && npm run build && npm run lint`
Expected: vitest 8 + 9 new pass; build and lint exit 0.

- [ ] **Step 8: Commit**

```bash
git add fieldapp/src/api/types.ts fieldapp/src/api/attendance.ts fieldapp/src/api/ec.ts fieldapp/src/api/ips.ts fieldapp/src/lib/attendance.ts fieldapp/src/lib/attendance.test.ts fieldapp/src/lib/geolocation.ts
git commit -m "feat(fieldapp): attendance, EC and team API clients with mark-form helpers

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Attendance page and MarkForm

**Files:**
- Create: `fieldapp/src/components/attendance/MarkForm.tsx`
- Create: `fieldapp/src/components/TeamList.tsx`
- Create: `fieldapp/src/pages/Attendance.tsx`
- Modify: `fieldapp/src/App.tsx` (replace the Attendance `Soon`)

**Interfaces:**
- Consumes: Task 5 APIs/helpers; `DailyGate` (`components/DailyGate.tsx`, props `{ force?: boolean }`, mount-only); `activeDaysAPI.get(today)` with query key `['active-days', today]` (shared cache with DailyGate); `todayISO()`; `useOutletContext<Me>()`; shadcn `ToggleGroup`, `Select`, `Alert`, `Card`, `Button`, `Label`, `Skeleton`.
- Produces: `<MarkForm me gateDone onOpenGate />`, `<TeamList date supervisorId showVerified />` (reused by Task 7), route `/attendance`.

Screen layout (mobile-first, one column; `md:grid-cols-2` for today + team):
1. Supervisor only: `<DailyGate key={gateKey} force={gateForce} />`; when the active-days query says `done === false`, a warning `Alert` "Set today's active sites before marking At site" with a "Choose sites" button that bumps `gateKey` and sets `gateForce` true.
2. Today card: if `summary.today` → status badge, site name, time (`created_at` → `toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })`), distance "37 m from the pin", selfie thumbnail (`<img className="size-16 rounded-md object-cover" alt="Your selfie">`). Else `<MarkForm>`.
3. History: `dayRows(summary, 14, today)` list, each row date (`new Date(date+'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })`) + `StatusBadge` + site name.
4. Staff only: "Team today" `<TeamList date={today} supervisorId={manager ? filter : undefined} />`; managers get a numeric "Supervisor ID" `Input` (debounced) above it, matching the Phase 1 JobCreate convention.

- [ ] **Step 1: `fieldapp/src/components/attendance/MarkForm.tsx`**

```tsx
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Camera, LocateFixed, RefreshCw } from 'lucide-react'
import { attendanceAPI } from '@/api/attendance'
import { ecAPI } from '@/api/ec'
import type { AttendanceMode, Me } from '@/api/types'
import { getFix, type Fix } from '@/lib/geolocation'
import { fenceError, missingForMark, type MarkInput } from '@/lib/attendance'
import { getApiErrorMessage } from '@/lib/apiError'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/QueryState'

const MODES: { value: AttendanceMode; label: string }[] = [
  { value: 'site', label: 'At site' },
  { value: 'ec', label: 'Working at EC' },
  { value: 'leave', label: 'Leave' },
]

interface Props { me: Me; gateDone: boolean; onOpenGate?: () => void }

export function MarkForm({ me, gateDone, onOpenGate }: Props) {
  const qc = useQueryClient()
  const [mode, setMode] = useState<AttendanceMode>('site')
  const [jobId, setJobId] = useState<number>()
  const [ecId, setEcId] = useState<number>()
  const [fix, setFix] = useState<Fix>()
  const [fixError, setFixError] = useState<string>()
  const [locating, setLocating] = useState(false)
  const [photo, setPhoto] = useState<File>()
  const [fence, setFence] = useState<string | null>(null)

  const sites = useQuery({ queryKey: ['attendance', 'sites'], queryFn: attendanceAPI.sites, enabled: mode === 'site' })
  const ecs = useQuery({ queryKey: ['ec-locations', false], queryFn: () => ecAPI.list(), enabled: mode === 'ec' })

  const preview = useMemo(() => (photo ? URL.createObjectURL(photo) : undefined), [photo])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const locate = async () => {
    setLocating(true)
    setFixError(undefined)
    setFence(null)
    try { setFix(await getFix()) } catch (e) { setFix(undefined); setFixError((e as Error).message) } finally { setLocating(false) }
  }

  const input: MarkInput = { mode, job_id: jobId, ec_id: ecId, fix, photo }
  const blocker = missingForMark(input)
  const gateBlocked = mode === 'site' && me.kind === 'supervisor' && !gateDone

  const mark = useMutation({
    mutationFn: () => attendanceAPI.mark(input),
    onSuccess: () => {
      toast.success('Attendance marked')
      void qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: (e) => {
      if (fenceError(e)) {
        // The fix is stale by definition: clear it so the retry takes a new one.
        setFence(getApiErrorMessage(e, 'You are outside the site fence.'))
        setFix(undefined)
        return
      }
      toast.error(getApiErrorMessage(e, 'Could not mark attendance.'))
    },
  })

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!blocker && !gateBlocked) mark.mutate() }}>
      <div className="space-y-2">
        <Label>Today I am</Label>
        <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(v) => { if (v) { setMode(v as AttendanceMode); setFence(null) } }} className="grid w-full grid-cols-3">
          {MODES.map((m) => <ToggleGroupItem key={m.value} value={m.value} className="h-11 text-sm">{m.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>

      {gateBlocked && (
        <Alert className="border-warning/30 bg-warning/10 text-warning">
          <AlertTitle>Set today's active sites first</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3 text-warning">
            <span>Attendance at a site needs today's active sites saved.</span>
            {onOpenGate && <Button size="sm" variant="outline" type="button" onClick={onOpenGate}>Choose sites</Button>}
          </AlertDescription>
        </Alert>
      )}

      {mode === 'site' && !gateBlocked && (
        <div className="space-y-2">
          <Label htmlFor="site">Site</Label>
          {sites.isPending && <Skeleton className="h-10 w-full" />}
          {sites.isError && <ErrorState message={getApiErrorMessage(sites.error, 'Could not load your sites.')} onRetry={() => void sites.refetch()} retrying={sites.isFetching} />}
          {sites.data && sites.data.length === 0 && (
            <EmptyState title="No active sites for you today" hint={me.kind === 'ip' ? 'Ask your supervisor to mark the site active.' : 'Tick a site in the daily prompt first.'} />
          )}
          {sites.data && sites.data.length > 0 && (
            <Select value={jobId != null ? String(jobId) : ''} onValueChange={(v) => setJobId(Number(v))}>
              <SelectTrigger id="site" className="w-full"><SelectValue placeholder="Pick a site" /></SelectTrigger>
              <SelectContent>
                {sites.data.map((s) => (
                  <SelectItem key={s.job_id} value={String(s.job_id)} disabled={!s.has_location}>
                    {s.customer_name ?? `Job #${s.job_id}`}{s.city ? ` · ${s.city}` : ''}{s.has_location ? '' : ' (no location)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {mode === 'ec' && (
        <div className="space-y-2">
          <Label htmlFor="ec">Experience centre</Label>
          {ecs.isPending && <Skeleton className="h-10 w-full" />}
          {ecs.isError && <ErrorState message={getApiErrorMessage(ecs.error, 'Could not load EC locations.')} onRetry={() => void ecs.refetch()} retrying={ecs.isFetching} />}
          {ecs.data && ecs.data.length === 0 && <EmptyState title="No EC locations yet" hint="A manager adds them under EC locations." />}
          {ecs.data && ecs.data.length > 0 && (
            <Select value={ecId != null ? String(ecId) : ''} onValueChange={(v) => setEcId(Number(v))}>
              <SelectTrigger id="ec" className="w-full"><SelectValue placeholder="Pick an EC" /></SelectTrigger>
              <SelectContent>{ecs.data.map((e) => <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
      )}

      {mode !== 'leave' && !gateBlocked && (
        <>
          <div className="space-y-2">
            <Label>Location</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant={fix ? 'outline' : 'default'} onClick={locate} disabled={locating}>
                {locating ? <RefreshCw className="size-4 animate-spin" /> : <LocateFixed className="size-4" />}
                {fix ? 'Refresh location' : locating ? 'Locating…' : 'Get my location'}
              </Button>
              {fix && <span className="text-xs text-muted-foreground">Fix within <span className="font-mono tabular-nums">{Math.round(fix.accuracy)} m</span></span>}
            </div>
            {fixError && <p className="text-xs text-destructive">{fixError}</p>}
          </div>

          <div className="space-y-2">
            <Label htmlFor="selfie">Selfie</Label>
            <div className="flex items-center gap-3">
              {preview && <img src={preview} alt="Your selfie" className="size-16 rounded-md border object-cover" />}
              <Button asChild type="button" variant="outline">
                <label htmlFor="selfie" className="cursor-pointer"><Camera className="size-4" /> {photo ? 'Retake' : 'Take selfie'}</label>
              </Button>
              <input id="selfie" type="file" accept="image/*" capture="user" className="sr-only" onChange={(e) => setPhoto(e.target.files?.[0])} />
            </div>
          </div>
        </>
      )}

      {fence && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Outside the fence</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{fence}</span>
            <Button size="sm" variant="outline" type="button" onClick={locate} disabled={locating}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      <Button type="submit" className="w-full sm:w-auto" disabled={mark.isPending || !!blocker || gateBlocked}>
        {mark.isPending ? 'Marking…' : blocker ?? (mode === 'leave' ? 'Mark leave' : 'Mark attendance')}
      </Button>
    </form>
  )
}
```

- [ ] **Step 2: `fieldapp/src/components/TeamList.tsx`**

```tsx
import { useQuery } from '@tanstack/react-query'
import { attendanceAPI } from '@/api/attendance'
import { ATTENDANCE_STATUS } from '@/lib/attendance'
import { getApiErrorMessage } from '@/lib/apiError'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyState, ErrorState, LoadingList } from '@/components/QueryState'

interface Props { date: string; supervisorId?: number; showVerified?: boolean; emptyHint?: string }

/** IPs in scope with today's attendance status. Shared by Attendance and IPs. */
export function TeamList({ date, supervisorId, showVerified = false, emptyHint }: Props) {
  const q = useQuery({ queryKey: ['team', date, supervisorId ?? null], queryFn: () => attendanceAPI.team({ date, supervisor_id: supervisorId }) })
  if (q.isPending) return <LoadingList rows={3} />
  if (q.isError) return <ErrorState message={getApiErrorMessage(q.error, 'Could not load the team.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />
  if (q.data.length === 0) return <EmptyState title="No IPs mapped" hint={emptyHint} />
  return (
    <ul className="divide-y rounded-lg border">
      {q.data.map((m) => {
        const s = ATTENDANCE_STATUS[m.status]
        return (
          <li key={m.ip_id} className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{m.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                <span className="font-mono tabular-nums">{m.phone_number}</span> · {m.is_internal ? 'Internal' : 'External'}
                {showVerified && !m.is_id_verified && ' · ID pending'}
                {m.site_name && ` · ${m.site_name}`}
              </p>
            </div>
            <StatusBadge status={s.tone}>{s.label}</StatusBadge>
          </li>
        )
      })}
    </ul>
  )
}
```

- [ ] **Step 3: `fieldapp/src/pages/Attendance.tsx`**

```tsx
import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { activeDaysAPI } from '@/api/activeDays'
import { attendanceAPI } from '@/api/attendance'
import type { AttendanceRecord, Me } from '@/api/types'
import { ATTENDANCE_STATUS, dayRows } from '@/lib/attendance'
import { todayISO } from '@/lib/dailyGate'
import { getApiErrorMessage } from '@/lib/apiError'
import { useDebounced } from '@/hooks/useDebounced'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { DailyGate } from '@/components/DailyGate'
import { TeamList } from '@/components/TeamList'
import { MarkForm } from '@/components/attendance/MarkForm'
import { ErrorState, LoadingList, PartialBanner } from '@/components/QueryState'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const time = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '')
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

function TodayCard({ record }: { record: AttendanceRecord }) {
  const s = ATTENDANCE_STATUS[record.mode]
  return (
    <div className="flex items-center gap-4">
      {record.photo_url && <img src={record.photo_url} alt="Your selfie" className="size-16 rounded-md border object-cover" />}
      <div className="space-y-1">
        <StatusBadge status={s.tone}>{s.label}</StatusBadge>
        <p className="text-sm font-medium">{record.site_name ?? (record.mode === 'leave' ? 'On leave today' : '')}</p>
        <p className="text-xs text-muted-foreground">
          {time(record.created_at)}{record.distance_m != null && <> · <span className="font-mono tabular-nums">{Math.round(record.distance_m)} m</span> from the pin</>}
        </p>
      </div>
    </div>
  )
}

export default function Attendance() {
  const me = useOutletContext<Me>()
  const today = todayISO()
  const [gateKey, setGateKey] = useState(0)
  const [gateForce, setGateForce] = useState(false)
  const [supFilter, setSupFilter] = useState('')
  const supervisorId = Number(useDebounced(supFilter.trim())) || undefined

  const mine = useQuery({ queryKey: ['attendance', 'mine', today], queryFn: () => attendanceAPI.mine(14) })
  const gate = useQuery({ queryKey: ['active-days', today], queryFn: () => activeDaysAPI.get(today), enabled: me.kind === 'supervisor' })
  const gateDone = me.kind !== 'supervisor' || gate.data?.done === true
  const openGate = () => { setGateForce(true); setGateKey((k) => k + 1) }

  return (
    <div className="space-y-4">
      {me.kind === 'supervisor' && <DailyGate key={gateKey} force={gateForce} />}
      <PageHeader title="Attendance" description={day(today)} />
      {me.kind === 'supervisor' && gate.isError && <PartialBanner what="Today's active sites" onRetry={() => void gate.refetch()} />}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Today</CardTitle></CardHeader>
          <CardContent>
            {mine.isPending && <LoadingList rows={2} />}
            {mine.isError && <ErrorState message={getApiErrorMessage(mine.error, 'Could not load your attendance.')} onRetry={() => void mine.refetch()} retrying={mine.isFetching} />}
            {mine.data && (mine.data.today ? <TodayCard record={mine.data.today} /> : <MarkForm me={me} gateDone={gateDone} onOpenGate={openGate} />)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Last 14 days</CardTitle></CardHeader>
          <CardContent>
            {mine.isPending && <LoadingList rows={4} />}
            {mine.data && (
              <ul className="divide-y">
                {dayRows(mine.data, 14, today).map(({ date, record }) => {
                  const s = ATTENDANCE_STATUS[record?.mode ?? 'absent']
                  return (
                    <li key={date} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="text-muted-foreground">{day(date)}</span>
                      <span className="flex min-w-0 items-center gap-2">
                        {record?.site_name && <span className="truncate text-xs text-muted-foreground">{record.site_name}</span>}
                        <StatusBadge status={s.tone}>{s.label}</StatusBadge>
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {me.kind !== 'ip' && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Team today</h2>
          {me.kind === 'manager' && (
            <div className="max-w-xs space-y-1">
              <Label htmlFor="sup">Supervisor ID</Label>
              <Input id="sup" inputMode="numeric" placeholder="All supervisors" value={supFilter} onChange={(e) => setSupFilter(e.target.value)} />
            </div>
          )}
          <TeamList date={today} supervisorId={supervisorId} emptyHint={me.kind === 'supervisor' ? 'Add IPs from the IPs screen.' : undefined} />
        </section>
      )}
    </div>
  )
}
```

- [ ] **Step 4: Route**

In `fieldapp/src/App.tsx` add `const Attendance = lazy(() => import('@/pages/Attendance'))` and replace `<Route path="attendance" element={<Soon name="Attendance" />} />` with `<Route path="attendance" element={<Attendance />} />`.

- [ ] **Step 5: Checks**

Run: `cd fieldapp && npm run build && npm run lint && npx vitest run`
Expected: all exit 0. If eslint flags `react-hooks/set-state-in-effect` anywhere, restructure (derive instead of syncing in an effect) rather than disabling.

- [ ] **Step 6: Commit**

```bash
git add fieldapp/src/components/attendance/MarkForm.tsx fieldapp/src/components/TeamList.tsx fieldapp/src/pages/Attendance.tsx fieldapp/src/App.tsx
git commit -m "feat(fieldapp): attendance screen with fenced site/EC/leave marking and history

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: IPs page with "Add external IP"

**Files:**
- Create: `fieldapp/src/pages/IPs.tsx`
- Modify: `fieldapp/src/App.tsx`

**Interfaces:**
- Consumes: `TeamList` (Task 6), `ipsAPI.addExternal` (Task 5), RHF + zod (same phone rule as JobCreate: `/^(\+?91)?[6-9]\d{9}$/`), shadcn `Dialog`, `Input`, `Label`, `Button`.
- Produces: route `/ips` (StaffOnly).

- [ ] **Step 1: `fieldapp/src/pages/IPs.tsx`**

```tsx
import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { UserPlus } from 'lucide-react'
import { ipsAPI } from '@/api/ips'
import type { Me } from '@/api/types'
import { todayISO } from '@/lib/dailyGate'
import { getApiErrorMessage } from '@/lib/apiError'
import { useDebounced } from '@/hooks/useDebounced'
import { PageHeader } from '@/components/PageHeader'
import { TeamList } from '@/components/TeamList'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const schema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  phone_number: z.string().trim().regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number'),
})
type Values = z.infer<typeof schema>

function AddExternalDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: '', phone_number: '' } })
  const add = useMutation({
    mutationFn: ipsAPI.addExternal,
    onSuccess: (ip) => {
      toast.success(`${ip.first_name ?? 'IP'} added to your team`)
      void qc.invalidateQueries({ queryKey: ['team'] })
      void qc.invalidateQueries({ queryKey: ['ips'] })
      form.reset()
      onOpenChange(false)
    },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not add the IP.')),
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={form.handleSubmit((v) => add.mutate(v))} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Add external IP</DialogTitle>
            <DialogDescription>They sign in with this number via OTP and are mapped to you.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="ext-name">Full name</Label>
            <Input id="ext-name" autoComplete="off" {...form.register('name')} aria-invalid={!!form.formState.errors.name} />
            {form.formState.errors.name && <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="ext-phone">Mobile number</Label>
            <Input id="ext-phone" inputMode="tel" autoComplete="off" placeholder="98765 43210" {...form.register('phone_number')} aria-invalid={!!form.formState.errors.phone_number} />
            {form.formState.errors.phone_number && <p className="text-xs text-destructive">{form.formState.errors.phone_number.message}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Add IP'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function IPs() {
  const me = useOutletContext<Me>()
  const [open, setOpen] = useState(false)
  const [supFilter, setSupFilter] = useState('')
  const supervisorId = Number(useDebounced(supFilter.trim())) || undefined
  return (
    <div className="space-y-4">
      <PageHeader
        title="IPs"
        description={me.kind === 'manager' ? 'Installation partners across your supervisors' : 'Installation partners mapped to you'}
        actions={me.kind === 'supervisor' ? <Button onClick={() => setOpen(true)}><UserPlus className="size-4" /> Add external IP</Button> : undefined}
      />
      {me.kind === 'manager' && (
        <div className="max-w-xs space-y-1">
          <Label htmlFor="sup">Supervisor ID</Label>
          <Input id="sup" inputMode="numeric" placeholder="All supervisors" value={supFilter} onChange={(e) => setSupFilter(e.target.value)} />
        </div>
      )}
      <TeamList date={todayISO()} supervisorId={supervisorId} showVerified emptyHint={me.kind === 'supervisor' ? 'Add an external IP or ask a manager to map internal IPs to you.' : undefined} />
      {me.kind === 'supervisor' && <AddExternalDialog open={open} onOpenChange={setOpen} />}
    </div>
  )
}
```

- [ ] **Step 2: Route**

In `App.tsx` add `const IPs = lazy(() => import('@/pages/IPs'))` and replace `<Route path="ips" element={<Soon name="IPs" />} />` with `<Route path="ips" element={<IPs />} />` (stays inside `StaffOnly`).

- [ ] **Step 3: Checks**

Run: `cd fieldapp && npm run build && npm run lint && npx vitest run`
Expected: all exit 0.

- [ ] **Step 4: Commit**

```bash
git add fieldapp/src/pages/IPs.tsx fieldapp/src/App.tsx
git commit -m "feat(fieldapp): IPs screen with team status and add external IP

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: EC locations page (manager), `ManagerOnly`, nav, README

**Files:**
- Create: `fieldapp/src/pages/ECLocations.tsx`
- Modify: `fieldapp/src/components/AppShell.tsx` (add `ManagerOnly`)
- Modify: `fieldapp/src/components/nav.ts` (manager nav gets "EC locations")
- Modify: `fieldapp/src/App.tsx`
- Modify: `fieldapi/README.md` (endpoint table)

**Interfaces:**
- Consumes: `ecAPI` (Task 5), `LocationPicker` (`components/LocationPicker.tsx`, `value: { latitude, longitude, geofenceRadius }`, `onChange`), shadcn `Dialog`, `Checkbox`, `Card`.
- Produces: route `/ec-locations` guarded by `ManagerOnly`; nav item for managers only.

- [ ] **Step 1: `ManagerOnly` in `AppShell.tsx`**

Add after `StaffOnly`:

```tsx
/** Manager-only routes send everyone else to Attendance. */
export function ManagerOnly() {
  const me = useOutletContext<Me>()
  return me.kind === 'manager' ? <Outlet context={me} /> : <Navigate to="/attendance" replace />
}
```

- [ ] **Step 2: Nav**

Replace `fieldapp/src/components/nav.ts` contents with:

```ts
import { Briefcase, Building2, CalendarCheck, ClipboardCheck, FileText, Map, Package, Users, type LucideIcon } from 'lucide-react'
import type { Kind } from '@/api/types'

export interface NavItem { title: string; url: string; icon: LucideIcon }

const STAFF: NavItem[] = [
  { title: 'Jobs', url: '/jobs', icon: Briefcase },
  { title: 'Documents', url: '/documents', icon: FileText },
  { title: 'Roster', url: '/roster', icon: Map },
  { title: 'Attendance', url: '/attendance', icon: CalendarCheck },
  { title: 'IPs', url: '/ips', icon: Users },
  { title: 'Requisite', url: '/requisite', icon: ClipboardCheck },
  { title: 'GRN', url: '/grn', icon: Package },
]
const IP: NavItem[] = STAFF.filter((i) => ['/attendance', '/requisite', '/grn'].includes(i.url))
const MANAGER: NavItem[] = [...STAFF, { title: 'EC locations', url: '/ec-locations', icon: Building2 }]

export const NAV: Record<Kind, NavItem[]> = { ip: IP, supervisor: STAFF, manager: MANAGER }
```

- [ ] **Step 3: `fieldapp/src/pages/ECLocations.tsx`**

```tsx
import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus } from 'lucide-react'
import { ecAPI } from '@/api/ec'
import type { ECLocation, ECLocationIn } from '@/api/types'
import { getApiErrorMessage } from '@/lib/apiError'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyState, ErrorState, LoadingList } from '@/components/QueryState'
import LocationPicker, { type LocationValue } from '@/components/LocationPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const EMPTY: LocationValue = { latitude: null, longitude: null, geofenceRadius: 100 }

function ECDialog({ ec, onClose }: { ec: ECLocation | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient()
  const editing = ec && ec !== 'new' ? ec : null
  const [name, setName] = useState(editing?.name ?? '')
  const [active, setActive] = useState(editing?.is_active ?? true)
  const [loc, setLoc] = useState<LocationValue>(editing ? { latitude: editing.latitude, longitude: editing.longitude, geofenceRadius: editing.radius_m } : EMPTY)
  const [touched, setTouched] = useState(false)

  const save = useMutation({
    mutationFn: (body: ECLocationIn) => (editing ? ecAPI.update(editing.id, body) : ecAPI.create(body)),
    onSuccess: () => {
      toast.success(editing ? 'EC updated' : 'EC added')
      void qc.invalidateQueries({ queryKey: ['ec-locations'] })
      onClose()
    },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not save the EC.')),
  })

  const nameError = touched && !name.trim() ? 'Name is required' : null
  const pinError = touched && (loc.latitude == null || loc.longitude == null) ? 'Drop a pin on the map' : null
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!name.trim() || loc.latitude == null || loc.longitude == null) return
    save.mutate({ name: name.trim(), latitude: loc.latitude, longitude: loc.longitude, radius_m: loc.geofenceRadius ?? 100, is_active: active })
  }

  return (
    <Dialog open={ec !== null} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit EC location' : 'Add EC location'}</DialogTitle>
            <DialogDescription>People marking "Working at EC" must be inside this radius.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="ec-name">Name</Label>
            <Input id="ec-name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameError} />
            {nameError && <p className="text-xs text-destructive">{nameError}</p>}
          </div>
          <LocationPicker value={loc} onChange={setLoc} />
          {pinError && <p className="text-xs text-destructive">{pinError}</p>}
          <div className="flex items-center gap-2">
            <Checkbox id="ec-active" checked={active} onCheckedChange={(v) => setActive(v === true)} />
            <Label htmlFor="ec-active">Active (selectable for attendance)</Label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function ECLocations() {
  const [dialog, setDialog] = useState<ECLocation | 'new' | null>(null)
  const q = useQuery({ queryKey: ['ec-locations', true], queryFn: () => ecAPI.list(true) })
  return (
    <div className="space-y-4">
      <PageHeader title="EC locations" description="Experience centres staff may mark attendance at" actions={<Button onClick={() => setDialog('new')}><Plus className="size-4" /> Add EC</Button>} />
      {q.isPending && <LoadingList />}
      {q.isError && <ErrorState message={getApiErrorMessage(q.error, 'Could not load EC locations.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.data && q.data.length === 0 && <EmptyState title="No EC locations yet" action={<Button onClick={() => setDialog('new')}><Plus className="size-4" /> Add EC</Button>} />}
      {q.data && q.data.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((e) => (
            <li key={e.id}>
              <Card>
                <CardContent className="flex items-start justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-medium">{e.name}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-mono tabular-nums">{e.latitude.toFixed(5)}, {e.longitude.toFixed(5)}</span> · <span className="font-mono tabular-nums">{e.radius_m} m</span></p>
                    <StatusBadge status={e.is_active ? 'success' : 'neutral'}>{e.is_active ? 'Active' : 'Inactive'}</StatusBadge>
                  </div>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${e.name}`} onClick={() => setDialog(e)}><Pencil className="size-4" /></Button>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {dialog !== null && <ECDialog key={dialog === 'new' ? 'new' : dialog.id} ec={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}
```

(`key` on `ECDialog` remounts it per EC so the lazy `useState` initialisers pick up the right values without an effect.)

- [ ] **Step 4: Route**

In `App.tsx`: import `ManagerOnly` from `@/components/AppShell`, add `const ECLocations = lazy(() => import('@/pages/ECLocations'))`, and inside the `AppShell` route (sibling of `StaffOnly`) add:

```tsx
            <Route element={<ManagerOnly />}>
              <Route path="ec-locations" element={<ECLocations />} />
            </Route>
```

- [ ] **Step 5: README**

In `fieldapi/README.md`, add rows to the endpoint table (or a bullet list if there is none):

```
| attendance | `GET /field/attendance?days=14`, `GET /field/attendance/sites`, `GET /field/attendance/team?date&supervisor_id` (staff), `POST /field/attendance` (multipart: mode, job_id?, ec_id?, latitude?, longitude?, photo?) |
| ec | `GET /field/ec-locations?include_inactive` (any user; inactive only for managers), `POST /field/ec-locations`, `PUT /field/ec-locations/{id}` (managers) |
| ips | `POST /field/ips/external {name, phone_number}` (supervisors) |
```

- [ ] **Step 6: Checks**

Run: `cd fieldapp && npm run build && npm run lint && npx vitest run`
Expected: all exit 0.
Run: `/Users/ayena/Documents/partner-app-dashboard/venv/bin/python -m pytest fieldapi/tests -q`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add fieldapp/src/pages/ECLocations.tsx fieldapp/src/components/AppShell.tsx fieldapp/src/components/nav.ts fieldapp/src/App.tsx fieldapi/README.md
git commit -m "feat(fieldapp): manager EC locations page and manager-only routing

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

## Manual verification (after all tasks)

With both services running (`uvicorn fieldapi.main:app --port 8001` from the repo root with `PYTHONPATH=.`; `npm run dev` in `fieldapp/`), at 390 px and desktop:

1. IP: sign in with OTP → lands on Attendance → "At site" lists only assigned active sites → GPS + selfie → outside fence shows "You are N m from X; allowed R m" with Try again → inside fence marks; history shows absent gaps.
2. Supervisor: Attendance shows the gate notice until sites are saved; EC and Leave work regardless; Team today lists mapped IPs with status; IPs screen adds an external IP, who then appears in the team list as Absent.
3. Manager: EC locations add/edit/deactivate; inactive EC disappears from the attendance EC picker; Team filtered by supervisor id.
4. Light/dark: badges and alerts use token tones only.
