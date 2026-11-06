from fastapi import APIRouter, Depends, Response

from app.config import settings
from app.core.security import clear_cookie, revoke_refresh_tokens
from app.database import get_db
from fieldapi.deps import Principal, current_principal
from fieldapi.schemas import MeResponse

router = APIRouter()


@router.get("/me", response_model=MeResponse)
def me(p: Principal = Depends(current_principal)):
    return MeResponse.from_principal(p)


@router.post("/logout")
def logout(response: Response, p: Principal = Depends(current_principal), db=Depends(get_db)):
    subject = str(p.id) if p.kind == "ip" else p.user.email
    revoke_refresh_tokens(db, subject)
    db.commit()
    for key in (
        settings.ADMIN_AUTH_COOKIE_NAME,
        settings.ADMIN_REFRESH_COOKIE_NAME,
        settings.IP_AUTH_COOKIE_NAME,
        settings.IP_REFRESH_COOKIE_NAME,
    ):
        clear_cookie(response, key=key)
    return {"message": "Logged out"}
