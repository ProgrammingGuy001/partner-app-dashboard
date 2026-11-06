"""Tables owned by the field app (fieldapi). Declared here so the single Alembic
metadata in app/ migrates them; fieldapi only reads and writes them."""

from datetime import date, datetime
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.database import Base


class JobActiveDay(Base):
    """A supervisor declared this job an active site on this date. Count = man-days."""

    __tablename__ = "job_active_days"
    __table_args__ = (UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_id: Mapped[int] = mapped_column(Integer, ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False, index=True)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    supervisor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("admin.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ECLocation(Base):
    __tablename__ = "ec_locations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    radius_m: Mapped[int] = mapped_column(Integer, nullable=False, default=100, server_default="100")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")


class FieldAttendance(Base):
    """One row per person per day. No row by day end means absent (computed on read)."""

    __tablename__ = "field_attendance"
    __table_args__ = (
        UniqueConstraint("subject_type", "subject_id", "work_date", name="uq_field_attendance_day"),
        CheckConstraint("subject_type IN ('ip', 'admin')", name="ck_field_attendance_subject"),
        CheckConstraint("mode IN ('site', 'ec', 'leave')", name="ck_field_attendance_mode"),
        CheckConstraint(
            "(mode = 'site' AND job_id IS NOT NULL) OR (mode = 'ec' AND ec_id IS NOT NULL) OR mode = 'leave'",
            name="ck_field_attendance_target",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    subject_type: Mapped[str] = mapped_column(String(8), nullable=False)
    subject_id: Mapped[int] = mapped_column(Integer, nullable=False)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    mode: Mapped[str] = mapped_column(String(8), nullable=False)
    job_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("jobs.id"), nullable=True, index=True)
    ec_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("ec_locations.id"), nullable=True)
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    distance_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    photo_url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
