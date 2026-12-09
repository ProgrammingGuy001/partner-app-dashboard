"""Let a manager reject purchase-order and vendor-bill requests, with a reason."""

import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

_COLUMNS = [
    ("rejected_by_id", sa.Integer(), sa.ForeignKey("admin.id")),
    ("rejected_at", sa.DateTime(timezone=True), None),
    ("reject_reason", sa.Text(), None),
    ("bill_rejected_by_id", sa.Integer(), sa.ForeignKey("admin.id")),
    ("bill_rejected_at", sa.DateTime(timezone=True), None),
    ("bill_reject_reason", sa.Text(), None),
]


def _existing() -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns("purchase_order_requests")}


def _set_checks(statuses: str, bill_statuses: str) -> None:
    op.execute("ALTER TABLE purchase_order_requests DROP CONSTRAINT IF EXISTS ck_po_request_status")
    op.execute("ALTER TABLE purchase_order_requests DROP CONSTRAINT IF EXISTS ck_po_request_bill_status")
    op.execute(f"ALTER TABLE purchase_order_requests ADD CONSTRAINT ck_po_request_status CHECK (status IN ({statuses}))")
    op.execute(
        "ALTER TABLE purchase_order_requests ADD CONSTRAINT ck_po_request_bill_status "
        f"CHECK (bill_status IN ({bill_statuses}))"
    )


def upgrade():
    have = _existing()
    for name, type_, fk in _COLUMNS:
        if name not in have:
            op.add_column("purchase_order_requests", sa.Column(name, type_, fk, nullable=True))
    _set_checks("'pending', 'approved', 'rejected'", "'not_requested', 'pending', 'approved', 'rejected'")


def downgrade():
    op.execute("UPDATE purchase_order_requests SET status = 'pending' WHERE status = 'rejected'")
    op.execute("UPDATE purchase_order_requests SET bill_status = 'not_requested' WHERE bill_status = 'rejected'")
    _set_checks("'pending', 'approved'", "'not_requested', 'pending', 'approved'")
    have = _existing()
    for name, _, _ in reversed(_COLUMNS):
        if name in have:
            op.drop_column("purchase_order_requests", name)
