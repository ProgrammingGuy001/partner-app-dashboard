from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, Field, model_validator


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


class EmailLogin(BaseModel):
    email: str
    password: str


class PhoneLogin(BaseModel):
    phone_number: str

    @model_validator(mode="after")
    def _normalize(self):
        from app.schemas.ip import normalize_phone_number
        self.phone_number = normalize_phone_number(self.phone_number)
        return self


class OtpVerify(PhoneLogin):
    otp: str = Field(min_length=4, max_length=8)


class ActiveDaysPayload(BaseModel):
    work_date: date
    job_ids: list[int]


class ActiveDayJob(BaseModel):
    job_id: int
    customer_name: Optional[str] = None
    city: Optional[str] = None
    type: Optional[str] = None
    status: str
    has_location: bool
    active: bool


class ActiveDaysResponse(BaseModel):
    work_date: date
    done: bool
    jobs: list[ActiveDayJob]
