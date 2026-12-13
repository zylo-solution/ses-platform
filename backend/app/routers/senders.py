from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session, iso, utcnow
from ..models import SenderAccount
from ..security import encrypt, require_auth
from ..services.engine import effective_daily_limit, sender_day_key, sender_sent_today
from ..services.importer import EMAIL_RE
from ..services.mailer import send_once, smtp_config
from ..services.render import build_message

router = APIRouter(prefix="/api/senders", tags=["senders"], dependencies=[Depends(require_auth)])


class SenderIn(BaseModel):
    from_name: str = ""
    email: str
    reply_to: str = ""
    transport: str = Field(default="smtp", pattern="^(smtp|ses_api)$")
    smtp_host: str = ""
    smtp_port: int = Field(default=0, ge=0, le=65535)
    smtp_user: str = ""
    smtp_pass: str | None = None  # None = keep existing, "" = clear (use .env)
    daily_limit: int = Field(default=50, ge=1, le=50000)
    min_delay: int = Field(default=30, ge=0, le=86400)
    max_delay: int = Field(default=90, ge=0, le=86400)
    warmup_enabled: bool = False
    warmup_start: int = Field(default=50, ge=1, le=50000)
    warmup_increment: int = Field(default=25, ge=0, le=50000)
    is_active: bool = True


class TestIn(BaseModel):
    to: str


def serialize(s: SenderAccount) -> dict:
    day_key = sender_day_key()
    cfg = smtp_config(s)
    return {
        "id": s.id,
        "from_name": s.from_name,
        "email": s.email,
        "reply_to": s.reply_to,
        "transport": s.transport,
        "smtp_host": s.smtp_host,
        "smtp_port": s.smtp_port,
        "smtp_user": s.smtp_user,
        "has_password": bool(s.smtp_pass_enc),
        "effective_host": cfg["host"],
        "effective_port": cfg["port"],
        "credentials_configured": bool(cfg["user"] and cfg["password"]) if s.transport == "smtp" else True,
        "daily_limit": s.daily_limit,
        "effective_daily_limit": effective_daily_limit(s, date.fromisoformat(day_key)),
        "min_delay": s.min_delay,
        "max_delay": s.max_delay,
        "warmup_enabled": s.warmup_enabled,
        "warmup_start": s.warmup_start,
        "warmup_increment": s.warmup_increment,
        "is_active": s.is_active,
        "sent_today": sender_sent_today(s, day_key),
        "total_sent": s.total_sent,
        "last_error": s.last_error,
        "last_test_at": iso(s.last_test_at),
        "last_test_ok": s.last_test_ok,
        "created_at": iso(s.created_at),
    }


def _apply(s: SenderAccount, data: SenderIn) -> None:
    email = data.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(422, "Sender email is not a valid address")
    reply_to = data.reply_to.strip()
    if reply_to and not EMAIL_RE.match(reply_to):
        raise HTTPException(422, "Reply-To is not a valid address")
    if data.max_delay < data.min_delay:
        raise HTTPException(422, "Maximum delay must be greater than or equal to minimum delay")
    s.from_name = data.from_name.strip()
    s.email = email
    s.reply_to = reply_to
    s.transport = data.transport
    s.smtp_host = data.smtp_host.strip()
    s.smtp_port = data.smtp_port
    s.smtp_user = data.smtp_user.strip()
    if data.smtp_pass is not None:
        s.smtp_pass_enc = encrypt(data.smtp_pass)
    s.daily_limit = data.daily_limit
    s.min_delay = data.min_delay
    s.max_delay = data.max_delay
    if data.warmup_enabled and not s.warmup_enabled:
        s.warmup_started_at = utcnow()
    s.warmup_enabled = data.warmup_enabled
    s.warmup_start = data.warmup_start
    s.warmup_increment = data.warmup_increment
    s.is_active = data.is_active


@router.get("")
async def list_senders(session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(SenderAccount).order_by(SenderAccount.id))).scalars().all()
    return [serialize(s) for s in rows]


@router.post("")
async def create_sender(data: SenderIn, session: AsyncSession = Depends(get_session)):
    email = data.email.strip().lower()
    exists = (await session.execute(select(SenderAccount.id).where(SenderAccount.email == email))).first()
    if exists:
        raise HTTPException(409, "A sender with this email already exists")
    s = SenderAccount(email=email, reply_to=settings.DEFAULT_REPLY_TO)
    _apply(s, data)
    session.add(s)
    await session.commit()
    return serialize(s)


@router.put("/{sender_id}")
async def update_sender(sender_id: int, data: SenderIn, session: AsyncSession = Depends(get_session)):
    s = await session.get(SenderAccount, sender_id)
    if not s:
        raise HTTPException(404, "Sender not found")
    email = data.email.strip().lower()
    clash = (
        await session.execute(select(SenderAccount.id).where(SenderAccount.email == email, SenderAccount.id != sender_id))
    ).first()
    if clash:
        raise HTTPException(409, "A sender with this email already exists")
    _apply(s, data)
    await session.commit()
    return serialize(s)


@router.delete("/{sender_id}")
async def delete_sender(sender_id: int, session: AsyncSession = Depends(get_session)):
    s = await session.get(SenderAccount, sender_id)
    if not s:
        raise HTTPException(404, "Sender not found")
    await session.delete(s)
    await session.commit()
    return {"ok": True}


@router.post("/{sender_id}/test")
async def send_test(sender_id: int, data: TestIn, session: AsyncSession = Depends(get_session)):
    s = await session.get(SenderAccount, sender_id)
    if not s:
        raise HTTPException(404, "Sender not found")
    to = data.to.strip()
    if not EMAIL_RE.match(to):
        raise HTTPException(422, "Enter a valid recipient address")
    cfg = smtp_config(s)
    via = "the SES API" if s.transport == "ses_api" else f"{cfg['host']}:{cfg['port']} (STARTTLS)"
    text = (
        f"This is a test email from your outreach platform.\n\n"
        f"Sender: {s.email}\nSent via: {via}\nReply-To: {s.reply_to or '(none)'}\n\n"
        f"If you received this, the connection to Amazon SES works."
    )
    msg = build_message(s, to, f"SES connection test from {s.email}", text, None, None)
    result = await send_once(s, msg)
    s.last_test_at = utcnow()
    s.last_test_ok = result.ok
    s.last_error = "" if result.ok else result.error[:1000]
    await session.commit()
    return {"ok": result.ok, "message_id": result.message_id, "error": result.error, "via": via}
