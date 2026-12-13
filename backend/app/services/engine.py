"""Campaign sending engine.

All queue state lives in the database (campaign_leads.status), so campaigns survive restarts.
`tick()` is called every few seconds either by the embedded asyncio loop (zero-config mode) or by
Celery beat (Redis mode). Each tick claims due recipients for every running campaign that is inside
its schedule window, respecting per-campaign and per-sender limits, then sends them.
"""
import asyncio
import logging
import math
import random
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update

from ..config import settings
from ..db import SessionLocal, utcnow
from ..models import Campaign, CampaignLead, Lead, SenderAccount
from ..security import make_token
from .events import bump, is_suppressed
from .mailer import RateGate, send_with_backoff
from .render import build_message, lead_context, render_email

log = logging.getLogger("outreach.engine")

MAX_ATTEMPTS = 5
STUCK_AFTER = timedelta(minutes=15)
_gate = RateGate()


def safe_tz(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name or settings.DEFAULT_TIMEZONE)
    except Exception:
        return ZoneInfo("UTC")


def to_local(dt_utc: datetime, tz: ZoneInfo) -> datetime:
    return dt_utc.replace(tzinfo=timezone.utc).astimezone(tz)


def to_utc_naive(dt_local: datetime) -> datetime:
    return dt_local.astimezone(timezone.utc).replace(tzinfo=None)


def sender_day_key(now: datetime | None = None) -> str:
    return to_local(now or utcnow(), safe_tz(settings.DEFAULT_TIMEZONE)).date().isoformat()


def effective_daily_limit(sender: SenderAccount, today: date | None = None) -> int:
    """Daily limit after applying the optional warm-up ramp."""
    limit = max(sender.daily_limit, 0)
    if sender.warmup_enabled:
        started = (sender.warmup_started_at or sender.created_at or utcnow()).date()
        days = max(((today or utcnow().date()) - started).days, 0)
        limit = min(limit, sender.warmup_start + sender.warmup_increment * days)
    return max(limit, 0)


def sender_sent_today(sender: SenderAccount, day_key: str) -> int:
    return sender.sent_today if sender.sent_day == day_key else 0


def in_window(camp: Campaign, local: datetime) -> bool:
    if local.weekday() not in (camp.active_days or []):
        return False
    hhmm = local.strftime("%H:%M")
    start, end = camp.window_start or "00:00", camp.window_end or "23:59"
    if start <= end:
        return start <= hhmm < end
    return hhmm >= start or hhmm < end  # overnight window


async def _complete(session, camp: Campaign, reason: str = "") -> None:
    camp.status = "completed"
    camp.completed_at = utcnow()
    camp.pause_reason = reason
    await session.commit()
    log.info("Campaign %s completed %s", camp.id, reason)


async def process_campaign(campaign_id: int, budget: int) -> int:
    """Claim and send the recipients that are due right now. Returns number of send attempts."""
    async with SessionLocal() as s:
        camp = await s.get(Campaign, campaign_id)
        if not camp or camp.status != "running":
            return 0
        now = utcnow()
        tz = safe_tz(camp.timezone)
        local = to_local(now, tz)

        # crash recovery: recipients claimed long ago but never finished go back to the queue
        await s.execute(
            update(CampaignLead)
            .where(
                CampaignLead.campaign_id == campaign_id,
                CampaignLead.status == "sending",
                CampaignLead.claimed_at < now - STUCK_AFTER,
            )
            .values(status="queued")
        )
        await s.commit()

        if camp.end_at and now > camp.end_at:
            await _complete(s, camp, "End date reached")
            return 0
        if camp.start_at and now < camp.start_at:
            return 0
        if camp.throttle_until and now < camp.throttle_until:
            return 0
        if not in_window(camp, local):
            return 0

        day_start = to_utc_naive(local.replace(hour=0, minute=0, second=0, microsecond=0))
        sent_today = (
            await s.execute(
                select(func.count(CampaignLead.id)).where(
                    CampaignLead.campaign_id == campaign_id, CampaignLead.sent_at >= day_start
                )
            )
        ).scalar_one()
        sent_last_minute = (
            await s.execute(
                select(func.count(CampaignLead.id)).where(
                    CampaignLead.campaign_id == campaign_id, CampaignLead.sent_at >= now - timedelta(seconds=60)
                )
            )
        ).scalar_one()
        in_flight = (
            await s.execute(
                select(func.count(CampaignLead.id)).where(
                    CampaignLead.campaign_id == campaign_id, CampaignLead.status == "sending"
                )
            )
        ).scalar_one()

        rate = max(camp.rate_per_minute, 1)
        per_tick = max(1, math.ceil(rate * settings.ENGINE_TICK_SECONDS / 60))
        n = min(
            budget,
            max(camp.max_per_day, 0) - sent_today - in_flight,
            rate - sent_last_minute - in_flight,
            per_tick,
        )

        day_key = sender_day_key(now)
        today = date.fromisoformat(day_key)
        senders = (
            (
                await s.execute(
                    select(SenderAccount)
                    .where(SenderAccount.id.in_(camp.sender_ids or [0]), SenderAccount.is_active.is_(True))
                    .order_by(SenderAccount.id)
                )
            )
            .scalars()
            .all()
        )
        available = [
            x
            for x in senders
            if (x.next_available_at is None or x.next_available_at <= now)
            and sender_sent_today(x, day_key) < effective_daily_limit(x, today)
        ]
        n = min(n, len(available))

        if n <= 0:
            # Nothing can be sent now; still detect an exhausted queue so the campaign completes.
            if in_flight == 0:
                has_queued = (
                    await s.execute(
                        select(CampaignLead.id)
                        .where(CampaignLead.campaign_id == campaign_id, CampaignLead.status == "queued")
                        .limit(1)
                    )
                ).first()
                if not has_queued:
                    await _complete(s, camp)
            return 0

        rows = (
            (
                await s.execute(
                    select(CampaignLead)
                    .where(CampaignLead.campaign_id == campaign_id, CampaignLead.status == "queued")
                    .order_by(CampaignLead.id)
                    .limit(n)
                )
            )
            .scalars()
            .all()
        )
        if not rows:
            if in_flight == 0:
                await _complete(s, camp)
            return 0

        # round-robin across the senders that are free right now
        start = camp.rr_index % len(available)
        rotation = available[start:] + available[:start]
        for row, snd in zip(rows, rotation):
            row.status = "sending"
            row.sender_id = snd.id
            row.claimed_at = now
            snd.next_available_at = now + STUCK_AFTER  # reserved until the send finishes
        camp.rr_index = (camp.rr_index + len(rows)) % 1_000_000
        await s.commit()
        row_ids = [r.id for r in rows]

    results = await asyncio.gather(*(_send_one(rid) for rid in row_ids), return_exceptions=True)
    for rid, res in zip(row_ids, results):
        if isinstance(res, Exception):
            log.error("Unexpected error sending campaign_lead %s: %r", rid, res)
            await _requeue_after_crash(rid)
    return len(row_ids)


async def _requeue_after_crash(row_id: int) -> None:
    async with SessionLocal() as s:
        row = await s.get(CampaignLead, row_id)
        if row and row.status == "sending":
            row.attempts += 1
            row.status = "failed" if row.attempts >= MAX_ATTEMPTS else "queued"
            row.error = "Internal error while sending; see server logs"
            if row.status == "failed":
                await bump(s, row.campaign_id, "failed")
            if row.sender_id:
                snd = await s.get(SenderAccount, row.sender_id)
                if snd:
                    snd.next_available_at = utcnow() + timedelta(seconds=60)
            await s.commit()


async def _send_one(row_id: int) -> None:
    async with SessionLocal() as s:
        row = await s.get(CampaignLead, row_id)
        if not row or row.status != "sending":
            return
        camp = await s.get(Campaign, row.campaign_id)
        sender = await s.get(SenderAccount, row.sender_id)
        lead = await s.get(Lead, row.lead_id)

        if lead is None or lead.status != "active" or await is_suppressed(s, row.email):
            row.status = "skipped"
            row.error = "Skipped: recipient is suppressed or no longer active"
            if sender:
                sender.next_available_at = utcnow()
            await bump(s, row.campaign_id, "skipped")
            await s.commit()
            return

        subject, text, html, unsub_url = render_email(
            camp.subject,
            camp.body,
            camp.is_html,
            lead_context(lead),
            make_token(row.id),
            seed=row.id,
            track_opens=camp.track_opens,
            track_clicks=camp.track_clicks,
        )
        msg = build_message(sender, row.email, subject, text, html, unsub_url)

        await _gate.wait()
        result = await send_with_backoff(sender, msg)
        now = utcnow()
        cooldown = random.uniform(min(sender.min_delay, sender.max_delay), max(sender.min_delay, sender.max_delay))

        if result.ok:
            row.status = "sent"
            row.sent_at = now
            row.message_id = result.message_id
            row.error = None
            day_key = sender_day_key(now)
            if sender.sent_day != day_key:
                sender.sent_day = day_key
                sender.sent_today = 0
            sender.sent_today += 1
            sender.total_sent += 1
            sender.last_error = ""
            sender.next_available_at = now + timedelta(seconds=cooldown)
            await bump(s, row.campaign_id, "sent", ts=now)
            if camp.throttle_level:
                await s.execute(
                    update(Campaign).where(Campaign.id == camp.id).values(throttle_level=0, throttle_until=None)
                )
        elif result.kind == "throttle":
            # SES said slow down: put the recipient back and back the whole campaign off exponentially.
            level = camp.throttle_level + 1
            delay = 3600 if result.daily_quota else min(900, 30 * 2 ** (level - 1))
            row.status = "queued"
            row.error = result.error[:1000]
            sender.next_available_at = now + timedelta(seconds=cooldown)
            await s.execute(
                update(Campaign)
                .where(Campaign.id == camp.id)
                .values(throttle_level=level, throttle_until=now + timedelta(seconds=delay))
            )
            log.warning("Campaign %s throttled by SES (%s); backing off %ss", camp.id, result.error, delay)
        elif result.kind in ("transient", "sender"):
            row.attempts += 1
            row.error = result.error[:1000]
            row.status = "failed" if row.attempts >= MAX_ATTEMPTS else "queued"
            if row.status == "failed":
                await bump(s, row.campaign_id, "failed", ts=now)
            sender.last_error = result.error[:1000]
            sender.next_available_at = now + timedelta(seconds=300 if result.kind == "sender" else 60)
        else:  # permanent failure for this recipient
            row.status = "failed"
            row.attempts += 1
            row.error = result.error[:1000]
            sender.next_available_at = now + timedelta(seconds=cooldown)
            await bump(s, row.campaign_id, "failed", ts=now)
        await s.commit()


async def tick() -> int:
    async with SessionLocal() as s:
        ids = list((await s.execute(select(Campaign.id).where(Campaign.status == "running"))).scalars().all())
    random.shuffle(ids)  # fairness when campaigns share senders
    budget = max(1, int(settings.SES_MAX_SEND_RATE * settings.ENGINE_TICK_SECONDS))
    total = 0
    for cid in ids:
        if budget <= 0:
            break
        try:
            n = await process_campaign(cid, budget)
        except Exception:
            log.exception("Campaign %s tick failed", cid)
            n = 0
        budget -= n
        total += n
    return total


async def recover_on_startup() -> None:
    """Embedded mode only: nothing is in flight at boot, so release every claimed recipient and sender."""
    async with SessionLocal() as s:
        await s.execute(update(CampaignLead).where(CampaignLead.status == "sending").values(status="queued"))
        await s.execute(
            update(SenderAccount)
            .where(SenderAccount.next_available_at > utcnow() + timedelta(minutes=10))
            .values(next_available_at=None)
        )
        await s.commit()
