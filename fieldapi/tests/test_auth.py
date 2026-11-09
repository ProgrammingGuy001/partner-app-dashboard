import logging
from datetime import timedelta
from unittest.mock import patch

from app.config import settings
from app.core.security import create_access_token, hash_password
from app.model.ip import ip as IP
from app.model.user import User
from app.services.otp_service import OTPService
from fieldapi.tests.conftest import admin_cookie, as_user, ip_cookie, make_ip, make_supervisor


def _set_cookies(r, name):
    prefix = f"{name}="
    return [h for h in r.headers.get_list("set-cookie") if h.startswith(prefix)]


def _cleared(r, name):
    headers = _set_cookies(r, name)
    return bool(headers) and all("max-age=0" in h.lower() for h in headers)


def _issued(r, name):
    headers = _set_cookies(r, name)
    return bool(headers) and not any("max-age=0" in h.lower() for h in headers)


def _supervisor_with_password(db, email="sup@example.com", password="secret123", **flags):
    sup = make_supervisor(db, email, **flags)
    sup.password = hash_password(password)
    db.commit()
    return sup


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


# --- security contract -----------------------------------------------------

def test_otp_reply_is_identical_for_unknown_phone(client, db):
    make_ip(db, phone="919000000003")
    with patch("fieldapi.routers.auth.OTPService.send_otp", return_value={"success": True}) as send:
        known = client.post("/field/auth/otp", json={"phone_number": "9000000003"})
        send.reset_mock()
        unknown = client.post("/field/auth/otp", json={"phone_number": "9000000009"})
        send.assert_not_called()
    assert known.status_code == unknown.status_code == 200
    assert known.json() == unknown.json()


def test_otp_send_failure_is_logged_and_reply_unchanged(client, db, caplog):
    make_ip(db, phone="919000000006")
    with patch("fieldapi.routers.auth.OTPService.send_otp", return_value={"success": False}), \
            caplog.at_level(logging.ERROR, logger="fieldapi.routers.auth"):
        r = client.post("/field/auth/otp", json={"phone_number": "9000000006"})
    assert r.status_code == 200
    assert r.json() == {"message": "If this number is registered, an OTP has been sent."}
    assert any(rec.levelno == logging.ERROR and rec.name == "fieldapi.routers.auth" for rec in caplog.records)


def test_whitespace_first_name_does_not_crash_otp(client, db):
    db.add(IP(phone_number="919000000004", first_name="   ", last_name="X", city="", is_id_verified=True))
    db.commit()
    with patch("fieldapi.routers.auth.OTPService.send_otp", return_value={"success": True}) as send:
        r = client.post("/field/auth/otp", json={"phone_number": "9000000004"})
    assert r.status_code == 200
    assert send.call_args.args[2] == "User"


def test_verify_otp_wrong_code_and_unknown_phone_share_detail(client, db):
    make_ip(db, phone="919000000007")
    with patch("fieldapi.routers.auth.OTPService.verify_otp", return_value=False):
        wrong = client.post("/field/auth/verify-otp", json={"phone_number": "9000000007", "otp": "123456"})
    unknown = client.post("/field/auth/verify-otp", json={"phone_number": "9000000099", "otp": "123456"})
    assert wrong.status_code == unknown.status_code == 400
    assert wrong.json()["detail"] == unknown.json()["detail"]


def test_real_otp_round_trip_uses_stored_session(client, db):
    make_ip(db, phone="919000000002")
    sent = {}

    def capture_sms(mobile, first_name, otp):
        sent["otp"] = otp
        return True

    # Only the SMS gateway is faked; OTP generation, storage and verification are real.
    with patch.object(OTPService, "send_sms", side_effect=capture_sms):
        r = client.post("/field/auth/otp", json={"phone_number": "9000000002"})
    assert r.status_code == 200 and "otp" in sent

    r = client.post("/field/auth/verify-otp", json={"phone_number": "9000000002", "otp": sent["otp"]})
    assert r.status_code == 200
    assert r.json()["kind"] == "ip"
    assert settings.IP_AUTH_COOKIE_NAME in r.cookies

    # The OTP session is single-use.
    replay = client.post("/field/auth/verify-otp", json={"phone_number": "9000000002", "otp": sent["otp"]})
    assert replay.status_code == 400


def test_supervisor_login_clears_ip_cookie_pair(client, db):
    _supervisor_with_password(db)
    worker = make_ip(db, phone="919000000010")
    as_user(client, ip_cookie(worker.id))
    r = client.post("/field/auth/login", json={"email": "sup@example.com", "password": "secret123"})
    assert r.status_code == 200
    assert _issued(r, settings.ADMIN_AUTH_COOKIE_NAME)
    assert _cleared(r, settings.IP_AUTH_COOKIE_NAME)
    assert _cleared(r, settings.IP_REFRESH_COOKIE_NAME)


def test_ip_verify_clears_admin_cookie_pair(client, db):
    sup = _supervisor_with_password(db)
    worker = make_ip(db, phone="919000000011")
    as_user(client, admin_cookie(sup.email))
    with patch("fieldapi.routers.auth.OTPService.verify_otp", return_value=True):
        r = client.post("/field/auth/verify-otp", json={"phone_number": "9000000011", "otp": "123456"})
    assert r.status_code == 200 and r.json()["id"] == worker.id
    assert _issued(r, settings.IP_AUTH_COOKIE_NAME)
    assert _cleared(r, settings.ADMIN_AUTH_COOKIE_NAME)
    assert _cleared(r, settings.ADMIN_REFRESH_COOKIE_NAME)


def test_refresh_without_cookie_is_401(client):
    as_user(client, {})
    assert client.post("/field/auth/refresh").status_code == 401


def test_ip_refresh_rotates_ip_refresh_cookie(client, db):
    make_ip(db, phone="919000000005")
    with patch("fieldapi.routers.auth.OTPService.verify_otp", return_value=True):
        client.post("/field/auth/verify-otp", json={"phone_number": "9000000005", "otp": "123456"})
    old_refresh = client.cookies.get(settings.IP_REFRESH_COOKIE_NAME)
    r = client.post("/field/auth/refresh")
    assert r.status_code == 200
    assert client.cookies.get(settings.IP_REFRESH_COOKIE_NAME) != old_refresh


def test_inactive_admin_cannot_log_in(client, db):
    db.add(User(email="off@example.com", name="off", password=hash_password("secret123"),
                is_active=False, is_approved=True))
    db.commit()
    r = client.post("/field/auth/login", json={"email": "off@example.com", "password": "secret123"})
    assert r.status_code == 401


def test_unapproved_admin_cannot_log_in(client, db):
    db.add(User(email="new@example.com", name="new", password=hash_password("secret123"),
                is_active=True, is_approved=False))
    db.commit()
    r = client.post("/field/auth/login", json={"email": "new@example.com", "password": "secret123"})
    assert r.status_code == 401


# --- logout works off the refresh cookie --------------------------------------

def _all_pairs_cleared(r):
    return all(_cleared(r, n) for n in (
        settings.ADMIN_AUTH_COOKIE_NAME, settings.ADMIN_REFRESH_COOKIE_NAME,
        settings.IP_AUTH_COOKIE_NAME, settings.IP_REFRESH_COOKIE_NAME,
    ))


def test_logout_with_expired_access_cookie_revokes_admin_refresh(client, db):
    sup = _supervisor_with_password(db)
    client.post("/field/auth/login", json={"email": sup.email, "password": "secret123"})
    refresh = client.cookies.get(settings.ADMIN_REFRESH_COOKIE_NAME)
    expired = create_access_token({"sub": sup.email}, expires_delta=timedelta(seconds=-60))
    as_user(client, {settings.ADMIN_AUTH_COOKIE_NAME: f"Bearer {expired}", settings.ADMIN_REFRESH_COOKIE_NAME: refresh})
    r = client.post("/field/auth/logout")
    assert r.status_code == 200, r.text
    assert r.json() == {"message": "Logged out"}
    assert _all_pairs_cleared(r)
    as_user(client, {settings.ADMIN_REFRESH_COOKIE_NAME: refresh})
    assert client.post("/field/auth/refresh").status_code == 401


def test_logout_with_only_ip_refresh_cookie_revokes_it(client, db):
    make_ip(db, phone="919000000012")
    with patch("fieldapi.routers.auth.OTPService.verify_otp", return_value=True):
        client.post("/field/auth/verify-otp", json={"phone_number": "9000000012", "otp": "123456"})
    refresh = client.cookies.get(settings.IP_REFRESH_COOKIE_NAME)
    as_user(client, {settings.IP_REFRESH_COOKIE_NAME: refresh})
    r = client.post("/field/auth/logout")
    assert r.status_code == 200, r.text
    assert _all_pairs_cleared(r)
    as_user(client, {settings.IP_REFRESH_COOKIE_NAME: refresh})
    assert client.post("/field/auth/refresh").status_code == 401


def test_logout_without_any_cookie_still_clears(client):
    as_user(client, {})
    r = client.post("/field/auth/logout")
    assert r.status_code == 200
    assert _all_pairs_cleared(r)
