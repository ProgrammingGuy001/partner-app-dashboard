from app.utils.admin_scope import supervisor_ids, actor_scope_id, require_supervisor, is_manager
from app.services.odoo_service import OdooService
import logging
from datetime import datetime
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.crud.ip import assign_ip, unassign_ip
from app.crud.checklist import (
    checklist_items_pending,
    get_job_type_checklist_ids,
    sync_job_checklists,
    validate_checklist_ids,
)
from app.model.ip import IPAdminAssignment, ip
from app.model.job import (
    ChecklistItem,
    Customer,
    Job,
    JobChecklist,
    JobChecklistItemStatus,
    JobRate,
)
from app.model.attendance import DailyAttendance
from app.model.invoice_request import InvoiceRequest
from app.model.job_active_day import JobActiveDay
from app.model.job_status_log import JobStatusLog
from app.model.media_document import MediaDocument
from app.model.admin_attendance import AdminAttendance
from app.model.otp_session import OTPSession
from app.model.roster import JobRosterEntry, RosterClearedSlot, SupervisorRosterEntry, RosterVisit
from app.model.site_grn import SiteGRN
from app.model.user import User
from app.utils.geo import pin_job_from_pincode
from app.schemas.job import JobCreate, JobUpdate, validate_job_slot
from app.utils.attendance_policy import now_ist
from app.utils.job_documents import (
    closure_documents,
    describe_closure_documents,
    document_label,
    normalize_job_type,
    site_report_slot,
)
from app.utils.ip_assignment import is_admin_allowed_for_ip

logger = logging.getLogger(__name__)

JOB_LOAD_OPTIONS = (
    selectinload(Job.assigned_ip),
    selectinload(Job.customer),
    selectinload(Job.job_rate),
    selectinload(Job.job_checklists),
    selectinload(Job.user),
)


STATUS_WORDS = {
    "created": "not started",
    "in_progress": "working",
    "paused": "paused",
    "completed": "done",
    "pending_approval": "waiting for approval",
    "creation_rejected": "not approved",
}


def _status_word(status: str | None) -> str:
    return STATUS_WORDS.get(status or "", "unknown")


def _resolve_rate_card(db: Session, job_rate_id: int) -> JobRate:
    """A picked rate card overrides whatever type/rate the client typed in."""
    rate_card = db.get(JobRate, job_rate_id)
    if not rate_card:
        raise HTTPException(status_code=404, detail="We could not find that rate card.")
    return rate_card


def _normalise_phone(value: str | None) -> str | None:
    """Store customer phones the way the rest of the app does: 12 digits, 91-prefixed.

    ponytail: best effort — anything that isn't recognisably an Indian mobile is kept
              verbatim rather than rejected. A CRM lead with a junk phone still becomes
              a job; losing the job over a typo'd number is worse than storing the typo.
    """
    if value is None:
        return None
    digits = "".join(c for c in value if c.isdigit())
    if len(digits) == 10:
        return "91" + digits
    if len(digits) == 11 and digits.startswith("0"):
        return "91" + digits[1:]
    if len(digits) == 12 and digits.startswith("91"):
        return digits
    return value.strip() or None


def _upsert_customer(
    db: Session,
    *,
    customer_name: str | None,
    customer_phone: str | None,
    address_line_1: str | None,
    address_line_2: str | None,
    city: str | None,
    state: str | None,
    pincode: int | None,
    existing_customer: Customer | None = None,
) -> Customer | None:
    if (
        customer_name is None
        and customer_phone is None
        and address_line_1 is None
        and address_line_2 is None
        and city is None
        and state is None
        and pincode is None
    ):
        return existing_customer

    customer_phone = _normalise_phone(customer_phone)

    customer = existing_customer
    if customer is None:
        customer = Customer(
            name=customer_name or "Unknown",
            phone_number=customer_phone,
            address_line_1=address_line_1,
            address_line_2=address_line_2,
            city=city,
            state=state,
            pincode=pincode,
        )
        db.add(customer)
        db.flush()
        return customer

    if customer_name is not None:
        customer.name = customer_name
    if customer_phone is not None:
        customer.phone_number = customer_phone
    if address_line_1 is not None:
        customer.address_line_1 = address_line_1
    if address_line_2 is not None:
        customer.address_line_2 = address_line_2
    if city is not None:
        customer.city = city
    if state is not None:
        customer.state = state
    if pincode is not None:
        customer.pincode = pincode
    return customer


def _get_customer_by_id(db: Session, customer_id: int, actor: User | None = None) -> Customer:
    """A customer by id. Anyone but a global admin only reaches customers of jobs in their scope."""
    query = db.query(Customer).filter(Customer.id == customer_id)
    scope = supervisor_ids(db, actor) if actor is not None else None
    if scope is not None:
        query = query.filter(
            Customer.id.in_(db.query(Job.customer_id).filter(Job.admin_assigned.in_(scope)))
        )
    customer = query.first()
    if not customer:
        raise HTTPException(status_code=404, detail="We could not find that customer.")
    return customer


def _lock_job(db: Session, job_id: int) -> None:
    """Lock the job row and refresh it, so concurrent status changes run one at a time.

    No-op on SQLite. populate_existing makes the status read after this lock fresh.
    """
    db.execute(
        select(Job)
        .where(Job.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()


def require_open(job: Job) -> Job:
    """Completed jobs are read-only for everyone."""
    if job.status == "completed":
        raise HTTPException(status_code=409, detail="This job is closed.")
    return job


def get_job_by_id(db: Session, job_id: int, user_id: int = None):
    """Get a job by ID with authorization checks."""
    try:
        job = db.scalars(
            select(Job).options(*JOB_LOAD_OPTIONS).where(Job.id == job_id)
        ).first()
        if not job:
            raise HTTPException(
                status_code=404, detail="We could not find that job."
            )
        actor = db.get(User, user_id) if user_id is not None else None
        allowed = supervisor_ids(db, actor) if actor else ([user_id] if user_id is not None else None)
        if allowed is not None and job.user_id not in allowed:
            raise HTTPException(
                status_code=403, detail="This job is not on your list."
            )
        return job
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Database error")
        raise HTTPException(
            status_code=500, detail="Could not complete the request. Try again."
        ) from e


def get_all_jobs(
    db: Session,
    skip: int = 0,
    limit: int = 100,
    status: str = None,
    job_type: str = None,
    search: str = None,
    user_id: int = None,
    admin_id: int = None,
):
    """Get jobs with optional filtering."""
    try:
        stmt = select(Job).options(*JOB_LOAD_OPTIONS)
        if user_id is not None:
            actor = db.get(User, user_id)
            allowed = supervisor_ids(db, actor) if actor else [user_id]
            if allowed is not None:
                stmt = stmt.where(Job.user_id.in_(allowed))
        if status:
            stmt = stmt.where(Job.status == status)
        else:
            stmt = stmt.where(
                Job.status.notin_(["pending_approval", "creation_rejected"])
            )
        if job_type:
            stmt = stmt.where(Job.job_type == job_type)
        if search:
            search_pattern = f"%{search.strip()}%"
            stmt = stmt.join(Job.customer).where(
                or_(
                    Customer.name.ilike(search_pattern),
                    Customer.city.ilike(search_pattern),
                )
            )
        stmt = (
            stmt.order_by(Job.created_at.desc(), Job.id.desc())
            .offset(skip)
            .limit(limit)
        )
        return db.scalars(stmt).unique().all()
    except Exception as e:
        logger.exception("Database error")
        raise HTTPException(
            status_code=500, detail="Could not complete the request. Try again."
        ) from e


def get_jobs_for_ip(db: Session, ip_id: int, skip: int = 0, limit: int = 100):
    """Return jobs assigned to a specific IP with related entities eager-loaded."""
    try:
        stmt = (
            select(Job)
            .options(*JOB_LOAD_OPTIONS)
            .where(
                or_(
                    Job.assigned_ip_id == ip_id,
                    # Same rule get_ip_job_by_id grants read access by.
                    and_(
                        Job.status != "completed",
                        Job.id.in_(
                            select(JobRosterEntry.job_id).where(
                                JobRosterEntry.ip_user_id == ip_id,
                                JobRosterEntry.work_date >= now_ist().date(),
                            )
                        ),
                    ),
                )
            )
            .order_by(Job.created_at.desc(), Job.id.desc())
            .offset(skip)
            .limit(limit)
        )
        return db.scalars(stmt).unique().all()
    except Exception as e:
        logger.exception("Database error")
        raise HTTPException(
            status_code=500, detail="Could not complete the request. Try again."
        ) from e


def get_ip_job_by_id(
    db: Session,
    job_id: int,
    ip_id: int,
    *,
    allow_roster: bool = True,
    mutating: bool = False,
):
    """Get a job assigned directly to this IP, or rostered to them from today on.

    Reading follows any roster row dated today or later while the job is open, so a
    removed installer with only an old row loses access. Changing things (mutating)
    needs the assignment or a roster row for today.
    """
    try:
        ownership = Job.assigned_ip_id == ip_id
        if allow_roster:
            today = now_ist().date()
            roster = select(JobRosterEntry.job_id).where(
                JobRosterEntry.ip_user_id == ip_id,
                JobRosterEntry.work_date == today
                if mutating
                else JobRosterEntry.work_date >= today,
            )
            if not mutating:
                roster = roster.where(
                    JobRosterEntry.job_id.in_(
                        select(Job.id).where(Job.status != "completed")
                    )
                )
            ownership = or_(ownership, Job.id.in_(roster))
        stmt = (
            select(Job)
            .options(*JOB_LOAD_OPTIONS)
            .where(
                Job.id == job_id,
                ownership,
            )
        )
        job = db.scalars(stmt).first()
        if not job:
            raise HTTPException(
                status_code=404,
                detail="We could not find this job on your list.",
            )
        if mutating:
            require_open(job)
        return job
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Database error")
        raise HTTPException(
            status_code=500, detail="Could not complete the request. Try again."
        ) from e


def _validate_supervisor(db: Session, admin_id: int | None) -> None:
    """A job's supervisor must be a live, approved admin. Superadmins don't run sites."""
    if admin_id is None:
        return
    supervisor = db.query(User).filter(User.id == admin_id).first()
    if not supervisor:
        raise HTTPException(
            status_code=404, detail="We could not find that supervisor."
        )
    if is_manager(supervisor):
        raise HTTPException(
            status_code=400, detail="A superadmin cannot be assigned as supervisor"
        )
    if not supervisor.is_active or not supervisor.is_approved:
        raise HTTPException(
            status_code=400,
            detail="That supervisor is not active or not approved yet.",
        )


def _validate_ip_for_supervisor(
    db: Session, ip_id: int, supervisor_id: int | None
) -> ip:
    ip_user = db.get(ip, ip_id)
    if not ip_user:
        raise HTTPException(status_code=404, detail="We could not find that installer.")
    if not ip_user.is_id_verified:
        raise HTTPException(status_code=400, detail="That installer's ID is not approved yet.")
    if supervisor_id is None or not is_admin_allowed_for_ip(db, ip_id, supervisor_id):
        raise HTTPException(
            status_code=403,
            detail="This installer is not linked to the job's supervisor. Link them in Who works where first.",
        )
    return ip_user


def _resolve_external_ip(
    db: Session,
    details: dict,
    supervisor_id: int | None,
    *,
    is_superadmin: bool,
) -> ip:
    if not is_superadmin:
        raise HTTPException(
            status_code=403, detail="Only a superadmin can add an external IP"
        )
    if supervisor_id is None:
        raise HTTPException(
            status_code=400, detail="Select a supervisor before adding an external IP"
        )

    ip_user = db.query(ip).filter(ip.phone_number == details["phone_number"]).first()
    if ip_user and ip_user.is_internal:
        raise HTTPException(
            status_code=409,
            detail="This contact number belongs to an internal IP. Select them from the list.",
        )

    first_name, _, last_name = details["name"].partition(" ")
    if ip_user is None:
        ip_user = ip(
            phone_number=details["phone_number"],
            first_name=first_name,
            last_name=last_name,
            city="",
            is_internal=False,
            is_id_verified=True,
        )
        db.add(ip_user)
        db.flush()
    else:
        ip_user.first_name = first_name
        ip_user.last_name = last_name
        ip_user.is_id_verified = True

    if not db.query(IPAdminAssignment.id).filter_by(
        ip_id=ip_user.id, admin_id=supervisor_id
    ).first():
        db.add(IPAdminAssignment(ip_id=ip_user.id, admin_id=supervisor_id))
        db.flush()
    return ip_user


def _drop_stale_roster_entries(
    db: Session, job_id: int, keep_ip_id: int | None
) -> None:
    """Remove future visits when a supervisor/lifecycle change invalidates them."""
    stale = db.query(JobRosterEntry).filter(
        JobRosterEntry.visit_id.is_(None),
        JobRosterEntry.job_id == job_id,
        JobRosterEntry.work_date >= now_ist().date(),
    )
    if keep_ip_id is not None:
        stale = stale.filter(JobRosterEntry.ip_user_id != keep_ip_id)
    stale_entries = stale.all()
    stale_ids = [entry.id for entry in stale_entries]
    if (
        stale_ids
        and db.query(DailyAttendance.id)
        .filter(DailyAttendance.roster_entry_id.in_(stale_ids))
        .first()
    ):
        raise HTTPException(
            status_code=409,
            detail="The IP cannot be changed after attendance exists for today's roster",
        )
    for entry in stale_entries:
        db.delete(entry)


def create_job(db: Session, job: JobCreate, user_id: int, is_superadmin: bool = False):
    """Create a job draft; regular admins require superadmin approval before it becomes active."""
    try:
        if job.crm_lead_id is not None:
            OdooService.lookup_crm_lead(job.crm_lead_id)
        supervisor_id = job.admin_assigned if is_superadmin else user_id
        if is_superadmin and supervisor_id is None:
            raise HTTPException(
                status_code=400, detail="Select a supervisor for the job"
            )
        actor = db.get(User, user_id)
        if actor:
            require_supervisor(db, actor, supervisor_id)
        _validate_supervisor(db, supervisor_id)
        assigned_ip_id = job.assigned_ip_id
        if job.external_ip is not None:
            assigned_ip_id = _resolve_external_ip(
                db,
                job.external_ip.model_dump(),
                supervisor_id,
                is_superadmin=is_superadmin,
            ).id
        if assigned_ip_id:
            _validate_ip_for_supervisor(db, assigned_ip_id, supervisor_id)

        job_data = job.model_dump()
        job_data.pop("external_ip", None)
        job_data["assigned_ip_id"] = assigned_ip_id
        posted_checklist_ids = job_data.pop("checklist_ids", None)
        job_data.pop("checklist_id", None)
        job_data.pop("user_id", None)

        customer_id = job_data.pop("customer_id", None)
        if customer_id is not None:
            customer = _get_customer_by_id(db, customer_id, actor)
            # Ignore free-text customer payload when an explicit customer_id is supplied.
            job_data.pop("customer_name", None)
            job_data.pop("customer_phone", None)
            job_data.pop("address_line_1", None)
            job_data.pop("address_line_2", None)
            job_data.pop("city", None)
            job_data.pop("state", None)
            job_data.pop("pincode", None)
        else:
            customer = _upsert_customer(
                db,
                customer_name=job_data.pop("customer_name", None),
                customer_phone=job_data.pop("customer_phone", None),
                address_line_1=job_data.pop("address_line_1", None),
                address_line_2=job_data.pop("address_line_2", None),
                city=job_data.pop("city", None),
                state=job_data.pop("state", None),
                pincode=job_data.pop("pincode", None),
            )

        job_rate_id = job_data.pop("job_rate_id", None)
        job_type = job_data.pop("type", None)
        job_rate_val = job_data.pop("rate", None)
        if not is_superadmin:
            # Supervisors get rates from a rate card only; the manager sees it at approval.
            if job_rate_id is None:
                raise HTTPException(
                    status_code=422, detail="Choose a rate card for this job."
                )
            job_rate_val = None
        elif job_rate_id is None and job_rate_val is None:
            raise HTTPException(
                status_code=422, detail="Choose a rate card or type a rate."
            )
        job_data.pop("status", None)

        if job_rate_id is not None:
            # Copy-on-write: later edits to the card must not rewrite historical jobs.
            rate_card = _resolve_rate_card(db, job_rate_id)
            job_type = rate_card.job_type_name
            job_rate_val = rate_card.base_rate
        # The slot rule follows the type that is actually saved, which a rate card may
        # have changed from the one posted. A drawing is optional for every type.
        try:
            validate_job_slot(job_type, job.slot_start, job.slot_end)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        checklist_ids = get_job_type_checklist_ids(db, job_type)
        # Backward compatibility until each job type has been configured. Once a
        # type mapping exists, the client can no longer override it per job.
        if not checklist_ids and posted_checklist_ids:
            checklist_ids = validate_checklist_ids(db, posted_checklist_ids)

        # Only a superadmin sets an incentive; anyone else's value is discarded.
        incentive = job_data.pop("incentive", Decimal("0.00"))
        if not is_superadmin:
            incentive = Decimal("0.00")

        initial_status = "created" if is_superadmin else "pending_approval"

        latitude = job_data.pop("latitude", None)
        longitude = job_data.pop("longitude", None)
        geofence_radius = job_data.pop("geofence_radius", None)

        db_job = Job(
            crm_lead_id=job_data.pop("crm_lead_id", None),
            customer_id=customer.id if customer else None,
            assigned_ip_id=job_data.pop("assigned_ip_id", None),
            status=initial_status,
            delivery_date=job_data.pop("delivery_date", None),
            incentive=incentive,
            job_rate_id=job_rate_id,
            job_type=job_type,
            rate_amount=job_rate_val,
            area=job_data.pop("size", None),
            admin_assigned=supervisor_id,
            start_date=job_data.pop("start_date", None),
            latitude=latitude,
            longitude=longitude,
            geofence_radius=geofence_radius,
            sales_order=job_data.pop("sales_order", None),
            drawing_document_link=job_data.pop("drawing_document_link", None),
            slot_start=job_data.pop("slot_start", None),
            slot_end=job_data.pop("slot_end", None),
        )
        db.add(db_job)
        db.flush()

        for checklist_id in checklist_ids or []:
            db.add(JobChecklist(job_id=db_job.id, checklist_id=checklist_id))

        pin_job_from_pincode(db_job, customer.pincode if customer else None)

        log_status = "created" if initial_status == "created" else "pending_approval"
        log_notes = (
            "Job created"
            if initial_status == "created"
            else "Job submitted for superadmin approval"
        )
        db.add(
            JobStatusLog(
                job_id=db_job.id,
                status=log_status,
                created_at=datetime.utcnow(),
                notes=log_notes,
                actor_type="admin",
                actor_id=user_id,
            )
        )

        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error creating job")
        raise HTTPException(status_code=500, detail="Could not create the job.") from e


def update_job(
    db: Session,
    job_id: int,
    job_update: JobUpdate,
    admin_id: int = None,
    is_superadmin: bool = False,
):
    """Update job details, customer, and manual type/rate fields."""
    try:
        db_job = get_job_by_id(db, job_id, user_id=actor_scope_id(db, admin_id, is_superadmin))
        require_open(db_job)

        update_data = job_update.model_dump(exclude_unset=True)
        if "status" in update_data:
            if update_data.pop("status") != db_job.status:
                raise HTTPException(
                    status_code=422,
                    detail="Use Start, Pause or Close to change the status.",
                )
        external_ip = update_data.pop("external_ip", None)
        if external_ip is not None and not is_superadmin:
            raise HTTPException(
                status_code=403, detail="Only a superadmin can add an external IP"
            )

        if not is_superadmin:
            update_data.pop("admin_assigned", None)
        new_supervisor_id = update_data.get("admin_assigned", db_job.admin_assigned)
        if "admin_assigned" in update_data:
            _validate_supervisor(db, new_supervisor_id)
            if new_supervisor_id != db_job.admin_assigned:
                installers = db.query(JobRosterEntry.ip_user_id).filter(
                    JobRosterEntry.job_id == job_id, JobRosterEntry.visit_id.isnot(None),
                    JobRosterEntry.work_date >= now_ist().date(),
                ).distinct()
                if any(not is_admin_allowed_for_ip(db, uid, new_supervisor_id) for uid, in installers):
                    raise HTTPException(409, "Link scheduled installers to the new supervisor or update their visits first.")
            if db_job.assigned_ip_id and not is_admin_allowed_for_ip(
                db, db_job.assigned_ip_id, new_supervisor_id
            ):
                if db_job.status == "in_progress":
                    unassign_ip(
                        db,
                        db_job.assigned_ip_id,
                        admin_id,
                        is_superadmin,
                        commit=False,
                        excluding_job_id=job_id,
                    )
                _drop_stale_roster_entries(db, job_id, keep_ip_id=None)
                db_job.assigned_ip_id = None

        if external_ip is not None:
            update_data["assigned_ip_id"] = _resolve_external_ip(
                db,
                external_ip,
                new_supervisor_id,
                is_superadmin=is_superadmin,
            ).id

        if "assigned_ip_id" in update_data:
            new_ip_id = update_data["assigned_ip_id"]
            old_ip_id = db_job.assigned_ip_id
            if new_ip_id:
                _validate_ip_for_supervisor(
                    db,
                    new_ip_id,
                    new_supervisor_id,
                )
            # Dated roster rows are actual visits and may intentionally name another
            # IP for a one-day swap, so changing the default IP must not erase them.
            if db_job.status == "in_progress" and new_ip_id != old_ip_id:
                if old_ip_id:
                    unassign_ip(
                        db,
                        old_ip_id,
                        admin_id,
                        is_superadmin,
                        commit=False,
                        excluding_job_id=job_id,
                    )
                if new_ip_id:
                    assign_ip(db, new_ip_id, admin_id, is_superadmin, commit=False)
            db_job.assigned_ip_id = new_ip_id

        update_data.pop("checklist_ids", None)

        customer_id_provided = "customer_id" in update_data
        customer_id = update_data.pop("customer_id", None)
        customer_updates = {
            field: update_data.pop(field, None)
            for field in (
                "customer_name",
                "customer_phone",
                "address_line_1",
                "address_line_2",
                "city",
                "state",
                "pincode",
            )
        }
        if customer_id_provided:
            customer = _get_customer_by_id(db, customer_id, db.get(User, admin_id) if admin_id else None) if customer_id is not None else None
            db_job.customer_id = customer.id if customer else None
            if is_superadmin and customer:
                _upsert_customer(db, existing_customer=customer, **customer_updates)
        else:
            customer = _upsert_customer(
                db,
                existing_customer=db_job.customer,
                **customer_updates,
            )
            if customer:
                db_job.customer_id = customer.id

        previous_job_type = db_job.job_type
        job_rate_id = update_data.pop("job_rate_id", None)
        if job_rate_id is None and not is_superadmin and (
            update_data.get("rate") is not None or update_data.get("type") is not None
        ):
            # A typed type or rate would bypass the rate card, so only managers may.
            raise HTTPException(
                status_code=403,
                detail="Only a manager can set a custom rate. Pick a rate card.",
            )
        if job_rate_id is not None:
            # A picked card wins over any manually typed type/rate in the same payload.
            rate_card = _resolve_rate_card(db, job_rate_id)
            db_job.job_rate_id = rate_card.id
            db_job.job_type = rate_card.job_type_name
            db_job.rate_amount = rate_card.base_rate
            update_data.pop("type", None)
            update_data.pop("rate", None)
        else:
            if "type" in update_data:
                db_job.job_type = update_data.pop("type")
            if "rate" in update_data:
                db_job.rate_amount = update_data.pop("rate")

        if db_job.job_type != previous_job_type:
            checklist_ids = get_job_type_checklist_ids(db, db_job.job_type)
            if checklist_ids:
                sync_job_checklists(db, db_job, checklist_ids)

        if "size" in update_data:
            db_job.area = update_data.pop("size")

        if not is_superadmin:
            # Rate card aside, an incentive is a superadmin call.
            update_data.pop("incentive", None)

        # Keep legacy jobs editable without requiring unrelated scheduling changes.
        # Any explicit type/rate-card/slot edit must still validate the merged slot.
        if {"type", "job_rate_id", "slot_start", "slot_end"} & job_update.model_fields_set:
            try:
                validate_job_slot(
                    db_job.job_type,
                    update_data.get("slot_start", db_job.slot_start),
                    update_data.get("slot_end", db_job.slot_end),
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

        field_map = {
            "admin_assigned": "admin_assigned",
            "start_date": "start_date",
            "delivery_date": "delivery_date",
            "latitude": "latitude",
            "longitude": "longitude",
            "geofence_radius": "geofence_radius",
            "incentive": "incentive",
            "sales_order": "sales_order",
            "drawing_document_link": "drawing_document_link",
            "slot_start": "slot_start",
            "slot_end": "slot_end",
        }
        for source, target in field_map.items():
            if source in update_data:
                setattr(db_job, target, update_data[source])

        pin_job_from_pincode(db_job, db_job.customer.pincode if db_job.customer else None)
        if db_job.status == "creation_rejected" and not is_superadmin:
            # A supervisor fixing a rejected job sends it back for approval.
            db_job.status = "pending_approval"
            db.add(JobStatusLog(
                job_id=job_id, status="pending_approval", created_at=datetime.utcnow(),
                notes="Sent again for approval", actor_type="admin", actor_id=admin_id,
            ))
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error updating job")
        raise HTTPException(status_code=500, detail="Could not update the job.") from e


def delete_job(
    db: Session, job_id: int, admin_id: int = None, is_superadmin: bool = False
):
    """Delete a job and related runtime mappings."""
    try:
        db_job = get_job_by_id(db, job_id, user_id=actor_scope_id(db, admin_id, is_superadmin))

        # Recorded work (attendance, GRN, invoice, ticked checklist items) is evidence:
        # refuse with a reason instead of letting Postgres fail on the foreign key.
        has_work = any(
            db.query(model.id).filter(model.job_id == job_id).first()
            for model in (DailyAttendance, InvoiceRequest, SiteGRN, JobChecklistItemStatus)
        )
        if db_job.status not in {"pending_approval", "created", "creation_rejected"} or has_work:
            raise HTTPException(
                status_code=409,
                detail="This job has work recorded. Close it instead.",
            )

        if db_job.assigned_ip_id:
            unassign_ip(
                db,
                db_job.assigned_ip_id,
                admin_id,
                is_superadmin,
                commit=False,
                excluding_job_id=job_id,
            )

        db.query(SupervisorRosterEntry).filter(SupervisorRosterEntry.job_id == job_id).delete(synchronize_session=False)
        db.query(JobChecklist).filter(JobChecklist.job_id == job_id).delete(
            synchronize_session=False
        )
        db.query(JobStatusLog).filter(JobStatusLog.job_id == job_id).delete(
            synchronize_session=False
        )
        # job_roster_entries.job_id has no ON DELETE CASCADE, so the rows have to go
        # first or Postgres refuses the delete outright.
        db.query(JobRosterEntry).filter(JobRosterEntry.job_id == job_id).delete(
            synchronize_session=False
        )
        db.query(RosterVisit).filter_by(job_id=job_id).delete(synchronize_session=False)
        # Rows without ON DELETE CASCADE that still point at the job.
        db.query(RosterClearedSlot).filter_by(job_id=job_id).delete(synchronize_session=False)
        db.query(JobActiveDay).filter_by(job_id=job_id).delete(synchronize_session=False)
        db.query(MediaDocument).filter(
            MediaDocument.owner_type == "job_completion", MediaDocument.owner_id == job_id
        ).delete(synchronize_session=False)
        # A supervisor's presence mark outlives the job; it just stops naming it.
        db.query(AdminAttendance).filter_by(matched_job_id=job_id).update(
            {"matched_job_id": None}, synchronize_session=False
        )
        db.query(OTPSession).filter_by(job_id=job_id).update(
            {"job_id": None}, synchronize_session=False
        )
        db.delete(db_job)
        db.commit()
        return {"message": "Job deleted successfully"}
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error deleting job")
        raise HTTPException(status_code=500, detail="Could not delete the job.") from e


def has_supervisor_roster(db: Session, job_id: int) -> bool:
    """A rostered supervisor visit can stand in for an IP when starting a job."""
    return (
        db.query(SupervisorRosterEntry.id)
        .filter(SupervisorRosterEntry.job_id == job_id)
        .first()
        is not None
    )


def validate_job_start(
    db: Session,
    job_id: int,
    admin_id: int = None,
    is_superadmin: bool = False,
    ip_id: int = None,
):
    """Validate start preconditions before state changes."""
    # An IP may start the job they are on, same as its supervisor. Scoping is the only
    # difference: their own assignment (direct or via the day's roster) instead of the
    # admin ownership check.
    _lock_job(db, job_id)
    db_job = (
        get_ip_job_by_id(db, job_id, ip_id, mutating=True)
        if ip_id is not None
        else get_job_by_id(db, job_id, user_id=actor_scope_id(db, admin_id, is_superadmin))
    )

    if db_job.status == "pending_approval":
        raise HTTPException(
            status_code=400,
            detail="This job is waiting for approval and cannot be started yet.",
        )
    if db_job.status not in {"created", "paused", "in_progress"}:
        raise HTTPException(
            status_code=400,
            detail=f"This job cannot be started because it is {_status_word(db_job.status)}.",
        )

    if not db_job.assigned_ip_id and not has_supervisor_roster(db, job_id) and not db.query(JobRosterEntry.id).filter_by(
        job_id=job_id, work_date=now_ist().date()
    ).first():
        raise HTTPException(
            status_code=400,
            detail="Add an installer or schedule a supervisor visit before starting this job.",
        )
    # No GRN prerequisite on start: receiving the material is the grn job's own work,
    # so it is only checked at completion.
    return db_job


def start_job(
    db: Session,
    job_id: int,
    admin_id: int = None,
    is_superadmin: bool = False,
    notes: str = None,
    ip_id: int = None,
):
    """Start or resume a job, or start it again for a new day. Records the day's start."""
    try:
        db_job = validate_job_start(
            db, job_id, admin_id=admin_id, is_superadmin=is_superadmin, ip_id=ip_id
        )
        prev_status = db_job.status
        today = now_ist().date()
        if prev_status == "in_progress" and db_job.started_on == today:
            return db_job

        if prev_status != "in_progress" and db_job.assigned_ip_id:
            # An IP starting their own job is already scoped by get_ip_job_by_id, so the
            # admin-to-IP allow-list check does not apply to them.
            assign_ip(
                db,
                db_job.assigned_ip_id,
                admin_id,
                is_superadmin or ip_id is not None,
                commit=False,
            )
        db_job.status = "in_progress"
        db_job.started_on = today
        if admin_id is not None and not db.query(JobActiveDay.id).filter_by(
            job_id=job_id, work_date=today
        ).first():
            db.add(JobActiveDay(job_id=job_id, work_date=today, supervisor_id=admin_id))
        note = notes or (
            "Started for today"
            if prev_status == "in_progress"
            else "Job resumed" if prev_status == "paused" else "Job started"
        )
        # Warned, not blocked: checklist mapping is admin setup the field can't fix.
        if not db.query(JobChecklist.id).filter(JobChecklist.job_id == job_id).first():
            note += " (warning: no checklist mapped for this job type)"
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="in_progress",
                created_at=datetime.utcnow(),
                notes=note,
                actor_type="ip" if ip_id is not None else "admin",
                actor_id=ip_id if ip_id is not None else admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error starting job")
        raise HTTPException(status_code=500, detail="Could not start the job.") from e


def count_man_days(db: Session, job_id: int) -> int:
    """Distinct (day, installer) with a check-in on a day a supervisor started the job."""
    # Distinct pairs counted in Python: SQLite cannot count a distinct tuple.
    pairs = (
        db.query(DailyAttendance.attendance_date, DailyAttendance.ip_user_id)
        .join(
            JobActiveDay,
            and_(
                JobActiveDay.job_id == DailyAttendance.job_id,
                JobActiveDay.work_date == DailyAttendance.attendance_date,
            ),
        )
        .filter(
            DailyAttendance.job_id == job_id,
            DailyAttendance.attendance_type == "check_in",
            DailyAttendance.ip_user_id.isnot(None),
        )
        .distinct()
        .all()
    )
    return len(pairs)


def start_jobs_today(db: Session, actor: User, job_ids: list[int] | None = None) -> dict:
    """Start several jobs for today with one action. One failure never stops the rest.

    job_ids=None means every job in the actor's scope that is waiting for today's start.
    """
    today = now_ist().date()
    scope = supervisor_ids(db, actor)
    query = db.query(Job).filter(Job.status.in_(("created", "in_progress", "paused")))
    if scope is not None:
        query = query.filter(Job.admin_assigned.in_(scope))
    if job_ids is not None:
        query = query.filter(Job.id.in_(job_ids))
    jobs = [
        job for job in query.order_by(Job.id).all()
        if not (job.status == "in_progress" and job.started_on == today)
    ]
    started, skipped = [], []
    for job in jobs:
        entry = {"id": job.id, "name": job.name or f"Job #{job.id}"}
        try:
            start_job(db, job.id, admin_id=actor.id, is_superadmin=is_manager(actor))
            started.append(entry)
        except HTTPException as exc:
            db.rollback()
            skipped.append({**entry, "reason": str(exc.detail)})
    if job_ids is not None:
        # Asked for by id but not startable: say why instead of dropping them silently.
        seen = {item["id"] for item in (*started, *skipped)}
        for job in db.query(Job).filter(Job.id.in_(job_ids)).all():
            if job.id in seen:
                continue
            name = job.name or f"Job #{job.id}"
            if scope is not None and job.admin_assigned not in scope:
                skipped.append({"id": job.id, "name": name, "reason": "This job is not on your list."})
            elif job.status == "in_progress" and job.started_on == today:
                skipped.append({"id": job.id, "name": name, "reason": "Already started today."})
            else:
                skipped.append({"id": job.id, "name": name, "reason": f"This job is {_status_word(job.status)}."})
    return {"started": started, "skipped": skipped}


def job_summary_counts(db: Session, actor: User) -> dict:
    """True counts by stage for the jobs the actor can see (rejected jobs are left out)."""
    query = db.query(Job.status, func.count(Job.id)).group_by(Job.status)
    scope = supervisor_ids(db, actor)
    if scope is not None:
        query = query.filter(Job.admin_assigned.in_(scope))
    by_status = dict(query.all())
    counts = {
        "not_started": by_status.get("created", 0),
        "working": by_status.get("in_progress", 0),
        "paused": by_status.get("paused", 0),
        "done": by_status.get("completed", 0),
        "waiting_approval": by_status.get("pending_approval", 0),
    }
    return {**counts, "total": sum(counts.values())}


def attach_rejection_reasons(db: Session, jobs) -> None:
    """Set job.rejection_reason (latest rejection note) on rejected jobs, None elsewhere."""
    rejected = [job.id for job in jobs if job.status == "creation_rejected"]
    reasons: dict[int, str] = {}
    if rejected:
        for job_id, notes in (
            db.query(JobStatusLog.job_id, JobStatusLog.notes)
            .filter(JobStatusLog.job_id.in_(rejected), JobStatusLog.status == "creation_rejected")
            .order_by(JobStatusLog.created_at, JobStatusLog.id)
        ):
            reasons[job_id] = notes
    for job in jobs:
        job.rejection_reason = reasons.get(job.id)


def pause_overnight_jobs(db: Session) -> int:
    """Stop yesterday's work without removing any planned visits."""
    today = now_ist().date()
    jobs = db.query(Job).filter(
        Job.status == "in_progress",
        or_(Job.started_on.is_(None), Job.started_on < today),
    ).order_by(Job.id).with_for_update().all()
    for job in jobs:
        job.status = "paused"
        db.add(JobStatusLog(job_id=job.id, status="paused", actor_type="system",
                            notes="Automatically paused at midnight IST"))
    db.flush()
    for worker_id in sorted({job.assigned_ip_id for job in jobs if job.assigned_ip_id is not None}):
        unassign_ip(db, worker_id, admin_id=None, is_superadmin=True, commit=False)
    db.commit()
    return len(jobs)


def pause_job_today(db: Session, job: Job, admin_id: int | None) -> Job:
    """Skip this site today only: drop today's installer and supervisor roster rows.

    The job keeps its status and installer, so tomorrow's roster is untouched and the
    attendance page stops expecting anyone here today.
    """
    _lock_job(db, job.id)
    today = now_ist().date()
    if job.status not in {"created", "in_progress", "paused"}:
        raise HTTPException(status_code=409, detail="Only a job that is not started, working or paused can be paused for today.")
    today_rows = db.query(JobRosterEntry).filter(
        JobRosterEntry.job_id == job.id, JobRosterEntry.work_date == today
    )
    # Attendance counts whether or not it hangs off a schedule row (direct assignment).
    if db.query(DailyAttendance.id).filter(
        DailyAttendance.job_id == job.id,
        DailyAttendance.attendance_date == today,
    ).first():
        raise HTTPException(
            status_code=409,
            detail="Someone has already checked in here today, so today cannot be paused.",
        )
    today_rows.delete(synchronize_session=False)
    db.query(SupervisorRosterEntry).filter(
        SupervisorRosterEntry.job_id == job.id, SupervisorRosterEntry.work_date == today
    ).delete(synchronize_session=False)
    db.query(RosterVisit).filter_by(job_id=job.id, work_date=today).delete(synchronize_session=False)
    job.paused_on = today
    db.add(JobStatusLog(
        job_id=job.id, status=job.status, created_at=datetime.utcnow(),
        notes="Paused for today", actor_type="admin", actor_id=admin_id,
    ))
    db.commit()
    db.refresh(job)
    return job


def resume_job_today(db: Session, job: Job, admin_id: int | None) -> Job:
    """Undo a pause for today. Supervisors re-add roster rows by hand."""
    if job.paused_on != now_ist().date():
        return job
    job.paused_on = None
    db.flush()
    db.add(JobStatusLog(
        job_id=job.id, status=job.status, created_at=datetime.utcnow(),
        notes="Pause for today undone", actor_type="admin", actor_id=admin_id,
    ))
    db.commit()
    db.refresh(job)
    return job


def pause_job(
    db: Session,
    job_id: int,
    admin_id: int = None,
    is_superadmin: bool = False,
    notes: str = None,
):
    """Pause a job and unassign its IP."""
    try:
        _lock_job(db, job_id)
        db_job = get_job_by_id(db, job_id, user_id=actor_scope_id(db, admin_id, is_superadmin))
        if db_job.status not in {"created", "in_progress"}:
            raise HTTPException(
                status_code=400,
                detail=f"Only jobs that are not started or working can be paused. This job is {_status_word(db_job.status)}.",
            )

        if db_job.assigned_ip_id:
            unassign_ip(
                db,
                db_job.assigned_ip_id,
                admin_id,
                is_superadmin,
                commit=False,
                excluding_job_id=job_id,
            )

        db_job.status = "paused"
        # Paused jobs stop holding the roster; today's rows stay (attendance may exist).
        for model in (JobRosterEntry, SupervisorRosterEntry, RosterVisit):
            db.query(model).filter(model.job_id == job_id, model.work_date > now_ist().date()).delete(synchronize_session=False)
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="paused",
                created_at=datetime.utcnow(),
                notes=notes or "Job paused",
                actor_type="admin",
                actor_id=admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error pausing job")
        raise HTTPException(status_code=500, detail="Could not pause the job.") from e


def validate_job_completion(
    db: Session,
    job_id: int,
    admin_id: int = None,
    is_superadmin: bool = False,
    handover_document_link: str = None,
    ncr_document_link: str = None,
    project_report_document_link: str = None,
    site_report_document_link: str = None,
):
    """Validate completion before state changes.

    Only the supervisor closes a job, and only with every closure document for its type
    on file. Unapproved checklist items do not block: finish_job records them on the
    status log (see completion_warnings).
    """
    _lock_job(db, job_id)
    db_job = get_job_by_id(db, job_id, user_id=actor_scope_id(db, admin_id, is_superadmin))
    if db_job.status not in {"in_progress", "paused"}:
        raise HTTPException(
            status_code=400,
            detail={
                "created": "Start this job before closing it.",
                "completed": "This job is already closed.",
            }.get(db_job.status, f"This job cannot be closed because it is {_status_word(db_job.status)}."),
        )

    # What closes a job depends on its type: installation files handover, NCR and a
    # project report; a measurement, readiness or validation job files the one report
    # it already produced on site.
    supplied = {
        "handover": handover_document_link or db_job.handover_document_link,
        "ncr": ncr_document_link or db_job.ncr_document_link,
        "project_report": project_report_document_link
        or db_job.project_report_document_link,
        **{
            slot: site_report_document_link or db_job.site_report_document_link
            for slot in (
                (site_report_slot(db_job.type),)
                if site_report_slot(db_job.type)
                else ()
            )
        },
    }
    attached_documents = {
        slot: supplied[slot]
        for slot in closure_documents(db_job.type)
        if supplied.get(slot)
    }
    missing = [document_label(slot) for slot in closure_documents(db_job.type) if slot not in attached_documents]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"Upload the {', '.join(missing)} before closing this job.",
        )

    documents = (
        db.query(MediaDocument)
        .filter(
            MediaDocument.owner_type == "job_completion",
            MediaDocument.owner_id == job_id,
            MediaDocument.doc_link.in_(attached_documents.values()),
        )
        .all()
    )
    documents_by_type = {document.status: document.doc_link for document in documents}
    if documents_by_type != attached_documents:
        raise HTTPException(
            status_code=400,
            detail=f"A document is missing or was added in the wrong place. Upload the {describe_closure_documents(db_job.type)} again, then try again.",
        )

    # The GRN job is the material-receipt visit: one created Site GRN (any status)
    # is its closure record, and it files no documents.
    if normalize_job_type(db_job.type) == "grn":
        if not db.query(SiteGRN.id).filter(SiteGRN.job_id == job_id).first():
            raise HTTPException(
                status_code=400,
                detail="Create the Site GRN for this job before closing it.",
            )

    return db_job


def completion_warnings(db: Session, db_job: Job) -> list[str]:
    """What a job is being closed without. Recorded, never blocking."""
    warnings = []
    pending = checklist_items_pending(db, [db_job.id]).get(db_job.id, 0)
    if pending:
        warnings.append(f"{pending} checklist item{'s' if pending > 1 else ''} not approved")
    return warnings


def finish_job(
    db: Session,
    job_id: int,
    admin_id: int = None,
    is_superadmin: bool = False,
    notes: str = None,
    handover_document_link: str = None,
    ncr_document_link: str = None,
    project_report_document_link: str = None,
    site_report_document_link: str = None,
):
    """Finish a job and unassign its IP. Only the supervisor closes a job."""
    try:
        db_job = validate_job_completion(
            db,
            job_id,
            admin_id=admin_id,
            is_superadmin=is_superadmin,
            handover_document_link=handover_document_link,
            ncr_document_link=ncr_document_link,
            project_report_document_link=project_report_document_link,
            site_report_document_link=site_report_document_link,
        )

        if db_job.assigned_ip_id:
            unassign_ip(
                db,
                db_job.assigned_ip_id,
                admin_id,
                is_superadmin,
                commit=False,
                excluding_job_id=job_id,
            )

        db_job.status = "completed"
        # A finished job stops owning tomorrow: its future roster rows would otherwise
        # keep holding the IP's slot (uq_roster_ip_date_slot) for work that is over.
        # Today's visit stays: attendance may already be recorded against it.
        for model in (JobRosterEntry, SupervisorRosterEntry, RosterVisit):
            db.query(model).filter(model.job_id == job_id, model.work_date > now_ist().date()).delete(synchronize_session=False)
        # Only stamp what this job type files, so an installation's three links are not
        # blanked by a measurement close and vice versa.
        if site_report_slot(db_job.type):
            db_job.site_report_document_link = (
                site_report_document_link or db_job.site_report_document_link
            )
        else:
            db_job.handover_document_link = (
                handover_document_link or db_job.handover_document_link
            )
            db_job.ncr_document_link = ncr_document_link or db_job.ncr_document_link
            db_job.project_report_document_link = (
                project_report_document_link or db_job.project_report_document_link
            )
        note = notes or "Job completed"
        warnings = completion_warnings(db, db_job)
        if warnings:
            note += f" (closed with {'; '.join(warnings)})"
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="completed",
                created_at=datetime.utcnow(),
                notes=note,
                actor_type="admin",
                actor_id=admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error finishing job")
        raise HTTPException(status_code=500, detail="Could not finish the job.") from e


def reopen_job(db: Session, job_id: int, reason: str, admin_id: int):
    """Superadmin puts a closed job back to in_progress and logs why."""
    try:
        _lock_job(db, job_id)
        db_job = get_job_by_id(db, job_id, user_id=None)
        if db_job.status != "completed":
            raise HTTPException(status_code=409, detail="Only a closed job can be reopened.")
        if db_job.assigned_ip_id:
            assign_ip(db, db_job.assigned_ip_id, admin_id, True, commit=False)
        db_job.status = "in_progress"
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="in_progress",
                created_at=datetime.utcnow(),
                notes=f"Job reopened: {reason}",
                actor_type="admin",
                actor_id=admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error reopening job")
        raise HTTPException(status_code=500, detail="Could not reopen the job.") from e


def approve_job_creation(
    db: Session, job_id: int, admin_id: int = None, supervisor_id: int | None = None
):
    """Superadmin approves a pending_approval job, moving it to created.

    A job parked on a superadmin, dev or city ops (CRM jobs) needs a real supervisor
    chosen at approval; one already owned by a supervisor may keep it.
    """
    try:
        _lock_job(db, job_id)
        db_job = get_job_by_id(db, job_id, user_id=None)
        if db_job.status != "pending_approval":
            raise HTTPException(
                status_code=400,
                detail=f"This job is not waiting for approval. It is {_status_word(db_job.status)}.",
            )
        if db_job.rate is None:
            raise HTTPException(
                status_code=422, detail="Add a rate before approving this job."
            )
        owner = db.get(User, db_job.admin_assigned) if db_job.admin_assigned else None
        if supervisor_id is None and (owner is None or is_manager(owner)):
            raise HTTPException(
                status_code=422, detail="Choose the supervisor for this job."
            )
        if supervisor_id is not None and supervisor_id != db_job.admin_assigned:
            _validate_supervisor(db, supervisor_id)
            db_job.admin_assigned = supervisor_id
            if db_job.assigned_ip_id and not is_admin_allowed_for_ip(
                db, db_job.assigned_ip_id, supervisor_id
            ):
                # The default installer isn't linked to the new supervisor.
                _drop_stale_roster_entries(db, job_id, keep_ip_id=None)
                db_job.assigned_ip_id = None
        db_job.status = "created"
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="created",
                created_at=datetime.utcnow(),
                notes="Approved by superadmin",
                actor_type="admin",
                actor_id=admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error approving job")
        raise HTTPException(status_code=500, detail="Could not approve the job.") from e


def reject_job_creation(
    db: Session, job_id: int, reason: str = "", admin_id: int = None
):
    """Superadmin rejects a pending_approval job."""
    try:
        _lock_job(db, job_id)
        db_job = get_job_by_id(db, job_id, user_id=None)
        if db_job.status != "pending_approval":
            raise HTTPException(
                status_code=400,
                detail=f"This job is not waiting for approval. It is {_status_word(db_job.status)}.",
            )
        db_job.status = "creation_rejected"
        db.add(
            JobStatusLog(
                job_id=job_id,
                status="creation_rejected",
                created_at=datetime.utcnow(),
                notes=reason or "Rejected by superadmin",
                actor_type="admin",
                actor_id=admin_id,
            )
        )
        db.commit()
        db.refresh(db_job)
        return db_job
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.exception("Error rejecting job")
        raise HTTPException(status_code=500, detail="Could not reject the job.") from e


def get_job_status_history(db: Session, job_id: int, verify_exists: bool = True):
    """Get status history for a job."""
    try:
        if verify_exists:
            get_job_by_id(db, job_id)

        return (
            db.query(JobStatusLog)
            .filter(JobStatusLog.job_id == job_id)
            .order_by(JobStatusLog.created_at.desc())
            .all()
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching job status history")
        raise HTTPException(
            status_code=500, detail="Could not load the job history."
        ) from e


def get_job_checklists_overview(db: Session, job_id: int):
    """Return checklist metadata for a job using a single eager-loaded query."""
    try:
        stmt = (
            select(JobChecklist)
            .options(selectinload(JobChecklist.checklist))
            .where(JobChecklist.job_id == job_id)
            .order_by(JobChecklist.id.asc())
        )
        return db.scalars(stmt).all()
    except Exception as e:
        logger.exception("Error fetching job checklists")
        raise HTTPException(
            status_code=500, detail="Could not load the job checklists."
        ) from e


def get_job_checklist_items_with_status(db: Session, job_id: int, checklist_id: int):
    """Return checklist items plus their persisted status for a job."""
    try:
        job_checklist_link = db.scalars(
            select(JobChecklist)
            .options(selectinload(JobChecklist.checklist))
            .where(
                JobChecklist.job_id == job_id,
                JobChecklist.checklist_id == checklist_id,
            )
        ).first()

        if not job_checklist_link:
            raise HTTPException(
                status_code=404,
                detail="Checklist not assigned to this job",
            )

        checklist = job_checklist_link.checklist
        items = db.scalars(
            select(ChecklistItem)
            .where(ChecklistItem.checklist_id == checklist_id)
            .order_by(ChecklistItem.position.asc(), ChecklistItem.id.asc())
        ).all()

        item_ids = [item.id for item in items]
        if not item_ids:
            return checklist, []

        statuses = db.scalars(
            select(JobChecklistItemStatus).where(
                JobChecklistItemStatus.job_id == job_id,
                JobChecklistItemStatus.checklist_item_id.in_(item_ids),
            )
        ).all()
        status_map = {status.checklist_item_id: status for status in statuses}

        items_with_status = []
        for item in items:
            item_status = status_map.get(item.id)
            items_with_status.append(
                {
                    "id": item.id,
                    "checklist_id": item.checklist_id,
                    "text": item.text,
                    "position": item.position,
                    "created_at": item.created_at,
                    "updated_at": item.updated_at,
                    "status": {
                        "id": item_status.id if item_status else None,
                        "job_id": item_status.job_id if item_status else job_id,
                        "checklist_item_id": item_status.checklist_item_id
                        if item_status
                        else item.id,
                        "checked": item_status.checked if item_status else False,
                        "is_approved": item_status.is_approved
                        if item_status
                        else False,
                        "comment": item_status.comment if item_status else None,
                        "admin_comment": item_status.admin_comment
                        if item_status
                        else None,
                        "document_link": item_status.document_link
                        if item_status
                        else None,
                        "created_at": item_status.created_at if item_status else None,
                        "updated_at": item_status.updated_at if item_status else None,
                    },
                }
            )

        return checklist, items_with_status
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching checklist items")
        raise HTTPException(
            status_code=500, detail="Could not load the checklist items."
        ) from e
