"""Admin phone number, so installers can call their supervisor."""

import sqlalchemy as sa
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    insp = sa.inspect(op.get_bind())
    return "phone_number" in {c["name"] for c in insp.get_columns("admin")}


def upgrade():
    if not _has_column():
        op.add_column("admin", sa.Column("phone_number", sa.String(), nullable=True))


def downgrade():
    if _has_column():
        op.drop_column("admin", "phone_number")
