"""Monthly counter of paid map API calls, so address search stays inside the free tier."""

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def _has_table() -> bool:
    return "map_api_usage" in sa.inspect(op.get_bind()).get_table_names()


def upgrade():
    if _has_table():
        return
    op.create_table(
        "map_api_usage",
        sa.Column("month", sa.String(7), primary_key=True),
        sa.Column("api", sa.String(32), primary_key=True),
        sa.Column("calls", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade():
    if _has_table():
        op.drop_table("map_api_usage")
