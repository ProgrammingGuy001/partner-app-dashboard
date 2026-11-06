from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.model.ip import IPAdminAssignment, ip as IP
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import IPListItem

router = APIRouter()


@router.get("", response_model=list[IPListItem])
def list_ips(supervisor_id: int | None = None, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    scope = scoped_supervisor_ids(p, supervisor_id)
    stmt = select(IP).order_by(IP.is_internal.desc(), IP.first_name)
    if scope is not None:
        stmt = stmt.where(IP.id.in_(select(IPAdminAssignment.ip_id).where(IPAdminAssignment.admin_id.in_(scope))))
    return list(db.scalars(stmt))
