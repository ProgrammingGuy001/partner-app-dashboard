"""Per-admin Google Sheet for editing Jobs and Roster."""

import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "admin_sheets",
        sa.Column("user_id", sa.BigInteger(), sa.ForeignKey("admin.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("spreadsheet_id", sa.String(), nullable=False),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("error_rows", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade():
    op.drop_table("admin_sheets")
