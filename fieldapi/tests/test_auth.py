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
