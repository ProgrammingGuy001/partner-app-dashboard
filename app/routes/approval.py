from app.utils.admin_scope import is_global, is_manager, supervisor_ids, require_supervisor
from datetime import datetime, date, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status, Path, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from pydantic import BaseModel, ConfigDict, Field
from typing import Annotated, List, Literal, Optional
from app.utils.roster_day import day_entries
from app.database import get_db
from app.crud.checklist import checklist_items_pending
from app.crud.ip import verify_ip_user, get_ip_by_phone
from app.core.security import get_current_user
from app.model.user import User
from app.model.ip import ip, IPAdminAssignment
from app.model.media_document import MediaDocument
from app.model.attendance import DailyAttendance
from app.model.job import Customer, Job
from app.model.admin_attendance import AdminAttendance
from app.model.roster import JobRosterEntry, SupervisorRosterEntry
from app.services.attendance_export import build_deployment_workbook, deployment_rows, sunday_labels
from app.services.s3_service import async_upload_file_to_s3, presigned_get_url
from app.services.sunday_attendance import (
    find_request as find_sunday_request,
    flag_for_review as flag_sunday_work,
)
from app.services.upload_service import read_validated_upload
from app.api.v1.attendance import _report_status
from app.utils.attendance_policy import (
    attendance_business_date,
    CHECK_IN_BLOCK_MESSAGES,
    check_in_block_reason,
    build_attendance_completion,
    ensure_attendance_window_open,
    filter_attendance_time,
    is_sunday,
    now_ist,
    ist_midnight,
    to_ist_date,
)
from app.utils.geo import nearest_job_status
from app.utils.ip_assignment import is_admin_allowed_for_ip

router = APIRouter(prefix="/admin", tags=["Admin"])

ATTENDANCE_PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png"}
ATTENDANCE_PHOTO_CONTENT_TYPES = {"image/jpeg", "image/png"}


class VerifyIPRequest(BaseModel):
    admin_ids: Optional[List[int]] = None


class AdminUserResponse(BaseModel):
    id: int
    email: str
    # Nullable on the model; dropdowns fall back to the email when it's unset.
    name: Optional[str] = None
    isActive: bool
    isApproved: bool
    is_superadmin: bool
    is_city_ops: bool = False
    is_dev: bool = False

    class Config:
        from_attributes = True


def _visible_ip_users(db: Session, current_user: User, phone: Optional[str] = None) -> list[ip]:
    query = db.query(ip)
    if not is_global(current_user):
        query = query.join(IPAdminAssignment, IPAdminAssignment.ip_id == ip.id).filter(
            IPAdminAssignment.admin_id.in_(supervisor_ids(db, current_user))
        )
    if phone:
        query = query.filter(ip.phone_number.ilike(f"%{phone.strip()}%"))
    return query.all()


DEFAULT_ATTENDANCE_WINDOW_DAYS = 30


def _window_registered_at(registered_at: datetime | None, window_start: date | None):
    if window_start and (registered_at is None or to_ist_date(registered_at) < window_start):
        return ist_midnight(window_start)
    return registered_at


def _ip_completion_summary(
    db: Session, ip_users: list[ip], window_start: date | None = None
) -> list[dict]:
    """Completion per IP; with window_start, only days from that date on are counted."""
    phones = [ip_user.phone_number for ip_user in ip_users if ip_user.phone_number]
    attendance_by_phone: dict[str, list[datetime]] = {phone: [] for phone in phones}
    if phones:
        query = db.query(DailyAttendance.phone, DailyAttendance.recorded_at).filter(
            DailyAttendance.phone.in_(phones)
        )
        if window_start:
            query = query.filter(
                DailyAttendance.recorded_at >= ist_midnight(window_start)
            )
        rows = query.all()
        for phone, recorded_at in rows:
            attendance_by_phone.setdefault(phone, []).append(recorded_at)

    return [
        {
            "ip_id": ip_user.id,
            "name": " ".join(
                part for part in [ip_user.first_name, ip_user.last_name] if part
            ) or ip_user.phone_number,
            "phone": ip_user.phone_number,
            **build_attendance_completion(
                _window_registered_at(ip_user.created_at, window_start),
                attendance_by_phone.get(ip_user.phone_number, []),
            ),
        }
        for ip_user in ip_users
    ]


def _roster_for_day(db: Session, ip_users: list[ip], supervisors: list[User], day: date) -> dict:
    """Who is rostered on `day`, and to which job (customer name), so absence is only
    ever counted for people who were actually expected."""
    ip_by_id = {u.id: u for u in ip_users}
    supervisor_by_id = {u.id: u for u in supervisors}
    ip_rows = db.query(JobRosterEntry.ip_user_id, JobRosterEntry.job_id).filter(
        JobRosterEntry.work_date == day, JobRosterEntry.ip_user_id.in_(list(ip_by_id))
    ).distinct().all() if ip_by_id else []
    sup_rows = db.query(SupervisorRosterEntry.supervisor_id, SupervisorRosterEntry.job_id).filter(
        SupervisorRosterEntry.work_date == day, SupervisorRosterEntry.supervisor_id.in_(list(supervisor_by_id))
    ).distinct().all() if supervisor_by_id else []
    job_ids = {r.job_id for r in [*ip_rows, *sup_rows]}
    names = {
        row.id: row.name
        for row in db.query(Job.id, Customer.name)
        .outerjoin(Customer, Job.customer_id == Customer.id)
        .filter(Job.id.in_(job_ids))
        .all()
    } if job_ids else {}
    return {
        "ips": [
            {"ip_id": r.ip_user_id, "phone": ip_by_id[r.ip_user_id].phone_number, "job_id": r.job_id, "job_name": names.get(r.job_id)}
            for r in ip_rows
        ],
        "supervisors": [
            {"admin_id": r.supervisor_id, "job_id": r.job_id, "job_name": names.get(r.job_id)}
            for r in sup_rows
        ],
    }


def _admin_completion_summary(db: Session, admins: list[User]) -> list[dict]:
    admin_ids = [admin.id for admin in admins]
    attendance_by_admin: dict[int, list[datetime]] = {admin_id: [] for admin_id in admin_ids}
    if admin_ids:
        rows = (
            db.query(AdminAttendance.admin_id, AdminAttendance.marked_at)
            .filter(AdminAttendance.admin_id.in_(admin_ids))
            .all()
        )
        for admin_id, marked_at in rows:
            attendance_by_admin.setdefault(admin_id, []).append(marked_at)

    return [
        {
            "admin_id": admin.id,
            "admin_email": admin.email,
            "admin_name": admin.name,
            **build_attendance_completion(admin.created_at, attendance_by_admin.get(admin.id, [])),
        }
        for admin in admins
    ]


class AssignAdminRequest(BaseModel):
    admin_ids: List[int]


class AdminIPAssignmentUpdate(BaseModel):
    ip_ids: List[int] = Field(default_factory=list, max_length=500)


def _ensure_mapping_removal_safe(db: Session, removed_pairs: set[tuple[int, int]]) -> None:
    for admin_id, ip_id in removed_pairs:
        job_id = db.query(Job.id).filter(
            Job.admin_assigned == admin_id,
            Job.assigned_ip_id == ip_id,
            Job.status.in_({"created", "pending_approval", "in_progress", "paused"}),
        ).scalar()
        if job_id:
            raise HTTPException(
                status_code=409,
                detail=f"Give job #{job_id} to someone else before removing this supervisor from this installer.",
            )


def _as_utc(value: datetime | None) -> str | None:
    return value.replace(tzinfo=timezone.utc).isoformat() if value else None


def _mask(value: str | None) -> str | None:
    """Last four characters only; None stays None."""
    if value is None:
        return None
    return "\u2022\u2022\u2022\u2022" + value[-4:]


def _serialize_ip_user(ip_user: ip, viewer: User) -> dict:
    # Tax and bank identifiers are shown in full only to superadmins and devs.
    show = (lambda v: v) if is_global(viewer) else _mask
    return {
        "id": ip_user.id,
        "phone_number": ip_user.phone_number,
        "first_name": ip_user.first_name,
        "last_name": ip_user.last_name,
        "city": ip_user.city,
        "pincode": ip_user.pincode,
        "is_assigned": ip_user.is_assigned,
        "is_verified": ip_user.is_verified,
        "is_pan_verified": ip_user.is_pan_verified,
        "is_bank_details_verified": ip_user.is_bank_details_verified,
        "is_id_verified": ip_user.is_id_verified,
        "is_internal": ip_user.is_internal,
        "id_rejection_reason": ip_user.id_rejection_reason,
        "pan_number": show(ip_user.pan_number),
        "pan_name": ip_user.pan_name,
        "account_number": show(ip_user.account_number),
        "ifsc_code": show(ip_user.ifsc_code),
        "account_holder_name": ip_user.account_holder_name,
        # Stored as naive UTC; say so, or browsers read them as local time.
        "registered_at": _as_utc(ip_user.registered_at),
        "verified_at": _as_utc(ip_user.verified_at),
        "assigned_admin_ids": [a.admin_id for a in ip_user.admin_assignments],
    }


@router.get("/ips/{ip_id}/identity-documents")
def get_ip_identity_documents(
    ip_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Show identity evidence only to administrators allowed to verify this partner."""
    if not getattr(current_user, "is_superadmin", False) and not is_admin_allowed_for_ip(db, ip_id, current_user.id):
        raise HTTPException(status_code=403, detail="You cannot review this installer.")
    documents = db.query(MediaDocument).filter(
        MediaDocument.owner_type == "ip_user",
        MediaDocument.owner_id == ip_id,
        MediaDocument.status == "id_document_pending_review",
    ).order_by(MediaDocument.uploaded_at.desc(), MediaDocument.id.desc()).limit(20).all()
    return [{"id": doc.id, "url": presigned_get_url(doc.doc_link), "uploaded_at": doc.uploaded_at} for doc in documents]


@router.post("/verify-ip/{phone_number}")
def verify_ip(
    phone_number: Annotated[str, Path(min_length=10, max_length=15, pattern=r"^\+?\d+$")],
    request: VerifyIPRequest = VerifyIPRequest(),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Verify an IP user and optionally assign admins to manage them"""
    db_ip = get_ip_by_phone(db, phone_number)
    if not db_ip:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="We could not find that installer."
        )

    if (
        not getattr(current_user, "is_superadmin", False)
        and not is_admin_allowed_for_ip(db, db_ip.id, current_user.id)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You cannot approve this installer.",
        )

    if request.admin_ids and not getattr(current_user, "is_superadmin", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a superadmin can choose an installer's supervisors",
        )

    # Nothing links a new sign-up to a supervisor, and an unlinked installer is invisible to
    # every supervisor. So approving one means choosing who they work with.
    already_linked = db.query(IPAdminAssignment.id).filter(IPAdminAssignment.ip_id == db_ip.id).first()
    if not already_linked and not request.admin_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose the supervisor this installer works with.",
        )

    supervisors = []
    for admin_id in request.admin_ids or []:
        admin = db.query(User).filter(User.id == admin_id).first()
        if not admin or not admin.is_active:
            raise HTTPException(status_code=404, detail="That supervisor no longer exists. Refresh and choose again.")
        if admin.is_superadmin or admin.is_dev or admin.is_city_ops:
            raise HTTPException(status_code=400, detail="Choose a supervisor, not a manager.")
        supervisors.append(admin)

    # Approval and the supervisor mapping commit together or not at all.
    verified_ip = verify_ip_user(db, phone_number, commit=False)

    if supervisors:
        new_ids = {a.id for a in supervisors}
        old_ids = {r.admin_id for r in db.query(IPAdminAssignment.admin_id).filter(IPAdminAssignment.ip_id == verified_ip.id)}
        try:
            _ensure_mapping_removal_safe(db, {(a, verified_ip.id) for a in old_ids - new_ids})
        except HTTPException:
            db.rollback()
            raise
        db.query(IPAdminAssignment).filter(IPAdminAssignment.ip_id == verified_ip.id).delete()
        db.add_all(IPAdminAssignment(ip_id=verified_ip.id, admin_id=admin.id) for admin in supervisors)
    db.commit()
    db.refresh(verified_ip)

    # Get assigned admin IDs
    assigned_admins = db.query(IPAdminAssignment).filter(IPAdminAssignment.ip_id == verified_ip.id).all()
    assigned_admin_ids = [a.admin_id for a in assigned_admins]

    return {
        "message": "IP user verified successfully",
        "phone_number": verified_ip.phone_number,
        "is_id_verified": verified_ip.is_id_verified,
        "is_verified": verified_ip.is_verified,
        "is_pan_verified": verified_ip.is_pan_verified,
        "is_bank_details_verified": verified_ip.is_bank_details_verified,
        "assigned_admin_ids": assigned_admin_ids
    }


class RejectIDRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


@router.post("/ips/{ip_id}/reject-id")
def reject_ip_id(
    ip_id: Annotated[int, Path(gt=0)],
    body: RejectIDRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Send an installer's uploaded ID back with a reason. They must upload a new one."""
    db_ip = db.get(ip, ip_id)
    if not db_ip:
        raise HTTPException(status_code=404, detail="We could not find that installer.")
    # Same people who may approve the ID.
    if not getattr(current_user, "is_superadmin", False) and not is_admin_allowed_for_ip(db, ip_id, current_user.id):
        raise HTTPException(status_code=403, detail="You cannot review this installer's ID.")
    reason = body.reason.strip()
    if len(reason) < 3:
        raise HTTPException(status_code=422, detail="Say why the ID is being sent back.")
    if db_ip.is_id_verified:
        raise HTTPException(status_code=409, detail="This installer's ID is already approved.")
    pending = db.query(MediaDocument).filter(
        MediaDocument.owner_type == "ip_user",
        MediaDocument.owner_id == ip_id,
        MediaDocument.status == "id_document_pending_review",
    ).all()
    if not pending:
        raise HTTPException(status_code=409, detail="This installer has no ID waiting for review.")
    for doc in pending:
        doc.status = "id_document_rejected"
        doc.comment = reason
    db_ip.id_rejection_reason = reason
    db.commit()
    db.refresh(db_ip)
    return _serialize_ip_user(db_ip, current_user)


class InternalRequest(BaseModel):
    is_internal: bool


@router.patch("/ips/{ip_id}/internal")
def set_ip_internal(
    ip_id: Annotated[int, Path(gt=0)],
    body: InternalRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mark an installer as company staff (or not). Self-registration never sets this."""
    if not is_global(current_user):
        raise HTTPException(status_code=403, detail="Only a superadmin can change this.")
    db_ip = db.get(ip, ip_id)
    if not db_ip:
        raise HTTPException(status_code=404, detail="We could not find that installer.")
    db_ip.is_internal = body.is_internal
    db.commit()
    db.refresh(db_ip)
    return _serialize_ip_user(db_ip, current_user)


@router.get("/waiting-counts")
def get_waiting_counts(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """What is waiting for this user. Manager-only counts are null for everyone else."""
    from app.model.purchase_order_request import PurchaseOrderRequest

    visible = [u.id for u in _visible_ip_users(db, current_user) if not u.is_id_verified]
    id_checks = (
        db.query(MediaDocument.owner_id)
        .filter(
            MediaDocument.owner_type == "ip_user",
            MediaDocument.status == "id_document_pending_review",
            MediaDocument.owner_id.in_(visible),
        )
        .distinct()
        .count()
        if visible
        else 0
    )
    counts = {"id_checks": id_checks, "job_approvals": None, "purchase_orders": None, "vendor_bills": None}
    if not is_manager(current_user):
        return counts

    scope = None if is_global(current_user) else supervisor_ids(db, current_user)
    jobs = db.query(Job.id).filter(Job.status == "pending_approval")
    orders = db.query(PurchaseOrderRequest.id)
    if scope is not None:
        jobs = jobs.filter(Job.admin_assigned.in_(scope))
        # City ops cannot approve their own PO or bill, so they are not counted.
        orders = orders.filter(
            PurchaseOrderRequest.requested_by_id.in_(scope),
            PurchaseOrderRequest.requested_by_id != current_user.id,
        )
    counts.update(
        job_approvals=jobs.count(),
        purchase_orders=orders.filter(PurchaseOrderRequest.status == "pending").count(),
        vendor_bills=orders.filter(PurchaseOrderRequest.bill_status == "pending").count(),
    )
    return counts


@router.get("/ips")
def get_ips(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Get all IPs with their assigned admin IDs"""
    is_superadmin = is_global(current_user)

    if is_superadmin:
        ips = db.query(ip).all()
    else:
        ips = _visible_ip_users(db, current_user)

    return [_serialize_ip_user(ip_user, current_user) for ip_user in ips]


@router.get("/ips/approved")
def get_approved_ips_list(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Get only approved/verified IPs for job assignment dropdown.
    Superadmins see all approved IPs, regular admins only see IPs assigned to them.
    """
    is_superadmin = is_global(current_user)

    if is_superadmin:
        # Superadmins see all approved IPs
        approved_ips = db.query(ip).filter(ip.is_id_verified.is_(True)).all()
    else:
        # Regular admins only see IPs assigned to them that are approved
        approved_ips = [u for u in _visible_ip_users(db, current_user) if u.is_id_verified]

    return [_serialize_ip_user(ip_user, current_user) for ip_user in approved_ips]


@router.get("/admin-users", response_model=List[AdminUserResponse])
def get_admin_users(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Get list of admin users for IP assignment dropdown"""
    query = db.query(User).filter(User.isActive.is_(True), User.isApproved.is_(True))
    if not is_global(current_user):
        query = query.filter(User.id.in_(supervisor_ids(db, current_user)))
    return query.all()


@router.put("/admin-users/{admin_id}/ips")
def assign_ips_to_admin(
    admin_id: Annotated[int, Path(gt=0)],
    request: AdminIPAssignmentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Replace one supervisor's IP mapping without disturbing other supervisors."""
    if not is_manager(current_user):
        raise HTTPException(status_code=403, detail="Only superadmins can change IP mappings")
    require_supervisor(db, current_user, admin_id)
    supervisor = db.get(User, admin_id)
    if not supervisor or is_manager(supervisor) or not supervisor.is_active or not supervisor.is_approved:
        raise HTTPException(status_code=404, detail="We could not find that active supervisor.")

    ip_ids = list(dict.fromkeys(request.ip_ids))
    if getattr(current_user, "is_city_ops", False):
        for ip_id in ip_ids:
            if not is_admin_allowed_for_ip(db, ip_id, current_user.id):
                raise HTTPException(status_code=403, detail="This installer is outside the supervisors you manage.")
    found = {
        row.id
        for row in db.query(ip.id).filter(
            ip.id.in_(ip_ids), ip.is_id_verified.is_(True)
        )
    } if ip_ids else set()
    missing = [ip_id for ip_id in ip_ids if ip_id not in found]
    if missing:
        raise HTTPException(status_code=404, detail="Some of those installers are missing or not approved yet. Refresh and try again.")

    current_ip_ids = {
        row.ip_id
        for row in db.query(IPAdminAssignment.ip_id).filter(
            IPAdminAssignment.admin_id == admin_id
        )
    }
    _ensure_mapping_removal_safe(
        db, {(admin_id, ip_id) for ip_id in current_ip_ids - set(ip_ids)}
    )
    db.query(IPAdminAssignment).filter(IPAdminAssignment.admin_id == admin_id).delete()
    db.add_all(IPAdminAssignment(ip_id=ip_id, admin_id=admin_id) for ip_id in ip_ids)
    db.commit()
    return {"message": "IP mapping updated", "admin_id": admin_id, "ip_ids": ip_ids}


@router.post("/ips/{ip_id}/assign-admins")
def assign_admins_to_ip(
    ip_id: Annotated[int, Path(gt=0)],
    request: AssignAdminRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Assign multiple admins to an IP"""
    # Get IP
    ip_user = db.query(ip).filter(ip.id == ip_id).first()
    if not ip_user:
        raise HTTPException(status_code=404, detail="We could not find that installer.")

    # Check if current user is superadmin
    if not is_manager(current_user):
        raise HTTPException(status_code=403, detail="Only a manager can choose an installer's supervisors.")

    if not is_global(current_user):
        existing = db.query(IPAdminAssignment).filter_by(ip_id=ip_id).all()
        for supervisor_id in set(request.admin_ids) | {row.admin_id for row in existing}:
            require_supervisor(db, current_user, supervisor_id)
    # Only live, approved supervisors can be chosen: never a superadmin or the dev account.
    for admin_id in request.admin_ids:
        admin = db.query(User).filter(User.id == admin_id).first()
        if not admin or not admin.is_active or not admin.is_approved or admin.is_superadmin or admin.is_dev:
            raise HTTPException(
                status_code=422,
                detail="Choose an active, approved supervisor. That person cannot be chosen.",
            )
    current_admin_ids = {
        row.admin_id
        for row in db.query(IPAdminAssignment.admin_id).filter(
            IPAdminAssignment.ip_id == ip_id
        )
    }
    _ensure_mapping_removal_safe(
        db, {(admin_id, ip_id) for admin_id in current_admin_ids - set(request.admin_ids)}
    )
    # Clear existing assignments
    db.query(IPAdminAssignment).filter(IPAdminAssignment.ip_id == ip_id).delete()

    # Add new assignments
    for admin_id in dict.fromkeys(request.admin_ids):
        db.add(IPAdminAssignment(ip_id=ip_id, admin_id=admin_id))

    db.commit()

    return {"message": "Admins assigned successfully", "ip_id": ip_id, "admin_ids": request.admin_ids}


@router.get("/ips/{ip_id}/admins")
def get_ip_admins(
    ip_id: Annotated[int, Path(gt=0)],
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get list of admins assigned to an IP"""
    ip_user = db.query(ip).filter(ip.id == ip_id).first()
    if not ip_user:
        raise HTTPException(status_code=404, detail="We could not find that installer.")

    if not is_global(current_user) and not is_admin_allowed_for_ip(db, ip_id, current_user.id):
        raise HTTPException(status_code=403, detail="This installer is outside the supervisors you manage.")
    assignments = db.query(IPAdminAssignment).filter(IPAdminAssignment.ip_id == ip_id).all()
    admin_ids = [a.admin_id for a in assignments]

    allowed = supervisor_ids(db, current_user)
    if allowed is not None:
        admin_ids = [id for id in admin_ids if id in allowed]
    admins = db.query(User).filter(User.id.in_(admin_ids)).all() if admin_ids else []

    return [AdminUserResponse.model_validate(admin) for admin in admins]


class AttendanceRecord(BaseModel):
    id: int
    job_id: Optional[int]
    job_name: Optional[str]
    phone: str
    attendance_type: str
    latitude: float
    longitude: float
    manual_location: Optional[str]
    photo_url: Optional[str]
    notes: Optional[str] = None
    report_document_url: Optional[str]
    report_status: Optional[str]
    recorded_at: datetime

    model_config = ConfigDict(from_attributes=True)


@router.get("/attendance", response_model=dict)
def get_all_attendance(
    job_id: Optional[int] = Query(None, gt=0),
    phone: Optional[str] = Query(None, min_length=3, max_length=15),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    time_from: Annotated[time | None, Query()] = None,
    time_to: Annotated[time | None, Query()] = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Admin endpoint: list all attendance records with optional filters"""
    visible_ips = _visible_ip_users(db, current_user, phone=phone)
    visible_phones = [ip_user.phone_number for ip_user in visible_ips if ip_user.phone_number]

    query = db.query(DailyAttendance).join(Job, Job.id == DailyAttendance.job_id, isouter=True)
    if not is_global(current_user):
        if not visible_phones:
            query = query.filter(DailyAttendance.id == -1)
        else:
            query = query.filter(DailyAttendance.phone.in_(visible_phones))

    if job_id is not None:
        query = query.filter(DailyAttendance.job_id == job_id)
    if phone:
        query = query.filter(DailyAttendance.phone.ilike(f"%{phone.strip()}%"))
    # The IST business day, so a day view never depends on the DB session's timezone.
    if date_from:
        query = query.filter(DailyAttendance.attendance_date >= date_from)
    if date_to:
        query = query.filter(DailyAttendance.attendance_date <= date_to)

    query = filter_attendance_time(query, DailyAttendance.recorded_at, time_from, time_to)
    total = query.count()
    records = query.order_by(DailyAttendance.recorded_at.desc()).offset(skip).limit(limit).all()
    # Missing-report pairing and the completion summary cover a bounded window (default
    # the last 30 days; date_from/date_to override) so they never scan all history.
    window_start = date_from or (now_ist().date() - timedelta(days=DEFAULT_ATTENDANCE_WINDOW_DAYS))
    attendance_rows = query.filter(
        DailyAttendance.recorded_at >= ist_midnight(window_start),
        DailyAttendance.attendance_type.in_(("check_in", "check_out")),
    ).with_entities(
        DailyAttendance.ip_user_id,
        DailyAttendance.phone,
        DailyAttendance.job_id,
        DailyAttendance.attendance_date,
        DailyAttendance.attendance_type,
        DailyAttendance.report_document_url,
    ).all()

    job_ids = {r.job_id for r in attendance_rows if r.job_id}
    job_names: dict[Optional[int], Optional[str]] = {
        row.id: row.name
        for row in db.query(Job.id, Customer.name)
        .outerjoin(Customer, Job.customer_id == Customer.id)
        .filter(Job.id.in_(job_ids))
        .all()
    } if job_ids else {}

    checkouts = {
        (record.ip_user_id or record.phone, record.job_id, record.attendance_date): record
        for record in attendance_rows
        if record.attendance_type == "check_out" and record.report_document_url
    }
    missing_reports = []
    for record in attendance_rows:
        key = (record.ip_user_id or record.phone, record.job_id, record.attendance_date)
        if record.attendance_type != "check_in" or key in checkouts:
            continue
        missing_reports.append({
            "ip_user_id": record.ip_user_id,
            "phone": record.phone,
            "job_id": record.job_id,
            "job_name": job_names.get(record.job_id),
            "attendance_date": record.attendance_date.isoformat(),
            "status": "missing",
        })

    # A check-out files the report, never the checklist. Flag what is still open so the
    # supervisor sees it on the same row, without that ever having blocked the IP.
    pending_items = checklist_items_pending(db, [r.job_id for r in records])
    # Rejected or pending Sundays stay in the list but are labelled for payroll.
    sunday = sunday_labels(db, min(r.attendance_date for r in records), max(r.attendance_date for r in records)) if records else {}
    id_by_phone = {u.phone_number: u.id for u in visible_ips if u.phone_number}

    return {
        "total": total,
        "skip": skip,
        "limit": limit,
        "completion_summary": _ip_completion_summary(db, visible_ips, window_start),
        "rostered": _roster_for_day(db, visible_ips, [], date_from)["ips"] if date_from and date_from == date_to else None,
        "missing_reports": missing_reports,
        "records": [
            {
                "id": r.id,
                "checklist_items_pending": pending_items.get(r.job_id, 0),
                "job_id": r.job_id,
                "job_name": job_names.get(r.job_id),
                "phone": r.phone,
                "attendance_type": r.attendance_type,
                "latitude": r.latitude,
                "longitude": r.longitude,
                "distance_meters": r.distance_meters,
                "within_geofence": r.within_geofence,
                "manual_location": r.manual_location,
                "photo_url": r.photo_url,
                "notes": r.notes,
                "marked_by_admin_id": r.marked_by_admin_id,
                "report_document_url": r.report_document_url,
                "checkout_source": r.checkout_source,
                "report_status": _report_status(r),
                "sunday_label": sunday.get(("ip", r.ip_user_id or id_by_phone.get(r.phone), r.attendance_date)),
                "recorded_at": r.recorded_at.isoformat(),
            }
            for r in records
        ],
    }


@router.get("/attendance/export")
def export_attendance_workbook(
    job_id: Optional[int] = Query(None, gt=0),
    phone: Optional[str] = Query(None, min_length=3, max_length=15),
    admin_id: Optional[int] = Query(None, gt=0),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Download rostered deployment (planned site vs actual check-in) as XLSX."""
    is_superadmin = is_global(current_user)
    # Superadmins are unscoped; everyone else is limited to their own IPs, exactly as
    # GET /admin/attendance already does.
    visible_ips = _visible_ip_users(db, current_user, phone=phone)

    today = now_ist().date()
    scope = supervisor_ids(db, current_user)
    if admin_id is not None:
        scope = [admin_id] if scope is None or admin_id in scope else []
    first_day, last_day = date_from or date_to or today, date_to or date_from or today
    deployment = deployment_rows(
        db,
        date_from=first_day,
        date_to=last_day,
        ip_ids=None if is_superadmin and not phone else [u.id for u in visible_ips],
        include_supervisors=is_manager(current_user) and not phone,
        supervisor_scope=scope,
        today=today,
        job_id=job_id,
    )
    xlsx_bytes = build_deployment_workbook(deployment)
    filename = (
        f"attendance_{first_day.isoformat()}.xlsx"
        if first_day == last_day
        else f"attendance_{first_day.isoformat()}_to_{last_day.isoformat()}.xlsx"
    )
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Encoding": "identity",
        },
    )


class MarkAdminAttendanceRequest(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=1000)
    manual_location: Optional[str] = Field(default=None, max_length=255)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)


def _validate_coordinates(latitude: float, longitude: float) -> None:
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        raise HTTPException(status_code=422, detail="Latitude or longitude is out of range")


def _admin_attendance_job_names(db: Session, records) -> dict:
    """Names for whichever job pins the given fixes were matched against."""
    job_ids = {r.matched_job_id for r in records if r.matched_job_id}
    if not job_ids:
        return {}
    return {
        row.id: row.name
        for row in db.query(Job.id, Customer.name)
        .outerjoin(Customer, Job.customer_id == Customer.id)
        .filter(Job.id.in_(job_ids))
        .all()
    }


def _serialize_admin_attendance(record, admin_email: str, job_names: dict) -> dict:
    return {
        "id": record.id,
        "admin_id": record.admin_id,
        "admin_email": admin_email,
        "marked_at": record.marked_at.isoformat(),
        "latitude": record.latitude,
        "longitude": record.longitude,
        "matched_job_id": record.matched_job_id,
        "matched_job_name": job_names.get(record.matched_job_id),
        "distance_meters": record.distance_meters,
        "within_geofence": record.within_geofence,
        "notes": record.notes,
        "manual_location": record.manual_location,
        "photo_url": record.photo_url,
        "marked_by_admin_id": record.marked_by_admin_id,
    }


def _limited_form_text(value, field_name: str, max_length: int) -> str | None:
    if value in (None, ""):
        return None
    text = str(value).strip()
    if len(text) > max_length:
        raise HTTPException(status_code=422, detail=f"{field_name} must be at most {max_length} characters")
    return text or None


@router.post("/my-attendance", response_model=dict)
async def mark_admin_attendance(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Admin marks their own attendance for today."""
    if getattr(current_user, "is_superadmin", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Superadmins do not mark attendance.",
        )
    ensure_attendance_window_open()

    # Same handling as the IP check-in path (app/api/v1/attendance.py): Sunday work is
    # recorded straight away, and flagged for superadmin review if not already filed.
    business_date = attendance_business_date()
    sunday_request = (
        find_sunday_request(db, business_date, admin_id=current_user.id)
        if is_sunday(business_date)
        else None
    )

    notes: str | None = None
    manual_location: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    photo_url: str | None = None

    content_type = request.headers.get("content-type", "")
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        notes = _limited_form_text(form.get("notes"), "notes", 1000)
        manual_location = _limited_form_text(form.get("manual_location"), "manual_location", 255)
        if not manual_location:
            raise HTTPException(status_code=422, detail="Manual location is required")
        latitude_value = form.get("latitude")
        longitude_value = form.get("longitude")
        if latitude_value in (None, "") or longitude_value in (None, ""):
            raise HTTPException(status_code=422, detail="Latitude and longitude are required")
        try:
            latitude = float(str(latitude_value))
            longitude = float(str(longitude_value))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid latitude or longitude") from exc
        _validate_coordinates(latitude, longitude)

        photo = form.get("photo")
        if not photo or not getattr(photo, "filename", ""):
            raise HTTPException(status_code=422, detail="Attendance photo is required")
        upload = await read_validated_upload(
            photo,
            allowed_extensions=ATTENDANCE_PHOTO_EXTENSIONS,
            allowed_content_types=ATTENDANCE_PHOTO_CONTENT_TYPES,
            max_size_mb=5,
        )
        photo_url = await async_upload_file_to_s3(
            file_content=upload.content,
            filename=upload.filename,
            content_type=upload.content_type,
        )
    else:
        payload = await request.json() if content_type.startswith("application/json") else {}
        body = MarkAdminAttendanceRequest.model_validate(payload)
        notes = body.notes
        manual_location = body.manual_location
        latitude = body.latitude
        longitude = body.longitude
        raise HTTPException(status_code=422, detail="Admin attendance requires multipart form data with GPS and photo")

    # No job_id is supplied, so the fix is matched against the nearest active site.
    # ponytail: python-side scan over active pinned jobs — a small set. Move to
    # PostGIS/earthdistance if that list ever reaches the thousands.
    candidate_query = db.query(Job.id, Job.latitude, Job.longitude, Job.geofence_radius).filter(
        Job.latitude.isnot(None),
        Job.longitude.isnot(None),
        Job.status.in_(("created", "in_progress", "paused")),
    )
    scope = supervisor_ids(db, current_user)
    if scope is not None:
        # Only the actor's own jobs: another team's site must never match (or leak its name).
        candidate_query = candidate_query.filter(Job.admin_assigned.in_(scope))
    candidate_jobs = candidate_query.all()
    matched_job_id, fence_distance, fence_within = nearest_job_status(
        candidate_jobs, latitude, longitude
    )

    if is_sunday(business_date) and sunday_request is None:
        sunday_request = flag_sunday_work(
            db, business_date, admin_id=current_user.id, reason=notes
        )

    record = AdminAttendance(
        admin_id=current_user.id,
        latitude=latitude,
        longitude=longitude,
        matched_job_id=matched_job_id,
        distance_meters=fence_distance,
        within_geofence=fence_within,
        notes=notes.strip() if notes else None,
        manual_location=manual_location.strip() if manual_location else None,
        photo_url=photo_url,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return {
        "message": "Attendance marked",
        "record": _serialize_admin_attendance(
            record, current_user.email, _admin_attendance_job_names(db, [record])
        ),
        **(
            {"warning": "Sunday work is flagged for superadmin review."}
            if sunday_request is not None and sunday_request.status == "pending"
            else {}
        ),
    }


class MarkForSomeoneRequest(BaseModel):
    job_id: int = Field(gt=0)
    # Exactly one of these: an installer, or a supervisor.
    ip_user_id: Optional[int] = Field(default=None, gt=0)
    admin_id: Optional[int] = Field(default=None, gt=0)
    attendance_type: Literal["check_in", "check_out"] = "check_in"
    # Why it was marked for them; kept on the record.
    notes: str = Field(min_length=1, max_length=500)


@router.post("/attendance/mark-for", response_model=dict)
def mark_attendance_for_someone(
    body: MarkForSomeoneRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """A superadmin marks today's attendance at a site for an installer or supervisor."""
    if not getattr(current_user, "is_superadmin", False):
        raise HTTPException(status_code=403, detail="Only a superadmin can mark attendance for someone else.")
    if (body.ip_user_id is None) == (body.admin_id is None):
        raise HTTPException(status_code=422, detail="Choose one installer or one supervisor.")
    notes = body.notes.strip()
    if not notes:
        raise HTTPException(status_code=422, detail="Say why you are marking it for them.")
    job = db.get(Job, body.job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="We could not find that site.")
    business_date = attendance_business_date()
    block = check_in_block_reason(job, business_date) if body.attendance_type == "check_in" else None
    if block in CHECK_IN_BLOCK_MESSAGES:
        raise HTTPException(
            status_code=409,
            detail="This job has not been started today. Start it before marking a check-in."
            if block == "not_started_today"
            else CHECK_IN_BLOCK_MESSAGES[block].replace("before you check in", "before marking a check-in"),
        )

    if body.admin_id is not None:
        if body.attendance_type != "check_in":
            raise HTTPException(status_code=422, detail="Supervisors are marked present; they do not check out.")
        admin = db.get(User, body.admin_id)
        if admin is None or not admin.is_active or admin.is_superadmin:
            raise HTTPException(status_code=404, detail="We could not find that supervisor.")
        # One mark per supervisor per IST day, whoever made it.
        recent = db.query(AdminAttendance.marked_at).filter(
            AdminAttendance.admin_id == admin.id,
            AdminAttendance.marked_at >= datetime.combine(business_date - timedelta(days=1), time.min),
        ).all()
        if any(to_ist_date(row.marked_at) == business_date for row in recent):
            raise HTTPException(status_code=409, detail="This supervisor is already marked present today.")
        record = AdminAttendance(
            admin_id=admin.id,
            latitude=job.latitude,
            longitude=job.longitude,
            matched_job_id=job.id,
            notes=notes,
            marked_by_admin_id=current_user.id,
        )
        db.add(record)
        db.commit()
        db.refresh(record)
        return {
            "message": "Marked present",
            "record": _serialize_admin_attendance(record, admin.email, _admin_attendance_job_names(db, [record])),
        }

    ip_user = db.get(ip, body.ip_user_id)
    if ip_user is None:
        raise HTTPException(status_code=404, detail="We could not find that installer.")
    if job.latitude is None or job.longitude is None:
        raise HTTPException(status_code=400, detail="This site has no map pin. Add the pin to the job first.")
    if not ip_user.phone_number:
        raise HTTPException(status_code=400, detail="This installer has no phone number on file.")
    # The installer's own rules apply: ID-approved, and assigned or rostered on this job today.
    if not ip_user.is_id_verified:
        raise HTTPException(status_code=409, detail="This installer's ID is not approved yet.")
    # Same key as the installer's own check-in: the first roster slot today, else the job.
    span = day_entries(db, ip_user_id=ip_user.id, job_id=job.id, work_date=business_date)
    roster_entry_id = span[0].id if span else None
    if not span and job.assigned_ip_id != ip_user.id:
        raise HTTPException(status_code=409, detail="This installer is not assigned or rostered to this site today.")
    # Only a check-in needs an open job; a check-out works in any state, as for the installer.
    if body.attendance_type == "check_in" and job.status not in {"created", "in_progress"}:
        reason = {
            "pending_approval": "This job is waiting for approval.",
        }.get(job.status, "This job is closed.")
        raise HTTPException(status_code=409, detail=reason)
    # Duplicates are judged on the DB unique key (ip, job, date, type), not the roster slot.
    today = db.query(DailyAttendance.attendance_type).filter(
        DailyAttendance.ip_user_id == ip_user.id,
        DailyAttendance.job_id == job.id,
        DailyAttendance.attendance_date == business_date,
    )
    done = {row.attendance_type for row in today.all()}
    if body.attendance_type in done:
        what = "checked in" if body.attendance_type == "check_in" else "checked out"
        raise HTTPException(status_code=409, detail=f"They have already {what} at this site today.")
    if body.attendance_type == "check_out" and "check_in" not in done:
        raise HTTPException(status_code=409, detail="They have not checked in here today. Mark the check-in first.")

    record = DailyAttendance(
        job_id=job.id,
        roster_entry_id=roster_entry_id,
        ip_user_id=ip_user.id,
        attendance_date=business_date,
        phone=ip_user.phone_number,
        attendance_type=body.attendance_type,
        latitude=job.latitude,
        longitude=job.longitude,
        notes=notes,
        checkout_source="manual" if body.attendance_type == "check_out" else None,
        marked_by_admin_id=current_user.id,
    )
    db.add(record)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="That attendance was just recorded already.")
    db.refresh(record)
    return {
        "message": "Check-in marked" if body.attendance_type == "check_in" else "Check-out marked",
        "id": record.id,
    }


@router.get("/my-attendance", response_model=dict)
def get_my_admin_attendance(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Admin fetches their own attendance history."""
    if getattr(current_user, "is_superadmin", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Superadmins do not have personal attendance records.",
        )

    total = db.query(AdminAttendance).filter(AdminAttendance.admin_id == current_user.id).count()
    records = (
        db.query(AdminAttendance)
        .filter(AdminAttendance.admin_id == current_user.id)
        .order_by(AdminAttendance.marked_at.desc())
        .offset(skip)
        .limit(limit)
        .all()
    )
    all_marked_at = (
        db.query(AdminAttendance.marked_at)
        .filter(AdminAttendance.admin_id == current_user.id)
        .all()
    )
    job_names = _admin_attendance_job_names(db, records)
    return {
        "total": total,
        "completion": build_attendance_completion(
            current_user.created_at,
            [row.marked_at for row in all_marked_at],
        ),
        "records": [
            _serialize_admin_attendance(r, current_user.email, job_names) for r in records
        ],
    }


@router.get("/all-attendance", response_model=dict)
def get_all_admin_attendance(
    admin_id: Optional[int] = Query(None, gt=0),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    time_from: Annotated[time | None, Query()] = None,
    time_to: Annotated[time | None, Query()] = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Superadmin: view all admin attendance records."""
    if not is_manager(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Superadmin only")

    query = db.query(AdminAttendance)
    ids = supervisor_ids(db, current_user)
    if ids is not None:
        query = query.filter(AdminAttendance.admin_id.in_(ids))
    if admin_id is not None:
        query = query.filter(AdminAttendance.admin_id == admin_id)
    if date_from:
        query = query.filter(AdminAttendance.marked_at >= ist_midnight(date_from))
    if date_to:
        query = query.filter(AdminAttendance.marked_at < ist_midnight(date_to + timedelta(days=1)))

    admin_query = db.query(User).filter(User.is_superadmin.is_(False))
    if ids is not None:
        admin_query = admin_query.filter(User.id.in_(ids))
    if admin_id is not None:
        admin_query = admin_query.filter(User.id == admin_id)
    admins = admin_query.all()

    query = filter_attendance_time(query, AdminAttendance.marked_at, time_from, time_to)
    total = query.count()
    records = query.order_by(AdminAttendance.marked_at.desc()).offset(skip).limit(limit).all()

    record_admin_ids = {r.admin_id for r in records}
    admin_emails = {
        admin.id: admin.email
        for admin in db.query(User.id, User.email).filter(User.id.in_(record_admin_ids)).all()
    } if record_admin_ids else {}

    job_names = _admin_attendance_job_names(db, records)
    return {
        "total": total,
        "skip": skip,
        "limit": limit,
        "completion_summary": _admin_completion_summary(db, admins),
        "rostered": _roster_for_day(db, [], admins, date_from)["supervisors"] if date_from and date_from == date_to else None,
        "records": [
            _serialize_admin_attendance(
                r, admin_emails.get(r.admin_id, f"admin#{r.admin_id}"), job_names
            )
            for r in records
        ],
    }
