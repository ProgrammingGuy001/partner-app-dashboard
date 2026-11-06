# Field App Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up `fieldapi/` (thin FastAPI on the shared DB) and `fieldapp/` (Modula Vite SPA) with auth for all three roles, the app shell, Jobs (list / create with CRM + location + IP + duplicate check / detail), and the daily active-sites gate backed by the new `job_active_days` table.

**Architecture:** `fieldapi` is a second FastAPI process in this repo that imports models, security helpers and services from `app/` and exposes only `/field/*` routes. New tables are declared in `app/model/field.py` and migrated by one Alembic revision in `app/alembic` so there is one metadata and one migrator. `fieldapp` talks to `${VITE_API_BASE_URL}/field` with cookies; sessions are shared with the old API because the cookie names and JWT secret are the same.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, pytest (SQLite). Vite 7, React 19, TypeScript, Tailwind v4, shadcn (new-york, Lucide), TanStack Query v5, react-router-dom v7, react-hook-form + zod, axios, react-leaflet, sonner, next-themes.

**Spec:** `docs/superpowers/specs/2026-11-06-fieldapp-design.md`

## Global Constraints

- Modula tokens only: `fieldapp/src/App.css` is a verbatim copy of `admin_dashboard/src/App.css`; never add hex colours or Tailwind palette classes (`bg-blue-500` etc.). Fonts load from Google Fonts in `index.html`.
- Logo: copy `admin_dashboard/public/logo.png` unchanged. Alt text "Modula, a JSW Enterprise".
- Every API-backed screen renders loading (Skeleton), empty, error (Alert destructive + retry) and partial-data states.
- Phone numbers: use `app.schemas.ip.normalize_phone_number` (returns `91XXXXXXXXXX`).
- `fieldapi` never defines a table; models live in `app/model/`.
- Run backend tests from the repo root: `python -m pytest fieldapi/tests -q` (needs `app/.env.test` like the existing `app/test_*.py`).
- Run frontend checks from `fieldapp/`: `npm run build && npm run lint`.
- Dev ports: fieldapi `8001`, fieldapp `5174` (already in the default `CORS_ORIGINS`).
- Commit after every task. Commit messages end with `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.

---

## File structure

**Backend (`fieldapi/`)**
- `fieldapi/__init__.py` — empty.
- `fieldapi/main.py` — app factory: CORS, origin-check middleware, routers under `/field`, `/field/health`.
- `fieldapi/deps.py` — `Principal` dataclass, `current_principal`, `require_staff`, `scoped_supervisor_ids`.
- `fieldapi/schemas.py` — Pydantic models shared by routers (`MeResponse`, `FieldJobCreate`, `FieldJobResponse`, `ActiveDaysPayload`, …).
- `fieldapi/routers/auth.py` — login / otp / verify-otp / refresh / logout / me.
- `fieldapi/routers/jobs.py` — list, get, create, update, start/pause/finish, search-leads, lookup-lead, resolve-map-url.
- `fieldapi/routers/active_days.py` — GET/POST active days.
- `fieldapi/services/ips.py` — `ensure_external_ip`.
- `fieldapi/services/jobs.py` — `find_duplicate_jobs`, `job_to_response`.
- `fieldapi/tests/conftest.py` — SQLite engine, `client` fixture, cookie helpers.
- `fieldapi/tests/test_*.py` — one file per router.
- `app/model/field.py` — `JobActiveDay`, `ECLocation`, `FieldAttendance`.
- `app/alembic/versions/0015_field_app_tables.py`.
- `app/services/odoo_service.py` — additive: `stage_id` in `lookup_crm_lead`.

**Frontend (`fieldapp/`)**
- Config: `package.json`, `vite.config.ts`, `tsconfig*.json`, `eslint.config.js`, `components.json`, `index.html`, `public/logo.png`, `public/manifest.webmanifest`.
- `src/main.tsx`, `src/App.tsx`, `src/App.css` (copy), `src/index.css` (copy).
- `src/api/client.ts` — axios instance.
- `src/api/types.ts` — shared TS types.
- `src/api/auth.ts`, `src/api/jobs.ts`, `src/api/activeDays.ts`.
- `src/hooks/useMe.ts`.
- `src/lib/utils.ts`, `src/lib/apiError.ts`, `src/lib/jobStatus.ts` (copies).
- `src/components/ui/*` (copy), `StatusBadge.tsx`, `PageHeader.tsx`, `LocationPicker.tsx`, `theme-toggle.tsx`, `ErrorBoundary.tsx` (copies).
- `src/components/QueryState.tsx` — `LoadingList`, `EmptyState`, `ErrorState`, `PartialBanner`.
- `src/components/AppShell.tsx` — sidebar (md+) + bottom nav (mobile) + header; role-aware nav.
- `src/components/DailyGate.tsx` — the active-sites dialog.
- `src/pages/Login.tsx`, `src/pages/Jobs.tsx`, `src/pages/JobCreate.tsx`, `src/pages/JobDetail.tsx`.

---

### Task 1: fieldapi skeleton, principal dependency, test harness

**Files:**
- Create: `fieldapi/__init__.py`, `fieldapi/main.py`, `fieldapi/deps.py`, `fieldapi/routers/__init__.py`, `fieldapi/services/__init__.py`, `fieldapi/tests/__init__.py`, `fieldapi/tests/conftest.py`, `fieldapi/tests/test_deps.py`

**Interfaces:**
- Produces: `fieldapi.deps.Principal(kind: Literal["ip","supervisor","manager"], user, supervisor_ids: list[int] | None)`, `current_principal(request, db) -> Principal`, `require_staff(p) -> Principal`, `scoped_supervisor_ids(db, p, requested: int | None) -> list[int] | None`.
- Produces: `fieldapi.main.app`, `fieldapi.main.create_app()`.
- Produces (tests): fixtures `db`, `client`, helpers `admin_cookie(email)`, `ip_cookie(ip_id)`, `make_supervisor(db, email)`, `make_manager(db, email)`, `make_ip(db, phone, supervisor=None)`.

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/conftest.py`:

```python
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import app.model  # noqa: F401  registers every table on Base
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, get_db
from app.model.ip import IPAdminAssignment, ip as IP
from app.model.user import User
from fieldapi.main import create_app


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kw):
    return "JSON"


ORIGIN = "http://localhost:5174"


@pytest.fixture()
def engine():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    yield engine
    Base.metadata.drop_all(engine)


@pytest.fixture()
def db(engine):
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    yield session
    session.close()


@pytest.fixture()
def client(engine):
    app = create_app()
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def _override():
        s = factory()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _override
    with TestClient(app, headers={"Origin": ORIGIN}) as c:
        yield c


def admin_cookie(email: str) -> dict[str, str]:
    return {settings.ADMIN_AUTH_COOKIE_NAME: f"Bearer {create_access_token({'sub': email})}"}


def ip_cookie(ip_id: int) -> dict[str, str]:
    return {settings.IP_AUTH_COOKIE_NAME: f"Bearer {create_access_token({'sub': str(ip_id)})}"}


def make_supervisor(db: Session, email: str = "sup@example.com", **flags) -> User:
    u = User(email=email, name=email.split("@")[0], is_active=True, is_approved=True, **flags)
    db.add(u)
    db.commit()
    return u


def make_manager(db: Session, email: str = "boss@example.com") -> User:
    return make_supervisor(db, email, is_superadmin=True)


def make_ip(db: Session, phone: str = "919000000001", supervisor: User | None = None, **kw) -> IP:
    row = IP(phone_number=phone, first_name="Test", last_name="IP", city="", is_id_verified=True, **kw)
    db.add(row)
    db.flush()
    if supervisor is not None:
        db.add(IPAdminAssignment(ip_id=row.id, admin_id=supervisor.id))
    db.commit()
    return row
```

`fieldapi/tests/test_deps.py`:

```python
from fieldapi.tests.conftest import admin_cookie, ip_cookie, make_ip, make_manager, make_supervisor


def test_health(client):
    assert client.get("/field/health").json() == {"status": "ok"}


def test_me_requires_auth(client):
    assert client.get("/field/auth/me").status_code == 401


def test_me_maps_roles(client, db):
    sup = make_supervisor(db)
    boss = make_manager(db)
    worker = make_ip(db, supervisor=sup)

    r = client.get("/field/auth/me", cookies=admin_cookie(sup.email)).json()
    assert r["kind"] == "supervisor" and r["supervisor_ids"] == [sup.id]

    r = client.get("/field/auth/me", cookies=admin_cookie(boss.email)).json()
    assert r["kind"] == "manager" and r["supervisor_ids"] is None

    r = client.get("/field/auth/me", cookies=ip_cookie(worker.id)).json()
    assert r["kind"] == "ip" and r["id"] == worker.id and r["phone_number"] == worker.phone_number


def test_cookie_mutation_needs_known_origin(client, db):
    sup = make_supervisor(db)
    r = client.post("/field/auth/logout", cookies=admin_cookie(sup.email), headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m pytest fieldapi/tests/test_deps.py -q`
Expected: ImportError on `fieldapi.main`.

- [ ] **Step 3: Write `fieldapi/deps.py`**

```python
"""Who is calling: one principal type for IPs, supervisors and managers."""

from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import decode_access_token, strip_bearer_prefix
from app.database import get_db
from app.model.ip import ip as IP
from app.model.user import User
from app.utils.admin_scope import is_manager, supervisor_ids

Kind = Literal["ip", "supervisor", "manager"]


@dataclass
class Principal:
    kind: Kind
    user: IP | User
    supervisor_ids: list[int] | None  # None means every supervisor (manager scope)

    @property
    def id(self) -> int:
        return self.user.id

    @property
    def is_staff(self) -> bool:
        return self.kind != "ip"


def _raw_token(request: Request) -> str | None:
    # Admin cookie first: a supervisor who also tests as an IP on one browser is the
    # rarer case, and login clears the other pair anyway.
    for name in (settings.ADMIN_AUTH_COOKIE_NAME, settings.IP_AUTH_COOKIE_NAME):
        if token := request.cookies.get(name):
            return token
    return request.headers.get("Authorization")


def current_principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    payload = decode_access_token(strip_bearer_prefix(_raw_token(request)))
    sub = (payload or {}).get("sub")
    if not sub:
        raise HTTPException(status_code=401, detail="Not authenticated")

    if str(sub).isdigit():
        row = db.get(IP, int(sub))
        if row is None:
            raise HTTPException(status_code=401, detail="Not authenticated")
        return Principal(kind="ip", user=row, supervisor_ids=None)

    user = db.scalar(select(User).where(User.email == sub))
    if user is None or not user.is_active or not user.is_approved:
        raise HTTPException(status_code=401, detail="Not authenticated")
    kind: Kind = "manager" if is_manager(user) else "supervisor"
    return Principal(kind=kind, user=user, supervisor_ids=supervisor_ids(db, user))


def require_staff(p: Principal = Depends(current_principal)) -> Principal:
    if not p.is_staff:
        raise HTTPException(status_code=403, detail="Supervisors and managers only")
    return p


def scoped_supervisor_ids(p: Principal, requested: int | None) -> list[int] | None:
    """Which supervisors' data the caller may see, narrowed by an optional filter."""
    if requested is None:
        return p.supervisor_ids
    if p.supervisor_ids is None or requested in p.supervisor_ids:
        return [requested]
    raise HTTPException(status_code=403, detail="Supervisor is outside your mapped scope")
```

- [ ] **Step 4: Write `fieldapi/main.py`**

```python
"""Field app API: a thin FastAPI on the shared database, mounted under /field."""

from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import settings
from app.utils.rate_limiter import limiter
from fieldapi.routers import auth


def _request_origin(request: Request) -> str | None:
    origin = request.headers.get("origin")
    if origin:
        return origin.rstrip("/")
    referer = request.headers.get("referer")
    if referer:
        parsed = urlsplit(referer)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
    return None


def create_app() -> FastAPI:
    app = FastAPI(title="Modula Field API", docs_url="/field/docs", openapi_url="/field/openapi.json")
    app.state.limiter = limiter

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-Requested-With"],
        max_age=600,
    )

    @app.middleware("http")
    async def block_cross_site_cookie_mutations(request: Request, call_next):
        if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            names = {
                settings.ADMIN_AUTH_COOKIE_NAME,
                settings.IP_AUTH_COOKIE_NAME,
                settings.ADMIN_REFRESH_COOKIE_NAME,
                settings.IP_REFRESH_COOKIE_NAME,
            }
            if any(n in request.cookies for n in names):
                allowed = {o.rstrip("/") for o in settings.cors_origins_list}
                if _request_origin(request) not in allowed:
                    return JSONResponse(status_code=403, content={"detail": "Cross-site request blocked"})
        return await call_next(request)

    @app.get("/field/health")
    def health():
        return {"status": "ok"}

    app.include_router(auth.router, prefix="/field/auth", tags=["auth"])
    return app


app = create_app()
```

- [ ] **Step 5: Write a minimal `fieldapi/routers/auth.py` with only `me` and `logout`** (Task 2 fills in the rest)

```python
from fastapi import APIRouter, Depends, Response

from app.config import settings
from app.core.security import clear_cookie, revoke_refresh_tokens
from app.database import get_db
from fieldapi.deps import Principal, current_principal
from fieldapi.schemas import MeResponse

router = APIRouter()


@router.get("/me", response_model=MeResponse)
def me(p: Principal = Depends(current_principal)):
    return MeResponse.from_principal(p)


@router.post("/logout")
def logout(response: Response, p: Principal = Depends(current_principal), db=Depends(get_db)):
    subject = str(p.id) if p.kind == "ip" else p.user.email
    revoke_refresh_tokens(db, subject)
    db.commit()
    for key in (
        settings.ADMIN_AUTH_COOKIE_NAME,
        settings.ADMIN_REFRESH_COOKIE_NAME,
        settings.IP_AUTH_COOKIE_NAME,
        settings.IP_REFRESH_COOKIE_NAME,
    ):
        clear_cookie(response, key=key)
    return {"message": "Logged out"}
```

- [ ] **Step 6: Write `fieldapi/schemas.py` with `MeResponse`**

```python
from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.job import JobCreate, JobResponse, JobUpdate


class MeResponse(BaseModel):
    kind: Literal["ip", "supervisor", "manager"]
    id: int
    name: str
    email: Optional[str] = None
    phone_number: Optional[str] = None
    is_internal: Optional[bool] = None
    supervisor_ids: Optional[list[int]] = None

    @classmethod
    def from_principal(cls, p) -> "MeResponse":
        u = p.user
        if p.kind == "ip":
            name = " ".join(x for x in (u.first_name, u.last_name) if x) or u.phone_number
            return cls(kind="ip", id=u.id, name=name, phone_number=u.phone_number, is_internal=u.is_internal)
        return cls(kind=p.kind, id=u.id, name=u.name or u.email, email=u.email, supervisor_ids=p.supervisor_ids)
```

- [ ] **Step 7: Create empty `fieldapi/__init__.py`, `fieldapi/routers/__init__.py`, `fieldapi/services/__init__.py`, `fieldapi/tests/__init__.py`.**

- [ ] **Step 8: Run tests**

Run: `python -m pytest fieldapi/tests/test_deps.py -q`
Expected: 4 passed.

- [ ] **Step 9: Commit**

```bash
git add fieldapi
git commit -m "feat(fieldapi): app skeleton, principal dependency, test harness

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Auth router — email login, phone OTP, refresh

**Files:**
- Modify: `fieldapi/routers/auth.py`
- Modify: `fieldapi/schemas.py` (add `EmailLogin`, `PhoneLogin`, `OtpVerify`)
- Test: `fieldapi/tests/test_auth.py`

**Interfaces:**
- Produces: `POST /field/auth/login {email, password}`, `POST /field/auth/otp {phone_number}`, `POST /field/auth/verify-otp {phone_number, otp}`, `POST /field/auth/refresh`. All set cookies and (except refresh) return `MeResponse`.

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_auth.py`:

```python
from unittest.mock import patch

from app.config import settings
from app.core.security import hash_password
from fieldapi.tests.conftest import make_ip, make_supervisor


def test_email_login_sets_admin_cookies_and_returns_me(client, db):
    sup = make_supervisor(db)
    sup.password = hash_password("secret123")
    db.commit()

    r = client.post("/field/auth/login", json={"email": sup.email, "password": "secret123"})
    assert r.status_code == 200
    assert r.json()["kind"] == "supervisor"
    assert settings.ADMIN_AUTH_COOKIE_NAME in r.cookies
    assert settings.ADMIN_REFRESH_COOKIE_NAME in r.cookies


def test_email_login_rejects_bad_password(client, db):
    sup = make_supervisor(db)
    sup.password = hash_password("secret123")
    db.commit()
    r = client.post("/field/auth/login", json={"email": sup.email, "password": "nope"})
    assert r.status_code == 401


def test_phone_otp_flow_sets_ip_cookies(client, db):
    worker = make_ip(db, phone="919000000001")
    with patch("fieldapi.routers.auth.OTPService.send_otp", return_value={"success": True}) as send:
        r = client.post("/field/auth/otp", json={"phone_number": "9000000001"})
        assert r.status_code == 200
        send.assert_called_once()
    with patch("fieldapi.routers.auth.OTPService.verify_otp", return_value=True):
        r = client.post("/field/auth/verify-otp", json={"phone_number": "9000000001", "otp": "123456"})
    assert r.status_code == 200
    assert r.json()["kind"] == "ip" and r.json()["id"] == worker.id
    assert settings.IP_AUTH_COOKIE_NAME in r.cookies


def test_refresh_rotates_admin_session(client, db):
    sup = make_supervisor(db)
    sup.password = hash_password("secret123")
    db.commit()
    client.post("/field/auth/login", json={"email": sup.email, "password": "secret123"})
    old_refresh = client.cookies.get(settings.ADMIN_REFRESH_COOKIE_NAME)
    r = client.post("/field/auth/refresh")
    assert r.status_code == 200
    assert client.cookies.get(settings.ADMIN_REFRESH_COOKIE_NAME) != old_refresh
    # the consumed token is single-use
    client.cookies.set(settings.ADMIN_REFRESH_COOKIE_NAME, old_refresh)
    assert client.post("/field/auth/refresh").status_code == 401
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m pytest fieldapi/tests/test_auth.py -q`
Expected: 404s / import errors.

- [ ] **Step 3: Add request schemas to `fieldapi/schemas.py`**

```python
class EmailLogin(BaseModel):
    email: str
    password: str


class PhoneLogin(BaseModel):
    phone_number: str

    @model_validator(mode="after")
    def _normalize(self):
        from app.schemas.ip import normalize_phone_number
        self.phone_number = normalize_phone_number(self.phone_number)
        return self


class OtpVerify(PhoneLogin):
    otp: str = Field(min_length=4, max_length=8)
```

- [ ] **Step 4: Replace `fieldapi/routers/auth.py` with the full router**

```python
"""Login for every role. Cookies and JWTs are the ones the old API issues, so a
session made here is valid there and vice versa."""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import (
    clear_cookie,
    consume_refresh_token,
    create_access_token,
    create_refresh_token,
    decode_refresh_token,
    revoke_refresh_tokens,
    set_bearer_cookie,
    store_refresh_token,
    strip_bearer_prefix,
    verify_hashed_password,
)
from app.crud.user import get_user_by_email
from app.database import get_db
from app.model.ip import ip as IP
from app.services.otp_service import OTPService
from app.utils.rate_limiter import limiter
from fieldapi.deps import Principal, current_principal
from fieldapi.schemas import EmailLogin, MeResponse, OtpVerify, PhoneLogin

router = APIRouter()

ADMIN_PAIR = (settings.ADMIN_AUTH_COOKIE_NAME, settings.ADMIN_REFRESH_COOKIE_NAME)
IP_PAIR = (settings.IP_AUTH_COOKIE_NAME, settings.IP_REFRESH_COOKIE_NAME)


def _issue(response: Response, db: Session, subject: str, pair: tuple[str, str], other: tuple[str, str]) -> None:
    access = create_access_token({"sub": subject}, expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES))
    refresh = create_refresh_token({"sub": subject})
    store_refresh_token(db, subject, refresh)
    db.commit()
    set_bearer_cookie(response, key=pair[0], token=access, max_age=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60)
    set_bearer_cookie(response, key=pair[1], token=refresh, max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60)
    for key in other:
        clear_cookie(response, key=key)


@router.post("/login", response_model=MeResponse)
@limiter.limit("5/minute")
def login(request: Request, response: Response, body: EmailLogin, db: Session = Depends(get_db)):
    user = get_user_by_email(db, body.email)
    if not user or not verify_hashed_password(body.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if not user.is_approved or not user.is_active:
        raise HTTPException(status_code=401, detail="User not approved or inactive")
    _issue(response, db, user.email, ADMIN_PAIR, IP_PAIR)
    return MeResponse.from_principal(_principal_for_admin(db, user))


def _principal_for_admin(db: Session, user) -> Principal:
    from app.utils.admin_scope import is_manager, supervisor_ids
    return Principal(kind="manager" if is_manager(user) else "supervisor", user=user, supervisor_ids=supervisor_ids(db, user))


@router.post("/otp")
@limiter.limit("5/minute")
def send_otp(request: Request, body: PhoneLogin, db: Session = Depends(get_db)):
    # Same reply whether or not the number exists: no account enumeration.
    user = db.query(IP).filter(IP.phone_number == body.phone_number).first()
    if user:
        first = user.first_name.split()[0] if user.first_name else "User"
        if not OTPService.send_otp(db, body.phone_number, first).get("success"):
            raise HTTPException(status_code=500, detail="Failed to send OTP. Please try again.")
    return {"message": "If this number is registered, an OTP has been sent.", "phone_number": body.phone_number}


@router.post("/verify-otp", response_model=MeResponse)
@limiter.limit("10/minute")
def verify_otp(request: Request, response: Response, body: OtpVerify, db: Session = Depends(get_db)):
    user = db.query(IP).filter(IP.phone_number == body.phone_number).first()
    if not user or not OTPService.verify_otp(db, body.phone_number, body.otp):
        raise HTTPException(status_code=400, detail="Invalid or expired OTP")
    user.is_phone_verified = True
    db.commit()
    _issue(response, db, str(user.id), IP_PAIR, ADMIN_PAIR)
    return MeResponse.from_principal(Principal(kind="ip", user=user, supervisor_ids=None))


@router.post("/refresh")
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    for pair, other in ((ADMIN_PAIR, IP_PAIR), (IP_PAIR, ADMIN_PAIR)):
        raw = request.cookies.get(pair[1])
        if not raw:
            continue
        token = strip_bearer_prefix(raw)
        payload = decode_refresh_token(token)
        subject = (payload or {}).get("sub")
        if not subject or not consume_refresh_token(db, token):
            raise HTTPException(status_code=401, detail="Invalid or expired refresh token")
        db.commit()
        _issue(response, db, subject, pair, other)
        return {"message": "Session refreshed"}
    raise HTTPException(status_code=401, detail="No refresh token provided")


@router.get("/me", response_model=MeResponse)
def me(p: Principal = Depends(current_principal)):
    return MeResponse.from_principal(p)


@router.post("/logout")
def logout(response: Response, p: Principal = Depends(current_principal), db: Session = Depends(get_db)):
    subject = str(p.id) if p.kind == "ip" else p.user.email
    revoke_refresh_tokens(db, subject)
    db.commit()
    for key in ADMIN_PAIR + IP_PAIR:
        clear_cookie(response, key=key)
    return {"message": "Logged out"}
```

- [ ] **Step 5: Run tests**

Run: `python -m pytest fieldapi/tests -q`
Expected: all pass. If `consume_refresh_token` expects a committed session, the test for rotation still passes because `_issue` commits.

- [ ] **Step 6: Commit**

```bash
git add fieldapi
git commit -m "feat(fieldapi): email, OTP and refresh auth under /field/auth

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: New tables — models and Alembic migration

**Files:**
- Create: `app/model/field.py`, `app/alembic/versions/0015_field_app_tables.py`
- Modify: `app/model/__init__.py` (append import)
- Test: `fieldapi/tests/test_models.py`

**Interfaces:**
- Produces: `app.model.field.JobActiveDay(job_id, work_date, supervisor_id)`, `ECLocation(name, latitude, longitude, radius_m, is_active)`, `FieldAttendance(subject_type, subject_id, work_date, mode, job_id, ec_id, latitude, longitude, distance_m, photo_url)`.

- [ ] **Step 1: Write the failing test**

`fieldapi/tests/test_models.py`:

```python
from datetime import date

import pytest
from sqlalchemy.exc import IntegrityError

from app.model.field import ECLocation, FieldAttendance, JobActiveDay
from app.model.job import Customer, Job
from fieldapi.tests.conftest import make_supervisor


def _job(db, sup):
    c = Customer(name="Acme", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status="created")
    db.add(j)
    db.commit()
    return j


def test_active_day_unique_per_job_and_date(db):
    sup = make_supervisor(db)
    j = _job(db, sup)
    db.add(JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id))
    db.commit()
    db.add(JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_field_attendance_one_per_subject_per_day(db):
    db.add(ECLocation(name="EC Mumbai", latitude=19.07, longitude=72.87, radius_m=150))
    db.commit()
    db.add(FieldAttendance(subject_type="ip", subject_id=7, work_date=date(2026, 11, 6), mode="leave"))
    db.commit()
    db.add(FieldAttendance(subject_type="ip", subject_id=7, work_date=date(2026, 11, 6), mode="leave"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m pytest fieldapi/tests/test_models.py -q`
Expected: `ModuleNotFoundError: app.model.field`.

- [ ] **Step 3: Write `app/model/field.py`**

```python
"""Tables owned by the field app (fieldapi). Declared here so the single Alembic
metadata in app/ migrates them; fieldapi only reads and writes them."""

from datetime import date, datetime
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.database import Base


class JobActiveDay(Base):
    """A supervisor declared this job an active site on this date. Count = man-days."""

    __tablename__ = "job_active_days"
    __table_args__ = (UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_id: Mapped[int] = mapped_column(Integer, ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False, index=True)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    supervisor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("admin.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ECLocation(Base):
    __tablename__ = "ec_locations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    radius_m: Mapped[int] = mapped_column(Integer, nullable=False, default=100, server_default="100")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")


class FieldAttendance(Base):
    """One row per person per day. No row by day end means absent (computed on read)."""

    __tablename__ = "field_attendance"
    __table_args__ = (
        UniqueConstraint("subject_type", "subject_id", "work_date", name="uq_field_attendance_day"),
        CheckConstraint("subject_type IN ('ip', 'admin')", name="ck_field_attendance_subject"),
        CheckConstraint("mode IN ('site', 'ec', 'leave')", name="ck_field_attendance_mode"),
        CheckConstraint(
            "(mode = 'site' AND job_id IS NOT NULL) OR (mode = 'ec' AND ec_id IS NOT NULL) OR mode = 'leave'",
            name="ck_field_attendance_target",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    subject_type: Mapped[str] = mapped_column(String(8), nullable=False)
    subject_id: Mapped[int] = mapped_column(Integer, nullable=False)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    mode: Mapped[str] = mapped_column(String(8), nullable=False)
    job_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("jobs.id"), nullable=True, index=True)
    ec_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("ec_locations.id"), nullable=True)
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    distance_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    photo_url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
```

- [ ] **Step 4: Register in `app/model/__init__.py`** — append:

```python
from .field import JobActiveDay, ECLocation, FieldAttendance  # noqa: F401
```

- [ ] **Step 5: Write `app/alembic/versions/0015_field_app_tables.py`**

```python
"""Field app tables: active days (man-days), EC locations, field attendance."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "job_active_days",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("job_id", sa.Integer, sa.ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("work_date", sa.Date, nullable=False),
        sa.Column("supervisor_id", sa.BigInteger, sa.ForeignKey("admin.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),
    )
    op.create_index("ix_job_active_days_job_id", "job_active_days", ["job_id"])
    op.create_index("ix_job_active_days_work_date", "job_active_days", ["work_date"])

    op.create_table(
        "ec_locations",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("latitude", sa.Float, nullable=False),
        sa.Column("longitude", sa.Float, nullable=False),
        sa.Column("radius_m", sa.Integer, nullable=False, server_default="100"),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default=sa.true()),
    )

    op.create_table(
        "field_attendance",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("subject_type", sa.String(8), nullable=False),
        sa.Column("subject_id", sa.Integer, nullable=False),
        sa.Column("work_date", sa.Date, nullable=False),
        sa.Column("mode", sa.String(8), nullable=False),
        sa.Column("job_id", sa.Integer, sa.ForeignKey("jobs.id"), nullable=True),
        sa.Column("ec_id", sa.Integer, sa.ForeignKey("ec_locations.id"), nullable=True),
        sa.Column("latitude", sa.Float, nullable=True),
        sa.Column("longitude", sa.Float, nullable=True),
        sa.Column("distance_m", sa.Float, nullable=True),
        sa.Column("photo_url", sa.String, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("subject_type", "subject_id", "work_date", name="uq_field_attendance_day"),
        sa.CheckConstraint("subject_type IN ('ip', 'admin')", name="ck_field_attendance_subject"),
        sa.CheckConstraint("mode IN ('site', 'ec', 'leave')", name="ck_field_attendance_mode"),
        sa.CheckConstraint(
            "(mode = 'site' AND job_id IS NOT NULL) OR (mode = 'ec' AND ec_id IS NOT NULL) OR mode = 'leave'",
            name="ck_field_attendance_target",
        ),
    )
    op.create_index("ix_field_attendance_work_date", "field_attendance", ["work_date"])
    op.create_index("ix_field_attendance_job_id", "field_attendance", ["job_id"])


def downgrade():
    op.drop_table("field_attendance")
    op.drop_table("ec_locations")
    op.drop_table("job_active_days")
```

- [ ] **Step 6: Run tests and the migration check**

Run: `python -m pytest fieldapi/tests/test_models.py -q` → 2 passed.
Run: `cd app && alembic heads` → prints `0015 (head)`. (Do not run `upgrade` against a shared database in this task; the startup migrator applies it on next boot of `app`.)

- [ ] **Step 7: Commit**

```bash
git add app/model/field.py app/model/__init__.py app/alembic/versions/0015_field_app_tables.py fieldapi/tests/test_models.py
git commit -m "feat(db): job_active_days, ec_locations, field_attendance tables

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Active days router (daily gate backend)

**Files:**
- Create: `fieldapi/routers/active_days.py`
- Modify: `fieldapi/schemas.py` (add `ActiveDaysPayload`, `ActiveDayJob`, `ActiveDaysResponse`), `fieldapi/main.py` (include router)
- Test: `fieldapi/tests/test_active_days.py`

**Interfaces:**
- Produces: `GET /field/active-days?date=YYYY-MM-DD&supervisor_id=` → `{work_date, done: bool, jobs: [{job_id, customer_name, city, type, has_location, active}]}`; `POST /field/active-days {work_date, job_ids}` → same shape. `done` = at least one `JobActiveDay` row exists for the scope on that date (also true when the supervisor saved an empty list — see `saved` below).
- Produces: `fieldapi.routers.active_days.gate_done(db, supervisor_id, work_date) -> bool` used by attendance in Phase 2.

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_active_days.py`:

```python
from datetime import date

from app.model.field import JobActiveDay
from app.model.job import Customer, Job
from fieldapi.tests.conftest import admin_cookie, make_manager, make_supervisor


def _job(db, sup, lat=19.0, lon=72.0, status="created"):
    c = Customer(name="Acme", city="Mumbai", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status=status, latitude=lat, longitude=lon)
    db.add(j)
    db.commit()
    return j


def test_get_lists_open_jobs_and_is_not_done(client, db):
    sup = make_supervisor(db)
    j = _job(db, sup)
    _job(db, sup, status="completed")
    r = client.get("/field/active-days?date=2026-11-06", cookies=admin_cookie(sup.email)).json()
    assert r["done"] is False
    assert [x["job_id"] for x in r["jobs"]] == [j.id]
    assert r["jobs"][0]["has_location"] is True and r["jobs"][0]["active"] is False


def test_post_is_idempotent_and_removes_unticked(client, db):
    sup = make_supervisor(db)
    a, b = _job(db, sup), _job(db, sup)
    ck = admin_cookie(sup.email)
    body = {"work_date": "2026-11-06", "job_ids": [a.id, b.id]}
    assert client.post("/field/active-days", json=body, cookies=ck).status_code == 200
    assert client.post("/field/active-days", json=body, cookies=ck).status_code == 200
    assert db.query(JobActiveDay).count() == 2
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [a.id]}, cookies=ck).json()
    assert r["done"] is True
    assert [x["job_id"] for x in r["jobs"] if x["active"]] == [a.id]
    assert db.query(JobActiveDay).count() == 1


def test_post_rejects_job_without_location(client, db):
    sup = make_supervisor(db)
    j = _job(db, sup, lat=None, lon=None)
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [j.id]}, cookies=admin_cookie(sup.email))
    assert r.status_code == 422
    assert "location" in r.json()["detail"].lower()


def test_post_rejects_other_supervisors_job(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "other@example.com")
    j = _job(db, other)
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [j.id]}, cookies=admin_cookie(sup.email))
    assert r.status_code == 403


def test_manager_can_filter_by_supervisor(client, db):
    boss = make_manager(db)
    sup = make_supervisor(db)
    j = _job(db, sup)
    r = client.get(f"/field/active-days?date=2026-11-06&supervisor_id={sup.id}", cookies=admin_cookie(boss.email)).json()
    assert [x["job_id"] for x in r["jobs"]] == [j.id]
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m pytest fieldapi/tests/test_active_days.py -q` → 404s.

- [ ] **Step 3: Add schemas to `fieldapi/schemas.py`**

```python
class ActiveDaysPayload(BaseModel):
    work_date: date
    job_ids: list[int]


class ActiveDayJob(BaseModel):
    job_id: int
    customer_name: Optional[str] = None
    city: Optional[str] = None
    type: Optional[str] = None
    status: str
    has_location: bool
    active: bool


class ActiveDaysResponse(BaseModel):
    work_date: date
    done: bool
    jobs: list[ActiveDayJob]
```

- [ ] **Step 4: Write `fieldapi/routers/active_days.py`**

```python
"""The daily gate: which of a supervisor's sites are active today. Rows = man-days."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.model.field import JobActiveDay
from app.model.job import Job
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import ActiveDayJob, ActiveDaysPayload, ActiveDaysResponse

router = APIRouter()

OPEN_STATUSES = ("created", "in_progress", "paused")


def gate_done(db: Session, supervisor_id: int, work_date: date) -> bool:
    return db.scalar(
        select(JobActiveDay.id).where(JobActiveDay.supervisor_id == supervisor_id, JobActiveDay.work_date == work_date).limit(1)
    ) is not None


def _open_jobs(db: Session, supervisor_ids: list[int] | None) -> list[Job]:
    stmt = select(Job).options(selectinload(Job.customer)).where(Job.status.in_(OPEN_STATUSES))
    if supervisor_ids is not None:
        stmt = stmt.where(Job.admin_assigned.in_(supervisor_ids))
    return list(db.scalars(stmt.order_by(Job.id.desc())))


def _response(db: Session, supervisor_ids: list[int] | None, work_date: date) -> ActiveDaysResponse:
    jobs = _open_jobs(db, supervisor_ids)
    stmt = select(JobActiveDay).where(JobActiveDay.work_date == work_date)
    if supervisor_ids is not None:
        stmt = stmt.where(JobActiveDay.supervisor_id.in_(supervisor_ids))
    active = {row.job_id for row in db.scalars(stmt)}
    return ActiveDaysResponse(
        work_date=work_date,
        done=bool(active),
        jobs=[
            ActiveDayJob(
                job_id=j.id,
                customer_name=j.customer.name if j.customer else None,
                city=j.customer.city if j.customer else None,
                type=j.job_type,
                status=j.status,
                has_location=j.latitude is not None and j.longitude is not None,
                active=j.id in active,
            )
            for j in jobs
        ],
    )


@router.get("", response_model=ActiveDaysResponse)
def get_active_days(
    date_: date = Query(default_factory=date.today, alias="date"),
    supervisor_id: int | None = None,
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    return _response(db, scoped_supervisor_ids(p, supervisor_id), date_)


@router.post("", response_model=ActiveDaysResponse)
def set_active_days(body: ActiveDaysPayload, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    if p.kind != "supervisor":
        raise HTTPException(status_code=403, detail="Only the site supervisor sets active days")
    wanted = set(body.job_ids)
    jobs = {j.id: j for j in _open_jobs(db, [p.id])}
    if not wanted <= jobs.keys():
        raise HTTPException(status_code=403, detail="One or more jobs are not your open sites")
    missing = [j for j in jobs.values() if j.id in wanted and (j.latitude is None or j.longitude is None)]
    if missing:
        raise HTTPException(status_code=422, detail=f"Set a location for: {', '.join(j.customer.name if j.customer else str(j.id) for j in missing)}")

    existing = {r.job_id: r for r in db.scalars(select(JobActiveDay).where(JobActiveDay.supervisor_id == p.id, JobActiveDay.work_date == body.work_date))}
    for job_id in wanted - existing.keys():
        db.add(JobActiveDay(job_id=job_id, work_date=body.work_date, supervisor_id=p.id))
    for job_id in existing.keys() - wanted:
        db.delete(existing[job_id])
    db.commit()
    return _response(db, [p.id], body.work_date)
```

- [ ] **Step 5: Mount in `fieldapi/main.py`**

```python
from fieldapi.routers import active_days, auth
...
    app.include_router(active_days.router, prefix="/field/active-days", tags=["active-days"])
```

- [ ] **Step 6: Run tests**

Run: `python -m pytest fieldapi/tests -q` → all pass.

- [ ] **Step 7: Commit**

```bash
git add fieldapi
git commit -m "feat(fieldapi): active-days endpoints for the daily site gate

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Jobs router — list, detail, create with duplicate check and supervisor external IP, CRM lookups

**Files:**
- Create: `fieldapi/routers/jobs.py`, `fieldapi/services/ips.py`, `fieldapi/services/jobs.py`
- Modify: `fieldapi/schemas.py`, `fieldapi/main.py`, `app/services/odoo_service.py:73-92` (add `stage_id`)
- Test: `fieldapi/tests/test_jobs.py`

**Interfaces:**
- Produces: `GET /field/jobs?status&search&supervisor_id&date` → `list[FieldJobResponse]` (= `JobResponse` + `active_today: bool`, `man_days: int`, `supervisor_id: int | None`).
- `GET /field/jobs/{id}` → `FieldJobResponse`.
- `POST /field/jobs` body `FieldJobCreate` (= `JobCreate` + `force: bool = False`, latitude/longitude required) → 201 `FieldJobResponse`; 409 `{detail, matches: [...]}` on duplicates.
- `PUT /field/jobs/{id}` body `JobUpdate` → `FieldJobResponse`.
- `POST /field/jobs/{id}/start|pause|finish` → `FieldJobResponse`.
- `GET /field/jobs/search-leads?q=`, `GET /field/jobs/lookup-lead/{id}` → lookup dict + `stage_id` + `suggested_type`.
- `POST /field/jobs/resolve-map-url {url}`.
- `fieldapi.services.ips.ensure_external_ip(db, name, phone_number, supervisor_id) -> ip`.
- `fieldapi.services.jobs.find_duplicate_jobs(db, crm_lead_id, customer_phone) -> list[Job]`, `job_to_response(db, job, work_date) -> FieldJobResponse`.

- [ ] **Step 1: Write the failing tests**

`fieldapi/tests/test_jobs.py`:

```python
from datetime import date
from unittest.mock import patch

from app.model.field import JobActiveDay
from app.model.ip import IPAdminAssignment, ip as IP
from app.model.job import Customer, Job
from fieldapi.tests.conftest import admin_cookie, ip_cookie, make_ip, make_manager, make_supervisor

BASE = {
    "customer_name": "Acme Kitchens",
    "customer_phone": "9111111111",
    "address_line_1": "1 Main Rd",
    "city": "Mumbai",
    "state": "MH",
    "pincode": 400001,
    "type": "measurement",
    "latitude": 19.07,
    "longitude": 72.87,
    "slot_start": "10:00:00",
    "slot_end": "12:00:00",
}


def test_ip_cannot_list_jobs(client, db):
    w = make_ip(db)
    assert client.get("/field/jobs", cookies=ip_cookie(w.id)).status_code == 403


def test_create_requires_location(client, db):
    sup = make_supervisor(db)
    body = {**BASE}
    body.pop("latitude"); body.pop("longitude")
    r = client.post("/field/jobs", json=body, cookies=admin_cookie(sup.email))
    assert r.status_code == 422


def test_supervisor_creates_job_with_external_ip(client, db):
    sup = make_supervisor(db)
    body = {**BASE, "external_ip": {"name": "Ravi Kumar", "phone_number": "9222222222"}}
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json=body, cookies=admin_cookie(sup.email))
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["status"] == "pending_approval"
    ext = db.query(IP).filter(IP.phone_number == "919222222222").one()
    assert ext.is_internal is False and ext.is_id_verified is True
    assert db.query(IPAdminAssignment).filter_by(ip_id=ext.id, admin_id=sup.id).count() == 1
    assert j["assigned_ip_id"] == ext.id


def test_duplicate_customer_phone_returns_409_then_manager_force(client, db):
    sup = make_supervisor(db)
    boss = make_manager(db)
    with patch("app.crud.job.OdooService"):
        assert client.post("/field/jobs", json=BASE, cookies=admin_cookie(sup.email)).status_code == 201
        r = client.post("/field/jobs", json=BASE, cookies=admin_cookie(sup.email))
        assert r.status_code == 409
        assert len(r.json()["matches"]) == 1
        r = client.post("/field/jobs", json={**BASE, "force": True}, cookies=admin_cookie(sup.email))
        assert r.status_code == 403
        r = client.post("/field/jobs", json={**BASE, "force": True, "admin_assigned": sup.id}, cookies=admin_cookie(boss.email))
        assert r.status_code == 201


def test_list_marks_active_today_and_man_days(client, db):
    sup = make_supervisor(db)
    c = Customer(name="Acme", phone_number="919111111111")
    db.add(c); db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status="in_progress", latitude=1, longitude=1)
    db.add(j); db.flush()
    db.add_all([
        JobActiveDay(job_id=j.id, work_date=date(2026, 11, 5), supervisor_id=sup.id),
        JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id),
    ])
    db.commit()
    r = client.get("/field/jobs?date=2026-11-06", cookies=admin_cookie(sup.email)).json()
    assert r[0]["id"] == j.id and r[0]["active_today"] is True and r[0]["man_days"] == 2
    r = client.get("/field/jobs?date=2026-11-07", cookies=admin_cookie(sup.email)).json()
    assert r[0]["active_today"] is False


def test_supervisor_cannot_read_other_supervisors_job(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    c = Customer(name="X"); db.add(c); db.flush()
    j = Job(customer_id=c.id, admin_assigned=other.id, status="created"); db.add(j); db.commit()
    assert client.get(f"/field/jobs/{j.id}", cookies=admin_cookie(sup.email)).status_code == 404


def test_lookup_lead_suggests_type_from_stage(client, db):
    sup = make_supervisor(db)
    lead = {"crm_lead_id": 5, "customer_name": "A", "phone": "", "address_line_1": "", "address_line_2": "", "city": "", "state": "", "pincode": None, "stage_id": 20}
    with patch("fieldapi.routers.jobs.OdooService.lookup_crm_lead", return_value=lead):
        r = client.get("/field/jobs/lookup-lead/5", cookies=admin_cookie(sup.email)).json()
    assert r["suggested_type"] == "installation"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m pytest fieldapi/tests/test_jobs.py -q` → 404s / import errors.

- [ ] **Step 3: Add `stage_id` to `OdooService.lookup_crm_lead`** in `app/services/odoo_service.py`

Change the `fields` list to include `"stage_id"` and add to the returned dict:

```python
        stage = lead.get("stage_id")
        return {
            ...existing keys...,
            "stage_id": stage[0] if isinstance(stage, (list, tuple)) else None,
        }
```

(Existing callers ignore the extra key; `JobCreate` has no `stage_id` field so the admin dashboard is unaffected.)

- [ ] **Step 4: Write `fieldapi/services/ips.py`**

```python
"""External IPs are ip_user rows with is_internal=False, mapped to one supervisor."""

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.model.ip import IPAdminAssignment, ip as IP


def ensure_external_ip(db: Session, name: str, phone_number: str, supervisor_id: int) -> IP:
    row = db.query(IP).filter(IP.phone_number == phone_number).first()
    if row and row.is_internal:
        raise HTTPException(status_code=409, detail="This number belongs to an internal IP. Select them from the list.")
    first, _, last = " ".join(name.split()).partition(" ")
    if row is None:
        row = IP(phone_number=phone_number, first_name=first, last_name=last, city="", is_internal=False, is_id_verified=True)
        db.add(row)
        db.flush()
    else:
        row.first_name, row.last_name, row.is_id_verified = first, last, True
    if not db.query(IPAdminAssignment.id).filter_by(ip_id=row.id, admin_id=supervisor_id).first():
        db.add(IPAdminAssignment(ip_id=row.id, admin_id=supervisor_id))
        db.flush()
    return row
```

- [ ] **Step 5: Write `fieldapi/services/jobs.py`**

```python
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.model.field import JobActiveDay
from app.model.job import Customer, Job
from app.schemas.job import JobResponse
from fieldapi.schemas import FieldJobResponse

OPEN_STATUSES = ("created", "pending_approval", "in_progress", "paused")
LOAD = (selectinload(Job.customer), selectinload(Job.assigned_ip), selectinload(Job.user))


def find_duplicate_jobs(db: Session, crm_lead_id: int | None, customer_phone: str | None) -> list[Job]:
    clauses = []
    if crm_lead_id is not None:
        clauses.append(Job.crm_lead_id == crm_lead_id)
    if customer_phone:
        clauses.append(Job.customer.has(Customer.phone_number == customer_phone))
    if not clauses:
        return []
    stmt = select(Job).options(*LOAD).where(Job.status.in_(OPEN_STATUSES), or_(*clauses)).order_by(Job.id.desc())
    return list(db.scalars(stmt).unique())


def man_days(db: Session, job_ids: list[int]) -> dict[int, int]:
    if not job_ids:
        return {}
    rows = db.execute(
        select(JobActiveDay.job_id, func.count()).where(JobActiveDay.job_id.in_(job_ids)).group_by(JobActiveDay.job_id)
    )
    return {job_id: n for job_id, n in rows}


def active_on(db: Session, job_ids: list[int], work_date: date) -> set[int]:
    if not job_ids:
        return set()
    return set(db.scalars(select(JobActiveDay.job_id).where(JobActiveDay.job_id.in_(job_ids), JobActiveDay.work_date == work_date)))


def jobs_to_responses(db: Session, jobs: list[Job], work_date: date) -> list[FieldJobResponse]:
    ids = [j.id for j in jobs]
    days, active = man_days(db, ids), active_on(db, ids, work_date)
    return [
        FieldJobResponse(
            **JobResponse.model_validate(j).model_dump(),
            active_today=j.id in active,
            man_days=days.get(j.id, 0),
            supervisor_id=j.admin_assigned,
        )
        for j in jobs
    ]


def job_to_response(db: Session, job: Job, work_date: date) -> FieldJobResponse:
    return jobs_to_responses(db, [job], work_date)[0]
```

- [ ] **Step 6: Add schemas to `fieldapi/schemas.py`**

```python
class FieldJobCreate(JobCreate):
    force: bool = False

    @model_validator(mode="after")
    def _location_required(self):
        if self.latitude is None or self.longitude is None:
            raise ValueError("Set the site location (latitude and longitude) before creating the job")
        return self


class FieldJobResponse(JobResponse):
    active_today: bool = False
    man_days: int = 0
    supervisor_id: Optional[int] = None


class DuplicateMatch(BaseModel):
    id: int
    customer_name: Optional[str] = None
    status: str
    type: Optional[str] = None
    crm_lead_id: Optional[int] = None
    assigned_admin_name: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)
```

- [ ] **Step 7: Write `fieldapi/routers/jobs.py`**

```python
"""Jobs for supervisors and managers. Creation delegates to app.crud.job so the
approval flow, roster defaults and validators stay the same as the admin dashboard."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import JSONResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.crud.job import create_job, finish_job, pause_job, start_job, update_job
from app.database import get_db
from app.model.job import Customer, Job
from app.routes.crm_webhook import STAGE_JOB_TYPES
from app.schemas.ip import normalize_phone_number
from app.schemas.job import JobCreate, JobFinish, JobUpdate, MapUrlResolveRequest, MapUrlResolveResponse
from app.services.odoo_service import OdooService
from app.utils.maps_url import resolve as resolve_maps_url
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import DuplicateMatch, FieldJobCreate, FieldJobResponse
from fieldapi.services.ips import ensure_external_ip
from fieldapi.services.jobs import LOAD, find_duplicate_jobs, job_to_response, jobs_to_responses

router = APIRouter()


def _visible_job(db: Session, p: Principal, job_id: int) -> Job:
    job = db.scalar(select(Job).options(*LOAD).where(Job.id == job_id))
    if job is None or (p.supervisor_ids is not None and job.admin_assigned not in p.supervisor_ids):
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.get("/search-leads")
def search_leads(q: str = Query(min_length=2, max_length=100), _: Principal = Depends(require_staff)):
    return OdooService.search_crm_leads(q)


@router.get("/lookup-lead/{lead_id}")
def lookup_lead(lead_id: int, _: Principal = Depends(require_staff)):
    lead = OdooService.lookup_crm_lead(lead_id)
    return {**lead, "suggested_type": STAGE_JOB_TYPES.get(lead.get("stage_id"))}


@router.post("/resolve-map-url", response_model=MapUrlResolveResponse)
def resolve_map_url(body: MapUrlResolveRequest, _: Principal = Depends(require_staff)):
    try:
        return resolve_maps_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("", response_model=list[FieldJobResponse])
def list_jobs(
    status: str | None = None,
    search: str | None = None,
    supervisor_id: int | None = None,
    date_: date = Query(default_factory=date.today, alias="date"),
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    scope = scoped_supervisor_ids(p, supervisor_id)
    stmt = select(Job).options(*LOAD)
    if scope is not None:
        stmt = stmt.where(Job.admin_assigned.in_(scope))
    if status:
        stmt = stmt.where(Job.status == status)
    else:
        stmt = stmt.where(Job.status != "creation_rejected")
    if search:
        like = f"%{search.strip()}%"
        stmt = stmt.join(Job.customer).where(or_(Customer.name.ilike(like), Customer.city.ilike(like), Customer.phone_number.ilike(like)))
    jobs = list(db.scalars(stmt.order_by(Job.created_at.desc(), Job.id.desc()).limit(300)).unique())
    return jobs_to_responses(db, jobs, date_)


@router.get("/{job_id}", response_model=FieldJobResponse)
def get_job(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    return job_to_response(db, _visible_job(db, p, job_id), date.today())


@router.post("", response_model=FieldJobResponse, status_code=201)
def create(body: FieldJobCreate, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    is_manager = p.kind == "manager"
    phone = normalize_phone_number(body.customer_phone) if body.customer_phone else None
    matches = find_duplicate_jobs(db, body.crm_lead_id, phone)
    if matches and not body.force:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "An open job already exists for this customer or lead",
                "matches": [DuplicateMatch.model_validate(m).model_dump() for m in matches],
            },
        )
    if matches and body.force and not is_manager:
        raise HTTPException(status_code=403, detail="Only a manager can create a duplicate job")

    data = body.model_dump(exclude={"force"})
    if body.external_ip is not None and not is_manager:
        # Supervisors may add external IPs here; app.crud.job still reserves that for managers.
        ext = ensure_external_ip(db, body.external_ip.name, body.external_ip.phone_number, p.id)
        data["external_ip"], data["assigned_ip_id"] = None, ext.id

    job = create_job(db, JobCreate.model_validate(data), user_id=p.id, is_superadmin=is_manager)
    return job_to_response(db, _visible_job(db, p, job.id), date.today())


@router.put("/{job_id}", response_model=FieldJobResponse)
def update(job_id: int, body: JobUpdate, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    update_job(db, job_id, body, user_id=p.id, is_superadmin=p.kind == "manager")
    return job_to_response(db, _visible_job(db, p, job_id), date.today())


@router.post("/{job_id}/start", response_model=FieldJobResponse)
def start(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    start_job(db, job_id, user_id=p.id)
    return job_to_response(db, _visible_job(db, p, job_id), date.today())


@router.post("/{job_id}/pause", response_model=FieldJobResponse)
def pause(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    pause_job(db, job_id, user_id=p.id)
    return job_to_response(db, _visible_job(db, p, job_id), date.today())


@router.post("/{job_id}/finish", response_model=FieldJobResponse)
def finish(job_id: int, body: JobFinish, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    finish_job(db, job_id, body, user_id=p.id)
    return job_to_response(db, _visible_job(db, p, job_id), date.today())
```

Before finalising, open `app/crud/job.py` and copy the real signatures of `update_job` (line 710), `start_job` (987), `pause_job` (1041), `finish_job` (1211) and adjust the four calls above to match their positional/keyword parameters exactly (they take the job id, the payload where applicable, and the acting admin id; some also take `is_superadmin`). The test file does not exercise them, so verify by importing the module and reading the signatures with `python -c "import inspect, app.crud.job as j; print(inspect.signature(j.update_job), inspect.signature(j.start_job), inspect.signature(j.pause_job), inspect.signature(j.finish_job))"`.

- [ ] **Step 8: Mount in `fieldapi/main.py`**

```python
from fieldapi.routers import active_days, auth, jobs
...
    app.include_router(jobs.router, prefix="/field/jobs", tags=["jobs"])
```

- [ ] **Step 9: Run the full backend suite**

Run: `python -m pytest fieldapi/tests -q` → all pass. Also run the old suite touched by the Odoo change: `python -m pytest app/test_superadmin_job_assignment.py -q` → passes.

- [ ] **Step 10: Commit**

```bash
git add fieldapi app/services/odoo_service.py
git commit -m "feat(fieldapi): jobs router with duplicate check, supervisor external IP, CRM lookups

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: fieldapp scaffold — Vite, Modula tokens, shadcn ui, axios client

**Files:**
- Create: `fieldapp/package.json`, `fieldapp/vite.config.ts`, `fieldapp/tsconfig.json`, `fieldapp/tsconfig.app.json`, `fieldapp/tsconfig.node.json`, `fieldapp/eslint.config.js`, `fieldapp/components.json`, `fieldapp/index.html`, `fieldapp/public/logo.png`, `fieldapp/public/manifest.webmanifest`, `fieldapp/.env.example`, `fieldapp/.gitignore`, `fieldapp/src/main.tsx`, `fieldapp/src/App.tsx`, `fieldapp/src/App.css`, `fieldapp/src/index.css`, `fieldapp/src/api/client.ts`, `fieldapp/src/api/types.ts`, `fieldapp/src/components/ui/*`, `fieldapp/src/components/{StatusBadge,PageHeader,theme-toggle,ErrorBoundary,LocationPicker}.tsx`, `fieldapp/src/lib/{utils,apiError,jobStatus}.ts`, `fieldapp/src/hooks/use-mobile.ts`

**Interfaces:**
- Produces: `@/api/client` default axios instance with baseURL `${VITE_API_BASE_URL}/field`.
- Produces: `@/api/types` — `Me`, `Job`, `DuplicateMatch`, `ActiveDays`, `ActiveDayJob`, `LeadLookup`.

- [ ] **Step 1: Scaffold with Vite and copy shared files**

```bash
cd /Users/ayena/Documents/partner-app-dashboard
npm create vite@latest fieldapp -- --template react-ts
cd fieldapp
rm -rf src/assets src/App.css src/index.css src/App.tsx public/vite.svg
mkdir -p src/api src/components/ui src/lib src/hooks src/pages
cp ../admin_dashboard/src/App.css src/App.css
cp ../admin_dashboard/src/index.css src/index.css
cp ../admin_dashboard/src/components/ui/*.tsx src/components/ui/
cp ../admin_dashboard/src/components/{StatusBadge,PageHeader,theme-toggle,ErrorBoundary,LocationPicker}.tsx src/components/
cp ../admin_dashboard/src/lib/{utils,apiError,jobStatus}.ts src/lib/
cp ../admin_dashboard/src/hooks/use-mobile.ts src/hooks/
cp ../admin_dashboard/public/logo.png public/logo.png
cp ../admin_dashboard/tsconfig.json ../admin_dashboard/tsconfig.app.json ../admin_dashboard/tsconfig.node.json ../admin_dashboard/eslint.config.js ../admin_dashboard/components.json .
```

- [ ] **Step 2: Write `fieldapp/package.json`**

```json
{
  "name": "modula-fieldapp",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "lint": "eslint .",
    "preview": "vite preview",
    "test": "vitest run"
  },
  "dependencies": {
    "@hookform/resolvers": "^5.2.2",
    "@radix-ui/react-alert-dialog": "^1.1.15",
    "@radix-ui/react-avatar": "^1.1.11",
    "@radix-ui/react-checkbox": "^1.3.3",
    "@radix-ui/react-dialog": "^1.1.15",
    "@radix-ui/react-dropdown-menu": "^2.1.16",
    "@radix-ui/react-label": "^2.1.8",
    "@radix-ui/react-progress": "^1.1.8",
    "@radix-ui/react-scroll-area": "^1.2.10",
    "@radix-ui/react-select": "^2.2.6",
    "@radix-ui/react-separator": "^1.1.8",
    "@radix-ui/react-slot": "^1.2.4",
    "@radix-ui/react-tabs": "^1.1.13",
    "@radix-ui/react-toggle": "^1.1.10",
    "@radix-ui/react-toggle-group": "^1.1.11",
    "@radix-ui/react-tooltip": "^1.2.8",
    "@tailwindcss/vite": "^4.1.18",
    "@tanstack/react-query": "^5.90.16",
    "axios": "^1.13.2",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "leaflet": "^1.9.4",
    "lodash.debounce": "^4.0.8",
    "lucide-react": "^0.562.0",
    "next-themes": "^0.4.6",
    "react": "^19.2.0",
    "react-dom": "^19.2.0",
    "react-hook-form": "^7.71.0",
    "react-leaflet": "^5.0.0",
    "react-router-dom": "^7.12.0",
    "sonner": "^2.0.7",
    "tailwind-merge": "^3.4.0",
    "vaul": "^1.1.2",
    "zod": "^4.3.5"
  },
  "devDependencies": {
    "@eslint/js": "^9.39.1",
    "@types/leaflet": "^1.9.21",
    "@types/lodash.debounce": "^4.0.9",
    "@types/node": "^24.10.4",
    "@types/react": "^19.2.5",
    "@types/react-dom": "^19.2.3",
    "@vitejs/plugin-react": "^5.1.1",
    "eslint": "^9.39.1",
    "eslint-plugin-react-hooks": "^7.0.1",
    "eslint-plugin-react-refresh": "^0.4.24",
    "globals": "^16.5.0",
    "tailwindcss": "^4.1.18",
    "tw-animate-css": "^1.4.0",
    "typescript": "~5.9.3",
    "typescript-eslint": "^8.46.4",
    "vite": "^7.2.4",
    "vitest": "^3.2.4"
  }
}
```

Then `npm install`. If any copied `ui/*` file imports a package not listed (grep `from "` in `src/components/ui`), add that exact package at the version `admin_dashboard/package.json` pins.

- [ ] **Step 3: Write `fieldapp/vite.config.ts`**

```ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: { port: 5174, strictPort: true },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
```

Add `/// <reference types="vitest/config" />` as the first line so the `test` key type-checks.

- [ ] **Step 4: Write `fieldapp/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#fbf9f5" />
    <link rel="icon" href="/logo.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&display=swap" rel="stylesheet" />
    <title>Modula Field</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

(`theme-color` is the only hex in the app: browsers require a literal here. It is the light `--background` token rendered to sRGB.)

`fieldapp/public/manifest.webmanifest`:

```json
{
  "name": "Modula Field",
  "short_name": "Field",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#fbf9f5",
  "theme_color": "#fbf9f5",
  "icons": [{ "src": "/logo.png", "sizes": "any", "type": "image/png" }]
}
```

`fieldapp/.env.example`: `VITE_API_BASE_URL=http://localhost:8001`

- [ ] **Step 5: Write `fieldapp/src/api/client.ts`**

```ts
import axios from 'axios'

const ROOT = import.meta.env.VITE_API_BASE_URL || 'https://adminapi.modula.in'
export const API_BASE = `${ROOT}/field`

const client = axios.create({ baseURL: API_BASE, timeout: 30000, withCredentials: true })

let refreshing: Promise<unknown> | null = null

client.interceptors.request.use((config) => {
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    delete config.headers['Content-Type']
  }
  return config
})

client.interceptors.response.use(
  (r) => r,
  async (error) => {
    const { response, config } = error
    const url: string = config?.url ?? ''
    if (response?.status === 401 && config && !config._retry && !url.includes('/auth/')) {
      config._retry = true
      refreshing ??= axios.post(`${API_BASE}/auth/refresh`, {}, { withCredentials: true }).finally(() => { refreshing = null })
      await refreshing
      return client(config)
    }
    throw error
  },
)

export default client
```

- [ ] **Step 6: Write `fieldapp/src/api/types.ts`**

```ts
export type Kind = 'ip' | 'supervisor' | 'manager'

export interface Me {
  kind: Kind
  id: number
  name: string
  email?: string | null
  phone_number?: string | null
  is_internal?: boolean | null
  supervisor_ids?: number[] | null
}

export interface AssignedIP { id: number; first_name: string; last_name: string; phone_number: string; is_internal: boolean }

export interface Job {
  id: number
  crm_lead_id?: number | null
  name?: string | null
  customer_name?: string | null
  customer_phone?: string | null
  address_line_1?: string | null
  address_line_2?: string | null
  city?: string | null
  state?: string | null
  pincode?: number | null
  type?: string | null
  status: string
  assigned_ip_id?: number | null
  assigned_ip?: AssignedIP | null
  assigned_admin_name?: string | null
  supervisor_id?: number | null
  latitude?: number | null
  longitude?: number | null
  geofence_radius?: number | null
  google_map_link?: string | null
  start_date?: string | null
  slot_start?: string | null
  slot_end?: string | null
  drawing_document_link?: string | null
  sales_order?: string | null
  active_today: boolean
  man_days: number
}

export interface DuplicateMatch { id: number; customer_name?: string | null; status: string; type?: string | null; crm_lead_id?: number | null; assigned_admin_name?: string | null }

export interface JobCreateBody {
  crm_lead_id?: number
  customer_name: string
  customer_phone?: string
  address_line_1: string
  address_line_2?: string
  city: string
  state: string
  pincode: number
  type: string
  latitude: number
  longitude: number
  geofence_radius?: number
  assigned_ip_id?: number | null
  external_ip?: { name: string; phone_number: string }
  admin_assigned?: number
  slot_start?: string
  slot_end?: string
  drawing_document_link?: string
  force?: boolean
}

export interface LeadLookup {
  crm_lead_id: number
  customer_name: string
  phone: string
  address_line_1: string
  address_line_2: string
  city: string
  state: string
  pincode: number | null
  stage_id: number | null
  suggested_type: string | null
}

export interface ActiveDayJob { job_id: number; customer_name?: string | null; city?: string | null; type?: string | null; status: string; has_location: boolean; active: boolean }
export interface ActiveDays { work_date: string; done: boolean; jobs: ActiveDayJob[] }
```

- [ ] **Step 7: Write `fieldapp/src/main.tsx` and a placeholder `src/App.tsx`**

`src/main.tsx`:

```tsx
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from 'next-themes'
import './index.css'
import './App.css'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
```

`src/App.tsx` (temporary, replaced in Task 7):

```tsx
export default function App() {
  return <main className="p-6 text-foreground">Modula Field</main>
}
```

- [ ] **Step 8: Build**

Run: `cd fieldapp && npm run build && npm run lint`
Expected: both exit 0. Fix only import paths in copied files (`ErrorBoundary` may import `@/components/ui/button`; `LocationPicker` imports `@/api/axios` for `resolve-map-url` — change that import to `@/api/client` and the URL to `/jobs/resolve-map-url`).

- [ ] **Step 9: Commit**

```bash
cd /Users/ayena/Documents/partner-app-dashboard
git add fieldapp
git commit -m "feat(fieldapp): Vite scaffold with Modula tokens, shadcn ui and API client

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: Auth UI + app shell with role-aware nav

**Files:**
- Create: `fieldapp/src/api/auth.ts`, `fieldapp/src/hooks/useMe.ts`, `fieldapp/src/components/QueryState.tsx`, `fieldapp/src/components/AppShell.tsx`, `fieldapp/src/pages/Login.tsx`
- Modify: `fieldapp/src/App.tsx`

**Interfaces:**
- Produces: `useMe()` → `UseQueryResult<Me>` with key `['me']`.
- Produces: `authAPI.login`, `authAPI.sendOtp`, `authAPI.verifyOtp`, `authAPI.logout`, `authAPI.me`.
- Produces: `<AppShell />` renders `<Outlet />` and requires auth; `NAV` map by kind.
- Produces: `LoadingList`, `EmptyState`, `ErrorState`, `PartialBanner` components.

- [ ] **Step 1: Write `src/api/auth.ts`**

```ts
import client from './client'
import type { Me } from './types'

export const authAPI = {
  me: () => client.get<Me>('/auth/me').then((r) => r.data),
  login: (body: { email: string; password: string }) => client.post<Me>('/auth/login', body).then((r) => r.data),
  sendOtp: (phone_number: string) => client.post('/auth/otp', { phone_number }).then((r) => r.data),
  verifyOtp: (body: { phone_number: string; otp: string }) => client.post<Me>('/auth/verify-otp', body).then((r) => r.data),
  logout: () => client.post('/auth/logout').then((r) => r.data),
}
```

- [ ] **Step 2: Write `src/hooks/useMe.ts`**

```ts
import { useQuery } from '@tanstack/react-query'
import { authAPI } from '@/api/auth'

export const ME_KEY = ['me'] as const

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: authAPI.me, retry: false, staleTime: 5 * 60_000 })
}
```

- [ ] **Step 3: Write `src/components/QueryState.tsx`**

```tsx
import { AlertCircle, Inbox } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function LoadingList({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-20 w-full rounded-lg" />
      ))}
    </div>
  )
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
      <Inbox className="size-8 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {action}
    </div>
  )
}

export function ErrorState({ message, onRetry, retrying }: { message: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <Alert variant="destructive" role="alert">
      <AlertCircle className="size-4" />
      <AlertTitle>Something went wrong</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{message}</span>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Retrying…' : 'Retry'}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

/** Shown above data that is still usable while one dependent request failed. */
export function PartialBanner({ what, onRetry }: { what: string; onRetry?: () => void }) {
  return (
    <Alert className="border-warning/30 bg-warning/10 text-warning">
      <AlertCircle className="size-4" />
      <AlertDescription className="flex flex-wrap items-center gap-3 text-warning">
        <span>{what} could not be loaded. Showing what we have.</span>
        {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
      </AlertDescription>
    </Alert>
  )
}
```

- [ ] **Step 4: Write `src/components/AppShell.tsx`**

```tsx
import { Suspense } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { Briefcase, CalendarCheck, ClipboardCheck, FileText, Loader2, LogOut, Map, Package, Users, type LucideIcon } from 'lucide-react'
import { authAPI } from '@/api/auth'
import type { Kind } from '@/api/types'
import { useMe } from '@/hooks/useMe'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'
import { ErrorState } from '@/components/QueryState'
import { cn } from '@/lib/utils'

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

export const NAV: Record<Kind, NavItem[]> = { ip: IP, supervisor: STAFF, manager: STAFF }

function Brand() {
  return (
    <Link to="/" className="inline-flex items-center rounded-lg border bg-card px-2.5 py-1.5 dark:bg-foreground">
      <img src="/logo.png" alt="Modula, a JSW Enterprise" className="h-7 w-auto sm:h-8" />
    </Link>
  )
}

export function AppShell() {
  const { data: me, isLoading, error, refetch, isFetching } = useMe()
  const location = useLocation()
  const navigate = useNavigate()
  const qc = useQueryClient()

  if (isLoading) return <div className="flex h-svh items-center justify-center"><Loader2 className="size-8 animate-spin text-primary" /></div>
  const status = axios.isAxiosError(error) ? error.response?.status : undefined
  if (status === 401 || status === 403) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (error || !me) return <main className="mx-auto max-w-md p-6"><ErrorState message="Could not reach the server." onRetry={() => void refetch()} retrying={isFetching} /></main>

  const items = NAV[me.kind]
  const active = (url: string) => location.pathname.startsWith(url)
  const logout = async () => { await authAPI.logout().catch(() => undefined); qc.clear(); navigate('/login') }

  return (
    <div className="flex min-h-svh bg-background text-foreground">
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar p-4 md:flex">
        <Brand />
        <nav className="mt-6 flex flex-col gap-1" aria-label="Main">
          {items.map((i) => (
            <Link key={i.url} to={i.url} aria-current={active(i.url) ? 'page' : undefined}
              className={cn('flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm hover:bg-sidebar-accent/50', active(i.url) && 'bg-sidebar-accent text-sidebar-accent-foreground font-medium')}>
              <i.icon className="size-4 text-muted-foreground" /> {i.title}
            </Link>
          ))}
        </nav>
        <div className="mt-auto space-y-2 text-xs text-muted-foreground">
          <p className="truncate font-medium text-foreground">{me.name}</p>
          <p className="capitalize">{me.kind}</p>
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={logout}><LogOut className="size-4" /> Sign out</Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b bg-background px-4">
          <span className="md:hidden"><Brand /></span>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <Button variant="ghost" size="icon" aria-label="Sign out" className="md:hidden" onClick={logout}><LogOut className="size-4" /></Button>
          </div>
        </header>
        <main className="flex-1 px-4 pb-24 pt-4 md:pb-8 md:px-6">
          <Suspense fallback={<Loader2 className="mx-auto mt-10 size-6 animate-spin text-muted-foreground" />}>
            <Outlet context={me} />
          </Suspense>
        </main>
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-10 grid border-t bg-background md:hidden" style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 5)}, 1fr)` }}>
          {items.slice(0, 5).map((i) => (
            <Link key={i.url} to={i.url} aria-current={active(i.url) ? 'page' : undefined}
              className={cn('flex flex-col items-center gap-0.5 py-2 text-[11px] text-muted-foreground', active(i.url) && 'text-primary font-medium')}>
              <i.icon className="size-5" /> {i.title}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  )
}
```

(With seven staff items the bottom bar shows the first five; IPs and Requisite/GRN remain reachable from the sidebar on tablets and from the Jobs page links added in later phases. `ponytail:` a "More" sheet goes in when a user asks for it.)

- [ ] **Step 5: Write `src/pages/Login.tsx`**

```tsx
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { authAPI } from '@/api/auth'
import { ME_KEY } from '@/hooks/useMe'
import { getApiErrorMessage } from '@/lib/apiError'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ThemeToggle } from '@/components/theme-toggle'

const emailSchema = z.object({ email: z.string().email('Enter a valid email'), password: z.string().min(1, 'Password is required') })
const phoneSchema = z.object({ phone_number: z.string().regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number') })
const otpSchema = z.object({ otp: z.string().regex(/^\d{4,8}$/, 'Enter the OTP') })

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [phone, setPhone] = useState<string | null>(null)
  const dest = (location.state as { from?: string } | null)?.from ?? '/'

  const done = async () => { qc.clear(); await qc.invalidateQueries({ queryKey: ME_KEY }); navigate(dest, { replace: true }) }
  const run = async (fn: () => Promise<unknown>, fallback: string) => {
    setBusy(true)
    try { await fn() } catch (e) { toast.error(getApiErrorMessage(e, fallback)) } finally { setBusy(false) }
  }

  const emailForm = useForm<z.infer<typeof emailSchema>>({ resolver: zodResolver(emailSchema), defaultValues: { email: '', password: '' } })
  const phoneForm = useForm<z.infer<typeof phoneSchema>>({ resolver: zodResolver(phoneSchema), defaultValues: { phone_number: '' } })
  const otpForm = useForm<z.infer<typeof otpSchema>>({ resolver: zodResolver(otpSchema), defaultValues: { otp: '' } })

  return (
    <div className="relative min-h-svh bg-background">
      <div className="absolute right-4 top-4"><ThemeToggle /></div>
      <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-6 px-4 py-10">
        <div className="mx-auto rounded-xl border bg-card px-6 py-4 dark:bg-foreground">
          <img src="/logo.png" alt="Modula, a JSW Enterprise" className="h-auto w-48" />
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-2xl">Sign in</CardTitle>
            <CardDescription>Supervisors use email. Installation partners use their mobile number.</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="email">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="email">Email</TabsTrigger>
                <TabsTrigger value="phone">Mobile</TabsTrigger>
              </TabsList>

              <TabsContent value="email">
                <form className="mt-4 space-y-4" noValidate onSubmit={emailForm.handleSubmit((v) => run(async () => { await authAPI.login(v); await done() }, 'Invalid email or password'))}>
                  <div className="space-y-1.5">
                    <Label htmlFor="email">Work email</Label>
                    <Input id="email" type="email" autoComplete="email" {...emailForm.register('email')} aria-invalid={!!emailForm.formState.errors.email} />
                    <p className="text-xs text-destructive">{emailForm.formState.errors.email?.message}</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="password">Password</Label>
                    <Input id="password" type="password" autoComplete="current-password" {...emailForm.register('password')} aria-invalid={!!emailForm.formState.errors.password} />
                    <p className="text-xs text-destructive">{emailForm.formState.errors.password?.message}</p>
                  </div>
                  <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
                </form>
              </TabsContent>

              <TabsContent value="phone">
                {phone === null ? (
                  <form className="mt-4 space-y-4" noValidate onSubmit={phoneForm.handleSubmit((v) => run(async () => { await authAPI.sendOtp(v.phone_number); setPhone(v.phone_number); toast.success('OTP sent if the number is registered') }, 'Could not send OTP'))}>
                    <div className="space-y-1.5">
                      <Label htmlFor="phone">Mobile number</Label>
                      <Input id="phone" type="tel" inputMode="numeric" autoComplete="tel" placeholder="10-digit number" {...phoneForm.register('phone_number')} aria-invalid={!!phoneForm.formState.errors.phone_number} />
                      <p className="text-xs text-destructive">{phoneForm.formState.errors.phone_number?.message}</p>
                    </div>
                    <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Sending…' : 'Send OTP'}</Button>
                  </form>
                ) : (
                  <form className="mt-4 space-y-4" noValidate onSubmit={otpForm.handleSubmit((v) => run(async () => { await authAPI.verifyOtp({ phone_number: phone, otp: v.otp }); await done() }, 'Invalid or expired OTP'))}>
                    <div className="space-y-1.5">
                      <Label htmlFor="otp">OTP sent to {phone}</Label>
                      <Input id="otp" inputMode="numeric" autoComplete="one-time-code" {...otpForm.register('otp')} aria-invalid={!!otpForm.formState.errors.otp} />
                      <p className="text-xs text-destructive">{otpForm.formState.errors.otp?.message}</p>
                    </div>
                    <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Verifying…' : 'Verify'}</Button>
                    <Button type="button" variant="ghost" className="w-full" onClick={() => setPhone(null)}>Use a different number</Button>
                  </form>
                )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
```

- [ ] **Step 6: Write `src/App.tsx` with routes**

```tsx
import { lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Toaster } from '@/components/ui/sonner'
import { AppShell } from '@/components/AppShell'

const Login = lazy(() => import('@/pages/Login'))
const Jobs = lazy(() => import('@/pages/Jobs'))
const JobCreate = lazy(() => import('@/pages/JobCreate'))
const JobDetail = lazy(() => import('@/pages/JobDetail'))

const Soon = ({ name }: { name: string }) => <p className="text-sm text-muted-foreground">{name} arrives in the next phase.</p>

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/jobs" replace />} />
          <Route path="jobs" element={<Jobs />} />
          <Route path="jobs/new" element={<JobCreate />} />
          <Route path="jobs/:jobId" element={<JobDetail />} />
          <Route path="documents" element={<Soon name="Documents" />} />
          <Route path="roster" element={<Soon name="Roster" />} />
          <Route path="attendance" element={<Soon name="Attendance" />} />
          <Route path="ips" element={<Soon name="IPs" />} />
          <Route path="requisite" element={<Soon name="Requisite" />} />
          <Route path="grn" element={<Soon name="GRN" />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster richColors position="top-center" />
    </BrowserRouter>
  )
}
```

Create stub pages so the build passes until Task 8/9: `src/pages/Jobs.tsx`, `src/pages/JobCreate.tsx`, `src/pages/JobDetail.tsx` each `export default function X() { return null }`.

- [ ] **Step 7: Build, then smoke in the browser**

Run: `cd fieldapp && npm run build && npm run lint` → clean.
Run (two terminals): `cd /Users/ayena/Documents/partner-app-dashboard && uvicorn fieldapi.main:app --port 8001 --reload` and `cd fieldapp && cp .env.example .env && npm run dev`. Open `http://localhost:5174/login`, sign in with a supervisor; expect redirect to `/jobs` with the seven-item nav; sign out returns to `/login`.

- [ ] **Step 8: Commit**

```bash
git add fieldapp
git commit -m "feat(fieldapp): login (email + OTP) and role-aware app shell

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Jobs list and detail pages

**Files:**
- Create: `fieldapp/src/api/jobs.ts`
- Modify: `fieldapp/src/pages/Jobs.tsx`, `fieldapp/src/pages/JobDetail.tsx`

**Interfaces:**
- Produces: `jobsAPI.list(params)`, `jobsAPI.get(id)`, `jobsAPI.create(body)`, `jobsAPI.update(id, body)`, `jobsAPI.start/pause/finish(id)`, `jobsAPI.searchLeads(q)`, `jobsAPI.lookupLead(id)`, `jobsAPI.resolveMapUrl(url)`; query keys `['jobs', params]`, `['job', id]`.

- [ ] **Step 1: Write `src/api/jobs.ts`**

```ts
import client from './client'
import type { Job, JobCreateBody, LeadLookup } from './types'

export interface JobListParams { status?: string; search?: string; supervisor_id?: number; date?: string }

export const jobsAPI = {
  list: (params: JobListParams = {}) => client.get<Job[]>('/jobs', { params }).then((r) => r.data),
  get: (id: number) => client.get<Job>(`/jobs/${id}`).then((r) => r.data),
  create: (body: JobCreateBody) => client.post<Job>('/jobs', body).then((r) => r.data),
  update: (id: number, body: Partial<JobCreateBody>) => client.put<Job>(`/jobs/${id}`, body).then((r) => r.data),
  start: (id: number) => client.post<Job>(`/jobs/${id}/start`).then((r) => r.data),
  pause: (id: number) => client.post<Job>(`/jobs/${id}/pause`).then((r) => r.data),
  finish: (id: number) => client.post<Job>(`/jobs/${id}/finish`, {}).then((r) => r.data),
  searchLeads: (q: string) => client.get<{ id: number; name: string; contact_name: string | false }[]>('/jobs/search-leads', { params: { q } }).then((r) => r.data),
  lookupLead: (id: number) => client.get<LeadLookup>(`/jobs/lookup-lead/${id}`).then((r) => r.data),
  resolveMapUrl: (url: string) => client.post<{ latitude: number | null; longitude: number | null; place_name: string | null }>('/jobs/resolve-map-url', { url }).then((r) => r.data),
}

export const JOB_TYPES = ['measurement', 'site_readiness', 'site_validation', 'installation', 'grn'] as const
export const jobTypeLabel = (t?: string | null) => (t ?? '').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || '—'
```

- [ ] **Step 2: Write `src/pages/Jobs.tsx`**

```tsx
import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Plus, Search } from 'lucide-react'
import { jobsAPI, jobTypeLabel } from '@/api/jobs'
import type { Me } from '@/api/types'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyState, ErrorState, LoadingList } from '@/components/QueryState'
import { DailyGate } from '@/components/DailyGate'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'

const STATUSES = ['', 'created', 'pending_approval', 'in_progress', 'paused', 'completed'] as const

export default function Jobs() {
  const me = useOutletContext<Me>()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<string>('')
  const params = { search: search || undefined, status: status || undefined }
  const q = useQuery({ queryKey: ['jobs', params], queryFn: () => jobsAPI.list(params) })

  return (
    <div className="space-y-4">
      {me.kind === 'supervisor' && <DailyGate />}
      <PageHeader title="Jobs" description="Sites you supervise" actions={<Button asChild><Link to="/jobs/new"><Plus className="size-4" /> New job</Link></Button>} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search jobs" placeholder="Customer, city or phone" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select value={status || 'all'} onValueChange={(v) => setStatus(v === 'all' ? '' : v)}>
          <SelectTrigger className="sm:w-48" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => <SelectItem key={s || 'all'} value={s || 'all'}>{s ? jobStatusMeta(s).label : 'All statuses'}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {q.isLoading && <LoadingList />}
      {q.isError && <ErrorState message={getApiErrorMessage(q.error, 'Could not load jobs.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.data && q.data.length === 0 && <EmptyState title="No jobs match" hint={search || status ? 'Try clearing the filters.' : 'Create your first job.'} />}
      {q.data && q.data.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((j) => {
            const meta = jobStatusMeta(j.status)
            return (
              <li key={j.id}>
                <Link to={`/jobs/${j.id}`} className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="h-full transition-colors hover:bg-accent/20">
                    <CardContent className="space-y-2 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate font-medium">{j.customer_name ?? `Job #${j.id}`}</p>
                        <StatusBadge status={meta.tone}>{meta.label}</StatusBadge>
                      </div>
                      <p className="text-xs text-muted-foreground">{jobTypeLabel(j.type)} · {j.city ?? '—'}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{j.assigned_ip ? `${j.assigned_ip.first_name} ${j.assigned_ip.last_name}` : 'No IP'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{j.man_days} man-days</span>
                        {j.active_today && <StatusBadge status="success">Active today</StatusBadge>}
                        {me.kind === 'manager' && j.assigned_admin_name && <span>· {j.assigned_admin_name}</span>}
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
```

Until Task 10 exists, create `src/components/DailyGate.tsx` as `export function DailyGate() { return null }`.

- [ ] **Step 3: Write `src/pages/JobDetail.tsx`**

```tsx
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { jobsAPI, jobTypeLabel } from '@/api/jobs'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { ErrorState, LoadingList } from '@/components/QueryState'
import LocationPicker, { type LocationValue } from '@/components/LocationPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'

export default function JobDetail() {
  const id = Number(useParams().jobId)
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['job', id], queryFn: () => jobsAPI.get(id), enabled: Number.isFinite(id) })
  const [editing, setEditing] = useState(false)
  const [loc, setLoc] = useState<LocationValue>({ latitude: null, longitude: null, geofenceRadius: null })

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['job', id] }), qc.invalidateQueries({ queryKey: ['jobs'] }), qc.invalidateQueries({ queryKey: ['active-days'] })])
  const act = useMutation({
    mutationFn: (what: 'start' | 'pause' | 'finish') => jobsAPI[what](id),
    onSuccess: () => { toast.success('Updated'); void refresh() },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not update the job.')),
  })
  const save = useMutation({
    mutationFn: () => jobsAPI.update(id, { latitude: loc.latitude!, longitude: loc.longitude!, geofence_radius: loc.geofenceRadius ?? undefined }),
    onSuccess: () => { toast.success('Location saved'); setEditing(false); void refresh() },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not save the location.')),
  })

  if (q.isLoading) return <LoadingList rows={3} />
  if (q.isError || !q.data) return <ErrorState message={getApiErrorMessage(q.error, 'Could not load this job.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />
  const j = q.data
  const meta = jobStatusMeta(j.status)
  const hasPin = j.latitude != null && j.longitude != null

  return (
    <div className="space-y-4">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to="/jobs"><ArrowLeft className="size-4" /> Jobs</Link></Button>
      <PageHeader
        title={j.customer_name ?? `Job #${j.id}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge status={meta.tone}>{meta.label}</StatusBadge> {jobTypeLabel(j.type)} · <span className="font-mono tabular-nums">{j.man_days} man-days</span>{j.active_today && <StatusBadge status="success">Active today</StatusBadge>}</span>}
        actions={
          <>
            {(j.status === 'created' || j.status === 'paused') && <Button onClick={() => act.mutate('start')} disabled={act.isPending}>Start</Button>}
            {j.status === 'in_progress' && <Button variant="outline" onClick={() => act.mutate('pause')} disabled={act.isPending}>Pause</Button>}
            {j.status === 'in_progress' && <Button variant="outline" onClick={() => act.mutate('finish')} disabled={act.isPending}>Finish</Button>}
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Customer</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>{j.customer_name}</p>
            <p className="text-muted-foreground">{j.customer_phone ?? '—'}</p>
            <p className="text-muted-foreground">{[j.address_line_1, j.address_line_2, j.city, j.state, j.pincode].filter(Boolean).join(', ')}</p>
            {j.crm_lead_id && <p className="text-xs text-muted-foreground">CRM lead <span className="font-mono">#{j.crm_lead_id}</span></p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Site &amp; team</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>IP: {j.assigned_ip ? `${j.assigned_ip.first_name} ${j.assigned_ip.last_name} (${j.assigned_ip.is_internal ? 'internal' : 'external'})` : 'none assigned'}</p>
            <p>Supervisor: {j.assigned_admin_name ?? '—'}</p>
            <p>Slot: {j.slot_start && j.slot_end ? `${j.slot_start.slice(0, 5)}–${j.slot_end.slice(0, 5)}` : 'full day'}</p>
            <p className="flex flex-wrap items-center gap-2">
              Location: {hasPin ? <span className="font-mono text-xs">{j.latitude!.toFixed(5)}, {j.longitude!.toFixed(5)} · {j.geofence_radius ?? 100} m</span> : <StatusBadge status="warning">Not set</StatusBadge>}
              {j.google_map_link && <a href={j.google_map_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">Map <ExternalLink className="size-3" /></a>}
            </p>
            <Button size="sm" variant="outline" onClick={() => { setLoc({ latitude: j.latitude ?? null, longitude: j.longitude ?? null, geofenceRadius: j.geofence_radius ?? 100 }); setEditing(true) }}>{hasPin ? 'Edit location' : 'Set location'}</Button>
          </CardContent>
        </Card>
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Site location</DialogTitle></DialogHeader>
          <LocationPicker value={loc} onChange={setLoc} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending || loc.latitude == null || loc.longitude == null}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
```

- [ ] **Step 4: Build and smoke**

Run: `npm run build && npm run lint` → clean. In the browser: `/jobs` lists the supervisor's jobs with status badges; opening one shows detail; "Set location" opens the picker and saves.

- [ ] **Step 5: Commit**

```bash
git add fieldapp
git commit -m "feat(fieldapp): jobs list and detail with location editing

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: Job create page — CRM search, type suggestion, location, IP / external IP, duplicate dialog

**Files:**
- Create: `fieldapp/src/api/ips.ts`, `fieldapi/routers/ips.py` (list only; `POST /external` is Phase 2), `fieldapi/tests/test_ips.py`
- Modify: `fieldapp/src/pages/JobCreate.tsx`, `fieldapi/main.py`, `fieldapi/schemas.py`

**Interfaces:**
- Produces: `GET /field/ips?supervisor_id=` → `[{id, first_name, last_name, phone_number, is_internal, is_id_verified}]` (IPs mapped to the scope). Supervisor sees own; manager sees all or filtered.
- Produces: `ipsAPI.list(params)` with key `['ips', params]`.

- [ ] **Step 1: Backend test for the IP list**

`fieldapi/tests/test_ips.py`:

```python
from fieldapi.tests.conftest import admin_cookie, make_ip, make_manager, make_supervisor


def test_supervisor_sees_only_mapped_ips(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    mine = make_ip(db, "919000000001", supervisor=sup)
    make_ip(db, "919000000002", supervisor=other)
    r = client.get("/field/ips", cookies=admin_cookie(sup.email)).json()
    assert [x["id"] for x in r] == [mine.id]


def test_manager_filters_by_supervisor(client, db):
    boss = make_manager(db)
    sup = make_supervisor(db)
    mine = make_ip(db, "919000000001", supervisor=sup)
    make_ip(db, "919000000002")
    assert len(client.get("/field/ips", cookies=admin_cookie(boss.email)).json()) == 2
    r = client.get(f"/field/ips?supervisor_id={sup.id}", cookies=admin_cookie(boss.email)).json()
    assert [x["id"] for x in r] == [mine.id]
```

- [ ] **Step 2: Run to verify fail** — `python -m pytest fieldapi/tests/test_ips.py -q` → 404.

- [ ] **Step 3: Schema + router**

Append to `fieldapi/schemas.py`:

```python
class IPListItem(BaseModel):
    id: int
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    phone_number: str
    is_internal: bool
    is_id_verified: bool

    model_config = ConfigDict(from_attributes=True)
```

`fieldapi/routers/ips.py`:

```python
from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.model.ip import IPAdminAssignment, ip as IP
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import IPListItem

router = APIRouter()


@router.get("", response_model=list[IPListItem])
def list_ips(supervisor_id: int | None = None, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    scope = scoped_supervisor_ids(p, supervisor_id)
    stmt = select(IP).order_by(IP.is_internal.desc(), IP.first_name)
    if scope is not None:
        stmt = stmt.where(IP.id.in_(select(IPAdminAssignment.ip_id).where(IPAdminAssignment.admin_id.in_(scope))))
    return list(db.scalars(stmt))
```

Mount in `main.py`: `app.include_router(ips.router, prefix="/field/ips", tags=["ips"])`.

- [ ] **Step 4: Run backend tests** — `python -m pytest fieldapi/tests -q` → all pass. Commit:

```bash
git add fieldapi
git commit -m "feat(fieldapi): scoped IP list

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

- [ ] **Step 5: Write `fieldapp/src/api/ips.ts`**

```ts
import client from './client'

export interface IPListItem { id: number; first_name?: string | null; last_name?: string | null; phone_number: string; is_internal: boolean; is_id_verified: boolean }

export const ipsAPI = {
  list: (params: { supervisor_id?: number } = {}) => client.get<IPListItem[]>('/ips', { params }).then((r) => r.data),
}
export const ipName = (i: IPListItem) => [i.first_name, i.last_name].filter(Boolean).join(' ') || i.phone_number
```

- [ ] **Step 6: Write `src/pages/JobCreate.tsx`**

```tsx
import { useEffect, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import axios from 'axios'
import { toast } from 'sonner'
import { ArrowLeft, Search } from 'lucide-react'
import { jobsAPI, JOB_TYPES, jobTypeLabel } from '@/api/jobs'
import { ipName, ipsAPI } from '@/api/ips'
import type { DuplicateMatch, Me } from '@/api/types'
import { PageHeader } from '@/components/PageHeader'
import { PartialBanner } from '@/components/QueryState'
import LocationPicker, { type LocationValue } from '@/components/LocationPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'

const SLOTLESS = new Set(['installation', 'grn'])
const DRAWING_REQUIRED = new Set(['site_validation', 'installation'])

const schema = z.object({
  crm_lead_id: z.number().int().positive().optional(),
  customer_name: z.string().min(1, 'Customer name is required'),
  customer_phone: z.string().regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number').or(z.literal('')),
  address_line_1: z.string().min(1, 'Address is required'),
  address_line_2: z.string().optional(),
  city: z.string().min(1, 'City is required'),
  state: z.string().min(1, 'State is required'),
  pincode: z.coerce.number().int().min(100000).max(999999),
  type: z.enum(JOB_TYPES),
  ipMode: z.enum(['none', 'internal', 'external']),
  assigned_ip_id: z.coerce.number().optional(),
  external_name: z.string().optional(),
  external_phone: z.string().optional(),
  admin_assigned: z.coerce.number().optional(),
  slot_start: z.string().optional(),
  slot_end: z.string().optional(),
  drawing_document_link: z.string().url('Enter a link').or(z.literal('')).optional(),
}).superRefine((v, ctx) => {
  if (v.ipMode === 'internal' && !v.assigned_ip_id) ctx.addIssue({ code: 'custom', path: ['assigned_ip_id'], message: 'Pick an IP' })
  if (v.ipMode === 'external') {
    if (!v.external_name?.trim()) ctx.addIssue({ code: 'custom', path: ['external_name'], message: 'Name is required' })
    if (!/^(\+?91)?[6-9]\d{9}$/.test(v.external_phone ?? '')) ctx.addIssue({ code: 'custom', path: ['external_phone'], message: 'Enter a 10-digit mobile number' })
  }
  if (!SLOTLESS.has(v.type)) {
    if (!v.slot_start || !v.slot_end) ctx.addIssue({ code: 'custom', path: ['slot_start'], message: 'Set the visit slot' })
    else if (v.slot_end <= v.slot_start) ctx.addIssue({ code: 'custom', path: ['slot_end'], message: 'End must be after start' })
  }
  if (DRAWING_REQUIRED.has(v.type) && !v.drawing_document_link) ctx.addIssue({ code: 'custom', path: ['drawing_document_link'], message: 'A drawing link is required for this job type' })
})
type Values = z.infer<typeof schema>

export default function JobCreate() {
  const me = useOutletContext<Me>()
  const navigate = useNavigate()
  const [leadQuery, setLeadQuery] = useState('')
  const [loc, setLoc] = useState<LocationValue>({ latitude: null, longitude: null, geofenceRadius: 100 })
  const [dupes, setDupes] = useState<DuplicateMatch[] | null>(null)

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { customer_phone: '', type: 'measurement', ipMode: 'none', address_line_2: '', drawing_document_link: '' } })
  const type = form.watch('type')
  const ipMode = form.watch('ipMode')

  const ips = useQuery({ queryKey: ['ips', {}], queryFn: () => ipsAPI.list() })
  const isNumeric = /^\d+$/.test(leadQuery.trim())
  const leads = useQuery({ queryKey: ['leads', leadQuery], queryFn: () => jobsAPI.searchLeads(leadQuery.trim()), enabled: !isNumeric && leadQuery.trim().length >= 2 })

  const applyLead = async (id: number) => {
    try {
      const lead = await jobsAPI.lookupLead(id)
      form.setValue('crm_lead_id', lead.crm_lead_id)
      form.setValue('customer_name', lead.customer_name)
      form.setValue('customer_phone', lead.phone.replace(/\D/g, '').slice(-10))
      form.setValue('address_line_1', lead.address_line_1)
      form.setValue('address_line_2', lead.address_line_2)
      form.setValue('city', lead.city)
      form.setValue('state', lead.state)
      if (lead.pincode) form.setValue('pincode', lead.pincode)
      if (lead.suggested_type && (JOB_TYPES as readonly string[]).includes(lead.suggested_type)) form.setValue('type', lead.suggested_type as Values['type'])
      toast.success(`Lead #${lead.crm_lead_id} loaded${lead.suggested_type ? ` · suggested ${jobTypeLabel(lead.suggested_type)}` : ''}`)
      setLeadQuery('')
    } catch (e) { toast.error(getApiErrorMessage(e, 'Could not load that lead.')) }
  }

  useEffect(() => { if (SLOTLESS.has(type)) { form.setValue('slot_start', undefined); form.setValue('slot_end', undefined) } }, [type, form])

  const body = (v: Values, force = false) => ({
    crm_lead_id: v.crm_lead_id,
    customer_name: v.customer_name,
    customer_phone: v.customer_phone || undefined,
    address_line_1: v.address_line_1,
    address_line_2: v.address_line_2 || undefined,
    city: v.city, state: v.state, pincode: v.pincode, type: v.type,
    latitude: loc.latitude!, longitude: loc.longitude!, geofence_radius: loc.geofenceRadius ?? 100,
    assigned_ip_id: v.ipMode === 'internal' ? v.assigned_ip_id : undefined,
    external_ip: v.ipMode === 'external' ? { name: v.external_name!.trim(), phone_number: v.external_phone! } : undefined,
    admin_assigned: me.kind === 'manager' ? v.admin_assigned : undefined,
    slot_start: SLOTLESS.has(v.type) ? undefined : v.slot_start,
    slot_end: SLOTLESS.has(v.type) ? undefined : v.slot_end,
    drawing_document_link: v.drawing_document_link || undefined,
    force,
  })

  const create = useMutation({
    mutationFn: ({ v, force }: { v: Values; force: boolean }) => jobsAPI.create(body(v, force)),
    onSuccess: (job) => { toast.success(job.status === 'pending_approval' ? 'Job sent for approval' : 'Job created'); navigate(`/jobs/${job.id}`) },
    onError: (e) => {
      if (axios.isAxiosError(e) && e.response?.status === 409) { setDupes((e.response.data as { matches: DuplicateMatch[] }).matches); return }
      toast.error(getApiErrorMessage(e, 'Could not create the job.'))
    },
  })

  const submit = (v: Values) => {
    if (loc.latitude == null || loc.longitude == null) { toast.error('Set the site location on the map'); return }
    create.mutate({ v, force: false })
  }
  const err = (k: keyof Values) => <p className="text-xs text-destructive">{form.formState.errors[k]?.message as string | undefined}</p>

  return (
    <form className="space-y-4" noValidate onSubmit={form.handleSubmit(submit)}>
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to="/jobs"><ArrowLeft className="size-4" /> Jobs</Link></Button>
      <PageHeader title="New job" description="Search the CRM lead first; location and job type are required." />

      <Card>
        <CardHeader><CardTitle className="text-base">CRM lead</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search CRM by name or lead ID" placeholder="Customer name or lead ID" className="pl-9" value={leadQuery} onChange={(e) => setLeadQuery(e.target.value)} />
            </div>
            {isNumeric && <Button type="button" variant="outline" onClick={() => void applyLead(Number(leadQuery))}>Load #{leadQuery}</Button>}
          </div>
          {leads.isError && <PartialBanner what="CRM search" onRetry={() => void leads.refetch()} />}
          {leads.data && leads.data.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {leads.data.map((l) => (
                <li key={l.id}><button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent/20" onClick={() => void applyLead(l.id)}><span>{l.name}{l.contact_name ? ` · ${l.contact_name}` : ''}</span><span className="font-mono text-xs text-muted-foreground">#{l.id}</span></button></li>
              ))}
            </ul>
          )}
          {leads.data && leads.data.length === 0 && <p className="text-xs text-muted-foreground">No leads match. Fill the customer in manually.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Customer &amp; site</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="customer_name">Customer name</Label><Input id="customer_name" {...form.register('customer_name')} />{err('customer_name')}</div>
          <div className="space-y-1.5"><Label htmlFor="customer_phone">Customer phone</Label><Input id="customer_phone" inputMode="numeric" {...form.register('customer_phone')} />{err('customer_phone')}</div>
          <div className="space-y-1.5"><Label htmlFor="pincode">Pincode</Label><Input id="pincode" inputMode="numeric" {...form.register('pincode')} />{err('pincode')}</div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="address_line_1">Address line 1</Label><Input id="address_line_1" {...form.register('address_line_1')} />{err('address_line_1')}</div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="address_line_2">Address line 2</Label><Input id="address_line_2" {...form.register('address_line_2')} /></div>
          <div className="space-y-1.5"><Label htmlFor="city">City</Label><Input id="city" {...form.register('city')} />{err('city')}</div>
          <div className="space-y-1.5"><Label htmlFor="state">State</Label><Input id="state" {...form.register('state')} />{err('state')}</div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Site location <span className="text-destructive">*</span></Label>
            <LocationPicker value={loc} onChange={setLoc} onAddress={(a) => { if (a.address_line_1 && !form.getValues('address_line_1')) form.setValue('address_line_1', a.address_line_1); if (a.city && !form.getValues('city')) form.setValue('city', a.city); if (a.state && !form.getValues('state')) form.setValue('state', a.state); if (a.pincode && !form.getValues('pincode')) form.setValue('pincode', Number(a.pincode)) }} />
            <p className="text-xs text-muted-foreground">Use GPS, paste a Google Maps link, or drop the pin. Attendance is fenced to this point.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Job</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="type">Job type</Label>
            <Select value={type} onValueChange={(v) => form.setValue('type', v as Values['type'])}>
              <SelectTrigger id="type"><SelectValue /></SelectTrigger>
              <SelectContent>{JOB_TYPES.map((t) => <SelectItem key={t} value={t}>{jobTypeLabel(t)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {!SLOTLESS.has(type) && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><Label htmlFor="slot_start">Slot start</Label><Input id="slot_start" type="time" {...form.register('slot_start')} />{err('slot_start')}</div>
              <div className="space-y-1.5"><Label htmlFor="slot_end">Slot end</Label><Input id="slot_end" type="time" {...form.register('slot_end')} />{err('slot_end')}</div>
            </div>
          )}
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="drawing">Drawing link {DRAWING_REQUIRED.has(type) && <span className="text-destructive">*</span>}</Label><Input id="drawing" type="url" placeholder="https://" {...form.register('drawing_document_link')} />{err('drawing_document_link')}</div>
          {me.kind === 'manager' && (
            <div className="space-y-1.5"><Label htmlFor="admin_assigned">Supervisor ID</Label><Input id="admin_assigned" inputMode="numeric" {...form.register('admin_assigned')} /><p className="text-xs text-muted-foreground">Managers must name the owning supervisor.</p></div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Installation partner</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="IP source">
            {(['none', 'internal', 'external'] as const).map((m) => (
              <Button key={m} type="button" variant={ipMode === m ? 'default' : 'outline'} size="sm" aria-pressed={ipMode === m} onClick={() => form.setValue('ipMode', m)}>{m === 'none' ? 'No IP yet' : m === 'internal' ? 'From my IPs' : 'External IP'}</Button>
            ))}
          </div>
          {ipMode === 'internal' && (
            <div className="space-y-1.5">
              {ips.isError && <PartialBanner what="Your IP list" onRetry={() => void ips.refetch()} />}
              <Select onValueChange={(v) => form.setValue('assigned_ip_id', Number(v))}>
                <SelectTrigger aria-label="IP"><SelectValue placeholder={ips.isLoading ? 'Loading…' : 'Pick an IP'} /></SelectTrigger>
                <SelectContent>{(ips.data ?? []).map((i) => <SelectItem key={i.id} value={String(i.id)}>{ipName(i)} · {i.is_internal ? 'internal' : 'external'}</SelectItem>)}</SelectContent>
              </Select>
              {err('assigned_ip_id')}
            </div>
          )}
          {ipMode === 'external' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="external_name">Name</Label><Input id="external_name" {...form.register('external_name')} />{err('external_name')}</div>
              <div className="space-y-1.5"><Label htmlFor="external_phone">Mobile</Label><Input id="external_phone" inputMode="numeric" {...form.register('external_phone')} />{err('external_phone')}</div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="sticky bottom-16 flex justify-end gap-2 border-t bg-background py-3 md:static md:border-0">
        <Button asChild variant="outline"><Link to="/jobs">Cancel</Link></Button>
        <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create job'}</Button>
      </div>

      <Dialog open={dupes !== null} onOpenChange={(o) => !o && setDupes(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>A job already exists</DialogTitle>
            <DialogDescription>An open job matches this customer or CRM lead.</DialogDescription>
          </DialogHeader>
          <ul className="divide-y rounded-lg border text-sm">
            {(dupes ?? []).map((d) => (
              <li key={d.id} className="flex items-center justify-between px-3 py-2">
                <Link to={`/jobs/${d.id}`} className="underline-offset-2 hover:underline">#{d.id} {d.customer_name} · {jobTypeLabel(d.type)}</Link>
                <span className="text-xs text-muted-foreground">{jobStatusMeta(d.status).label}{d.assigned_admin_name ? ` · ${d.assigned_admin_name}` : ''}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDupes(null)}>Go back</Button>
            {me.kind === 'manager' && <Button onClick={() => { setDupes(null); create.mutate({ v: form.getValues(), force: true }) }} disabled={create.isPending}>Create anyway</Button>}
          </DialogFooter>
          {me.kind !== 'manager' && <p className="text-xs text-muted-foreground">Only a manager can create a duplicate.</p>}
        </DialogContent>
      </Dialog>
    </form>
  )
}
```

- [ ] **Step 7: Build and smoke**

`npm run build && npm run lint` → clean. Browser: `/jobs/new` → type a lead name, pick it, fields fill and type is suggested; drop a pin; pick "External IP"; submit → redirected to the new job's detail with "Pending approval". Submitting the same customer again shows the duplicate dialog.

- [ ] **Step 8: Commit**

```bash
git add fieldapp
git commit -m "feat(fieldapp): job creation with CRM search, location, IP and duplicate guard

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: Daily gate dialog

**Files:**
- Create: `fieldapp/src/api/activeDays.ts`, `fieldapp/src/lib/dailyGate.ts`, `fieldapp/src/lib/dailyGate.test.ts`
- Modify: `fieldapp/src/components/DailyGate.tsx`

**Interfaces:**
- Produces: `activeDaysAPI.get(date?)`, `activeDaysAPI.set({work_date, job_ids})`, key `['active-days', date]`.
- Produces: `shouldPrompt(data: ActiveDays, dismissedFor: string | null, today: string): boolean` and `blockedJobs(selected: number[], jobs: ActiveDayJob[]): ActiveDayJob[]`.
- `DailyGate` is rendered on `/jobs` for supervisors (Task 8) and later on `/attendance`.

- [ ] **Step 1: Write the failing unit test**

`src/lib/dailyGate.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { blockedJobs, shouldPrompt } from './dailyGate'
import type { ActiveDays } from '@/api/types'

const base: ActiveDays = { work_date: '2026-11-06', done: false, jobs: [
  { job_id: 1, status: 'created', has_location: true, active: false },
  { job_id: 2, status: 'created', has_location: false, active: false },
] }

describe('shouldPrompt', () => {
  it('prompts when not done and not dismissed today', () => expect(shouldPrompt(base, null, '2026-11-06')).toBe(true))
  it('does not prompt when done', () => expect(shouldPrompt({ ...base, done: true }, null, '2026-11-06')).toBe(false))
  it('respects a dismissal for today only', () => {
    expect(shouldPrompt(base, '2026-11-06', '2026-11-06')).toBe(false)
    expect(shouldPrompt(base, '2026-11-05', '2026-11-06')).toBe(true)
  })
  it('does not prompt when there are no open jobs', () => expect(shouldPrompt({ ...base, jobs: [] }, null, '2026-11-06')).toBe(false))
})

describe('blockedJobs', () => {
  it('returns selected jobs that have no location', () => expect(blockedJobs([1, 2], base.jobs).map((j) => j.job_id)).toEqual([2]))
})
```

- [ ] **Step 2: Run** — `npx vitest run` → fails (module missing).

- [ ] **Step 3: Write `src/lib/dailyGate.ts`**

```ts
import type { ActiveDayJob, ActiveDays } from '@/api/types'

export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export function shouldPrompt(data: ActiveDays, dismissedFor: string | null, today: string): boolean {
  if (data.done || data.jobs.length === 0) return false
  return dismissedFor !== today
}

export function blockedJobs(selected: number[], jobs: ActiveDayJob[]): ActiveDayJob[] {
  const set = new Set(selected)
  return jobs.filter((j) => set.has(j.job_id) && !j.has_location)
}
```

- [ ] **Step 4: Write `src/api/activeDays.ts`**

```ts
import client from './client'
import type { ActiveDays } from './types'

export const activeDaysAPI = {
  get: (date?: string) => client.get<ActiveDays>('/active-days', { params: { date } }).then((r) => r.data),
  set: (body: { work_date: string; job_ids: number[] }) => client.post<ActiveDays>('/active-days', body).then((r) => r.data),
}
```

- [ ] **Step 5: Write `src/components/DailyGate.tsx`**

```tsx
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { activeDaysAPI } from '@/api/activeDays'
import { jobTypeLabel } from '@/api/jobs'
import { blockedJobs, shouldPrompt, todayISO } from '@/lib/dailyGate'
import { getApiErrorMessage } from '@/lib/apiError'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StatusBadge } from '@/components/StatusBadge'

const DISMISS_KEY = 'fieldapp.dailyGate.dismissed'
const readDismissed = () => { try { return localStorage.getItem(DISMISS_KEY) } catch { return null } }
const writeDismissed = (d: string) => { try { localStorage.setItem(DISMISS_KEY, d) } catch { /* private mode */ } }

/** Asks the supervisor which sites are active today. Rendered on Jobs and Attendance. */
export function DailyGate({ force = false }: { force?: boolean }) {
  const today = todayISO()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['active-days', today], queryFn: () => activeDaysAPI.get(today) })
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<number[]>([])

  useEffect(() => {
    if (!q.data) return
    if (force || shouldPrompt(q.data, readDismissed(), today)) {
      setSelected(q.data.jobs.filter((j) => j.active).map((j) => j.job_id))
      setOpen(true)
    }
  }, [q.data, force, today])

  const save = useMutation({
    mutationFn: () => activeDaysAPI.set({ work_date: today, job_ids: selected }),
    onSuccess: () => { toast.success('Active sites saved'); setOpen(false); void qc.invalidateQueries({ queryKey: ['active-days'] }); void qc.invalidateQueries({ queryKey: ['jobs'] }) },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not save active sites.')),
  })

  if (!q.data) return null
  const blocked = blockedJobs(selected, q.data.jobs)
  const toggle = (id: number, on: boolean) => setSelected((s) => (on ? [...new Set([...s, id])] : s.filter((x) => x !== id)))

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { writeDismissed(today); setOpen(false) } }}>
      <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Which sites are active today?</DialogTitle>
          <DialogDescription>Each ticked site counts one man-day. Attendance can only be marked at active sites.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border">
          {q.data.jobs.map((j) => {
            const id = `gate-${j.job_id}`
            return (
              <li key={j.job_id} className="flex items-center gap-3 px-3 py-2">
                <Checkbox id={id} checked={selected.includes(j.job_id)} onCheckedChange={(v) => toggle(j.job_id, v === true)} />
                <label htmlFor={id} className="flex min-w-0 flex-1 flex-col text-sm">
                  <span className="truncate font-medium">{j.customer_name ?? `Job #${j.job_id}`}</span>
                  <span className="text-xs text-muted-foreground">{jobTypeLabel(j.type)} · {j.city ?? '—'}</span>
                </label>
                {!j.has_location && (
                  <Button asChild size="sm" variant="outline"><Link to={`/jobs/${j.job_id}`} onClick={() => setOpen(false)}>Set location</Link></Button>
                )}
              </li>
            )
          })}
        </ul>
        {blocked.length > 0 && <StatusBadge status="warning">{blocked.length} selected site{blocked.length > 1 ? 's need' : ' needs'} a location first</StatusBadge>}
        <DialogFooter>
          <Button variant="outline" onClick={() => { writeDismissed(today); setOpen(false) }}>Later</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || blocked.length > 0}>{save.isPending ? 'Saving…' : `Save ${selected.length} active`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 6: Run tests, build, smoke**

`npx vitest run` → 5 passed. `npm run build && npm run lint` → clean. Browser as supervisor: first load of `/jobs` shows the dialog; a job without location shows "Set location" and blocks Save; after saving, cards show "Active today" and `man_days` increments; reload does not re-prompt; "Later" hides it for today.

- [ ] **Step 7: Commit**

```bash
git add fieldapp
git commit -m "feat(fieldapp): daily active-sites gate

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 11: Run wiring — compose services, CORS note, README

**Files:**
- Modify: `docker-compose.yml` (add `fieldapi`, `fieldapp` services), `fieldapp/.gitignore`
- Create: `fieldapi/README.md`

- [ ] **Step 1: Add services to `docker-compose.yml`** after `partner:`

```yaml
  fieldapi:
    build:
      context: .
      dockerfile: app/Dockerfile
    command: ["uvicorn", "fieldapi.main:app", "--host", "0.0.0.0", "--port", "8001"]
    env_file:
      - app/.env.test
    environment:
      DATABASE_URL: postgresql://postgres:postgres@db:5432/modulapartner
      ENVIRONMENT: test
    ports:
      - "8001:8001"
    volumes:
      - ./fieldapi:/code/fieldapi
    depends_on:
      db:
        condition: service_healthy
      api:
        condition: service_healthy   # api runs the Alembic upgrade on boot

  fieldapp:
    image: node:22-alpine
    working_dir: /app
    command: sh -c "npm install && npm run dev -- --host"
    environment:
      VITE_API_BASE_URL: http://localhost:8001
    ports:
      - "5174:5174"
    volumes:
      - ./fieldapp:/app
      - /app/node_modules
    depends_on:
      - fieldapi
```

The `app/Dockerfile` copies only `app/` into the image; the bind mount above supplies `fieldapi/` at runtime. Add `COPY fieldapi/ /code/fieldapi/` after the existing `COPY app/ /code/app/` line so production images carry it too.

- [ ] **Step 2: Write `fieldapi/README.md`**

```markdown
# fieldapi

Second FastAPI process for the field app (`fieldapp/`). Shares `app/`'s models,
security and services; owns only `/field/*` routes. Tables it uses are declared
in `app/model/field.py` and migrated by `app/alembic` (revision 0015+).

Run from the repo root:

    uvicorn fieldapi.main:app --port 8001 --reload
    python -m pytest fieldapi/tests -q

Production: deploy behind the same host as the old API and route `/field/*` here,
or give it its own host and add that origin to `CORS_ORIGINS` for both services.
The fieldapp origin must be in `CORS_ORIGINS` or cookie mutations get 403.
```

- [ ] **Step 3: Verify**

`docker compose config` → valid. `python -m pytest fieldapi/tests -q` → all pass. `cd fieldapp && npm run build` → clean.

- [ ] **Step 4: Commit**

```bash
git add docker-compose.yml app/Dockerfile fieldapi/README.md fieldapp/.gitignore
git commit -m "chore: compose services and docs for fieldapi/fieldapp

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

## Self-review

**Spec coverage (Phase 1 scope):** auth all roles (T1, T2, T7) ✓; shell/nav role-aware (T7) ✓; Jobs list/detail/create with CRM search numeric→lookup, stage→type suggestion, required location, IP select/external by supervisor, duplicate 409 + manager force (T5, T8, T9) ✓; daily gate + active days + man-days + location prompt (T4, T10) ✓; three new tables in one migration (T3) ✓; four-state rule — `QueryState` used in Jobs, JobDetail, JobCreate (partial banners for CRM and IP list) ✓; CORS/origin (T1, T11) ✓. Deferred to later phases by design: documents-pending, deployment map, attendance, EC CRUD, `POST /ips/external` standalone, requisite/GRN.

**Placeholders:** none — the one "verify signatures" note in T5 step 7 gives the exact command to run.

**Type consistency:** `FieldJobResponse` fields `active_today`, `man_days`, `supervisor_id` match `types.ts Job`; `ActiveDays`/`ActiveDayJob` match `ActiveDaysResponse`/`ActiveDayJob`; `LeadLookup.suggested_type` matches the router; `DuplicateMatch` matches on both sides; `LocationValue` is the copied component's export.
