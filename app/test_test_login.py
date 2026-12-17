"""The no-OTP test login must work only in the test environment, for one number."""
from unittest.mock import Mock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.database import get_db
from app.main import app

PHONE = "919999999999"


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
