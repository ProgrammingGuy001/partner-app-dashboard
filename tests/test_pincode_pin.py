"""A job saved with a pincode and no pin gets the pincode's pin; a placed pin stays."""
from types import SimpleNamespace

import app.utils.geo as geo


def test_radius_covers_the_pincode_within_limits():
    # ~4.6 km across: half the diagonal, rounded up to 100 m.
    assert geo.pincode_radius(18.50, 18.53, 73.80, 73.83) == 2300
    assert geo.pincode_radius(18.50, 18.501, 73.80, 73.801) == 1000  # floor
    assert geo.pincode_radius(18.0, 19.0, 73.0, 74.0) == 5000  # ceiling


def test_unpinned_job_takes_the_pincode_pin(monkeypatch):
    monkeypatch.setattr(geo, "pincode_pin", lambda pincode: (19.42, 73.31, 3000) if pincode == 421601 else None)
    job = SimpleNamespace(latitude=None, longitude=None, geofence_radius=100)
    geo.pin_job_from_pincode(job, 421601)
    assert (job.latitude, job.longitude, job.geofence_radius) == (19.42, 73.31, 3000)

    placed = SimpleNamespace(latitude=18.7, longitude=73.0, geofence_radius=100)
    geo.pin_job_from_pincode(placed, 421601)
    assert (placed.latitude, placed.longitude, placed.geofence_radius) == (18.7, 73.0, 100)


def test_bad_pincode_is_not_looked_up():
    assert geo.pincode_pin("12") is None
    assert geo.pincode_pin(None) is None
