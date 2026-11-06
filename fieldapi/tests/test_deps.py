from slowapi.errors import RateLimitExceeded

from fieldapi.main import create_app
from fieldapi.tests.conftest import admin_cookie, ip_cookie, make_ip, make_manager, make_supervisor


def test_health(client):
    assert client.get("/field/health").json() == {"status": "ok"}


def test_rate_limit_exceeded_is_handled_as_429_not_500():
    assert RateLimitExceeded in create_app().exception_handlers


def test_me_requires_auth(client):
    assert client.get("/field/auth/me").status_code == 401


def test_bare_authorization_header_is_not_accepted(client, db):
    from app.core.security import create_access_token

    sup = make_supervisor(db)
    token = create_access_token({"sub": sup.email})
    r = client.get("/field/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401


def test_me_maps_roles(client, db):
    sup = make_supervisor(db)
    boss = make_manager(db)
    worker = make_ip(db, supervisor=sup)

    r = client.get("/field/auth/me", cookies=admin_cookie(sup.email)).json()
    assert r["kind"] == "supervisor" and r["supervisor_ids"] == [sup.id]

    r = client.get("/field/auth/me", cookies=admin_cookie(boss.email)).json()
    assert r["kind"] == "manager" and r["supervisor_ids"] is None

    r = client.get("/field/auth/me", cookies=ip_cookie(worker.id)).json()
    assert r["kind"] == "ip" and r["id"] == worker.id and r["phone_number"] == worker.phone_number


def test_cookie_mutation_needs_known_origin(client, db):
    sup = make_supervisor(db)
    r = client.post("/field/auth/logout", cookies=admin_cookie(sup.email), headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
