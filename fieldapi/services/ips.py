"""External IPs are ip_user rows with is_internal=False, mapped to one supervisor."""

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.model.ip import IPAdminAssignment, ip as IP


def ensure_external_ip(db: Session, name: str, phone_number: str, supervisor_id: int) -> IP:
    row = db.query(IP).filter(IP.phone_number == phone_number).first()
    if row and row.is_internal:
        raise HTTPException(status_code=409, detail="This number belongs to an internal IP. Select them from the list.")
    first, _, last = " ".join(name.split()).partition(" ")
    if row is None:
        row = IP(phone_number=phone_number, first_name=first, last_name=last, city="", is_internal=False, is_id_verified=True)
        db.add(row)
        db.flush()
    else:
        row.first_name, row.last_name, row.is_id_verified = first, last, True
    if not db.query(IPAdminAssignment.id).filter_by(ip_id=row.id, admin_id=supervisor_id).first():
        db.add(IPAdminAssignment(ip_id=row.id, admin_id=supervisor_id))
        db.flush()
    return row
