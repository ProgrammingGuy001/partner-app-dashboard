"""Daily Start: job_active_days, jobs.started_on, and drop future auto roster rows.

Downgrade drops the column and the table only; it does NOT restore the roster rows
deleted by the cleanup in upgrade().
"""

import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "job_active_days",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("supervisor_id", sa.BigInteger(), sa.ForeignKey("admin.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("job_id", "work_date", name="uq_job_active_day"),
    )
    op.create_index("ix_job_active_days_job_id", "job_active_days", ["job_id"])
    op.create_index("ix_job_active_days_work_date", "job_active_days", ["work_date"])
    op.add_column("jobs", sa.Column("started_on", sa.Date(), nullable=True))

    # One-time cleanup: future auto-generated roster rows nobody has attended.
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            """
            DELETE FROM job_roster_entries r
            WHERE r.is_job_default
              AND r.work_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
              AND NOT EXISTS (SELECT 1 FROM daily_attendance a WHERE a.roster_entry_id = r.id)
            """
        )


def downgrade():
    op.drop_column("jobs", "started_on")
    op.drop_index("ix_job_active_days_work_date", table_name="job_active_days")
    op.drop_index("ix_job_active_days_job_id", table_name="job_active_days")
    op.drop_table("job_active_days")
