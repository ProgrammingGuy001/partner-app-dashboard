import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status, UploadFile, File
from sqlalchemy.orm import Session

from app.api.deps import get_verified_user
from app.database import get_db
from app.model.ip import ip
from app.model.media_document import MediaDocument
from app.schemas.ip import BankVerification, PANVerification, UserDetailResponse, VerificationStatusResponse
from app.schemas.job import JobResponse
from app.crud.job import get_jobs_for_ip
from app.services.bank_service import BankService
from app.services.pan_service import PANService
from botocore.exceptions import BotoCoreError, ClientError

from app.services.s3_service import async_upload_file_to_s3, delete_stored_files
from app.services.upload_service import read_validated_upload
from app.utils.rate_limiter import limiter

logger = logging.getLogger(__name__)

ID_DOCUMENT_STATUS = "id_document_pending_review"


def _record_kyc_consent(user: ip) -> None:
    """Persist when the user accepted the KYC consent modal (implied by submitting).

    ponytail: single timestamp on ip_financials — add version/purpose columns if
    compliance needs a full consent ledger.
    """
    financial = user._ensure_financial()
    if financial.kyc_consent_at is None:
        financial.kyc_consent_at = datetime.now(timezone.utc)

router = APIRouter(prefix="/verification", tags=["Verification"])


@router.post("/pan", response_model=UserDetailResponse)
@limiter.limit("5/hour")
def verify_pan(
    request: Request,
    pan_data: PANVerification,
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db),
):
    """Verify PAN card details"""

    # Check if already verified
    if current_user.is_pan_verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="PAN already verified for this user"
        )

    # Verify PAN using external API
    result = PANService.verify_pan(pan_data.pan)

    if not result["verified"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=result.get("message", "PAN verification failed")
        )

    # Update user record
    current_user.is_pan_verified = True
    current_user.pan_number = result["pan_number"]
    current_user.pan_name = result.get("name")
    _record_kyc_consent(current_user)

    db.commit()
    db.refresh(current_user)

    return current_user


@router.post("/bank", response_model=UserDetailResponse)
@limiter.limit("5/hour")
def verify_bank(
    request: Request,
    bank_data: BankVerification,
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db),
):
    """Verify bank account details"""

    # Check if already verified
    if current_user.is_bank_details_verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bank account already verified for this user"
        )

    # Verify bank account using external API
    result = BankService.verify_bank_account(
        bank_data.account_number,
        bank_data.ifsc,
        bank_data.fetch_ifsc
    )

    if not result["verified"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=result.get("message", "Bank account verification failed")
        )

    # Update user record
    current_user.is_bank_details_verified = True
    current_user.account_number = result["account_number"]
    current_user.ifsc_code = result["ifsc_code"]
    current_user.account_holder_name = result.get("account_holder_name")
    _record_kyc_consent(current_user)

    db.commit()
    db.refresh(current_user)

    return current_user


@router.get("/status", response_model=VerificationStatusResponse)
def get_verification_status(
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db),
):
    """Distinguish a submitted identity document from an approved one."""
    uploaded = db.query(MediaDocument.id).filter(
        MediaDocument.owner_type == "ip_user",
        MediaDocument.owner_id == current_user.id,
        MediaDocument.status == ID_DOCUMENT_STATUS,
    ).first() is not None
    return VerificationStatusResponse(
        **UserDetailResponse.model_validate(current_user).model_dump(),
        id_document_uploaded=uploaded or current_user.is_id_verified,
    )


@router.post("/verify_document", response_model=UserDetailResponse)
@limiter.limit("5/hour")
async def upload_id_document(
    request: Request,
    file: UploadFile = File(...),
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db)
):
    """Upload ID document for verification (requires admin approval)"""
    upload = await read_validated_upload(
        file,
        allowed_extensions={".jpg", ".jpeg", ".png", ".pdf"},
        allowed_content_types={"image/jpeg", "image/jpg", "image/png", "application/pdf"},
        max_size_mb=5,
    )

    doc_url = await async_upload_file_to_s3(
        file_content=upload.content,
        filename=upload.filename,
        content_type=upload.content_type,
    )
    db.add(
        MediaDocument(
            owner_type="ip_user",
            owner_id=current_user.id,
            status=ID_DOCUMENT_STATUS,
            doc_link=doc_url,
        )
    )
    current_user.id_rejection_reason = None
    # is_id_verified remains False until an admin manually verifies.
    db.commit()
    db.refresh(current_user)

    return current_user





@router.delete("/data", status_code=status.HTTP_200_OK)
def delete_verification_data(
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db),
):
    """Delete all KYC data for the user (right to erasure / Play Store data deletion requirement)."""
    documents = db.query(MediaDocument).filter(
        MediaDocument.owner_type == "ip_user",
        MediaDocument.owner_id == current_user.id,
    )
    stored = [doc.doc_link for doc in documents]
    if current_user.financial and current_user.financial.highest_qualification_document_url:
        stored.append(current_user.financial.highest_qualification_document_url)
    # Files first: if S3 refuses, nothing is forgotten and the user can try again.
    try:
        delete_stored_files(stored)
    except (BotoCoreError, ClientError) as exc:
        logger.exception("Could not erase stored KYC files")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="We could not delete your files. Try again in a moment.",
        ) from exc
    if current_user.financial:
        current_user.financial.highest_qualification_document_url = None
        current_user.financial.pan_number = None
        current_user.financial.pan_name = None
        current_user.financial.is_pan_verified = False
        current_user.financial.account_number = None
        current_user.financial.ifsc_code = None
        current_user.financial.account_holder_name = None
        current_user.financial.is_bank_verified = False
        current_user.financial.verified_at = None
        current_user.financial.kyc_consent_at = None
    # Also drop uploaded ID documents, not just PAN/bank fields.
    db.query(MediaDocument).filter(
        MediaDocument.owner_type == "ip_user",
        MediaDocument.owner_id == current_user.id,
    ).delete(synchronize_session=False)
    current_user.is_id_verified = False
    current_user.id_rejection_reason = None
    db.commit()
    return {"message": "Verification data deleted successfully"}


@router.get("/panel-access")
def check_panel_access(
    current_user: ip = Depends(get_verified_user),
    db: Session = Depends(get_db)
):
    """Check if user has completed all verifications"""

    # Same rule as get_fully_verified_user: an approved ID opens the jobs.
    all_verified = bool(current_user.is_id_verified)

    # ✅ If verified, fetch jobs assigned to this user only
    if all_verified:
        jobs = get_jobs_for_ip(db, current_user.id)

        # Convert SQLAlchemy objects to dict using JobResponse for safety and completeness
        job_data = [JobResponse.model_validate(job).model_dump() for job in jobs]

        return {
            "has_full_access": True,
            "message": "All verifications complete",
            "jobs": job_data
        }

    # ❌ If not verified, return verification status
    return {
        "has_full_access": False,
        "verification_status": {
            "phone_verified": current_user.is_verified,
            "pan_verified": current_user.is_pan_verified,
            "bank_verified": current_user.is_bank_details_verified,
            "id_verified": current_user.is_id_verified
        },
        "message": "Please complete pending verifications"
    }
