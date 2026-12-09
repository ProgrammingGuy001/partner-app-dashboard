"""Ola Maps address search, called from the server so the API key never reaches a browser.

Three guards keep us inside Ola's free tier (100,000 calls a month per API):
1. A monthly budget claimed in the database before every outbound call (all workers share it).
2. A per-process cache, so the same search or the same pin never costs twice.
3. A per-client rate limit on the routes (see app/routes/job.py).

Ola does not publish its response schema outside a JS-rendered reference, so the
parsers accept the Google-style shapes Ola mirrors and skip anything without coordinates.
"""
import logging
import re
import uuid
from collections import OrderedDict
from threading import Lock

import requests
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.model.map_api_usage import MapApiUsage
from app.utils.attendance_policy import now_ist

OLA_BASE_URL = "https://api.olamaps.io/places/v1"
TIMEOUT_SECONDS = 6
CACHE_SIZE = 1000

logger = logging.getLogger(__name__)


class MapsUnavailable(Exception):
    """Search cannot run: no key, budget spent, or Ola down. The message is shown to the admin."""


# ponytail: per-process LRU; repeats across workers still cost. Move to Redis if workers multiply.
_cache: "OrderedDict[tuple[str, str], list[dict]]" = OrderedDict()
_cache_lock = Lock()


def _cached(key: tuple[str, str]):
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    return None


def _store(key: tuple[str, str], value: list[dict]) -> None:
    with _cache_lock:
        _cache[key] = value
        _cache.move_to_end(key)
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)


def claim_call(db: Session, api: str) -> None:
    """Count one call against this month's budget, or refuse when it is spent.

    The UPDATE ... WHERE calls < cap is atomic per row, so two workers cannot both take
    the last call. The first call of a month inserts the row.
    """
    month = now_ist().strftime("%Y-%m")
    cap = settings.OLA_MAPS_MONTHLY_CAP
    for _ in range(2):
        claimed = db.execute(
            update(MapApiUsage)
            .where(MapApiUsage.month == month, MapApiUsage.api == api, MapApiUsage.calls < cap)
            .values(calls=MapApiUsage.calls + 1)
        ).rowcount
        if claimed:
            db.commit()
            return
        if db.get(MapApiUsage, (month, api)) is not None:
            db.rollback()
            raise MapsUnavailable(
                "Address search has reached this month's free limit. Paste a Maps link or tap the map instead."
            )
        if cap < 1:
            raise MapsUnavailable("Address search is turned off.")
        try:
            db.add(MapApiUsage(month=month, api=api, calls=1))
            db.commit()
            return
        except IntegrityError:
            db.rollback()  # another worker inserted the row first; claim through the UPDATE
    raise MapsUnavailable("Address search is busy. Try again in a moment.")


def _get(path: str, params: dict) -> dict:
    try:
        response = requests.get(
            f"{OLA_BASE_URL}/{path}",
            params={**params, "api_key": settings.OLA_MAPS_API_KEY},
            headers={"X-Request-Id": str(uuid.uuid4())},
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        logger.warning("Ola Maps %s request failed: %s", path, type(exc).__name__)
        raise MapsUnavailable("Could not reach the address search. Tap the map instead.")
    if not response.ok:
        # Never log the URL: it carries the API key.
        logger.warning("Ola Maps %s returned %s: %s", path, response.status_code, response.text[:300])
    if response.status_code == 429:
        raise MapsUnavailable("Address search is busy. Try again in a moment.")
    if not response.ok:
        raise MapsUnavailable("Address search is not working right now. Tap the map instead.")
    try:
        return response.json()
    except ValueError:
        raise MapsUnavailable("Address search is not working right now. Tap the map instead.")


def _location(item: dict) -> tuple[float, float] | None:
    location = (item.get("geometry") or {}).get("location") or {}
    lat, lng = location.get("lat"), location.get("lng")
    if isinstance(lat, (int, float)) and isinstance(lng, (int, float)):
        return float(lat), float(lng)
    return None


def _address(item: dict) -> dict:
    """Google-style address_components -> the job form's address fields."""
    parts: dict[str, str] = {}
    for component in item.get("address_components") or []:
        name = component.get("long_name") or component.get("short_name")
        for kind in component.get("types") or []:
            if name and kind not in parts:
                parts[kind] = name
    line_1 = ", ".join(filter(None, [parts.get("street_number") or parts.get("premise"), parts.get("route")]))
    pincode = parts.get("postal_code", "")
    return {
        "address_line_1": line_1 or None,
        "address_line_2": parts.get("sublocality") or parts.get("sublocality_level_1") or parts.get("neighborhood"),
        "city": parts.get("locality") or parts.get("administrative_area_level_2"),
        "state": parts.get("administrative_area_level_1"),
        "pincode": pincode if re.fullmatch(r"\d{6}", pincode) else None,
    }


def _place(item: dict) -> dict | None:
    point = _location(item)
    if point is None:
        return None
    label = item.get("description") or item.get("formatted_address") or item.get("name") or ""
    address = _address(item)
    # Autocomplete predictions may carry only a label; its first part is the place itself.
    if not address["address_line_1"]:
        main = (item.get("structured_formatting") or {}).get("main_text") or label.split(",")[0]
        address["address_line_1"] = main.strip() or None
    return {"label": label, "lat": point[0], "lng": point[1], "address": address}


def _require_key() -> None:
    if not settings.OLA_MAPS_API_KEY:
        raise MapsUnavailable("Address search is not set up. Tap the map or paste a Maps link instead.")


def search(db: Session, query: str) -> list[dict]:
    """Places in India matching typed text, each with a pin."""
    _require_key()
    key = ("autocomplete", " ".join(query.lower().split()))
    hit = _cached(key)
    if hit is not None:
        return hit
    claim_call(db, "autocomplete")
    data = _get("autocomplete", {"input": query})
    places = [place for item in data.get("predictions") or [] if (place := _place(item))][:8]
    _store(key, places)
    return places


def reverse(db: Session, lat: float, lng: float) -> dict | None:
    """The address behind a pin, or None when Ola knows nothing there."""
    _require_key()
    # 5 decimals is about a metre: a re-dropped pin in the same spot is free.
    key = ("reverse-geocode", f"{lat:.5f},{lng:.5f}")
    hit = _cached(key)
    if hit is None:
        claim_call(db, "reverse-geocode")
        data = _get("reverse-geocode", {"latlng": f"{lat:.6f},{lng:.6f}"})
        # The pin is already known, so a result without coordinates still gives an address.
        hit = [
            {"label": item.get("formatted_address") or item.get("name") or "", "lat": lat, "lng": lng, "address": _address(item)}
            for item in (data.get("results") or [])[:1]
        ]
        _store(key, hit)
    return hit[0] if hit else None
