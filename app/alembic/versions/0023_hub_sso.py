"""Google sign-in through centralauth (Keycloak client partner-dashboard).

Schema:
- admin.sso_sub: Keycloak's stable subject, linked once on first Google sign-in.
- admin.workspace_email: the person's primary Google Workspace address, when it differs from the
  address they sign in with by password. Google sign-in returns the Workspace address, so an admin
  created as aslah@modula.in links through workspace_email = muhammed.aslah@ayena.in.
  admin.email is never changed: password logins and live sessions (whose tokens carry the email)
  keep working.
- A case-insensitive unique index on admin.email. Production never had the unique index the model
  declares; sign-in links by email, so two rows for one address must be impossible.

Data (checked against the Workspace directory on 2026-12-10): Workspace addresses and names for
existing admins, admins who have left deactivated, two new superadmins. Every statement is keyed on
an address, so it does nothing on a database without these rows. Downgrade drops the columns and
indexes; deactivations and new rows stay.
"""

import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

# admin.email -> (Workspace address, or None when it is already admin.email; Workspace name)
_DIRECTORY = {
    "aman.chauhan@ayena.in": (None, "Aman Singh Chauhan"),
    "amar.maurya@ayena.in": (None, "Amar Chand Maurya"),
    "praveen.raj@ayena.in": (None, "Praveen Raj Singh"),
    "prashant.singh@modula.in": ("prashant.singh@ayena.in", "Prashant Kumar Singh"),
    "aswin.p@modula.in": ("aswin.p@ayena.in", "Aswin P"),
    "aswin.s@modula.in": ("aswin.suresh@ayena.in", "Aswin Suresh M K"),
    "naveen@modula.in": ("naveen.c@ayena.in", "Naveen C"),
    "aslah@modula.in": ("muhammed.aslah@ayena.in", "Muhammed Aslah K P"),
    "aadish@modula.in": ("aadish.gupta@ayena.in", "Aadish Gupta"),
    "atul@modula.in": ("atul.saini@ayena.in", "Atul Saini"),
    "charan@modula.in": ("gandamalla.charan@ayena.in", "Gandamalla Charan"),
    "arjit@modula.in": ("arijit.karmakar@ayena.in", "Arijit Karmakar"),
    "vikas@modula.in": ("vikas.m@ayena.in", "Vikas M"),
}
_LEFT = ["akashdeep@modula.in", "akshay@modula.in", "mani@modula.in", "shyam.deshmukh@ayena.in"]
# New superadmins: no password, Google sign-in only.
_NEW_SUPERADMINS = {
    "ayush.mishra@ayena.in": "Ayush Mishra",
    "richard.doley@ayena.in": "Richard Doley",
}


def _columns() -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns("admin")}


def upgrade():
    have = _columns()
    for name in ("sso_sub", "workspace_email"):
        if name not in have:
            op.add_column("admin", sa.Column(name, sa.String(), nullable=True))
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_admin_sso_sub ON admin (sso_sub)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_admin_workspace_email ON admin (lower(workspace_email))")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_admin_email_lower ON admin (lower(email))")

    bind = op.get_bind()
    fill = sa.text(
        "UPDATE admin SET workspace_email = COALESCE(:workspace, workspace_email), "
        "name = COALESCE(NULLIF(TRIM(name), ''), :name) WHERE lower(email) = :email"
    )
    for email, (workspace, name) in _DIRECTORY.items():
        bind.execute(fill, {"email": email, "workspace": workspace, "name": name})
    bind.execute(
        sa.text("UPDATE admin SET is_active = false WHERE lower(email) = ANY(:emails)"),
        {"emails": _LEFT},
    )
    add = sa.text(
        "INSERT INTO admin (email, name, is_active, is_approved, is_superadmin, is_dev, is_city_ops, created_at) "
        "SELECT :email, :name, true, true, true, false, false, now() "
        "WHERE NOT EXISTS (SELECT 1 FROM admin WHERE lower(email) = :email OR lower(workspace_email) = :email)"
    )
    for email, name in _NEW_SUPERADMINS.items():
        bind.execute(add, {"email": email, "name": name})


def downgrade():
    for index in ("ix_admin_email_lower", "ix_admin_workspace_email", "ix_admin_sso_sub"):
        op.execute(f"DROP INDEX IF EXISTS {index}")
    have = _columns()
    for name in ("workspace_email", "sso_sub"):
        if name in have:
            op.drop_column("admin", name)
