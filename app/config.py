from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit
from typing import List, Optional

from dotenv import load_dotenv
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

APP_DIR = Path(__file__).resolve().parent


@lru_cache(maxsize=1)
def get_env_file() -> str:
    """
    Read env.mode file to determine which environment file to load.
    Returns an absolute path to app/.env or app/.env.test based on env.mode content.
    """
    mode_file = APP_DIR / "env.mode"

    def env_path(filename: str) -> str:
        return str((APP_DIR / filename).resolve())

    if not mode_file.exists():
        return env_path(".env.test")

    try:
        content = mode_file.read_text(encoding="utf-8").strip()
        for line in content.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("ENVIRONMENT="):
                mode = line.split("=", 1)[1].strip().lower()
                if mode == "prod":
                    return env_path(".env")
                if mode == "test":
                    return env_path(".env.test")
                break
    except OSError:
        return env_path(".env.test")

    return env_path(".env.test")

# Load file defaults without replacing deployment-provided environment variables.
# In production, DATABASE_URL and secrets must come from the runtime environment.
_active_env_file = get_env_file()
load_dotenv(_active_env_file, override=False)


class Settings(BaseSettings):
    # Environment
    ENVIRONMENT: str = "test"  # "test" or "prod"

    # Database
    DATABASE_URL: str
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 20
    DB_POOL_TIMEOUT: int = 30
    DB_POOL_RECYCLE: int = 3600

    # Project
    PROJECT_NAME: str = "Modula Admin Dashboard"

    # JWT
    SECRET_KEY: str
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    ADMIN_AUTH_COOKIE_NAME: str = "admin_access_token"
    IP_AUTH_COOKIE_NAME: str = "ip_access_token"
    ADMIN_REFRESH_COOKIE_NAME: str = "admin_refresh_token"
    IP_REFRESH_COOKIE_NAME: str = "ip_refresh_token"
    SERVICE_SECRET_KEY: str

    # Google Sheets sync (disabled while either is empty)
    GOOGLE_SERVICE_ACCOUNT_JSON: str = ""
    GOOGLE_SHEETS_FOLDER_ID: str = ""

    # Bootstrap dev account. Seeded on startup when both are set; the password is
    # only applied when the account is first created, never on later boots.
    DEV_EMAIL: Optional[str] = None
    DEV_PASSWORD: Optional[str] = None

    # AWS
    AWS_ACCESS_KEY_ID: str
    AWS_SECRET_ACCESS_KEY: str
    AWS_REGION: str
    AWS_S3_BUCKET: str

    # SMS Service
    RML_SMS_USERNAME: str
    RML_SMS_PASSWORD: str
    RML_SMS_SENDER_ID: str
    RML_SMS_ENTITY_ID: str
    RML_SMS_TEMPLATE_ID: str

    # Attestr API
    ATTESTR_API_KEY: str

    # KYC field-level encryption key — 64 hex chars (32 bytes, AES-256)
    # Generate: python -c "import os,binascii; print(binascii.hexlify(os.urandom(32)).decode())"
    KYC_ENCRYPTION_KEY: str

    @field_validator("KYC_ENCRYPTION_KEY")
    @classmethod
    def validate_kyc_key(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) != 64 or not all(c in "0123456789abcdefABCDEF" for c in cleaned):
            raise ValueError("KYC_ENCRYPTION_KEY must be 64 hex characters (32 bytes)")
        return cleaned

    # OTP Settings
    OTP_EXPIRY_MINUTES: int = 10
    OTP_LENGTH: int = 6
    OTP_MAX_ATTEMPTS: int = 5
    OTP_DEBUG_LOG_ENABLED: bool = False
    SMS_SEND_ENABLED: Optional[bool] = None
    # Partner app test number. With ENVIRONMENT=test it signs in without an OTP. Elsewhere it
    # does nothing unless TEST_LOGIN_CODE is also set: then no SMS goes out and that code is the OTP.
    TEST_LOGIN_PHONE: Optional[str] = None
    TEST_LOGIN_CODE: Optional[str] = None

    @field_validator("TEST_LOGIN_PHONE")
    @classmethod
    def validate_test_login_phone(cls, v: Optional[str]) -> Optional[str]:
        digits = (v or "").strip().removeprefix("+")
        if not digits:
            return None
        if len(digits) == 10:
            digits = "91" + digits
        if not (digits.isascii() and digits.isdigit() and len(digits) == 12 and digits.startswith("91")):
            raise ValueError("TEST_LOGIN_PHONE must be a 10-digit mobile number, with or without 91")
        return digits

    @field_validator("TEST_LOGIN_CODE")
    @classmethod
    def validate_test_login_code(cls, v: Optional[str]) -> Optional[str]:
        code = (v or "").strip()
        if not code:
            return None
        if not (code.isascii() and code.isdigit() and len(code) == 6):
            raise ValueError("TEST_LOGIN_CODE must be exactly 6 digits")
        if len(set(code)) == 1 or code in "01234567890" or code in "09876543210":
            raise ValueError("TEST_LOGIN_CODE is too easy to guess")
        return code

    # CORS allowed origins (comma-separated in .env)
    CORS_ORIGINS: str = "http://localhost,http://localhost:3000,http://localhost:5174,http://localhost:5173,https://partner.modula.in,https://partner-app-dashboard-navy.vercel.app,https://modula-admin.vercel.app"

    # Google sign-in through centralauth (Keycloak realm modula, client partner-dashboard).
    # Unset HUB_ISSUER keeps the button off; password login works either way.
    HUB_ISSUER: Optional[str] = None  # https://<KC_HOSTNAME>/realms/modula
    HUB_CLIENT_ID: str = "partner-dashboard"
    HUB_CLIENT_SECRET: Optional[str] = None
    HUB_REDIRECT_URI: Optional[str] = None  # https://<api host>/auth/hub/callback
    # Where the browser lands after sign-in (the admin dashboard's origin).
    ADMIN_DASHBOARD_URL: str = "http://localhost:5174"
    # Google Workspace domains (the ID token's hd claim) allowed to sign in.
    HUB_WORKSPACE_DOMAINS: str = "ayena.in,modula.in"

    # Trusted Proxy Hosts (comma-separated in .env)
    TRUSTED_PROXY_HOSTS: str = "127.0.0.1"

    # File Upload Settings
    MAX_UPLOAD_SIZE_MB: int = 10
    ALLOWED_FILE_EXTENSIONS: str = ".jpg,.jpeg,.png,.pdf,.doc,.docx"

    # Document automation service
    DOCUMENT_AUTOMATION_URL: str = "http://127.0.0.1:3000"

    # API performance / observability
    API_REQUEST_LOGGING_ENABLED: bool = True
    SLOW_REQUEST_LOG_MS: int = 1000
    GZIP_MIN_SIZE: int = 1024
    GZIP_COMPRESS_LEVEL: int = 5

    # Odoo Settings (optional - only needed if Odoo integration is used)
    ODOO_URL: Optional[str] = None
    ODOO_DB: Optional[str] = None
    ODOO_USERNAME: Optional[str] = None
    ODOO_PASSWORD: Optional[str] = None
    ODOO_RPC_TIMEOUT_SECONDS: int = 30

    # Ola Maps address search (optional). The key stays on the server; the dashboard
    # calls /jobs/places/*. Ola's free tier is 100,000 calls a month per API, and we
    # stop at the cap below so a busy month never turns into a bill.
    OLA_MAPS_API_KEY: Optional[str] = None
    OLA_MAPS_MONTHLY_CAP: int = 90000
    # Default Odoo company for lookups that do not resolve one from the record.
    ODOO_COMPANY_ID: int = 1
    # Set to "false" to disable SSL verification for Odoo (dev only, never in prod)
    ODOO_SSL_VERIFY: str = "true"
    # Shared secret for the inbound Odoo CRM lead webhook. Unset disables the endpoint.
    CRM_WEBHOOK_SECRET: Optional[str] = None

    # Interakt WhatsApp visit notification. Both values are required to send; leaving
    # either unset keeps roster writes working without external messaging.
    INTERAKT_API_KEY: Optional[str] = None
    # The two approved templates. Both take the same four body values: customer name,
    # IP name, job type, IP phone number.
    INTERAKT_VISIT_TEMPLATE_NAME: Optional[str] = "partner_app_tpl_1"
    INTERAKT_REMINDER_TEMPLATE_NAME: Optional[str] = "partner_app_tpl_2"
    INTERAKT_VISIT_TEMPLATE_LANGUAGE: str = "en"
    INTERAKT_CAMPAIGN_ID: Optional[str] = None
    INTERAKT_COUNTRY_CODE: str = "+91"
    # Shared secret for Interakt's delivery-status callback. Unset disables the endpoint.
    INTERAKT_WEBHOOK_SECRET: Optional[str] = None

    ModulaCare_URL: str

    @field_validator("SECRET_KEY")
    @classmethod
    def validate_secret_key(cls, v: str) -> str:
        if not v or len(v) < 32:
            raise ValueError("SECRET_KEY must be at least 32 characters long")
        return v

    @property
    def cors_origins_list(self) -> List[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def trusted_hosts_list(self) -> List[str]:
        return [h.strip() for h in self.TRUSTED_PROXY_HOSTS.split(",")]

    @property
    def allowed_extensions_list(self) -> List[str]:
        return [e.strip().lower() for e in self.ALLOWED_FILE_EXTENSIONS.split(",")]

    @property
    def normalized_environment(self) -> str:
        return self.ENVIRONMENT.strip().lower()

    @property
    def is_secure_cookie_environment(self) -> bool:
        return self.normalized_environment in {"production", "prod", "staging"}

    @property
    def log_plaintext_otp(self) -> bool:
        """Never log an OTP in a secure environment, whatever the .env says.

        A plaintext OTP in the log is a working credential for anyone with log
        access, so OTP_DEBUG_LOG_ENABLED is treated as a local-development
        convenience that production cannot switch back on by accident.
        """
        return self.OTP_DEBUG_LOG_ENABLED and not self.is_secure_cookie_environment

    def is_test_login_phone(self, phone_number: str) -> bool:
        """True only in the test environment, which refuses to start on a remote database."""
        return (
            self.normalized_environment == "test"
            and bool(self.TEST_LOGIN_PHONE)
            and phone_number == self.TEST_LOGIN_PHONE
        )

    def fixed_login_code(self, phone_number: str) -> Optional[str]:
        """The code that replaces the SMS one for the test number, or None for everyone else."""
        if self.TEST_LOGIN_PHONE and phone_number == self.TEST_LOGIN_PHONE:
            return self.TEST_LOGIN_CODE
        return None

    def check_environment_matches_database(self) -> None:
        """Refuse to run in test mode against a remote database.

        A deploy that forgets ENVIRONMENT=prod would otherwise run with insecure cookies,
        open /docs and silent SMS, against real data.
        """
        if self.normalized_environment != "test":
            return
        url = urlsplit(self.DATABASE_URL)
        if url.scheme.startswith("sqlite") or url.hostname in {"localhost", "127.0.0.1", "db"}:
            return
        raise RuntimeError(
            "ENVIRONMENT is 'test' but DATABASE_URL points at a remote database "
            f"({url.hostname}). Set ENVIRONMENT=prod for a real deployment, or use a local database."
        )

    @property
    def expose_api_docs(self) -> bool:
        """/docs publishes every route and schema, including KYC and bank fields."""
        return not self.is_secure_cookie_environment

    @property
    def should_send_sms(self) -> bool:
        if self.SMS_SEND_ENABLED is not None:
            return self.SMS_SEND_ENABLED
        return self.normalized_environment in {"production", "prod", "staging"}

    model_config = SettingsConfigDict(
        env_file=get_env_file(),
        case_sensitive=True,
        extra="ignore",
    )


settings = Settings()
