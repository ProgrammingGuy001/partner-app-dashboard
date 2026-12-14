"""Shared test setup: no test reaches the real pincode geocoder."""
import pytest


@pytest.fixture(autouse=True)
def _no_pincode_lookup(monkeypatch):
    monkeypatch.setattr("app.utils.geo.pincode_pin", lambda _pincode: None)


@pytest.fixture(autouse=True)
def _fresh_otp_send_limits():
    from app.services.otp_service import OTPService

    OTPService._sends.clear()
