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
from sqlalchemy.orm import Session
from sqlalchemy import or_
from typing import Annotated, List, Optional
from datetime import datetime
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
    get_all_jobs,
    create_job,
    update_job,
    delete_job,
    start_job,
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
from app.utils.job_documents import (
    INSTALLATION_CLOSURE_DOCUMENTS,
    SITE_REPORT_SLOTS,
)
from app.services.s3_service import async_upload_file_to_s3, upload_file_to_s3
from app.services.upload_service import read_validated_upload
from app.services.billing_service import BillingService
from app.services.invoice_request_service import (
    create_invoice_request as create_invoice_request_record,
    get_invoice_requests,
    get_latest_invoice_request,
    get_pending_invoice_request,
    serialize_invoice_request,
)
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
    try:
        file_url = upload_file_to_s3(
            file_content=document.content,
            filename=document.filename,
            content_type=document.content_type,
        )
    except (BotoCoreError, ClientError):
        return Response(
            content=document.content,
            media_type=document.content_type,
            headers={
                "Content-Disposition": f'attachment; filename="{document.filename}"',
                "Content-Encoding": "identity",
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
    return {"url": file_url, "filename": document.filename}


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
            detail="Could not reach Google Maps to open that link",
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
    return get_all_jobs(
        db,
        skip=skip,
        limit=limit,
        status=status,
        job_type=job_type,
        search=search,
        user_id=user_id,
    )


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
    if getattr(current_user, "is_city_ops", False):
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
            status_code=403, detail="Only superadmins can view pending approval jobs"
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
    return db.scalars(stmt).unique().all()


@router.post("/{job_id}/approve-creation", response_model=JobResponse)
def approve_job_creation_route(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Superadmin approves a pending job, making it active."""
    if not is_manager(current_user):
        raise HTTPException(
            status_code=403, detail="Only superadmins can approve job creation"
        )
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    return approve_job_creation(db, job_id, admin_id=current_user.id)


@router.post("/documents/monthly")
def download_monthly_projects(
    request: MonthlyDocumentRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Generate a monthly workbook manually or from visible completed jobs."""
    month_start = datetime.strptime(request.month_year, "%Y-%m")
    month_end = datetime(
        month_start.year + (month_start.month == 12), month_start.month % 12 + 1, 1
    )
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
            detail=f"Only visible completed jobs can be included. Invalid job IDs: {unavailable}",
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
            detail=f"These jobs were not completed in {request.month_year}: {wrong_month}",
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
        raise HTTPException(status_code=422, detail="Select a job to use app data")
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
            status_code=403, detail="Only superadmins can reject job creation"
        )
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    return reject_job_creation(db, job_id, reason, admin_id=current_user.id)


@router.get("/{job_id}", response_model=JobResponse)
def read_job(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get a specific job by ID."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    job.supervisor_rostered = has_supervisor_roster(db, job_id)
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
            status_code=422, detail="Project Report must contain only the selected job"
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
    return update_job(
        db, job_id, job_update, admin_id=current_user.id, is_superadmin=is_superadmin
    )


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
    """Undo today's pause and restore the job's usual roster rows for today."""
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
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    # Admin can update is_approved and admin_comment
    return update_job_checklist_item_status(db, job_id, item_id, status_update)


def _get_invoice_request(db: Session, job_id: int):
    return get_latest_invoice_request(db, job_id)


def _serialize_invoice_request(req) -> dict | None:
    return serialize_invoice_request(req)


def _bank_number_for(user, number: str | None) -> str | None:
    """Managers see the full account number; everyone else sees the last 4 digits."""
    if not number or is_manager(user):
        return number
    return "*" * max(len(number) - 4, 0) + number[-4:]


def _require_invoice_manager(user) -> None:
    if not is_manager(user):
        raise HTTPException(
            status_code=403,
            detail="Only a manager can approve or reject invoice requests.",
        )


class CreateInvoiceRequestRequest(BaseModel):
    completion_percentage: int | None = Field(default=None, ge=0, le=100)
    notes: str | None = Field(default=None, max_length=1000)


@router.get("/{job_id}/billing", response_model=dict)
def get_job_billing(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Get billing data for a job. Only available for external IP jobs."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    if not job.assigned_ip or job.assigned_ip.is_internal:
        raise HTTPException(
            status_code=400, detail="Billing only available for external IP jobs"
        )

    ip_user = job.assigned_ip
    financial = ip_user.financial
    invoice_req = _get_invoice_request(db, job_id)

    return {
        "job_id": job.id,
        "job_name": job.name,
        "job_type": job.type,
        "rate": str(job.rate) if job.rate else None,
        "size": job.size,
        "state": job.state,
        "invoice_request": _serialize_invoice_request(invoice_req),
        "invoice_requests": [
            _serialize_invoice_request(req) for req in get_invoice_requests(db, job_id)
        ],
        "ip": {
            "name": f"{ip_user.first_name or ''} {ip_user.last_name or ''}".strip(),
            "phone": ip_user.phone_number,
            "city": ip_user.city,
            "pan_number": financial.pan_number if financial else None,
            "account_number": _bank_number_for(current_user, financial.account_number if financial else None),
            "ifsc_code": financial.ifsc_code if financial else None,
            "account_holder_name": financial.account_holder_name if financial else None,
        },
    }


@router.post("/{job_id}/invoice-request", response_model=dict)
def create_invoice_request(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Create an invoice request for a job. Only for external IP jobs."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    if not job.assigned_ip or job.assigned_ip.is_internal:
        raise HTTPException(
            status_code=400, detail="Invoice requests only for external IP jobs"
        )

    req = create_invoice_request_record(
        db,
        job_id=job_id,
        requested_by_id=current_user.id,
    )

    return {
        "message": "Invoice request created successfully",
        "invoice_request": _serialize_invoice_request(req),
    }


@router.post("/{job_id}/invoice-requests", response_model=dict)
def create_additional_invoice_request(
    job_id: Annotated[int, Path(gt=0)],
    body: CreateInvoiceRequestRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Create another invoice request for completion-based or phase-based billing."""
    job = get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    if not job.assigned_ip or job.assigned_ip.is_internal:
        raise HTTPException(
            status_code=400, detail="Invoice requests only for external IP jobs"
        )

    req = create_invoice_request_record(
        db,
        job_id=job_id,
        requested_by_id=current_user.id,
        completion_percentage=body.completion_percentage,
        notes=body.notes,
    )

    return {
        "message": "Additional invoice request created successfully",
        "invoice_request": _serialize_invoice_request(req),
    }


@router.put("/{job_id}/invoice-request/approve", response_model=dict)
def approve_invoice_request(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Approve the pending invoice request for a job."""
    from datetime import datetime as dt

    _require_invoice_manager(current_user)
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    req = get_pending_invoice_request(db, job_id)
    if not req or req.status != "pending":
        raise HTTPException(
            status_code=404, detail="No pending invoice request found for this job"
        )
    if req.requested_by_id == current_user.id:
        raise HTTPException(
            status_code=403,
            detail="You cannot approve an invoice request you created. Ask another manager.",
        )

    req.status = "approved"
    req.approved_at = dt.utcnow()
    req.approved_by_id = current_user.id
    req.rejection_reason = None
    db.commit()
    db.refresh(req)

    return {
        "message": "Invoice request approved",
        "invoice_request": _serialize_invoice_request(req),
    }


@router.put("/{job_id}/invoice-request/reject", response_model=dict)
def reject_invoice_request(
    job_id: Annotated[int, Path(gt=0)],
    reason: str = Query("", max_length=1000),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Reject the pending invoice request for a job."""
    _require_invoice_manager(current_user)
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))

    req = get_pending_invoice_request(db, job_id)
    if not req or req.status != "pending":
        raise HTTPException(
            status_code=404, detail="No pending invoice request found for this job"
        )

    req.status = "rejected"
    req.rejection_reason = reason or None
    db.commit()
    db.refresh(req)

    return {
        "message": "Invoice request rejected",
        "invoice_request": _serialize_invoice_request(req),
    }


@router.get("/{job_id}/invoice-request/download")
def download_invoice_bill(
    job_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Download approved invoice bill using the project billing template."""
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    xlsx_bytes = BillingService.generate_invoice_xlsx(
        db,
        job_id,
        admin_id=current_user.id,
        is_superadmin=is_manager(current_user),
    )
    filename = f"billing_invoice_{job_id}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Encoding": "identity",
        },
    )


@router.get("/{job_id}/invoice-requests/{invoice_request_id}/download")
def download_invoice_request_bill(
    job_id: Annotated[int, Path(gt=0)],
    invoice_request_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
    xlsx_bytes = BillingService.generate_invoice_xlsx(
        db,
        job_id,
        admin_id=current_user.id,
        is_superadmin=is_manager(current_user),
        invoice_request_id=invoice_request_id,
    )
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="billing_invoice_{invoice_request_id}.xlsx"',
            "Content-Encoding": "identity",
        },
    )


@router.get("/invoice-requests/pending", response_model=dict)
def list_pending_invoice_requests(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """List all pending invoice requests visible to the current admin."""
    from app.model.invoice_request import InvoiceRequest

    if is_global(current_user):
        reqs = db.query(InvoiceRequest).filter(InvoiceRequest.status == "pending").all()
    else:
        # Admins see pending requests for jobs they own
        reqs = (
            db.query(InvoiceRequest)
            .join(models.Job, InvoiceRequest.job_id == models.Job.id)
            .filter(
                InvoiceRequest.status == "pending",
                models.Job.admin_assigned.in_(supervisor_ids(db, current_user)),
            )
            .all()
        )

    items = []
    for req in reqs:
        job = db.get(models.Job, req.job_id)
        items.append(
            {
                **_serialize_invoice_request(req),
                "job_name": job.name if job else None,
                "job_id": req.job_id,
            }
        )

    return {"pending_count": len(items), "requests": items}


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
            status_code=400, detail="job_id and document_type must be supplied together"
        )
    if document_type and document_type not in COMPLETION_DOCUMENT_SLOTS:
        raise HTTPException(status_code=422, detail="Invalid completion document type")
    job = (
        get_job_by_id(db, job_id, user_id=_scoped_admin_id(current_user))
        if job_id
        else None
    )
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
