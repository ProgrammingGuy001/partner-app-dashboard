from app.utils.admin_scope import is_global, is_manager, supervisor_ids, require_supervisor
from app.services.odoo_service import OdooService
from app.services import ola_maps
from app.utils.rate_limiter import limiter
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    status,
    UploadFile,
    File,
    Form,
    Path,
    Query,
    Request,
    Response,
)
from botocore.exceptions import BotoCoreError, ClientError
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session
from sqlalchemy import or_
from typing import Annotated, List, Optional
from datetime import date, datetime
from pydantic import BaseModel, Field
from app.database import get_db
from app.config import settings
from app.schemas.job import (
    JobStart,
    JobPause,
    JobFinish,
    JobCreate,
    JobUpdate,
    JobResponse,
    CustomerOptionResponse,
    MonthlyDocumentRequest,
    ProjectDocumentRequest,
    MapUrlResolveRequest,
    MapUrlResolveResponse,
)
from app.schemas.job_status_log import JobStatusLogResponse
from app.schemas.checklist import (
    JobChecklistItemStatusUpdate,
    JobChecklistItemStatusResponse,
)
from app.crud.job import (
    get_job_by_id,
    has_supervisor_roster,
    reopen_job,
    require_open,
    get_all_jobs,
    attach_rejection_reasons,
    create_job,
    job_summary_counts,
    start_jobs_today,
    update_job,
    delete_job,
    start_job,
    count_man_days,
    pause_job,
    pause_job_today,
    resume_job_today,
    finish_job,
    get_job_status_history,
    approve_job_creation,
    reject_job_creation,
)
from app.crud.checklist import update_job_checklist_item_status
from app.core.security import get_current_user
from app.utils.attendance_policy import ist_midnight
from app.utils.job_documents import (
    INSTALLATION_CLOSURE_DOCUMENTS,
    SITE_REPORT_SLOTS,
)
from app.services.s3_service import async_upload_file_to_s3, upload_file_to_s3
from app.services.upload_service import read_validated_upload
from app.services.document_automation_service import (
    generate_monthly_document,
    generate_ncr_document,
)
import app.model as models
from app.model.media_document import MediaDocument

# Every slot an admin may upload a completion document into.
COMPLETION_DOCUMENT_SLOTS = frozenset(
    (*INSTALLATION_CLOSURE_DOCUMENTS, *SITE_REPORT_SLOTS.values())
)

router = APIRouter(prefix="/jobs", tags=["Jobs"])


def _scoped_admin_id(current_user: models.User) -> int | None:
    return None if is_global(current_user) else current_user.id


def _attach_generated_completion_document(
    job,
    document_type: str,
    document,
    db: Session,
    current_user: models.User,
):
    require_open(job)
    try:
        file_url = upload_file_to_s3(
            file_content=document.content,
            filename=document.filename,
            content_type=document.content_type,
        )
    except (BotoCoreError, ClientError):
        # Still hand over the file, but say it was not attached to the job.
        return Response(
            content=document.content,
            media_type=document.content_type,
            headers={
                "Content-Disposition": f'attachment; filename="{document.filename}"',
                "Content-Encoding": "identity",
                "X-Document-Attached": "false",
            },
        )
    existing = (
        db.query(MediaDocument)
        .filter(
            MediaDocument.owner_type == "job_completion",
            MediaDocument.owner_id == job.id,
            MediaDocument.status == document_type,
        )
        .order_by(MediaDocument.uploaded_at.desc())
        .first()
    )
    if existing:
        existing.doc_link = file_url
        existing.uploaded_by_admin_id = current_user.id
        existing.uploaded_at = datetime.utcnow()
    else:
        db.add(
            MediaDocument(
                owner_type="job_completion",
                owner_id=job.id,
                status=document_type,
                doc_link=file_url,
                uploaded_by_admin_id=current_user.id,
            )
        )
    setattr(job, f"{document_type}_document_link", file_url)
    db.commit()
    return JSONResponse(
        {"url": file_url, "filename": document.filename},
        headers={"X-Document-Attached": "true"},
    )


@router.get("/search-leads", response_model=List[dict])
def search_crm_leads(
    q: Annotated[str, Query(min_length=2, max_length=100)],
    current_user: models.User = Depends(get_current_user),
):
    return OdooService.search_crm_leads(q)


@router.get("/lookup-lead/{lead_id}")
def lookup_crm_lead(
    lead_id: Annotated[int, Path(gt=0)],
    current_user: models.User = Depends(get_current_user),
):
    return OdooService.lookup_crm_lead(lead_id)


@router.get("/lookup-so/{so_number}/matches", response_model=List[dict])
def find_sales_order_matches(
    so_number: Annotated[
        str, Path(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    ],
    current_user: models.User = Depends(get_current_user),
):
    """Find the companies that contain this Sales Order number."""
    from app.services.odoo_service import OdooService

    return OdooService.find_sales_orders(so_number)


@router.get("/lookup-so/{so_number}", response_model=dict)
def lookup_sales_order(
    so_number: Annotated[
        str, Path(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    ],
    company_id: Optional[int] = Query(None, gt=0),
    current_user: models.User = Depends(get_current_user),
):
    """Fetch customer and project details from Odoo by Sales Order number.
    Used to auto-populate job creation forms."""
    from app.services.odoo_service import OdooService

    return OdooService.get_sales_order_details(so_number, company_id=company_id)


@router.post("/resolve-map-url", response_model=MapUrlResolveResponse)
def resolve_map_url(
    payload: MapUrlResolveRequest,
    current_user: models.User = Depends(get_current_user),
):
    """Turn a pasted Google Maps link into a map pin for the job form.

    Sync, not async: it uses requests, so FastAPI runs it in a threadpool. Login is the
    only throttle on making the server fetch a URL, which is why the host allowlist in
    maps_url lives one layer down and covers every redirect hop.
    """
    import requests as _requests

    from app.utils.maps_url import resolve as resolve_maps_url

    try:
        return resolve_maps_url(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except _requests.RequestException:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="We could not open that map link. Try again.",
        )


@router.get("/places/search")
@limiter.limit("60/minute")
def search_places(
    request: Request,
    q: str = Query(min_length=3, max_length=200),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Address search for the job location picker. Ola is called here so its key stays server-side."""
    try:
        return {"results": ola_maps.search(db, q.strip())}
    except ola_maps.MapsUnavailable as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))


@router.get("/places/reverse")
@limiter.limit("30/minute")
def reverse_place(
    request: Request,
    lat: float = Query(ge=6, le=38),  # India's bounding box: Ola covers India only
    lng: float = Query(ge=68, le=98),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """The address behind a dropped pin, to fill empty address fields."""
    try:
        return {"result": ola_maps.reverse(db, lat, lng)}
    except ola_maps.MapsUnavailable as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))


@router.post("", response_model=JobResponse, status_code=status.HTTP_201_CREATED)
def create_new_job(
    job: JobCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Create a job. Regular admins submit it for superadmin approval before it becomes active."""
    is_superadmin = is_manager(current_user)
    return create_job(db, job, user_id=current_user.id, is_superadmin=is_superadmin)


def _show_rostered_crew(db, jobs):
    from sqlalchemy import select
    from app.model.roster import JobRosterEntry, SupervisorRosterEntry
    from app.utils.attendance_policy import now_ist

    ids = [job.id for job in jobs]
    for model, flag in ((JobRosterEntry, "installer_rostered"), (SupervisorRosterEntry, "supervisor_rostered")):
        booked = set(db.scalars(select(model.job_id).where(model.job_id.in_(ids), model.work_date == now_ist().date())))
        for job in jobs:
            setattr(job, flag, job.id in booked)
    return jobs


@router.get("", response_model=List[JobResponse])
def read_jobs(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    status: Optional[str] = None,
    job_type: Optional[str] = Query(None, alias="type"),
    search: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get all jobs with pagination. Superadmins see all jobs, regular admins see only their jobs."""
    user_id = _scoped_admin_id(current_user)
    jobs = get_all_jobs(
        db,
        skip=skip,
        limit=limit,
        status=status,
        job_type=job_type,
        search=search,
        user_id=user_id,
    )
    attach_rejection_reasons(db, jobs)
    return _show_rostered_crew(db, jobs)


@router.get("/summary-counts")
def read_job_summary_counts(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """True counts by stage for the jobs this user can see (not limited to one page)."""
    return job_summary_counts(db, current_user)


class StartTodayBody(BaseModel):
    job_ids: Optional[List[Annotated[int, Field(gt=0)]]] = None


@router.post("/start-today")
def start_jobs_for_today(
    body: StartTodayBody = StartTodayBody(),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Start today's work on many jobs at once. job_ids null means every job waiting for it."""
    return start_jobs_today(db, current_user, body.job_ids)


@router.get("/customers", response_model=List[CustomerOptionResponse])
def get_customers(
    search: Optional[str] = Query(
        None, description="Search by customer name, phone or city"
    ),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get customers for job creation dropdown."""
    query = db.query(models.Customer)
    if not is_global(current_user):
        # Only customers of jobs this person can see: never another team's.
        query = query.filter(models.Customer.id.in_(db.query(models.Job.customer_id).filter(models.Job.admin_assigned.in_(supervisor_ids(db, current_user)))))
    if search:
        q = f"%{search.strip()}%"
        query = query.filter(
            or_(
                models.Customer.name.ilike(q),
                models.Customer.phone_number.ilike(q),
                models.Customer.city.ilike(q),
            )
        )
    return (
        query.order_by(models.Customer.created_at.desc(), models.Customer.id.desc())
        .limit(limit)
        .all()
    )


@router.get("/pending-approval", response_model=List[JobResponse])
def list_pending_approval_jobs(
    offset: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """List all jobs pending superadmin approval."""
    if not is_manager(current_user):
        raise HTTPException(
            status_code=403, detail="Only a manager can see jobs waiting for approval."
        )
    from sqlalchemy import select as sa_select
    from app.model.job import Job
    from app.crud.job import JOB_LOAD_OPTIONS

    stmt = (
        sa_select(Job)
        .options(*JOB_LOAD_OPTIONS)
        .where(Job.status == "pending_approval")
        .where(Job.admin_assigned.in_(supervisor_ids(db, current_user)) if not is_global(current_user) else True)
        .order_by(Job.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    jobs = db.scalars(stmt).unique().all()
    attach_rejection_reasons(db, jobs)
    return jobs


class ApproveCreationBody(BaseModel):
    admin_assigned: Optional[int] = Field(default=None, gt=0)


@router.post("/{job_id}/approve-creation", response_model=JobResponse)
def approve_job_creation_route(
    job_id: Annotated[int, Path(gt=0)],
    payload: Optional[ApproveCreationBody] = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Superadmin approves a pending job, making it active."""
    if not is_manager(current_user):
        raise HTTPException(
            status_code=403, detail="Only a manager can approve a new job."
        )
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    supervisor_id = payload.admin_assigned if payload else None
    if supervisor_id is not None:
        require_supervisor(db, current_user, supervisor_id)
    return approve_job_creation(
        db, job_id, admin_id=current_user.id, supervisor_id=supervisor_id
    )


@router.post("/documents/monthly")
def download_monthly_projects(
    request: MonthlyDocumentRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Generate a monthly workbook manually or from visible completed jobs."""
    first_day = datetime.strptime(request.month_year, "%Y-%m").date()
    next_month = date(first_day.year + (first_day.month == 12), first_day.month % 12 + 1, 1)
    # Status logs are naive UTC; the month runs on IST days.
    month_start = ist_midnight(first_day, naive_utc=True)
    month_end = ist_midnight(next_month, naive_utc=True)
    jobs = get_all_jobs(
        db,
        limit=1000,
        status="completed",
        user_id=_scoped_admin_id(current_user),
    )
    jobs_by_id = {job.id: job for job in jobs}
    requested_ids = {
        project.job_id for project in request.projects if project.job_id is not None
    }
    unavailable = sorted(requested_ids - jobs_by_id.keys())
    if unavailable:
        raise HTTPException(
            status_code=422,
            detail="Some of those jobs are not finished or not on your list. Pick finished jobs only.",
        )
    completed_in_month = (
        {
            job_id
            for (job_id,) in db.query(models.JobStatusLog.job_id)
            .filter(
                models.JobStatusLog.job_id.in_(requested_ids),
                models.JobStatusLog.status == "completed",
                models.JobStatusLog.created_at >= month_start,
                models.JobStatusLog.created_at < month_end,
            )
            .all()
        }
        if requested_ids
        else set()
    )
    wrong_month = sorted(requested_ids - completed_in_month)
    if wrong_month:
        raise HTTPException(
            status_code=422,
            detail="Some of those jobs were not finished in the month you picked.",
        )
    document = generate_monthly_document(request, jobs_by_id)
    return Response(
        content=document.content,
        media_type=document.content_type,
        headers={
            "Content-Disposition": f'attachment; filename="{document.filename}"',
            "Content-Encoding": "identity",
        },
    )


@router.post("/documents/ncr")
def download_manual_ncr(
    request: ProjectDocumentRequest,
    current_user: models.User = Depends(get_current_user),
):
    """Generate a standalone NCR from manually entered values."""
    if request.data_source != "manual":
        raise HTTPException(status_code=422, detail="Pick a job to use its details, or fill in the form yourself.")
    document = generate_ncr_document(None, request)
    return Response(
        content=document.content,
        media_type=document.content_type,
        headers={
            "Content-Disposition": f'attachment; filename="{document.filename}"',
            "Content-Encoding": "identity",
        },
    )


@router.post("/{job_id}/reject-creation", response_model=JobResponse)
def reject_job_creation_route(
    job_id: Annotated[int, Path(gt=0)],
    reason: str = Query("", max_length=1000),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Superadmin rejects a pending job with an optional reason."""
    if not is_manager(current_user):
        raise HTTPException(
            status_code=403, detail="Only a manager can reject a new job."
        )
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    job = reject_job_creation(db, job_id, reason, admin_id=current_user.id)
    attach_rejection_reasons(db, [job])
    return job


@router.get("/{job_id}", response_model=JobResponse)
def read_job(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get a specific job by ID."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    _show_rostered_crew(db, [job])
    job.supervisor_rostered = job.supervisor_rostered or has_supervisor_roster(db, job_id)
    job.man_days = count_man_days(db, job_id)
    attach_rejection_reasons(db, [job])
    return job


@router.post("/{job_id}/documents/project-ncr")
def generate_and_attach_ncr(
    job_id: Annotated[int, Path(gt=0)],
    request: ProjectDocumentRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    document = generate_ncr_document(job, request)
    return _attach_generated_completion_document(job, "ncr", document, db, current_user)


@router.post("/{job_id}/documents/project-report")
def generate_and_attach_project_report(
    job_id: Annotated[int, Path(gt=0)],
    request: MonthlyDocumentRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Generate one job's Project Report from the supplied monthly-project workbook."""
    if len(request.projects) != 1 or (
        request.data_source == "app" and request.projects[0].job_id != job_id
    ):
        raise HTTPException(
            status_code=422, detail="A project report covers one job only."
        )
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    document = generate_monthly_document(request, {job.id: job})
    return _attach_generated_completion_document(
        job, "project_report", document, db, current_user
    )


@router.put("/{job_id}", response_model=JobResponse)
def update_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    job_update: JobUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Update a job; roster sync validates the IP's dates and slots."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    if job_update.admin_assigned is not None:
        require_supervisor(db, current_user, job_update.admin_assigned)
    is_superadmin = is_manager(current_user)
    job = update_job(
        db,
        job_id,
        job_update,
        admin_id=current_user.id,
        is_superadmin=is_superadmin,
    )
    attach_rejection_reasons(db, [job])
    return job


@router.delete("/{job_id}", status_code=status.HTTP_200_OK)
def delete_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Delete a job and unassign its IP."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    is_superadmin = is_manager(current_user)
    return delete_job(db, job_id, admin_id=current_user.id, is_superadmin=is_superadmin)


# ============ Start / pause / finish ============


@router.post("/{job_id}/start", response_model=JobResponse)
def start_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    job_start: JobStart = JobStart(),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Start or resume a job."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    is_superadmin = is_manager(current_user)
    return start_job(
        db,
        job_id,
        admin_id=current_user.id,
        is_superadmin=is_superadmin,
        notes=job_start.notes,
    )


@router.post("/{job_id}/pause", response_model=JobResponse)
def pause_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    job_pause: JobPause = JobPause(),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Pause a job. Changes status to 'paused' and tracks paused_date. Logs the action with optional notes."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    is_superadmin = is_manager(current_user)
    return pause_job(
        db,
        job_id,
        admin_id=current_user.id,
        is_superadmin=is_superadmin,
        notes=job_pause.notes,
    )


@router.post("/{job_id}/pause-today", response_model=JobResponse)
def pause_job_for_today(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Skip this site today only; its status, installer and later days stay as they are."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    return pause_job_today(db, job, current_user.id)


@router.delete("/{job_id}/pause-today", response_model=JobResponse)
def resume_job_for_today(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Undo today's pause. Today's visits that were removed are not brought back."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    return resume_job_today(db, job, current_user.id)


@router.post("/{job_id}/finish", response_model=JobResponse)
def finish_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    job_finish: JobFinish,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Finish a job."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    is_superadmin = is_manager(current_user)
    return finish_job(
        db,
        job_id,
        admin_id=current_user.id,
        is_superadmin=is_superadmin,
        notes=job_finish.notes,
        handover_document_link=job_finish.handover_document_link,
        ncr_document_link=job_finish.ncr_document_link,
        project_report_document_link=job_finish.project_report_document_link,
        site_report_document_link=job_finish.site_report_document_link,
    )


class JobReopen(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


@router.post("/{job_id}/reopen", response_model=JobResponse)
def reopen_existing_job(
    job_id: Annotated[int, Path(gt=0)],
    body: JobReopen,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Superadmin only: put a closed job back in progress, with the reason on its log."""
    if not is_global(current_user):
        raise HTTPException(status_code=403, detail="Only a superadmin can reopen a job.")
    return reopen_job(db, job_id, body.reason.strip(), current_user.id)


@router.get("/{job_id}/history", response_model=List[JobStatusLogResponse])
def get_job_history(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get complete status change history for a job, including all pauses and resumes."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    return get_job_status_history(db, job_id, verify_exists=False)


@router.put(
    "/{job_id}/checklists/items/{item_id}/approve",
    response_model=JobChecklistItemStatusResponse,
)
def approve_checklist_item(
    job_id: Annotated[int, Path(gt=0)],
    item_id: Annotated[int, Path(gt=0)],
    status_update: JobChecklistItemStatusUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Admin endpoint to approve/reject checklist items and add admin comments"""
    # Verify job exists before updating checklist item
    require_open(get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user)))

    # Admin can update is_approved and admin_comment
    return update_job_checklist_item_status(db, job_id, item_id, status_update)


@router.post("/upload-file", response_model=dict)
async def upload_job_file(
    file: UploadFile = File(...),
    job_id: Optional[int] = Form(None),
    document_type: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Upload a general file or a typed completion document owned by a job."""
    if bool(job_id) != bool(document_type):
        raise HTTPException(
            status_code=400, detail="Choose the job and the kind of document together."
        )
    if document_type and document_type not in COMPLETION_DOCUMENT_SLOTS:
        raise HTTPException(status_code=422, detail="That is not a document this job can take.")
    job = (
        get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
        if job_id
        else None
    )
    if job:
        require_open(job)
    upload = await read_validated_upload(
        file,
        allowed_extensions=(
            [*settings.allowed_extensions_list, ".xlsx"]
            if document_type == "project_report"
            else None
        ),
    )

    # Upload
    file_url = await async_upload_file_to_s3(
        file_content=upload.content,
        filename=upload.filename,
        content_type=upload.content_type,
    )

    db.add(
        MediaDocument(
            owner_type="job_completion" if job_id else "admin",
            owner_id=job_id or current_user.id,
            status=document_type or "uploaded",
            doc_link=file_url,
            uploaded_by_admin_id=current_user.id,
        )
    )
    if document_type:
        # The three installation slots each own a column; the single-visit reports
        # share one, since a job only ever files one of them.
        column = (
            "site_report_document_link"
            if document_type in SITE_REPORT_SLOTS.values()
            else f"{document_type}_document_link"
        )
        setattr(job, column, file_url)
    db.commit()

    return {"url": file_url}
