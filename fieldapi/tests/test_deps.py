from slowapi.errors import RateLimitExceeded
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.config import settings
from app.core.security import create_access_token
from fieldapi.main import create_app
from fieldapi.tests.conftest import (
    admin_cookie,
    as_user,
    ip_cookie,
    make_ip,
    make_manager,
    make_supervisor,
)


def test_health(client):
    assert client.get("/field/health").json() == {"status": "ok"}


def test_rate_limit_exceeded_is_handled_as_429_not_500():
    assert RateLimitExceeded in create_app().exception_handlers


def test_validation_error_body_is_sanitised_like_the_old_api(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/active-days", json={"work_date": "not-a-date", "job_ids": "secret-value"})
    assert r.status_code == 422
    body = r.json()
    assert body["message"] == "Invalid request parameters"
    assert isinstance(body["detail"], list) and body["detail"]
    assert all("input" not in e for e in body["detail"])
    assert "secret-value" not in r.text


def test_proxy_headers_middleware_is_installed():
    assert any(m.cls is ProxyHeadersMiddleware for m in create_app().user_middleware)


def test_docs_hidden_in_secure_environment(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    app = create_app()
    assert app.docs_url is None and app.openapi_url is None and app.redoc_url is None
    monkeypatch.setattr(settings, "ENVIRONMENT", "test")
    assert create_app().docs_url == "/field/docs"


def test_me_requires_auth(client):
    assert client.get("/field/auth/me").status_code == 401


def test_bare_authorization_header_is_not_accepted(client, db):
    sup = make_supervisor(db)
    token = create_access_token({"sub": sup.email})
    r = client.get("/field/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401


def test_me_maps_roles(client, db):
    sup = make_supervisor(db)
    boss = make_manager(db)
    worker = make_ip(db, supervisor=sup)

    as_user(client, admin_cookie(sup.email))
    r = client.get("/field/auth/me").json()
    assert r["kind"] == "supervisor" and r["supervisor_ids"] == [sup.id]

    as_user(client, admin_cookie(boss.email))
    r = client.get("/field/auth/me").json()
    assert r["kind"] == "manager" and r["supervisor_ids"] is None

    as_user(client, ip_cookie(worker.id))
    r = client.get("/field/auth/me").json()
    assert r["kind"] == "ip" and r["id"] == worker.id and r["phone_number"] == worker.phone_number


def test_cookie_mutation_needs_known_origin(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/auth/logout", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403


def test_logout_as_supervisor_clears_admin_cookie(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/auth/logout")
    assert r.status_code == 200
    assert r.json() == {"message": "Logged out"}
    set_cookies = r.headers.get_list("set-cookie")
    admin_clear = [h for h in set_cookies if h.startswith(f"{settings.ADMIN_AUTH_COOKIE_NAME}=")]
    assert admin_clear, set_cookies
    assert 'expires=Thu, 01 Jan 1970' in admin_clear[0] or "max-age=0" in admin_clear[0].lower()
