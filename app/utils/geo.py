"""Distance maths for the job-site geofence.

Attendance is never blocked on the result — the check-in paths record how far off
the fix was and whether it landed inside the fence, and leave the decision to
whoever reads the export.
"""

from math import asin, cos, radians, sin, sqrt

EARTH_RADIUS_M = 6371000.0

# Mirrors Job.geofence_radius's ORM-side default. That default only applies to rows
# inserted through the ORM, so jobs predating the geofence migration carry NULL.
DEFAULT_GEOFENCE_RADIUS_M = 100


def distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance between two WGS84 points, in metres."""
    lat1_r, lat2_r = radians(lat1), radians(lat2)
    d_lat = lat2_r - lat1_r
    d_lon = radians(lon2 - lon1)
    a = sin(d_lat / 2) ** 2 + cos(lat1_r) * cos(lat2_r) * sin(d_lon / 2) ** 2
    return 2 * EARTH_RADIUS_M * asin(sqrt(a))


def geofence_status(job, latitude: float, longitude: float) -> tuple[float | None, bool | None]:
    """Return (distance_m, within) for a fix against a job's map pin.

    (None, None) when the job has no pin — "not evaluable", deliberately distinct
    from False ("outside"), so the export can tell an unfenced site apart from a
    genuine miss.
    """
    # getattr, not attribute access: callers pass partial job projections, and a job
    # without the columns is "no pin" rather than an error.
    job_lat = getattr(job, "latitude", None)
    job_lon = getattr(job, "longitude", None)
    if job_lat is None or job_lon is None:
        return None, None
    distance = distance_meters(latitude, longitude, job_lat, job_lon)
    radius = getattr(job, "geofence_radius", None) or DEFAULT_GEOFENCE_RADIUS_M
    if radius <= 0:
        radius = DEFAULT_GEOFENCE_RADIUS_M
    return round(distance, 2), distance <= radius


def nearest_job_status(jobs, latitude: float, longitude: float):
    """Match a fix against many sites: (job_id, distance_m, within) for the closest one.

    Supervisors check in without naming a site, so the nearest pin is the only thing
    to measure against. A fix outside every fence still reports the nearest job and
    its distance — "how far off" is the useful number. (None, None, None) when no
    job has a pin at all.
    """
    best = None
    for job in jobs:
        if job.latitude is None or job.longitude is None:
            continue
        distance = distance_meters(latitude, longitude, job.latitude, job.longitude)
        if best is None or distance < best[1]:
            radius = job.geofence_radius or DEFAULT_GEOFENCE_RADIUS_M
            if radius <= 0:
                radius = DEFAULT_GEOFENCE_RADIUS_M
            best = (job.id, distance, distance <= radius)
    if best is None:
        return None, None, None
    return best[0], round(best[1], 2), best[2]


def pincode_radius(south: float, north: float, west: float, east: float) -> int:
    """Half the diagonal of a pincode's bounding box, rounded up to 100 m and kept
    to 1-5 km: anyone checking in inside that pincode counts as on site.
    Same rule as the dashboard's LocationPicker (admin_dashboard/src/lib/geo.ts)."""
    half_diagonal = distance_meters(south, west, north, east) / 2
    return int(min(max(-(-half_diagonal // 100) * 100, 1000), 5000))


def pincode_pin(pincode: int | str | None) -> tuple[float, float, int] | None:
    """(latitude, longitude, radius_m) for an Indian pincode's centre, or None.

    A lookup failure never blocks saving a job; the site just stays unpinned.
    ponytail: one Nominatim call per pinless job save, fine at today's volume.
    Cache by pincode if jobs are ever created in bulk (Nominatim allows 1 req/s).
    """
    import requests

    if pincode is None or not str(pincode).isdigit() or len(str(pincode)) != 6:
        return None
    try:
        response = requests.get(
            "https://nominatim.openstreetmap.org/search",
            params={"postalcode": str(pincode), "country": "India", "format": "json", "limit": 1},
            headers={"User-Agent": "modula-partner-dashboard/1.0"},
            timeout=5,
        )
        response.raise_for_status()
        hits = response.json()
        if not hits:
            return None
        hit = hits[0]
        south, north, west, east = (float(value) for value in hit["boundingbox"])
        return float(hit["lat"]), float(hit["lon"]), pincode_radius(south, north, west, east)
    except (requests.RequestException, ValueError, KeyError, IndexError):
        return None


def pin_job_from_pincode(job, pincode) -> None:
    """Give an unpinned job its pincode's pin. A pin someone placed is never moved."""
    if job.latitude is not None or job.longitude is not None:
        return
    pin = pincode_pin(pincode)
    if pin:
        job.latitude, job.longitude, job.geofence_radius = pin
