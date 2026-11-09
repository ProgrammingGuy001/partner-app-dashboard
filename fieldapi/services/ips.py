"""External IPs are ip_user rows with is_internal=False, mapped to one supervisor."""

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.model.ip import IPAdminAssignment, ip as IP


def ensure_external_ip(db: Session, name: str, phone_number: str, supervisor_id: int) -> IP:
    row = db.query(IP).filter(IP.phone_number == phone_number).first()
    if row is not None:
        if row.is_internal:
            raise HTTPException(status_code=409, detail="This number belongs to an internal IP. Select them from the list.")
        # An existing partner (self-registered or another supervisor's) is never verified,
        # renamed or mapped from here: that is the admin ID check and a manager's mapping.
        if db.query(IPAdminAssignment.id).filter_by(ip_id=row.id, admin_id=supervisor_id).first():
            return row
        raise HTTPException(status_code=409, detail="This number is already registered. Ask a manager to map them to you.")
    first, _, last = " ".join(name.split()).partition(" ")
    row = IP(phone_number=phone_number, first_name=first, last_name=last, city="", is_internal=False, is_id_verified=True)
    db.add(row)
    db.flush()
    db.add(IPAdminAssignment(ip_id=row.id, admin_id=supervisor_id))
    db.flush()
    return row
