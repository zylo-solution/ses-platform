from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(PROJECT_DIR / ".env"), str(BACKEND_DIR / ".env")),
        extra="ignore",
    )

    # --- Core ---
    DATABASE_URL: str = ""  # blank -> local SQLite file
    REDIS_URL: str = ""  # blank -> embedded in-process worker
    WORKER_MODE: str = "auto"  # auto | embedded | celery
    SECRET_KEY: str = "change-me-to-a-long-random-string"
    ADMIN_PASSWORD: str = ""  # blank -> dashboard auth disabled (local use only)
    PUBLIC_BASE_URL: str = "http://localhost:8000"  # public URL of this API (unsubscribe/tracking/webhook)
    FRONTEND_URL: str = "http://localhost:3000"  # comma separated list allowed
    DATA_DIR: str = str(BACKEND_DIR / "data")
    DEFAULT_TIMEZONE: str = "America/New_York"
    DEFAULT_REPLY_TO: str = ""

    # --- Amazon SES ---
    SES_SMTP_HOST: str = "email-smtp.us-east-1.amazonaws.com"
    SES_SMTP_PORT: int = 587
    SES_SMTP_USER: str = ""
    SES_SMTP_PASS: str = ""
    AWS_REGION: str = "us-east-1"
    AWS_ACCESS_KEY_ID: str = ""
    AWS_SECRET_ACCESS_KEY: str = ""
    SES_CONFIGURATION_SET: str = ""
    SES_MAX_SEND_RATE: float = 10.0  # emails/second across the whole account (keep below your SES quota)

    # --- Deliverability protection ---
    BOUNCE_THRESHOLD_PERCENT: float = 4.5
    COMPLAINT_THRESHOLD_PERCENT: float = 0.08
    BOUNCE_MIN_SAMPLE: int = 50  # don't auto-pause before this many emails were sent
    SNS_VERIFY_SIGNATURE: bool = True
    SNS_TOPIC_ARN: str = ""  # optional allow-list, comma separated

    # --- Engine ---
    ENGINE_TICK_SECONDS: float = 2.0

    @property
    def database_url(self) -> str:
        url = self.DATABASE_URL.strip()
        if not url:
            Path(self.DATA_DIR).mkdir(parents=True, exist_ok=True)
            return f"sqlite+aiosqlite:///{Path(self.DATA_DIR).as_posix()}/outreach.db"
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://"):]
        if url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://"):]
        if url.startswith("sqlite:///"):
            url = "sqlite+aiosqlite:///" + url[len("sqlite:///"):]
        return url

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def worker_mode(self) -> str:
        mode = self.WORKER_MODE.strip().lower()
        if mode in ("embedded", "celery"):
            return mode
        return "celery" if self.REDIS_URL.strip() else "embedded"

    @property
    def upload_dir(self) -> Path:
        p = Path(self.DATA_DIR) / "uploads"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def public_url(self) -> str:
        return self.PUBLIC_BASE_URL.rstrip("/")

    @property
    def cors_origins(self) -> list[str]:
        origins = {o.strip().rstrip("/") for o in self.FRONTEND_URL.split(",") if o.strip()}
        origins.update({"http://localhost:3000", "http://127.0.0.1:3000"})
        return sorted(origins)


settings = Settings()
