"""Jobs for supervisors and managers. Creation delegates to app.crud.job so the
approval flow, roster defaults and validators stay the same as the admin dashboard."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.crud.job import create_job, finish_job, pause_job, start_job, update_job
from app.database import get_db
from app.model.job import Customer, Job
from app.routes.crm_webhook import STAGE_JOB_TYPES
from app.schemas.ip import normalize_phone_number
from app.schemas.job import JobCreate, JobFinish, JobUpdate, MapUrlResolveRequest, MapUrlResolveResponse
from app.services.odoo_service import OdooService
from app.utils.admin_scope import require_supervisor
from app.utils.attendance_policy import now_ist
from app.utils.maps_url import resolve as resolve_maps_url
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import DuplicateMatch, FieldJobCreate, FieldJobResponse
from fieldapi.services.ips import ensure_external_ip
from fieldapi.services.jobs import LOAD, find_duplicate_jobs, job_to_response, jobs_to_responses

router = APIRouter()


def _today() -> date:
    return now_ist().date()


def _visible_job(db: Session, p: Principal, job_id: int) -> Job:
    job = db.scalar(select(Job).options(*LOAD).where(Job.id == job_id))
    if job is None or (p.supervisor_ids is not None and job.admin_assigned not in p.supervisor_ids):
        raise HTTPException(status_code=404, detail="Job not found")
    return job


def _actor(p: Principal) -> dict:
    return {"admin_id": p.id, "is_superadmin": p.kind == "manager"}


@router.get("/search-leads")
def search_leads(q: str = Query(min_length=2, max_length=100), _: Principal = Depends(require_staff)):
    return OdooService.search_crm_leads(q)


@router.get("/lookup-lead/{lead_id}")
def lookup_lead(lead_id: int, _: Principal = Depends(require_staff)):
    lead = OdooService.lookup_crm_lead(lead_id)
    return {**lead, "suggested_type": STAGE_JOB_TYPES.get(lead.get("stage_id"))}


@router.post("/resolve-map-url", response_model=MapUrlResolveResponse)
def resolve_map_url(body: MapUrlResolveRequest, _: Principal = Depends(require_staff)):
    try:
        return resolve_maps_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("", response_model=list[FieldJobResponse])
def list_jobs(
    status: str | None = None,
    search: str | None = None,
    supervisor_id: int | None = None,
    date_: date = Query(default_factory=_today, alias="date"),
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    scope = scoped_supervisor_ids(p, supervisor_id)
    stmt = select(Job).options(*LOAD)
    if scope is not None:
        stmt = stmt.where(Job.admin_assigned.in_(scope))
    if status:
        stmt = stmt.where(Job.status == status)
    else:
        stmt = stmt.where(Job.status != "creation_rejected")
    if search:
        like = f"%{search.strip()}%"
        stmt = stmt.join(Job.customer).where(or_(Customer.name.ilike(like), Customer.city.ilike(like), Customer.phone_number.ilike(like)))
    jobs = list(db.scalars(stmt.order_by(Job.created_at.desc(), Job.id.desc()).limit(300)).unique())
    return jobs_to_responses(db, jobs, date_)


@router.get("/{job_id}", response_model=FieldJobResponse)
def get_job(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    return job_to_response(db, _visible_job(db, p, job_id), _today())


@router.post("", response_model=FieldJobResponse, status_code=201)
def create(body: FieldJobCreate, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    is_manager = p.kind == "manager"
    try:
        phone = normalize_phone_number(body.customer_phone) if body.customer_phone else None
    except ValueError:
        phone = None  # crud tolerates junk numbers; just skip the phone-based duplicate check
    matches = find_duplicate_jobs(db, body.crm_lead_id, phone)
    if matches and not body.force:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "An open job already exists for this customer or lead",
                "matches": [DuplicateMatch.model_validate(m).model_dump() for m in matches],
            },
        )
    if matches and body.force and not is_manager:
        raise HTTPException(status_code=403, detail="Only a manager can create a duplicate job")

    data = body.model_dump(exclude={"force"})
    if data["start_date"] is None:
        data["start_date"] = _today()  # no form field; the site starts the day it is created
    if body.external_ip is not None and not is_manager:
        # Supervisors may add external IPs here; app.crud.job still reserves that for managers.
        ext = ensure_external_ip(db, body.external_ip.name, body.external_ip.phone_number, p.id)
        data["external_ip"], data["assigned_ip_id"] = None, ext.id

    job = create_job(db, JobCreate.model_validate(data), user_id=p.id, is_superadmin=is_manager)
    return job_to_response(db, _visible_job(db, p, job.id), _today())


@router.put("/{job_id}", response_model=FieldJobResponse)
def update(job_id: int, body: JobUpdate, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    if body.admin_assigned is not None:
        # A city-ops manager may only move a job between supervisors they are mapped to.
        require_supervisor(db, p.user, body.admin_assigned)
    update_job(db, job_id, body, **_actor(p))
    return job_to_response(db, _visible_job(db, p, job_id), _today())


@router.post("/{job_id}/start", response_model=FieldJobResponse)
def start(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    start_job(db, job_id, **_actor(p))
    return job_to_response(db, _visible_job(db, p, job_id), _today())


@router.post("/{job_id}/pause", response_model=FieldJobResponse)
def pause(job_id: int, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    pause_job(db, job_id, **_actor(p))
    return job_to_response(db, _visible_job(db, p, job_id), _today())


@router.post("/{job_id}/finish", response_model=FieldJobResponse)
def finish(job_id: int, body: JobFinish, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    _visible_job(db, p, job_id)
    finish_job(db, job_id, **_actor(p), **body.model_dump())
    return job_to_response(db, _visible_job(db, p, job_id), _today())
