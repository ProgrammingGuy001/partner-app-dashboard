"""Google sign-in through centralauth: python -m pytest app/test_hub_sso.py -q."""
import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.core import hub
from app.core.security import hash_password
from app.database import Base
from app.model.user import User


@compiles(ARRAY, "sqlite")
def compile_array_for_sqlite(_type, _compiler, **_kwargs):
    return "JSON"


def claims(sub="kc-1", email="muhammed.aslah@ayena.in", role="supervisor", hd="ayena.in", **extra):
    return {
        "sub": sub, "email": email, "email_verified": True, "hd": hd, "name": "Muhammed Aslah K P",
        "resource_access": {"partner-dashboard": {"roles": [role] if role else []}}, **extra,
    }


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


def test_links_password_admin_through_workspace_email_and_keeps_password(db):
    admin = User(email="aslah@modula.in", workspace_email="muhammed.aslah@ayena.in",
                 password=hash_password("old-password"), is_active=True, is_approved=True)
    db.add(admin)
    db.commit()

    user = hub.sign_in(db, claims())

    assert user.id == admin.id and user.sso_sub == "kc-1"
    assert user.email == "aslah@modula.in"  # password login and live sessions keep this address
    assert user.name == "Muhammed Aslah K P"
    # Later sign-ins follow the subject even if the Google address changes.
    assert hub.sign_in(db, claims(email="aslah.new@ayena.in")).id == admin.id


@pytest.mark.parametrize("role,dev,superadmin,city_ops", [
    ("dev", True, True, False), ("superadmin", False, True, False),
    ("city-ops", False, False, True), ("supervisor", False, False, False),
])
def test_hub_role_sets_dashboard_flags(db, role, dev, superadmin, city_ops):
    user = hub.sign_in(db, claims(role=role))
    assert (user.is_dev, user.is_superadmin, user.is_city_ops) == (dev, superadmin, city_ops)


@pytest.mark.parametrize("bad,code", [
    ({"role": None}, "no_access"),
    ({"hd": None}, "not_workspace"),  # personal Gmail: Google sends no hd
    ({"hd": "other.com"}, "not_workspace"),
    ({"email_verified": False}, "not_workspace"),
])
def test_refuses_without_grant_or_outside_workspace(db, bad, code):
    with pytest.raises(hub.HubRefused) as refused:
        hub.sign_in(db, claims(**bad))
    assert refused.value.code == code
    assert db.query(User).count() == 0


def test_refuses_recycled_address_and_deactivated_admin(db):
    db.add_all([
        User(email="muhammed.aslah@ayena.in", sso_sub="kc-old", is_active=True),
        User(email="gone@ayena.in", is_active=False),
    ])
    db.commit()
    with pytest.raises(hub.HubRefused, match="conflict"):
        hub.sign_in(db, claims(sub="kc-new"))
    with pytest.raises(hub.HubRefused, match="inactive"):
        hub.sign_in(db, claims(sub="kc-2", email="gone@ayena.in"))


def test_sealed_keycloak_token_round_trips_and_rejects_tampering(monkeypatch):
    monkeypatch.setattr(hub.settings, "HUB_CLIENT_SECRET", "s3cret")
    sealed = hub.seal("kc-refresh")
    assert hub.unseal(sealed) == "kc-refresh"
    assert hub.unseal(sealed[:-4] + "AAAA") is None
    monkeypatch.setattr(hub.settings, "HUB_CLIENT_SECRET", "rotated")
    assert hub.unseal(sealed) is None
