"""Job day/slots an admin cleared on purpose, so the default roster refill skips them."""

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def _has_table() -> bool:
    return "roster_cleared_slots" in sa.inspect(op.get_bind()).get_table_names()


def upgrade():
    if _has_table():
        return
    op.create_table(
        "roster_cleared_slots",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey("jobs.id"), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("slot_number", sa.Integer(), nullable=False),
        sa.UniqueConstraint("job_id", "work_date", "slot_number", name="uq_roster_cleared_slot"),
    )
    op.create_index("ix_roster_cleared_slots_job_id", "roster_cleared_slots", ["job_id"])


def downgrade():
    if _has_table():
        op.drop_index("ix_roster_cleared_slots_job_id", table_name="roster_cleared_slots")
        op.drop_table("roster_cleared_slots")
