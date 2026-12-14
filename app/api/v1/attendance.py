from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import ValidationError
import logging

from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_fully_verified_user
from app.crud.job import get_ip_job_by_id
from app.database import get_db
from app.model.attendance import DailyAttendance
from app.model.ip import ip
from app.model.roster import JobRosterEntry
from app.schemas.attendance import DailyAttendanceResponse, DailyInstallationReportData
from app.services.installation_report_service import (
    MAX_PHOTOS,
    MAX_PHOTO_UPLOAD_MB,
    generate_daily_installation_report,
)
from app.services.s3_service import async_upload_file_to_s3
from app.services.sunday_attendance import (
    find_request as find_sunday_request,
    flag_for_review as flag_sunday_work,
)
from app.model.media_document import MediaDocument
from app.services.upload_service import read_validated_upload
from app.utils.attendance_policy import (
    attendance_business_date,
    CHECK_IN_BLOCK_MESSAGES,
    check_in_block_reason,
    ensure_attendance_window_open,
    is_sunday,
)
from app.utils.error_text import sanitize_validation_errors
from app.utils.job_documents import document_label, site_report_slot
from app.crud.checklist import checklist_items_pending
from app.utils.geo import geofence_status
from app.utils.roster_day import day_entries, day_window

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/dashboard/attendance", tags=["Dashboard Attendance"])

ATTENDANCE_PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png"}
ATTENDANCE_PHOTO_CONTENT_TYPES = {"image/jpeg", "image/png"}


def _report_status(record: DailyAttendance) -> str | None:
    """Only whether a report is attached; there is no late or overdue cutoff."""
    if record.attendance_type != "check_out" or not record.report_document_url:
        return None
    return "submitted"


def _serialize(
    record: DailyAttendance,
    *,
    include_report_data: bool = True,
) -> dict:
    exclude = None if include_report_data else {"report_data"}
    result = DailyAttendanceResponse.model_validate(record).model_dump(mode="json", exclude=exclude)
    result["report_status"] = _report_status(record)
    return result


def _existing_record(db: Session, ip_user_id: int, job_id: int, day, attendance_type: str):
    """The row the DB unique key (ip, job, date, type) would collide with."""
    return db.query(DailyAttendance).filter(
        DailyAttendance.ip_user_id == ip_user_id,
        DailyAttendance.job_id == job_id,
        DailyAttendance.attendance_date == day,
        DailyAttendance.attendance_type == attendance_type,
    ).first()


@router.post("", response_model=dict)
async def record_independent_attendance(
    job_id: Annotated[int | None, Form(gt=0)] = None,
    roster_entry_id: Annotated[int | None, Form(gt=0)] = None,
    phone: Annotated[str | None, Form()] = None,
    latitude: Annotated[float, Form(ge=-90, le=90)] = ...,
    longitude: Annotated[float, Form(ge=-180, le=180)] = ...,
    manual_location: Annotated[str, Form(min_length=1, max_length=255)] = ...,
    photo: Annotated[UploadFile, File()] = ...,
    attendance_type: Annotated[Literal["check_in", "check_out"], Form()] = "check_in",
    report_data: Annotated[str | None, Form()] = None,
    report_file: Annotated[UploadFile | None, File()] = None,
    progress_photos: Annotated[list[UploadFile] | None, File()] = None,
    # Why they are working this Sunday. Only read when the day is flagged for review.
    sunday_reason: Annotated[str | None, Form(max_length=500)] = None,
    notes: Annotated[str | None, Form(max_length=500)] = None,
    current_user: ip = Depends(get_fully_verified_user),
    db: Session = Depends(get_db),
):
    """Record attendance, optionally against one assigned job."""
    business_date = attendance_business_date()
    roster_entry = None
    span_start = span_end = None
    if roster_entry_id is not None:
        entry_query = db.query(JobRosterEntry).filter(
            JobRosterEntry.id == roster_entry_id,
            JobRosterEntry.ip_user_id == current_user.id,
        )
        if attendance_type == "check_in":
            # A report for an earlier day (after midnight) still finds its own entry.
            entry_query = entry_query.filter(JobRosterEntry.work_date == business_date)
        roster_entry = entry_query.first()
        if not roster_entry:
            raise HTTPException(status_code=404, detail="We could not find your job for today. Ask your supervisor to check the roster.")
        if job_id is not None and job_id != roster_entry.job_id:
            raise HTTPException(status_code=409, detail="This is not the job you picked. Go back and choose today's job again.")
        job = roster_entry.job
        job_id = job.id
        # A job holding both slots today is one visit, not two. Attendance is marked
        # once, against the first half, and runs until the last slot ends.
        span = day_entries(
            db, ip_user_id=current_user.id, job_id=job_id, work_date=roster_entry.work_date
        )
        if roster_entry.id != span[0].id:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"This job has multiple visits today. Mark attendance on the first visit "
                    f"({span[0].slot_start.strftime('%H:%M')}-{span[0].slot_end.strftime('%H:%M')}); "
                    f"it covers the whole day."
                ),
            )
        span_start, span_end = day_window(span)
    else:
        job = get_ip_job_by_id(
            db, job_id, current_user.id, allow_roster=False
        ) if job_id is not None else None
    ensure_attendance_window_open(
        attendance_type,
        job_type=job.type if job else None,
        slot_start=span_start if roster_entry else (job.slot_start if job else None),
    )
    # Only the supervisor starts a job; checking out works whatever state it is in.
    block = check_in_block_reason(job, business_date) if job and attendance_type == "check_in" else None
    if block in CHECK_IN_BLOCK_MESSAGES:
        raise HTTPException(status_code=409, detail=CHECK_IN_BLOCK_MESSAGES[block])
    if block == "closed":
        raise HTTPException(
            status_code=409,
            detail=(
                "This job is waiting for approval. Ask your supervisor, then try again."
                if job.status == "pending_approval"
                else "This job is closed, so you cannot check in. Ask your supervisor if this is wrong."
            ),
        )

    # Recorded, never enforced: a fix outside the fence still checks in, it just says so.
    fence_distance, fence_within = geofence_status(job, latitude, longitude) if job else (None, None)

    parsed_report = None
    uploaded_report = None
    report_photos: list[dict] = []
    record_date = business_date
    # Sunday work is recorded straight away and reviewed by a superadmin afterwards.
    sunday_request = None
    sunday_check_in = attendance_type == "check_in" and is_sunday(business_date)
    if sunday_check_in:
        sunday_request = find_sunday_request(db, business_date, ip_user_id=current_user.id)
    # Set when a check-out made without its report is now getting that report.
    reportless_check_out = None
    if attendance_type == "check_in":
        existing_query = db.query(DailyAttendance.id).filter(
            DailyAttendance.ip_user_id == current_user.id,
            DailyAttendance.attendance_date == business_date,
            DailyAttendance.attendance_type == "check_in",
        )
        existing_query = existing_query.filter(
            DailyAttendance.roster_entry_id == roster_entry_id
        ) if roster_entry_id else existing_query.filter(
            DailyAttendance.job_id == job_id,
            DailyAttendance.roster_entry_id.is_(None),
        )
        existing = existing_query.first()
        if existing is None and job_id is not None:
            # The DB unique ignores the roster slot, so check the same key it does.
            existing = _existing_record(db, current_user.id, job_id, business_date, "check_in")
        if existing:
            raise HTTPException(status_code=409, detail="You have already checked in for this job today.")

    if attendance_type == "check_out":
        check_in_query = db.query(DailyAttendance).filter(
            DailyAttendance.ip_user_id == current_user.id,
            DailyAttendance.attendance_type == "check_in",
        )
        check_in_query = check_in_query.filter(
            DailyAttendance.roster_entry_id == roster_entry_id
        ) if roster_entry_id else check_in_query.filter(
            DailyAttendance.job_id == job_id,
            DailyAttendance.roster_entry_id.is_(None),
        )
        check_ins = check_in_query.order_by(DailyAttendance.attendance_date.desc()).all()
        check_out_query = db.query(DailyAttendance).filter(
            DailyAttendance.ip_user_id == current_user.id,
            DailyAttendance.attendance_type == "check_out",
        )
        check_out_query = check_out_query.filter(
            DailyAttendance.roster_entry_id == roster_entry_id
        ) if roster_entry_id else check_out_query.filter(
            DailyAttendance.job_id == job_id,
            DailyAttendance.roster_entry_id.is_(None),
        )
        check_outs = {record.attendance_date: record for record in check_out_query.all()}
        filing_report = bool(report_data or report_file)

        def open_for(record):
            check_out = check_outs.get(record.attendance_date)
            # A check-out made without its report (manual or automatic) stays open for it.
            return check_out is None or (
                filing_report
                and check_out.checkout_source in {"manual", "auto"}
                and not check_out.report_document_url
            )

        # "Add report" on a day whose check-out already has one: say so, never start a new day.
        latest_out = check_outs.get(check_ins[0].attendance_date) if check_ins else None
        if filing_report and latest_out is not None and latest_out.report_document_url:
            raise HTTPException(status_code=409, detail="A report was already sent for this day.")
        checked_in = next((record for record in check_ins if open_for(record)), None)
        if not checked_in:
            raise HTTPException(status_code=409, detail="You have not checked in yet. Check in first, then check out.")
        record_date = checked_in.attendance_date
        reportless_check_out = check_outs.get(record_date)
        # Installation records a visit with the generated Daily Installation Report.
        # Measurement, readiness and validation each file their own report, uploaded by
        # the IP: it is a separate document from the job's checklist, and it is what
        # closes the job.
        report_slot = site_report_slot(job.type) if job is not None else None
        if report_slot and report_data:
            raise HTTPException(
                status_code=400,
                detail=f"The {document_label(report_slot)} is uploaded as a file, not filled in as the installation report form.",
            )
        # The report is not required to check out: a day without one shows up in
        # missing_reports and can be filed later by checking out again with it.
        if report_data and report_file:
            raise HTTPException(
                status_code=400,
                detail="Fill in the report or upload one file, not both.",
            )
        if report_data:
            if job is None:
                raise HTTPException(
                    status_code=400,
                    detail="Fill in the Daily Report first, then check out.",
                )
            try:
                parsed_report = DailyInstallationReportData.model_validate_json(report_data)
            except ValidationError as exc:
                # exc.errors() carries an "input" key holding the caller's raw values;
                # raising it as an HTTPException skips main.py's validation scrubber.
                raise HTTPException(
                    status_code=422, detail=sanitize_validation_errors(exc.errors())
                ) from exc
        elif report_file:
            uploaded_report = await read_validated_upload(report_file)

        # Progress photos become pages 2+ of the generated report. One page each,
        # so the count is capped before any of them is decoded.
        supplied_photos = [item for item in (progress_photos or []) if item and item.filename]
        if supplied_photos and parsed_report is None:
            raise HTTPException(
                status_code=400,
                detail="Photos can only be added to the report you fill in here.",
            )
        if len(supplied_photos) > MAX_PHOTOS:
            raise HTTPException(
                status_code=400,
                detail=f"Please add no more than {MAX_PHOTOS} photos.",
            )
        for item in supplied_photos:
            validated = await read_validated_upload(
                item,
                allowed_extensions=ATTENDANCE_PHOTO_EXTENSIONS,
                allowed_content_types=ATTENDANCE_PHOTO_CONTENT_TYPES,
                max_size_mb=MAX_PHOTO_UPLOAD_MB,
            )
            report_photos.append({"bytes": validated.content, "filename": validated.filename})

    manual_location = manual_location.strip()
    attendance_phone = (current_user.phone_number or phone or "").strip()
    if not attendance_phone:
        raise HTTPException(status_code=400, detail="Your phone number is missing from your profile. Ask your supervisor to add it.")

    upload = await read_validated_upload(
        photo,
        allowed_extensions=ATTENDANCE_PHOTO_EXTENSIONS,
        allowed_content_types=ATTENDANCE_PHOTO_CONTENT_TYPES,
        max_size_mb=5,
    )
    photo_url = await async_upload_file_to_s3(upload.content, upload.filename, upload.content_type)

    report_document_url = None
    if parsed_report is not None:
        generated = await generate_daily_installation_report(
            job, record_date, parsed_report, photos=report_photos
        )
        report_document_url = await async_upload_file_to_s3(
            generated.content,
            generated.filename,
            generated.content_type,
        )
    elif uploaded_report is not None:
        report_document_url = await async_upload_file_to_s3(
            uploaded_report.content,
            uploaded_report.filename,
            uploaded_report.content_type,
        )

    # A completed job's closure documents are read-only: the report stays on the attendance row.
    if attendance_type == "check_out" and report_document_url and job is not None and job.status != "completed":
        slot = site_report_slot(job.type)
        if slot:
            db.add(
                MediaDocument(
                    owner_type="job_completion",
                    owner_id=job.id,
                    status=slot,
                    doc_link=report_document_url,
                )
            )
            job.site_report_document_link = report_document_url

    if sunday_check_in and sunday_request is None:
        sunday_request = flag_sunday_work(
            db, business_date, ip_user_id=current_user.id, reason=sunday_reason
        )

    # ponytail: a report filed after the check-out keeps the check-out's recorded_at,
    # so its late flag reflects the check-out time. Add report_submitted_at if that
    # distinction starts to matter.
    if reportless_check_out is not None:
        record = reportless_check_out
        record.report_document_url = report_document_url
        record.report_data = parsed_report.model_dump() if parsed_report else None
        # An automatic check-out has no photo; give it this one. A manual one keeps its own.
        record.photo_url = record.photo_url or photo_url
        # checkout_source stays as it was: an auto check-out is still a day nobody checked out.
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            record = db.get(DailyAttendance, record.id)
        db.refresh(record)
        return {
            "message": "Daily report added to the check-out",
            "attendance": _serialize(record),
            "job_status": job.status if job else None,
        }

    record = DailyAttendance(
        job_id=job_id,
        roster_entry_id=roster_entry_id,
        ip_user_id=current_user.id,
        attendance_date=record_date,
        phone=attendance_phone,
        attendance_type=attendance_type,
        latitude=latitude,
        longitude=longitude,
        manual_location=manual_location,
        distance_meters=fence_distance,
        within_geofence=fence_within,
        photo_url=photo_url,
        notes=(notes or "").strip() or None,
        report_document_url=report_document_url,
        report_data=parsed_report.model_dump() if parsed_report else None,
        checkout_source="manual" if attendance_type == "check_out" else None,
    )
    db.add(record)
    try:
        db.commit()
    except IntegrityError:
        # Double submit: the other request won. Answer with its record so a retry sees success.
        db.rollback()
        existing = (
            _existing_record(db, current_user.id, job_id, record_date, attendance_type)
            if job_id is not None
            else None
        )
        if existing is None:
            raise HTTPException(status_code=409, detail="Already recorded.")
        return {
            "message": "Already recorded",
            "attendance": _serialize(existing),
            "job_status": job.status if job else None,
        }
    db.refresh(record)

    response = {
        "message": (
            "Check-in recorded successfully"
            if attendance_type == "check_in"
            else "Check-out and report submitted successfully"
            if report_document_url
            else "Check-out recorded"
        ),
        "attendance": _serialize(record),
        "job_status": job.status if job else None,
    }
    # Say what is still open rather than refusing the attendance over it.
    warnings = [far_from_site_warning(fence_distance, fence_within)]
    if sunday_check_in:
        warnings.append(
            "Your Sunday work request for today was rejected. Attendance is recorded, but please talk to your supervisor."
            if sunday_request.status == "rejected"
            else "Sunday work needs approval. Your supervisor will review it."
            if sunday_request.status == "pending"
            else None
        )
    if attendance_type == "check_out" and not report_document_url:
        warnings.append("No daily report attached. Check out again with the report to file it.")
    if attendance_type == "check_out" and job is not None:
        pending = checklist_items_pending(db, [job.id]).get(job.id, 0)
        if pending:
            warnings.append(f"Your supervisor still has to check {pending} checklist items.")
    warnings = [warning for warning in warnings if warning]
    if warnings:
        # One line per warning so each can be translated; "warning" stays for older clients.
        response["warnings"] = warnings
        response["warning"] = " ".join(warnings)
    return response


def far_from_site_warning(distance_meters: float | None, within_geofence: bool | None) -> str | None:
    """Tell the installer when a check-in or check-out was recorded outside the site fence."""
    if within_geofence is not False or distance_meters is None:
        return None
    distance = f"{distance_meters / 1000:.1f} km" if distance_meters >= 1000 else f"{round(distance_meters)} m"
    return f"You are {distance} from the site. Your supervisor will see this."


@router.get("", response_model=dict)
def get_independent_attendance(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    current_user: ip = Depends(get_fully_verified_user),
    db: Session = Depends(get_db),
):
    """Return attendance history and any job/day with a missing report."""
    phone = (current_user.phone_number or "").strip()
    if not phone:
        return {"message": "Attendance records fetched", "records": [], "missing_reports": []}

    base_query = db.query(DailyAttendance).filter(or_(
        DailyAttendance.ip_user_id == current_user.id,
        (DailyAttendance.ip_user_id.is_(None)) & (DailyAttendance.phone == phone),
    ))
    attendance_rows = base_query.with_entities(
        DailyAttendance.job_id,
        DailyAttendance.roster_entry_id,
        DailyAttendance.attendance_date,
        DailyAttendance.attendance_type,
        DailyAttendance.report_document_url,
    ).all()
    checkouts = {
        (record.roster_entry_id, record.job_id, record.attendance_date): record
        for record in attendance_rows
        if record.attendance_type == "check_out" and record.report_document_url
    }
    missing_reports = []
    for record in attendance_rows:
        key = (record.roster_entry_id, record.job_id, record.attendance_date)
        if record.attendance_type != "check_in" or key in checkouts:
            continue
        missing_reports.append({
            "job_id": record.job_id,
            "roster_entry_id": record.roster_entry_id,
            "attendance_date": record.attendance_date.isoformat(),
            "status": "missing",
        })

    page = base_query.order_by(DailyAttendance.recorded_at.desc()).offset(skip).limit(limit).all()
    return {
        "message": "Attendance records fetched",
        "skip": skip,
        "limit": limit,
        "records": [
            _serialize(record, include_report_data=False)
            for record in page
        ],
        "missing_reports": missing_reports,
    }
