"""Jobs can be paused for one day: the site is skipped on the roster that day only."""

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    insp = sa.inspect(op.get_bind())
    return "paused_on" in {c["name"] for c in insp.get_columns("jobs")}


def upgrade():
    if not _has_column():
        op.add_column("jobs", sa.Column("paused_on", sa.Date(), nullable=True))


def downgrade():
    if _has_column():
        op.drop_column("jobs", "paused_on")
