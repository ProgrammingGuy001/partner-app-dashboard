"""Drop orphaned job_approval_requests and dead OTP flags; add missing indexes.

Every step is guarded by the inspector so it runs on a fresh DB and on prod.
"""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

JOB_INDEXES = ["status", "admin_assigned", "assigned_ip_id", "customer_id", "job_rate_id"]
ATTENDANCE_INDEXES = ["recorded_at", "attendance_date"]


def _inspector():
    return sa.inspect(op.get_bind())


def _columns(insp, table):
    return {c["name"] for c in insp.get_columns(table)} if insp.has_table(table) else set()


def _leading_indexed(insp, table, column):
    return any(ix["column_names"][:1] == [column] for ix in insp.get_indexes(table))


def _add_indexes(table, columns):
    insp = _inspector()
    existing = _columns(insp, table)
    for col in columns:
        if col not in existing or _leading_indexed(insp, table, col):
            continue
        # IF NOT EXISTS covers an index of the same name that the inspector reports differently.
        op.execute(sa.text(f'CREATE INDEX IF NOT EXISTS "ix_{table}_{col}" ON "{table}" ("{col}")'))


def upgrade():
    insp = _inspector()
    if insp.has_table("job_approval_requests"):
        op.drop_table("job_approval_requests")
    for col in ("start_otp_verified", "end_otp_verified"):
        if col in _columns(insp, "jobs"):
            with op.batch_alter_table("jobs") as batch:
                batch.drop_column(col)
    _add_indexes("jobs", JOB_INDEXES)
    _add_indexes("daily_attendance", ATTENDANCE_INDEXES)


def downgrade():
    for table, columns in (("daily_attendance", ATTENDANCE_INDEXES), ("jobs", JOB_INDEXES)):
        for col in columns:
            op.execute(sa.text(f'DROP INDEX IF EXISTS "ix_{table}_{col}"'))
    insp = _inspector()
    for col in ("start_otp_verified", "end_otp_verified"):
        if col not in _columns(insp, "jobs"):
            op.add_column("jobs", sa.Column(col, sa.Boolean, server_default=sa.false()))
    if not insp.has_table("job_approval_requests"):
        # Empty shell only; dropped rows are not restored.
        op.create_table(
            "job_approval_requests",
            sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
            sa.Column("job_id", sa.Integer, sa.ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("action", sa.String(16), nullable=False),
            sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
            sa.Column("reason", sa.Text, nullable=False),
            sa.Column("requested_by_id", sa.BigInteger, sa.ForeignKey("admin.id")),
            sa.Column("requested_at", sa.DateTime(timezone=True)),
            sa.Column("handover_document_link", sa.Text),
            sa.Column("ncr_document_link", sa.Text),
            sa.Column("project_report_document_link", sa.Text),
            sa.Column("reviewed_by_id", sa.BigInteger, sa.ForeignKey("admin.id")),
            sa.Column("reviewed_at", sa.DateTime(timezone=True)),
            sa.Column("review_notes", sa.Text),
            sa.CheckConstraint("action IN ('start', 'finish')", name="ck_job_approval_action"),
            sa.CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="ck_job_approval_status"),
        )
        op.create_index("ix_job_approval_requests_job_id", "job_approval_requests", ["job_id"])
