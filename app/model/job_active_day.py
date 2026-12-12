from datetime import date, datetime

from sqlalchemy import BigInteger, Date, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.database import Base


class JobActiveDay(Base):
    """One row per job per day a supervisor pressed Start; man-days are counted from these."""

    __tablename__ = "job_active_days"
    __table_args__ = (UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False, index=True)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    supervisor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("admin.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
