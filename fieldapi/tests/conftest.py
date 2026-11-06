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
from app.utils.rate_limiter import limiter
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
    engine.dispose()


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
    limiter.reset()  # slowapi keeps counters in process memory; don't bleed across tests
    with TestClient(app, headers={"Origin": ORIGIN}) as c:
        yield c


def as_user(client: TestClient, cookies: dict[str, str]) -> None:
    """Set the client's cookie jar for the next request (avoids per-request cookies=)."""
    client.cookies.clear()
    client.cookies.update(cookies)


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
