"""Counters, suppression list and SES feedback (bounce / complaint / delivery / unsubscribe) handling."""
import logging
from datetime import datetime, timezone

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import utcnow
from ..models import Campaign, CampaignLead, Lead, StatBucket, Suppression

log = logging.getLogger("outreach.events")

_insert = sqlite_insert if settings.is_sqlite else pg_insert

REASON_TO_LEAD_STATUS = {"bounce": "bounced", "complaint": "complained", "unsubscribe": "unsubscribed"}


async def bump(session: AsyncSession, campaign_id: int, type_: str, n: int = 1, ts: datetime | None = None) -> None:
    hour = (ts or utcnow()).replace(minute=0, second=0, microsecond=0)
    stmt = _insert(StatBucket).values(campaign_id=campaign_id, hour=hour, type=type_, count=n)
    stmt = stmt.on_conflict_do_update(
        index_elements=["campaign_id", "hour", "type"], set_={"count": StatBucket.count + n}
    )
    await session.execute(stmt)


async def totals(session: AsyncSession, campaign_id: int | None = None) -> dict[str, int]:
    q = select(StatBucket.type, func.sum(StatBucket.count)).group_by(StatBucket.type)
    if campaign_id is not None:
        q = q.where(StatBucket.campaign_id == campaign_id)
    return {t: int(c or 0) for t, c in (await session.execute(q)).all()}


async def totals_by_campaign(session: AsyncSession) -> dict[int, dict[str, int]]:
    q = select(StatBucket.campaign_id, StatBucket.type, func.sum(StatBucket.count)).group_by(
        StatBucket.campaign_id, StatBucket.type
    )
    out: dict[int, dict[str, int]] = {}
    for cid, t, c in (await session.execute(q)).all():
        out.setdefault(cid, {})[t] = int(c or 0)
    return out


async def suppress(session: AsyncSession, email: str, reason: str, source: str = "") -> None:
    email = email.strip().lower()
    if not email:
        return
    stmt = _insert(Suppression).values(email=email, reason=reason, source=source[:300], created_at=utcnow())
    await session.execute(stmt.on_conflict_do_nothing(index_elements=["email"]))
    lead_status = REASON_TO_LEAD_STATUS.get(reason)
    if lead_status:
        await session.execute(
            update(Lead).where(Lead.email == email, Lead.status == "active").values(status=lead_status)
        )


async def is_suppressed(session: AsyncSession, email: str) -> bool:
    q = select(Suppression.id).where(Suppression.email == email.strip().lower()).limit(1)
    return (await session.execute(q)).first() is not None


async def find_row(session: AsyncSession, message_id: str | None, email: str) -> CampaignLead | None:
    email = email.strip().lower()
    if message_id:
        q = select(CampaignLead).where(CampaignLead.message_id == message_id)
        rows = (await session.execute(q)).scalars().all()
        for r in rows:
            if r.email.lower() == email:
                return r
        if rows:
            return rows[0]
    q = (
        select(CampaignLead)
        .where(CampaignLead.email == email, CampaignLead.sent_at.is_not(None))
        .order_by(CampaignLead.sent_at.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalars().first()


async def check_thresholds(session: AsyncSession, campaign_id: int) -> None:
    """Auto-pause a running campaign whose hard-bounce or complaint rate crosses the safety threshold."""
    camp = await session.get(Campaign, campaign_id)
    if not camp or camp.status != "running":
        return
    t = await totals(session, campaign_id)
    sent = t.get("sent", 0)
    if sent < settings.BOUNCE_MIN_SAMPLE:
        return
    bounce_limit = camp.bounce_threshold if camp.bounce_threshold is not None else settings.BOUNCE_THRESHOLD_PERCENT
    bounce_rate = t.get("hard_bounced", 0) / sent * 100
    complaint_rate = t.get("complained", 0) / sent * 100
    reason = ""
    if bounce_rate > bounce_limit:
        reason = f"Auto-paused: bounce rate {bounce_rate:.2f}% exceeded the {bounce_limit:g}% safety threshold"
    elif complaint_rate > settings.COMPLAINT_THRESHOLD_PERCENT:
        reason = (
            f"Auto-paused: complaint rate {complaint_rate:.3f}% exceeded the "
            f"{settings.COMPLAINT_THRESHOLD_PERCENT:g}% safety threshold"
        )
    if reason:
        camp.status = "paused"
        camp.pause_reason = reason
        log.warning("Campaign %s %s", campaign_id, reason)


def _parse_ts(value: str | None) -> datetime:
    if value:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
            return dt
        except ValueError:
            pass
    return utcnow()


async def handle_ses_event(session: AsyncSession, payload: dict) -> str:
    """Process one SES notification (SNS 'notificationType' or event-publishing 'eventType' format)."""
    kind = (payload.get("notificationType") or payload.get("eventType") or "").lower()
    message_id = (payload.get("mail") or {}).get("messageId")
    touched: set[int] = set()

    if kind == "bounce":
        b = payload.get("bounce") or {}
        hard = (b.get("bounceType") or "Permanent") != "Transient"
        ts = _parse_ts(b.get("timestamp"))
        for rcpt in b.get("bouncedRecipients") or []:
            email = (rcpt.get("emailAddress") or "").strip().lower()
            if not email:
                continue
            diag = rcpt.get("diagnosticCode") or f"{b.get('bounceType', '')}/{b.get('bounceSubType', '')}"
            row = await find_row(session, message_id, email)
            if row and row.bounced_at is None:
                row.bounced_at = ts
                row.bounce_type = "hard" if hard else "soft"
                row.status = "bounced"
                row.error = diag[:1000]
                await bump(session, row.campaign_id, "bounced", ts=ts)
                if hard:
                    await bump(session, row.campaign_id, "hard_bounced", ts=ts)
                touched.add(row.campaign_id)
            if hard:
                await suppress(session, email, "bounce", diag)
    elif kind == "complaint":
        c = payload.get("complaint") or {}
        ts = _parse_ts(c.get("timestamp"))
        for rcpt in c.get("complainedRecipients") or []:
            email = (rcpt.get("emailAddress") or "").strip().lower()
            if not email:
                continue
            row = await find_row(session, message_id, email)
            if row and row.complained_at is None:
                row.complained_at = ts
                row.status = "complained"
                await bump(session, row.campaign_id, "complained", ts=ts)
                touched.add(row.campaign_id)
            await suppress(session, email, "complaint", c.get("complaintFeedbackType") or "SES complaint")
    elif kind == "delivery":
        d = payload.get("delivery") or {}
        ts = _parse_ts(d.get("timestamp"))
        for email in d.get("recipients") or []:
            row = await find_row(session, message_id, email)
            if row and row.delivered_at is None:
                row.delivered_at = ts
                if row.status == "sent":
                    row.status = "delivered"
                await bump(session, row.campaign_id, "delivered", ts=ts)
    else:
        return f"ignored:{kind or 'unknown'}"

    await session.flush()
    for cid in touched:
        await check_thresholds(session, cid)
    return kind


async def unsubscribe_row(session: AsyncSession, row: CampaignLead) -> None:
    if row.unsubscribed_at is None:
        row.unsubscribed_at = utcnow()
        if row.status in ("sent", "delivered"):
            row.status = "unsubscribed"
        await bump(session, row.campaign_id, "unsubscribed")
    await suppress(session, row.email, "unsubscribe", f"campaign:{row.campaign_id}")
