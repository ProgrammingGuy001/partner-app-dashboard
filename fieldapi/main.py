"""Field app API: a thin FastAPI on the shared database, mounted under /field."""

from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded

from app.config import settings
from app.utils.rate_limiter import limiter, rate_limit_exceeded_handler
from fieldapi.routers import active_days, auth, ips, jobs


def _request_origin(request: Request) -> str | None:
    origin = request.headers.get("origin")
    if origin:
        return origin.rstrip("/")
    referer = request.headers.get("referer")
    if referer:
        parsed = urlsplit(referer)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
    return None


def create_app() -> FastAPI:
    app = FastAPI(title="Modula Field API", docs_url="/field/docs", openapi_url="/field/openapi.json")
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-Requested-With"],
        max_age=600,
    )

    @app.middleware("http")
    async def block_cross_site_cookie_mutations(request: Request, call_next):
        if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            names = {
                settings.ADMIN_AUTH_COOKIE_NAME,
                settings.IP_AUTH_COOKIE_NAME,
                settings.ADMIN_REFRESH_COOKIE_NAME,
                settings.IP_REFRESH_COOKIE_NAME,
            }
            if any(n in request.cookies for n in names):
                allowed = {o.rstrip("/") for o in settings.cors_origins_list}
                if _request_origin(request) not in allowed:
                    return JSONResponse(status_code=403, content={"detail": "Cross-site request blocked"})
        return await call_next(request)

    @app.get("/field/health")
    def health():
        return {"status": "ok"}

    app.include_router(auth.router, prefix="/field/auth", tags=["auth"])
    app.include_router(active_days.router, prefix="/field/active-days", tags=["active-days"])
    app.include_router(jobs.router, prefix="/field/jobs", tags=["jobs"])
    app.include_router(ips.router, prefix="/field/ips", tags=["ips"])
    return app


app = create_app()
