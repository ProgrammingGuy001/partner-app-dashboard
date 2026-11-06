from typing import Literal, Optional

from pydantic import BaseModel


class MeResponse(BaseModel):
    kind: Literal["ip", "supervisor", "manager"]
    id: int
    name: str
    email: Optional[str] = None
    phone_number: Optional[str] = None
    is_internal: Optional[bool] = None
    supervisor_ids: Optional[list[int]] = None

    @classmethod
    def from_principal(cls, p) -> "MeResponse":
        u = p.user
        if p.kind == "ip":
            name = " ".join(x for x in (u.first_name, u.last_name) if x) or u.phone_number
            return cls(kind="ip", id=u.id, name=name, phone_number=u.phone_number, is_internal=u.is_internal)
        return cls(kind=p.kind, id=u.id, name=u.name or u.email, email=u.email, supervisor_ids=p.supervisor_ids)
