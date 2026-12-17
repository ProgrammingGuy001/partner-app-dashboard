"""Test login: no OTP in the test environment, a fixed secret code elsewhere, one number only."""
from unittest.mock import Mock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import JSON, create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.config import Settings, settings
from app.database import get_db
from app.main import app
from app.model.ip import IPFinancial, ip
from app.model.otp_session import OTPSession
from app.services.otp_service import OTPService

PHONE = "919999999999"
OTHER = "919876543210"


@pytest.mark.parametrize("environment,configured,phone,signed_in", [
    ("test", PHONE, PHONE, True),
    ("test", PHONE, "919876543210", False),
    ("test", None, PHONE, False),
    ("prod", PHONE, PHONE, False),
    ("production", PHONE, PHONE, False),
    ("staging", PHONE, PHONE, False),
])
def test_login_without_otp(monkeypatch, environment, configured, phone, signed_in):
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(settings, "TEST_LOGIN_PHONE", configured)
    db = Mock()
    db.query.return_value.filter.return_value.first.return_value = None
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db)
    client = TestClient(app, client=(f"test-login-{environment}-{configured}-{phone}", 50000))
    with patch("app.api.v1.auth._sign_in", return_value={"access_token": "x"}) as sign_in:
        response = client.post("/api/v1/auth/login", json={"phone_number": phone})
    assert response.status_code == 200
    assert ("access_token" in response.json()) is signed_in
    assert sign_in.called is signed_in
    assert db.add.called is signed_in


@pytest.fixture
def prod_db(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool)
    tables = [ip.__table__, IPFinancial.__table__, OTPSession.__table__]
    # The legacy ARRAY column has no SQLite type.
    monkeypatch.setattr(ip.__table__.c.admin_access, "type", JSON())
    for table in tables:
        table.create(engine)
    monkeypatch.setattr(settings, "ENVIRONMENT", "prod")
    monkeypatch.setattr(settings, "TEST_LOGIN_PHONE", PHONE)
    monkeypatch.setattr(settings, "TEST_LOGIN_CODE", "482915")
    with Session(engine) as db:
        db.add_all([ip(phone_number=PHONE, first_name="Test"), ip(phone_number=OTHER, first_name="Real")])
        db.commit()
        yield db


def test_fixed_code_works_for_the_test_number_only(prod_db):
    with patch.object(OTPService, "send_sms", return_value=True) as sms:
        assert OTPService.send_otp(prod_db, PHONE)["success"]
        sms.assert_not_called()
        assert OTPService.verify_otp(prod_db, PHONE, "482915")

        with patch("app.services.otp_service.generate_otp", return_value="135790"):
            OTPService.send_otp(prod_db, OTHER)
        sms.assert_called_once()
        assert not OTPService.verify_otp(prod_db, OTHER, "482915")
        assert OTPService.verify_otp(prod_db, OTHER, "135790")


def test_fixed_code_is_locked_after_too_many_wrong_attempts(prod_db):
    OTPService.send_otp(prod_db, PHONE)
    for _ in range(settings.OTP_MAX_ATTEMPTS):
        assert not OTPService.verify_otp(prod_db, PHONE, "000001")
    assert not OTPService.verify_otp(prod_db, PHONE, "482915")


def test_number_without_a_code_still_gets_a_real_sms(prod_db, monkeypatch):
    monkeypatch.setattr(settings, "TEST_LOGIN_CODE", None)
    with patch.object(OTPService, "send_sms", return_value=True) as sms:
        OTPService.send_otp(prod_db, PHONE)
    sms.assert_called_once()


@pytest.mark.parametrize("code", ["12345", "abcdef", "111111", "123456", "654321"])
def test_weak_or_malformed_codes_are_refused(code):
    with pytest.raises(ValueError):
        Settings.validate_test_login_code(code)


def test_settings_accept_plain_numbers_and_blanks():
    assert Settings.validate_test_login_phone("+919999999999") == PHONE
    assert Settings.validate_test_login_phone("9999999999") == PHONE
    assert Settings.validate_test_login_phone("") is None
    assert Settings.validate_test_login_code("") is None
