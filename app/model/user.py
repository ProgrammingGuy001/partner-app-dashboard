from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship, synonym
from typing import List
from app.database import Base
from app.model.job import Job


class User(Base):
    __tablename__ = "admin"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String, unique=True, index=True, nullable=True)
    name: Mapped[str | None] = mapped_column(String, nullable=True)
    password: Mapped[str] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_approved: Mapped[bool] = mapped_column(Boolean, default=False)
    is_superadmin: Mapped[bool] = mapped_column(Boolean, default=False)
    # Owns the account lifecycle (create/disable/promote admins). Kept as a flag
    # alongside is_superadmin rather than a role enum so existing checks stay valid.
    is_city_ops: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Shown to installers on their jobs so they can call the supervisor.
    phone_number: Mapped[str | None] = mapped_column(String, nullable=True)
    is_dev: Mapped[bool] = mapped_column(Boolean, default=False)
    # Google sign-in through centralauth: Keycloak's subject, linked once, and the primary
    # Workspace address when it differs from `email` (which password login keeps using).
    sso_sub: Mapped[str | None] = mapped_column(String, unique=True, nullable=True)
    workspace_email: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)

    # Compatibility aliases for existing code paths.
    hashed_password = synonym("password")
    isActive = synonym("is_active")
    isApproved = synonym("is_approved")

    jobs: Mapped[List["Job"]] = relationship("Job", back_populates="user")
    ip_assignments: Mapped[List["IPAdminAssignment"]] = relationship(
        "IPAdminAssignment", back_populates="admin"
    )


class CityOpsSupervisor(Base):
    __tablename__ = "city_ops_supervisors"
    city_ops_id: Mapped[int] = mapped_column(ForeignKey("admin.id", ondelete="CASCADE"), primary_key=True)
    supervisor_id: Mapped[int] = mapped_column(ForeignKey("admin.id", ondelete="CASCADE"), primary_key=True)
