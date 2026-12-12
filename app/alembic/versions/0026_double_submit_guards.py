"""One Sunday request per supervisor per date.

Never deletes data and never blocks start-up: if duplicates already exist, the
index is skipped with a warning. The app-level check in sunday_work_request.py
still refuses new duplicates. Once the old ones are resolved by hand, create the
index manually (the statement is in the warning).
"""

import logging

import sqlalchemy as sa
from alembic import op

logger = logging.getLogger("alembic.runtime.migration")

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

INDEX = "uq_sunday_work_request_admin_date"


def upgrade():
    bind = op.get_bind()
    if INDEX in {i["name"] for i in sa.inspect(bind).get_indexes("sunday_work_requests")}:
        return
    duplicates = bind.execute(sa.text(
        "SELECT admin_id, request_date FROM sunday_work_requests WHERE admin_id IS NOT NULL "
        "GROUP BY admin_id, request_date HAVING COUNT(*) > 1"
    )).fetchall()
    if duplicates:
        logger.warning(
            "Skipped %s: duplicate supervisor Sunday requests exist (%s). Resolve them, then run: "
            "CREATE UNIQUE INDEX %s ON sunday_work_requests (admin_id, request_date) "
            "WHERE admin_id IS NOT NULL",
            INDEX, ", ".join(f"admin {r[0]} on {r[1]}" for r in duplicates), INDEX,
        )
        return
    op.create_index(
        INDEX, "sunday_work_requests", ["admin_id", "request_date"], unique=True,
        postgresql_where=sa.text("admin_id IS NOT NULL"),
    )


def downgrade():
    if INDEX in {i["name"] for i in sa.inspect(op.get_bind()).get_indexes("sunday_work_requests")}:
        op.drop_index(INDEX, table_name="sunday_work_requests")
