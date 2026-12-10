"""Optional notes an installer writes when checking in or out."""

import sqlalchemy as sa
from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    return "notes" in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("daily_attendance")}


def upgrade():
    if not _has_column():
        op.add_column("daily_attendance", sa.Column("notes", sa.Text(), nullable=True))


def downgrade():
    if _has_column():
        op.drop_column("daily_attendance", "notes")
