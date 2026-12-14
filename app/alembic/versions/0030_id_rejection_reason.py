"""Remember why an installer's ID was sent back."""

from alembic import op
import sqlalchemy as sa

revision = "0030"
down_revision = "0029"
branch_labels = depends_on = None


def upgrade():
    op.add_column(
        "ip_user", sa.Column("id_rejection_reason", sa.String(300), nullable=True)
    )


def downgrade():
    op.drop_column("ip_user", "id_rejection_reason")
