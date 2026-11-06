"""The daily gate: which of a supervisor's sites are active today. Rows = man-days."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.model.field import JobActiveDay
from app.model.job import Job
from fieldapi.deps import Principal, require_staff, scoped_supervisor_ids
from fieldapi.schemas import ActiveDayJob, ActiveDaysPayload, ActiveDaysResponse

router = APIRouter()

OPEN_STATUSES = ("created", "in_progress", "paused")


def gate_done(db: Session, supervisor_id: int, work_date: date) -> bool:
    return db.scalar(
        select(JobActiveDay.id).where(JobActiveDay.supervisor_id == supervisor_id, JobActiveDay.work_date == work_date).limit(1)
    ) is not None


def _open_jobs(db: Session, supervisor_ids: list[int] | None) -> list[Job]:
    stmt = select(Job).options(selectinload(Job.customer)).where(Job.status.in_(OPEN_STATUSES))
    if supervisor_ids is not None:
        stmt = stmt.where(Job.admin_assigned.in_(supervisor_ids))
    return list(db.scalars(stmt.order_by(Job.id.desc())))


def _response(db: Session, supervisor_ids: list[int] | None, work_date: date) -> ActiveDaysResponse:
    jobs = _open_jobs(db, supervisor_ids)
    stmt = select(JobActiveDay).where(JobActiveDay.work_date == work_date)
    if supervisor_ids is not None:
        stmt = stmt.where(JobActiveDay.supervisor_id.in_(supervisor_ids))
    active = {row.job_id for row in db.scalars(stmt)}
    return ActiveDaysResponse(
        work_date=work_date,
        done=bool(active),
        jobs=[
            ActiveDayJob(
                job_id=j.id,
                customer_name=j.customer.name if j.customer else None,
                city=j.customer.city if j.customer else None,
                type=j.job_type,
                status=j.status,
                has_location=j.latitude is not None and j.longitude is not None,
                active=j.id in active,
            )
            for j in jobs
        ],
    )


@router.get("", response_model=ActiveDaysResponse)
def get_active_days(
    date_: date = Query(default_factory=date.today, alias="date"),
    supervisor_id: int | None = None,
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    return _response(db, scoped_supervisor_ids(p, supervisor_id), date_)


@router.post("", response_model=ActiveDaysResponse)
def set_active_days(body: ActiveDaysPayload, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    if p.kind != "supervisor":
        raise HTTPException(status_code=403, detail="Only the site supervisor sets active days")
    wanted = set(body.job_ids)
    jobs = {j.id: j for j in _open_jobs(db, [p.id])}
    if not wanted <= jobs.keys():
        raise HTTPException(status_code=403, detail="One or more jobs are not your open sites")
    missing = [j for j in jobs.values() if j.id in wanted and (j.latitude is None or j.longitude is None)]
    if missing:
        raise HTTPException(status_code=422, detail=f"Set a location for: {', '.join(j.customer.name if j.customer else str(j.id) for j in missing)}")

    existing = {r.job_id: r for r in db.scalars(select(JobActiveDay).where(JobActiveDay.supervisor_id == p.id, JobActiveDay.work_date == body.work_date))}
    for job_id in wanted - existing.keys():
        db.add(JobActiveDay(job_id=job_id, work_date=body.work_date, supervisor_id=p.id))
    for job_id in existing.keys() - wanted:
        db.delete(existing[job_id])
    db.commit()
    return _response(db, [p.id], body.work_date)
