from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.config import settings
from app.model.map_api_usage import MapApiUsage
from app.services import ola_maps


def _ola_response(payload: dict) -> MagicMock:
    response = MagicMock(ok=True, status_code=200)
    response.json.return_value = payload
    return response


AUTOCOMPLETE = {
    "predictions": [
        {
            "description": "Koramangala, Bengaluru, Karnataka",
            "geometry": {"location": {"lat": 12.93, "lng": 77.62}},
            "address_components": [
                {"long_name": "Koramangala", "types": ["sublocality"]},
                {"long_name": "Bengaluru", "types": ["locality"]},
                {"long_name": "Karnataka", "types": ["administrative_area_level_1"]},
                {"long_name": "560095", "types": ["postal_code"]},
            ],
        },
        {"description": "No pin, dropped"},
    ]
}


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite://")
    MapApiUsage.__table__.create(engine)
    monkeypatch.setattr(settings, "OLA_MAPS_API_KEY", "test-key")
    monkeypatch.setattr(settings, "OLA_MAPS_MONTHLY_CAP", 2)
    ola_maps._cache.clear()
    with Session(engine) as session:
        yield session


def test_search_parses_caches_and_stops_at_the_monthly_cap(db):
    with patch.object(ola_maps.requests, "get", return_value=_ola_response(AUTOCOMPLETE)) as get:
        first = ola_maps.search(db, "Koramangala")
        assert first == [{
            "label": "Koramangala, Bengaluru, Karnataka", "lat": 12.93, "lng": 77.62,
            "address": {"address_line_1": "Koramangala", "address_line_2": "Koramangala", "city": "Bengaluru",
                        "state": "Karnataka", "pincode": "560095"},
        }]
        # Same text, different spacing and case: served from cache, no call, no budget.
        assert ola_maps.search(db, "  koramangala ") == first
        assert get.call_count == 1
        assert get.call_args.kwargs["params"]["api_key"] == "test-key"

        ola_maps.search(db, "Indiranagar")  # second and last call this month (cap is 2)
        with pytest.raises(ola_maps.MapsUnavailable, match="free limit"):
            ola_maps.search(db, "Whitefield")
        assert get.call_count == 2

    # The other API keeps its own budget.
    with patch.object(ola_maps.requests, "get", return_value=_ola_response({"results": [AUTOCOMPLETE["predictions"][0]]})):
        assert ola_maps.reverse(db, 12.93, 77.62)["address"]["city"] == "Bengaluru"


def test_without_a_key_nothing_is_called(db, monkeypatch):
    monkeypatch.setattr(settings, "OLA_MAPS_API_KEY", None)
    with patch.object(ola_maps.requests, "get") as get:
        with pytest.raises(ola_maps.MapsUnavailable, match="not set up"):
            ola_maps.search(db, "Koramangala")
        get.assert_not_called()
    assert db.query(MapApiUsage).count() == 0
