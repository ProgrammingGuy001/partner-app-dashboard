from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.job import JobCreate, JobResponse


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
    active_yesterday: bool


class ActiveDaysResponse(BaseModel):
    work_date: date
    done: bool
    jobs: list[ActiveDayJob]


class FieldJobCreate(JobCreate):
    force: bool = False

    @model_validator(mode="after")
    def _location_required(self):
        if self.latitude is None or self.longitude is None:
            raise ValueError("Set the site location (latitude and longitude) before creating the job")
        return self


class FieldJobResponse(JobResponse):
    active_today: bool = False
    man_days: int = 0
    supervisor_id: Optional[int] = None


class DuplicateMatch(BaseModel):
    id: int
    customer_name: Optional[str] = None
    status: str
    type: Optional[str] = None
    crm_lead_id: Optional[int] = None
    assigned_admin_name: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class IPListItem(BaseModel):
    id: int
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    phone_number: str
    is_internal: bool
    is_id_verified: bool

    model_config = ConfigDict(from_attributes=True)
