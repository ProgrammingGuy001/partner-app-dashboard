from typing import Optional

from fastapi import Request
from fastapi.security import HTTPBearer
from app.config import settings


class CookieBearer(HTTPBearer):
    async def __call__(
        self, request: Request
    ) -> Optional[str]:
        auth_header = request.headers.get("Authorization")
        if auth_header:
            return auth_header

        path = request.url.path
        if path.startswith("/admin/"):
            cookie_names = (settings.ADMIN_AUTH_COOKIE_NAME, settings.IP_AUTH_COOKIE_NAME, "access_token")
        elif path.startswith(("/api/v1/", "/dashboard/")):
            # Partner-app routes. Both apps share the API host, so a supervisor signed in to
            # the dashboard in the same browser must not be treated as a partner here.
            cookie_names = (settings.IP_AUTH_COOKIE_NAME, "access_token")
        else:
            cookie_names = (settings.IP_AUTH_COOKIE_NAME, settings.ADMIN_AUTH_COOKIE_NAME, "access_token")
        for name in cookie_names:
            token = request.cookies.get(name)
            if token:
                return token
        return None

cookie_bearer = CookieBearer()
