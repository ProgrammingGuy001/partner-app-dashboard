"""Field app tables: active days (man-days), EC locations, field attendance."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "job_active_days",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("job_id", sa.Integer, sa.ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("work_date", sa.Date, nullable=False),
        sa.Column("supervisor_id", sa.BigInteger, sa.ForeignKey("admin.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),
    )
    op.create_index("ix_job_active_days_job_id", "job_active_days", ["job_id"])
    op.create_index("ix_job_active_days_work_date", "job_active_days", ["work_date"])

    op.create_table(
        "ec_locations",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("latitude", sa.Float, nullable=False),
        sa.Column("longitude", sa.Float, nullable=False),
        sa.Column("radius_m", sa.Integer, nullable=False, server_default="100"),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default=sa.true()),
    )

    op.create_table(
        "field_attendance",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("subject_type", sa.String(8), nullable=False),
        sa.Column("subject_id", sa.Integer, nullable=False),
        sa.Column("work_date", sa.Date, nullable=False),
        sa.Column("mode", sa.String(8), nullable=False),
        sa.Column("job_id", sa.Integer, sa.ForeignKey("jobs.id"), nullable=True),
        sa.Column("ec_id", sa.Integer, sa.ForeignKey("ec_locations.id"), nullable=True),
        sa.Column("latitude", sa.Float, nullable=True),
        sa.Column("longitude", sa.Float, nullable=True),
        sa.Column("distance_m", sa.Float, nullable=True),
        sa.Column("photo_url", sa.String, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("subject_type", "subject_id", "work_date", name="uq_field_attendance_day"),
        sa.CheckConstraint("subject_type IN ('ip', 'admin')", name="ck_field_attendance_subject"),
        sa.CheckConstraint("mode IN ('site', 'ec', 'leave')", name="ck_field_attendance_mode"),
        sa.CheckConstraint(
            "(mode = 'site' AND job_id IS NOT NULL) OR (mode = 'ec' AND ec_id IS NOT NULL) OR mode = 'leave'",
            name="ck_field_attendance_target",
        ),
    )
    op.create_index("ix_field_attendance_work_date", "field_attendance", ["work_date"])
    op.create_index("ix_field_attendance_job_id", "field_attendance", ["job_id"])


def downgrade():
    op.drop_table("field_attendance")
    op.drop_table("ec_locations")
    op.drop_table("job_active_days")
