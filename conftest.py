"""Shared test setup: no test reaches the real pincode geocoder."""
import pytest


@pytest.fixture(autouse=True)
def _no_pincode_lookup(monkeypatch):
    monkeypatch.setattr("app.utils.geo.pincode_pin", lambda _pincode: None)
