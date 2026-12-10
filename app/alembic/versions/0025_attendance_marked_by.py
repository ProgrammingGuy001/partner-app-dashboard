"""Record which superadmin marked attendance on someone's behalf."""

import sqlalchemy as sa
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None

TABLES = ("daily_attendance", "admin_attendance")


def _has_column(table: str) -> bool:
    return "marked_by_admin_id" in {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade():
    for table in TABLES:
        if not _has_column(table):
            op.add_column(
                table,
                sa.Column("marked_by_admin_id", sa.Integer(), sa.ForeignKey("admin.id"), nullable=True),
            )


def downgrade():
    for table in TABLES:
        if _has_column(table):
            op.drop_column(table, "marked_by_admin_id")
