from datetime import datetime, timezone

from sqlalchemy import event, inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import settings


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    """Naive UTC datetime. Everything in the DB is stored as naive UTC."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(dt: datetime | None) -> str | None:
    return dt.isoformat(timespec="seconds") + "Z" if dt else None


if settings.is_sqlite:
    engine = create_async_engine(settings.database_url, connect_args={"timeout": 60})

    @event.listens_for(engine.sync_engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA busy_timeout=60000")
        cur.close()
else:
    engine = create_async_engine(settings.database_url, pool_pre_ping=True, pool_size=10, max_overflow=20)

SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def get_session():
    async with SessionLocal() as session:
        yield session


# Columns added after the first release: (table, column, SQL type, default for existing rows).
# create_all() never alters existing tables, so these are added in place on startup.
_TRUE = "1" if settings.is_sqlite else "TRUE"
ADDED_COLUMNS = [
    ("campaigns", "pacing_mode", "VARCHAR(10)", "'sender'"),  # existing campaigns keep per-mailbox delays
    ("campaigns", "delay_min", "INTEGER", "60"),
    ("campaigns", "delay_max", "INTEGER", "180"),
    ("campaigns", "jitter_percent", "INTEGER", "30"),
    ("campaigns", "unsub_footer", "BOOLEAN", _TRUE),
    ("campaigns", "next_send_at", "TIMESTAMP", None),
    ("leads", "position", "DOUBLE PRECISION", None),
]

# Indexes added after the first release (CREATE INDEX IF NOT EXISTS works on PostgreSQL and SQLite).
ADDED_INDEXES = [
    "CREATE INDEX IF NOT EXISTS ix_leads_list_order ON leads (list_id, (COALESCE(position, id)), id)",
]


def _add_missing_columns(conn) -> None:
    inspector = inspect(conn)
    for table, column, sql_type, default in ADDED_COLUMNS:
        existing = {c["name"] for c in inspector.get_columns(table)}
        if column not in existing:
            ddl = f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}"
            if default is not None:
                ddl += f" DEFAULT {default}"
            conn.execute(text(ddl))
    for ddl in ADDED_INDEXES:
        conn.execute(text(ddl))


async def init_db() -> None:
    from . import models  # noqa: F401  (register tables)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_add_missing_columns)
