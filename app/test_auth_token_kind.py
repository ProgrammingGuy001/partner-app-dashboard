"""Refresh tokens only work on their own audience's endpoint: python -m pytest app/test_auth_token_kind.py -q."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.model  # noqa: F401 - register every referenced table
from app.api.v1 import auth as ip_auth
from app.config import settings
from app.core.security import (
    consume_refresh_token, create_access_token, create_refresh_token, store_refresh_token, token_kind,
)
from app.database import Base, get_db
from app.routes import auth as admin_auth
from app.utils.rate_limiter import limiter


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def env():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    maker = sessionmaker(engine)
    api = FastAPI()
    api.state.limiter = limiter
    api.include_router(admin_auth.router)
    api.include_router(ip_auth.router, prefix="/api/v1")

    def _db():
        with maker() as s:
            yield s

    api.dependency_overrides[get_db] = _db
    with TestClient(api) as client, maker() as db:
        yield client, db


def _issue(db, sub, kind=None):
    claims = {"sub": sub, **({"kind": kind} if kind else {})}
    token = create_refresh_token(data=claims)
    store_refresh_token(db, sub, token)
    return token


def test_admin_token_rejected_by_installer_refresh_and_not_consumed(env):
    client, db = env
    token = _issue(db, "boss@example.com", "admin")
    r = client.post("/api/v1/auth/refresh-token", json={"refresh_token": token})
    assert r.status_code == 401 and r.json()["detail"] == "Invalid or expired refresh token"
    # Still live: the admin endpoint (the only place it belongs) can use it afterwards.
    r = client.post("/auth/refresh-token", json={"refresh_token": token})
    assert r.status_code == 200
    assert not consume_refresh_token(db, token)  # that call consumed it, not the first one


def test_installer_token_rejected_by_admin_refresh_and_not_consumed(env):
    client, db = env
    token = _issue(db, "42", "ip")
    r = client.post("/auth/refresh-token", json={"refresh_token": token})
    assert r.status_code == 401 and r.json()["detail"] == "Invalid or expired refresh token"
    assert client.post("/api/v1/auth/refresh-token", json={"refresh_token": token}).status_code == 200


def test_legacy_tokens_without_kind_still_refresh_on_their_own_endpoint(env):
    client, db = env
    admin = _issue(db, "boss@example.com")
    installer = _issue(db, "42")
    assert client.post("/auth/refresh-token", json={"refresh_token": admin}).status_code == 200
    r = client.post("/api/v1/auth/refresh-token", json={"refresh_token": installer})
    assert r.status_code == 200
    new = jwt.decode(r.json()["refresh_token"], settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    assert new["kind"] == "ip"  # upgraded on rotation


def test_legacy_tokens_are_rejected_by_the_other_endpoint(env):
    client, db = env
    assert client.post("/api/v1/auth/refresh-token", json={"refresh_token": _issue(db, "boss@example.com")}).status_code == 401
    assert client.post("/auth/refresh-token", json={"refresh_token": _issue(db, "42")}).status_code == 401


def test_installer_access_token_cannot_pass_admin_verify(env):
    client, _ = env
    ip_token = create_access_token(data={"sub": "42", "kind": "ip"})
    legacy_ip = create_access_token(data={"sub": "42"})
    admin_token = create_access_token(data={"sub": "boss@example.com", "kind": "admin"})
    for t in (ip_token, legacy_ip):
        assert client.get("/auth/verify-token", headers={"Authorization": f"Bearer {t}"}).status_code == 401
    assert client.get("/auth/verify-token", headers={"Authorization": f"Bearer {admin_token}"}).status_code == 200


def test_token_kind_helper():
    assert token_kind({"sub": "7"}) == "ip"
    assert token_kind({"sub": "a@b.in"}) == "admin"
    assert token_kind({"sub": "7", "kind": "admin"}) == "admin"
