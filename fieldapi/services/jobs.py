from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.crud.job import JOB_LOAD_OPTIONS
from app.model.field import JobActiveDay
from app.model.job import Customer, Job
from app.schemas.job import JobResponse
from fieldapi.schemas import FieldJobResponse

OPEN_STATUSES = ("created", "pending_approval", "in_progress", "paused")
# Same eager loads as the admin API, so JobResponse (job_checklists, job_rate) never lazy-loads.
LOAD = JOB_LOAD_OPTIONS


def find_duplicate_jobs(db: Session, crm_lead_id: int | None, customer_phone: str | None) -> list[Job]:
    clauses = []
    if crm_lead_id is not None:
        clauses.append(Job.crm_lead_id == crm_lead_id)
    if customer_phone:
        clauses.append(Job.customer.has(Customer.phone_number == customer_phone))
    if not clauses:
        return []
    stmt = select(Job).options(*LOAD).where(Job.status.in_(OPEN_STATUSES), or_(*clauses)).order_by(Job.id.desc())
    return list(db.scalars(stmt).unique())


def man_days(db: Session, job_ids: list[int]) -> dict[int, int]:
    if not job_ids:
        return {}
    rows = db.execute(
        select(JobActiveDay.job_id, func.count()).where(JobActiveDay.job_id.in_(job_ids)).group_by(JobActiveDay.job_id)
    )
    return {job_id: n for job_id, n in rows}


def active_on(db: Session, job_ids: list[int], work_date: date) -> set[int]:
    if not job_ids:
        return set()
    return set(db.scalars(select(JobActiveDay.job_id).where(JobActiveDay.job_id.in_(job_ids), JobActiveDay.work_date == work_date)))


def jobs_to_responses(db: Session, jobs: list[Job], work_date: date) -> list[FieldJobResponse]:
    ids = [j.id for j in jobs]
    days, active = man_days(db, ids), active_on(db, ids, work_date)
    return [
        FieldJobResponse(
            **JobResponse.model_validate(j).model_dump(),
            active_today=j.id in active,
            man_days=days.get(j.id, 0),
            supervisor_id=j.admin_assigned,
        )
        for j in jobs
    ]


def job_to_response(db: Session, job: Job, work_date: date) -> FieldJobResponse:
    return jobs_to_responses(db, [job], work_date)[0]
