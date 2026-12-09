"""Drop the field app tables: the fieldapi/fieldapp applications were removed."""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_table("field_attendance")
    op.drop_table("ec_locations")
    op.drop_table("job_active_days")


def downgrade():
    # Recreates the empty tables by reusing 0015's upgrade. The dropped rows are not restored.
    path = Path(__file__).with_name("0015_field_app_tables.py")
    spec = importlib.util.spec_from_file_location("field_app_tables_0015", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.upgrade()
