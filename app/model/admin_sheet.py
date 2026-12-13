from datetime import datetime
from typing import Optional

from sqlalchemy import BigInteger, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class AdminSheet(Base):
    """The Google Sheet an admin edits Jobs and Roster in, plus its last sync result."""

    __tablename__ = "admin_sheets"

    user_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("admin.id", ondelete="CASCADE"), primary_key=True)
    spreadsheet_id: Mapped[str] = mapped_column(String, nullable=False)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    error_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
