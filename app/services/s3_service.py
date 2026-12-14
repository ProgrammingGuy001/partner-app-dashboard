from functools import lru_cache
from pathlib import Path
import boto3
import uuid
from urllib.parse import unquote, urlparse
from starlette.concurrency import run_in_threadpool

from app.config import settings


@lru_cache(maxsize=1)
def get_s3_client():
    return boto3.client(
        "s3",
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        region_name=settings.AWS_REGION,
    )


def upload_file_to_s3(file_content: bytes, filename: str, content_type: str | None) -> str:
    safe_filename = Path(filename).name if filename else "upload.bin"
    unique_filename = f"{uuid.uuid4().hex}_{safe_filename}"

    get_s3_client().put_object(
        Bucket=settings.AWS_S3_BUCKET,
        Key=unique_filename,
        Body=file_content,
        ContentType=content_type or "application/octet-stream",
    )

    file_url = (
        f"https://{settings.AWS_S3_BUCKET}.s3.{settings.AWS_REGION}.amazonaws.com/{unique_filename}"
    )
    return file_url


async def async_upload_file_to_s3(file_content: bytes, filename: str, content_type: str | None) -> str:
    # boto3 is synchronous; a slow upload must not block every request on this worker.
    return await run_in_threadpool(upload_file_to_s3, file_content, filename, content_type)


KYC_URL_EXPIRY_SECONDS = 600


def _own_key(stored_url: str | None) -> str | None:
    """The object key behind one of our stored S3 URLs; None for any other URL."""
    parsed = urlparse(stored_url or "")
    if parsed.hostname not in {
        f"{settings.AWS_S3_BUCKET}.s3.{settings.AWS_REGION}.amazonaws.com",
        f"{settings.AWS_S3_BUCKET}.s3.amazonaws.com",
    }:
        return None
    return unquote(parsed.path.lstrip("/"))


def delete_stored_files(stored_urls) -> None:
    """Delete our objects behind these stored URLs. Raises if S3 refuses, so a caller
    can stop before it forgets the links."""
    for url in stored_urls:
        key = _own_key(url)
        if key:
            get_s3_client().delete_object(Bucket=settings.AWS_S3_BUCKET, Key=key)


def presigned_get_url(stored_url: str, expires_in: int = KYC_URL_EXPIRY_SECONDS) -> str:
    """Short-lived signed link for a private object we stored as a plain S3 URL.

    The key is taken from the stored URL, so existing rows keep working. URLs that
    are not ours are returned unchanged.
    """
    parsed = urlparse(stored_url or "")
    if parsed.hostname not in {
        f"{settings.AWS_S3_BUCKET}.s3.{settings.AWS_REGION}.amazonaws.com",
        f"{settings.AWS_S3_BUCKET}.s3.amazonaws.com",
    }:
        return stored_url
    return get_s3_client().generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.AWS_S3_BUCKET, "Key": unquote(parsed.path.lstrip("/"))},
        ExpiresIn=expires_in,
    )
