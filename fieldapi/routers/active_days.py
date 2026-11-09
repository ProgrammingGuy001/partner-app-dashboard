"""The daily gate: which of a supervisor's sites are active today. Rows = man-days."""

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.model.field import JobActiveDay
from app.model.job import Job
from app.utils.attendance_policy import now_ist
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


def _active_job_ids(db: Session, supervisor_ids: list[int] | None, jobs: list[Job], work_date: date) -> set[int]:
    stmt = select(JobActiveDay.job_id).where(JobActiveDay.work_date == work_date)
    if supervisor_ids is not None:
        # A row counts for this scope if its supervisor is in scope or its job is still
        # one of this scope's open jobs (the job may have been reassigned to the scope).
        stmt = stmt.where(
            or_(
                JobActiveDay.supervisor_id.in_(supervisor_ids),
                JobActiveDay.job_id.in_([j.id for j in jobs]),
            )
        )
    return set(db.scalars(stmt))


def _response(db: Session, supervisor_ids: list[int] | None, work_date: date) -> ActiveDaysResponse:
    jobs = _open_jobs(db, supervisor_ids)
    active = _active_job_ids(db, supervisor_ids, jobs, work_date)
    # Yesterday's sites pre-tick the gate when today is not yet saved.
    yesterday = _active_job_ids(db, supervisor_ids, jobs, work_date - timedelta(days=1))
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
                active_yesterday=j.id in yesterday,
            )
            for j in jobs
        ],
    )


@router.get("", response_model=ActiveDaysResponse)
def get_active_days(
    date_: date = Query(default_factory=lambda: now_ist().date(), alias="date"),
    supervisor_id: int | None = None,
    p: Principal = Depends(require_staff),
    db: Session = Depends(get_db),
):
    return _response(db, scoped_supervisor_ids(p, supervisor_id), date_)


@router.post("", response_model=ActiveDaysResponse)
def set_active_days(body: ActiveDaysPayload, p: Principal = Depends(require_staff), db: Session = Depends(get_db)):
    if p.kind != "supervisor":
        raise HTTPException(status_code=403, detail="Only the site supervisor sets active days")
    today = now_ist().date()
    if body.work_date not in (today, today - timedelta(days=1)):
        raise HTTPException(status_code=422, detail="Active sites can only be set for today or yesterday")
    wanted = set(body.job_ids)
    jobs = {j.id: j for j in _open_jobs(db, [p.id])}
    if not wanted <= jobs.keys():
        raise HTTPException(status_code=403, detail="One or more jobs are not your open sites")
    missing = [j for j in jobs.values() if j.id in wanted and (j.latitude is None or j.longitude is None)]
    if missing:
        raise HTTPException(status_code=422, detail=f"Set a location for: {', '.join(j.customer.name if j.customer else str(j.id) for j in missing)}")

    # Rows for this day on the caller's open jobs, whoever created them: a reassigned job
    # may already carry another supervisor's row, and the unique (job_id, work_date) key
    # allows only one.
    existing = {
        r.job_id: r
        for r in db.scalars(
            select(JobActiveDay).where(JobActiveDay.job_id.in_(list(jobs.keys())), JobActiveDay.work_date == body.work_date)
        )
    }
    for job_id in wanted - existing.keys():
        db.add(JobActiveDay(job_id=job_id, work_date=body.work_date, supervisor_id=p.id))
    # Only open jobs are unticked here; a job that closed during the day keeps its man-day.
    for job_id, row in existing.items():
        if job_id not in wanted:
            db.delete(row)
    try:
        db.commit()
    except IntegrityError:
        # A concurrent save inserted the same (job, date) row first.
        db.rollback()
        raise HTTPException(status_code=409, detail="Active days changed while saving; reload and try again")
    return _response(db, [p.id], body.work_date)
