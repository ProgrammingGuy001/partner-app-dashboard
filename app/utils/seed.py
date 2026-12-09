"""Dev account bootstrap run at startup."""
import logging

from sqlalchemy import func
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)


def seed_dev_account(db: Session) -> None:
    """Bootstrap the dev account from DEV_EMAIL/DEV_PASSWORD.

    The password is written only when the row is created. Re-applying it on every
    boot would silently undo any later password change.
    """
    from app.config import settings
    from app.core.security import hash_password
    from app.model.user import User

    email = (settings.DEV_EMAIL or "").strip().lower()
    password = settings.DEV_PASSWORD or ""
    if not email or not password:
        logger.debug("Seed: DEV_EMAIL/DEV_PASSWORD not set, skipping dev account seed.")
        return

    try:
        existing = db.query(User).filter(func.lower(User.email) == email).one_or_none()
        if existing is None:
            db.add(User(
                email=email,
                name="Dev",
                password=hash_password(password),
                is_dev=True,
                is_superadmin=True,
                is_active=True,
                is_approved=True,
            ))
            logger.info("Seed: created dev account %s", email)
        else:
            # Re-grant access if the flags drifted, but never touch the password.
            existing.is_dev = True
            existing.is_superadmin = True
            existing.is_active = True
            existing.is_approved = True
            logger.debug("Seed: dev account %s already exists, flags reasserted.", email)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Seed failed for dev account")
