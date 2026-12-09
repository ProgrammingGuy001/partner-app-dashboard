from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class MapApiUsage(Base):
    """Paid map API calls per calendar month, so we stop before the provider's free tier ends.

    One row per (month, api). The counter is claimed before each outbound call, in the
    database, so every API worker and every restart shares one budget.
    """

    __tablename__ = "map_api_usage"

    month: Mapped[str] = mapped_column(String(7), primary_key=True)  # "2026-12", IST
    api: Mapped[str] = mapped_column(String(32), primary_key=True)
    calls: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
