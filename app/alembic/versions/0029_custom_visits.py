"""Retain numbered bookings and add dated visits with arbitrary crews."""

from alembic import op
import sqlalchemy as sa

revision = "0029"
down_revision = "0028"
branch_labels = depends_on = None
tables = ("job_roster_entries", "supervisor_roster_entries")


def upgrade():
    op.create_table(
        "roster_visits",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column(
            "job_id",
            sa.Integer(),
            sa.ForeignKey("jobs.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("work_date", sa.Date(), nullable=False, index=True),
        sa.Column("slot_start", sa.Time(), nullable=False),
        sa.Column("slot_end", sa.Time(), nullable=False),
        sa.Column("vendors", sa.JSON(), nullable=False),
        sa.Column(
            "created_by_admin_id",
            sa.BigInteger(),
            sa.ForeignKey("admin.id"),
            nullable=False,
        ),
        sa.CheckConstraint("slot_end > slot_start", name="ck_visit_times"),
        sa.UniqueConstraint(
            "job_id", "work_date", "slot_start", "slot_end", name="uq_visit_range"
        ),
    )
    for table in tables:
        with op.batch_alter_table(table) as batch:
            batch.alter_column("slot_number", existing_type=sa.Integer(), nullable=True)
            batch.add_column(sa.Column("visit_id", sa.String(32), nullable=True))
            batch.create_foreign_key(
                f"fk_{table}_visit", "roster_visits", ["visit_id"], ["id"]
            )
            batch.create_index(f"ix_{table}_visit_id", ["visit_id"])


def downgrade():
    if op.get_bind().execute(sa.text("SELECT 1 FROM roster_visits LIMIT 1")).first():
        raise RuntimeError("Custom visits exist. Downgrading would lose the schedule.")
    for table in tables:
        with op.batch_alter_table(table) as batch:
            batch.drop_index(f"ix_{table}_visit_id")
            batch.drop_constraint(f"fk_{table}_visit", type_="foreignkey")
            batch.drop_column("visit_id")
            batch.alter_column(
                "slot_number", existing_type=sa.Integer(), nullable=False
            )
    op.drop_table("roster_visits")
