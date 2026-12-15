import csv
import io
import random
from datetime import date, datetime, time
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, exists, func, insert, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import SessionLocal, get_session, iso, utcnow
from ..models import Campaign, CampaignLead, Lead, SenderAccount, StatBucket, Suppression, lead_order
from ..security import require_auth
from ..services import pacing
from ..services.engine import effective_daily_limit, sender_day_key, to_utc_naive
from ..services.events import totals, totals_by_campaign
from ..services.render import SAMPLE_CONTEXT, lead_context, render_email, sender_context

router = APIRouter(prefix="/api/campaigns", tags=["campaigns"], dependencies=[Depends(require_auth)])


class CampaignIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    list_ids: list[int] = []
    filter_states: list[str] = []
    filter_cities: list[str] = []
    subject: str = ""
    body: str = ""
    is_html: bool = False
    track_opens: bool = False
    track_clicks: bool = False
    sender_ids: list[int] = []
    timezone: str = "America/New_York"
    start_local: str = ""
    end_date: str = ""
    active_days: list[int] = [0, 1, 2, 3, 4]
    window_start: str = Field(default="08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    window_end: str = Field(default="17:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    max_per_day: int = Field(default=500, ge=1, le=1_000_000)
    rate_per_minute: int = Field(default=10, ge=1, le=3000)
    bounce_threshold: float | None = Field(default=None, ge=0.1, le=100)
    pacing_mode: str = Field(default="auto", pattern="^(auto|custom|sender)$")
    delay_min: int = Field(default=60, ge=0, le=86400)  # seconds per mailbox (custom mode)
    delay_max: int = Field(default=180, ge=0, le=86400)
    jitter_percent: int = Field(default=30, ge=0, le=90)
    unsub_footer: bool = True


class PacingIn(BaseModel):
    pacing_mode: str = Field(default="auto", pattern="^(auto|custom|sender)$")
    sender_ids: list[int] = []
    max_per_day: int = Field(default=500, ge=1, le=1_000_000)
    rate_per_minute: int = Field(default=10, ge=1, le=3000)
    window_start: str = Field(default="08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    window_end: str = Field(default="17:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    delay_min: int = Field(default=60, ge=0, le=86400)
    delay_max: int = Field(default=180, ge=0, le=86400)
    jitter_percent: int = Field(default=30, ge=0, le=90)


class AudienceIn(BaseModel):
    list_ids: list[int] = []
    filter_states: list[str] = []
    filter_cities: list[str] = []


class PreviewIn(BaseModel):
    subject: str = ""
    body: str = ""
    is_html: bool = False
    list_ids: list[int] = []
    sender_ids: list[int] = []
    unsub_footer: bool = True


def compute_stats(camp: Campaign, t: dict[str, int]) -> dict:
    sent = t.get("sent", 0)
    bounced = t.get("bounced", 0)
    delivered_events = t.get("delivered", 0)
    delivered = delivered_events if delivered_events else max(sent - bounced, 0)
    opened = t.get("opened", 0)
    failed, skipped = t.get("failed", 0), t.get("skipped", 0)
    return {
        "total": camp.total_leads,
        "sent": sent,
        "delivered": delivered,
        "delivered_estimated": delivered_events == 0 and sent > 0,
        "bounced": bounced,
        "hard_bounced": t.get("hard_bounced", 0),
        "bounce_rate": round(bounced / sent * 100, 2) if sent else 0.0,
        "opened": opened,
        "open_rate": round(opened / sent * 100, 2) if sent else 0.0,
        "clicked": t.get("clicked", 0),
        "unsubscribed": t.get("unsubscribed", 0),
        "complained": t.get("complained", 0),
        "failed": failed,
        "skipped": skipped,
        "remaining": max(camp.total_leads - sent - failed - skipped, 0),
    }


def serialize(camp: Campaign, t: dict[str, int]) -> dict:
    return {
        "id": camp.id, "name": camp.name, "status": camp.status, "pause_reason": camp.pause_reason,
        "list_ids": camp.list_ids or [], "filter_states": camp.filter_states or [],
        "filter_cities": camp.filter_cities or [], "total_leads": camp.total_leads,
        "subject": camp.subject, "body": camp.body, "is_html": camp.is_html,
        "track_opens": camp.track_opens, "track_clicks": camp.track_clicks,
        "sender_ids": camp.sender_ids or [], "timezone": camp.timezone,
        "start_local": camp.start_local, "end_date": camp.end_date,
        "start_at": iso(camp.start_at), "end_at": iso(camp.end_at),
        "active_days": camp.active_days or [], "window_start": camp.window_start, "window_end": camp.window_end,
        "max_per_day": camp.max_per_day, "rate_per_minute": camp.rate_per_minute,
        "bounce_threshold": camp.bounce_threshold,
        "pacing_mode": camp.pacing_mode if camp.pacing_mode in pacing.MODES else "sender",
        "delay_min": camp.delay_min if camp.delay_min is not None else 60,
        "delay_max": camp.delay_max if camp.delay_max is not None else 180,
        "jitter_percent": camp.jitter_percent if camp.jitter_percent is not None else 30,
        "unsub_footer": camp.unsub_footer is not False,
        "next_send_at": iso(camp.next_send_at) if camp.status == "running" and camp.next_send_at and camp.next_send_at > utcnow() else None,
        "effective_bounce_threshold": camp.bounce_threshold if camp.bounce_threshold is not None else settings.BOUNCE_THRESHOLD_PERCENT,
        "throttle_until": iso(camp.throttle_until) if camp.throttle_until and camp.throttle_until > utcnow() else None,
        "created_at": iso(camp.created_at), "started_at": iso(camp.started_at), "completed_at": iso(camp.completed_at),
        "stats": compute_stats(camp, t),
    }


def _apply(camp: Campaign, data: CampaignIn) -> None:
    try:
        tz = ZoneInfo(data.timezone)
    except Exception:
        raise HTTPException(422, f"Unknown timezone: {data.timezone}")
    if any(d < 0 or d > 6 for d in data.active_days):
        raise HTTPException(422, "Active days must be between 0 (Monday) and 6 (Sunday)")
    camp.name = data.name.strip()
    if camp.status == "draft":  # the audience is frozen once the campaign has been started
        camp.list_ids = sorted(set(data.list_ids))
        camp.filter_states = [s for s in data.filter_states if s]
        camp.filter_cities = [c for c in data.filter_cities if c]
    camp.subject, camp.body, camp.is_html = data.subject, data.body, data.is_html
    camp.track_opens = data.track_opens and data.is_html
    camp.track_clicks = data.track_clicks and data.is_html
    camp.sender_ids = sorted(set(data.sender_ids))
    camp.timezone = data.timezone
    camp.start_local, camp.end_date = data.start_local, data.end_date
    try:
        camp.start_at = (
            to_utc_naive(datetime.fromisoformat(data.start_local).replace(tzinfo=tz)) if data.start_local else None
        )
        camp.end_at = (
            to_utc_naive(datetime.combine(date.fromisoformat(data.end_date), time(23, 59, 59), tzinfo=tz))
            if data.end_date else None
        )
    except ValueError:
        raise HTTPException(422, "Invalid start or end date")
    if camp.start_at and camp.end_at and camp.end_at <= camp.start_at:
        raise HTTPException(422, "End date must be after the start date")
    camp.active_days = sorted(set(data.active_days))
    camp.window_start, camp.window_end = data.window_start, data.window_end
    camp.max_per_day, camp.rate_per_minute = data.max_per_day, data.rate_per_minute
    camp.bounce_threshold = data.bounce_threshold
    if data.delay_max < data.delay_min:
        raise HTTPException(422, "Maximum delay must be greater than or equal to minimum delay")
    camp.pacing_mode = data.pacing_mode
    camp.delay_min, camp.delay_max = data.delay_min, data.delay_max
    camp.jitter_percent = data.jitter_percent
    camp.unsub_footer = data.unsub_footer
    camp.next_send_at = None  # new pacing applies from the next email


def audience_query(list_ids: list[int], states: list[str], cities: list[str], campaign_id: int | None = None):
    """Eligible recipients: active, deliverable, not suppressed, one row per unique email."""
    conds = [
        Lead.list_id.in_(list_ids or [0]),
        Lead.status == "active",
        Lead.mx_valid.is_not(False),
        ~exists().where(Suppression.email == func.lower(Lead.email)),
    ]
    if states:
        conds.append(Lead.state.in_(states))
    if cities:
        conds.append(Lead.city.in_(cities))
    if campaign_id is not None:
        conds.append(
            ~exists().where(CampaignLead.campaign_id == campaign_id, CampaignLead.email == Lead.email)
        )
    return select(
        func.min(Lead.id).label("lead_id"), Lead.email.label("email"), func.min(lead_order()).label("pos")
    ).where(*conds).group_by(Lead.email)


async def _get(session: AsyncSession, campaign_id: int) -> Campaign:
    camp = await session.get(Campaign, campaign_id)
    if not camp:
        raise HTTPException(404, "Campaign not found")
    return camp


@router.get("")
async def list_campaigns(session: AsyncSession = Depends(get_session)):
    camps = (await session.execute(select(Campaign).order_by(Campaign.id.desc()))).scalars().all()
    by_campaign = await totals_by_campaign(session)
    return [serialize(c, by_campaign.get(c.id, {})) for c in camps]


@router.post("")
async def create_campaign(data: CampaignIn, session: AsyncSession = Depends(get_session)):
    camp = Campaign(status="draft")
    _apply(camp, data)
    session.add(camp)
    await session.commit()
    return serialize(camp, {})


@router.post("/audience")
async def audience_count(data: AudienceIn, session: AsyncSession = Depends(get_session)):
    sub = audience_query(data.list_ids, data.filter_states, data.filter_cities).subquery()
    count = (await session.execute(select(func.count()).select_from(sub))).scalar_one()
    return {"count": count}


@router.post("/pacing")
async def pacing_estimate(data: PacingIn, session: AsyncSession = Depends(get_session)):
    """What a sending day looks like with these settings (gap between emails, per-mailbox gap, warnings)."""
    q = select(SenderAccount).where(SenderAccount.id.in_(data.sender_ids or [0]), SenderAccount.is_active.is_(True))
    senders = (await session.execute(q)).scalars().all()
    today = date.fromisoformat(sender_day_key())
    boxes = [pacing.Mailbox(effective_daily_limit(s, today), s.min_delay, s.max_delay) for s in senders]
    return pacing.estimate(
        data.pacing_mode, data.max_per_day, data.window_start, data.window_end, data.rate_per_minute,
        boxes, data.delay_min, data.delay_max, data.jitter_percent,
    )


@router.post("/preview")
async def preview(data: PreviewIn, session: AsyncSession = Depends(get_session)):
    ctx, is_sample = dict(SAMPLE_CONTEXT), True
    if data.list_ids:
        q = select(Lead).where(Lead.list_id.in_(data.list_ids), Lead.status == "active").order_by(Lead.id).limit(25)
        leads = (await session.execute(q)).scalars().all()
        if leads:
            ctx, is_sample = lead_context(random.choice(leads)), False
    sender = None
    if data.sender_ids:
        q = select(SenderAccount).where(SenderAccount.id.in_(data.sender_ids)).order_by(SenderAccount.id)
        chosen = (await session.execute(q)).scalars().all()
        sender = random.choice(chosen) if chosen else None
    ctx.update(sender_context(sender) if sender else {"sender_name": "Your sender name", "sender_email": "you@yourdomain.com"})
    subject, text, html, _ = render_email(
        data.subject, data.body, data.is_html, ctx, None, seed=None, auto_footer=data.unsub_footer
    )
    return {"subject": subject, "text": text, "html": html, "context": ctx, "is_sample_data": is_sample}


@router.get("/{campaign_id}")
async def get_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    return serialize(camp, await totals(session, campaign_id))


@router.put("/{campaign_id}")
async def update_campaign(campaign_id: int, data: CampaignIn, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status not in ("draft", "paused"):
        raise HTTPException(409, "Pause the campaign before editing it")
    _apply(camp, data)
    await session.commit()
    return serialize(camp, await totals(session, campaign_id))


@router.delete("/{campaign_id}")
async def delete_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status == "running":
        raise HTTPException(409, "Pause or stop the campaign before deleting it")
    await session.execute(delete(CampaignLead).where(CampaignLead.campaign_id == campaign_id))
    await session.execute(delete(StatBucket).where(StatBucket.campaign_id == campaign_id))
    await session.delete(camp)
    await session.commit()
    return {"ok": True}


# ------------------------------------------------------------------ controls

@router.post("/{campaign_id}/start")
async def start_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status == "paused":
        return await resume_campaign(campaign_id, session)
    if camp.status != "draft":
        raise HTTPException(409, f"A {camp.status} campaign cannot be started")
    if not camp.subject.strip() or not camp.body.strip():
        raise HTTPException(422, "Add a subject and an email body first")
    if not camp.list_ids:
        raise HTTPException(422, "Select at least one lead list")
    active_senders = (
        await session.execute(
            select(func.count(SenderAccount.id)).where(
                SenderAccount.id.in_(camp.sender_ids or [0]), SenderAccount.is_active.is_(True)
            )
        )
    ).scalar_one()
    if not active_senders:
        raise HTTPException(422, "Select at least one active sender account")
    if not camp.active_days:
        raise HTTPException(422, "Select at least one active day")

    # Materialise the send queue in one INSERT ... SELECT so millions of leads never pass through Python.
    sub = audience_query(camp.list_ids, camp.filter_states, camp.filter_cities, campaign_id).subquery()
    now = utcnow()
    await session.execute(
        insert(CampaignLead).from_select(
            ["campaign_id", "lead_id", "email", "status", "queued_at", "attempts", "open_count", "click_count"],
            select(literal(campaign_id), sub.c.lead_id, sub.c.email, literal("queued"), literal(now),
                   literal(0), literal(0), literal(0)).order_by(sub.c.pos, sub.c.lead_id),  # send in list order
            include_defaults=False,
        )
    )
    total = (
        await session.execute(select(func.count(CampaignLead.id)).where(CampaignLead.campaign_id == campaign_id))
    ).scalar_one()
    if not total:
        await session.rollback()
        raise HTTPException(422, "No eligible leads: every lead is suppressed, invalid or filtered out")
    camp.total_leads = total
    camp.status = "running"
    camp.pause_reason = ""
    camp.started_at = now
    await session.commit()
    return serialize(camp, await totals(session, campaign_id))


@router.post("/{campaign_id}/pause")
async def pause_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status != "running":
        raise HTTPException(409, "Only a running campaign can be paused")
    camp.status = "paused"
    camp.pause_reason = "Paused manually"
    await session.commit()
    return serialize(camp, await totals(session, campaign_id))


@router.post("/{campaign_id}/resume")
async def resume_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status != "paused":
        raise HTTPException(409, "Only a paused campaign can be resumed")
    camp.status = "running"
    camp.pause_reason = ""
    camp.throttle_until = None
    camp.throttle_level = 0
    camp.next_send_at = None
    await session.commit()
    return serialize(camp, await totals(session, campaign_id))


@router.post("/{campaign_id}/stop")
async def stop_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    if camp.status not in ("running", "paused"):
        raise HTTPException(409, "Only a running or paused campaign can be stopped")
    camp.status = "stopped"
    camp.pause_reason = "Stopped manually"
    camp.completed_at = utcnow()
    await session.commit()
    return serialize(camp, await totals(session, campaign_id))


# ------------------------------------------------------------------ lead-level drilldown

def _row_dict(r: CampaignLead, senders: dict[int, str]) -> dict:
    return {
        "id": r.id, "email": r.email, "status": r.status, "sender": senders.get(r.sender_id or 0, ""),
        "message_id": r.message_id, "attempts": r.attempts, "error": r.error, "bounce_type": r.bounce_type,
        "queued_at": iso(r.queued_at), "sent_at": iso(r.sent_at), "delivered_at": iso(r.delivered_at),
        "bounced_at": iso(r.bounced_at), "complained_at": iso(r.complained_at),
        "unsubscribed_at": iso(r.unsubscribed_at), "opened_at": iso(r.opened_at), "open_count": r.open_count,
        "clicked_at": iso(r.clicked_at), "click_count": r.click_count,
    }


async def _sender_map(session: AsyncSession) -> dict[int, str]:
    return dict((await session.execute(select(SenderAccount.id, SenderAccount.email))).all())


@router.get("/{campaign_id}/leads")
async def campaign_leads(
    campaign_id: int, status: str = "", search: str = "", page: int = 1, page_size: int = 50,
    session: AsyncSession = Depends(get_session),
):
    await _get(session, campaign_id)
    page, page_size = max(page, 1), min(max(page_size, 1), 200)
    conds = [CampaignLead.campaign_id == campaign_id]
    if status == "opened":
        conds.append(CampaignLead.opened_at.is_not(None))
    elif status:
        conds.append(CampaignLead.status == status)
    if search.strip():
        conds.append(CampaignLead.email.like(f"%{search.strip().lower()}%"))
    total = (await session.execute(select(func.count(CampaignLead.id)).where(*conds))).scalar_one()
    q = select(CampaignLead).where(*conds).order_by(CampaignLead.id).offset((page - 1) * page_size).limit(page_size)
    rows = (await session.execute(q)).scalars().all()
    senders = await _sender_map(session)
    leads = {}
    if rows:
        lq = select(Lead.id, Lead.first_name, Lead.company_name).where(Lead.id.in_([r.lead_id for r in rows]))
        leads = {i: (fn, cn) for i, fn, cn in (await session.execute(lq)).all()}
    items = []
    for r in rows:
        d = _row_dict(r, senders)
        d["first_name"], d["company_name"] = leads.get(r.lead_id, ("", ""))
        items.append(d)
    return {"total": total, "page": page, "page_size": page_size, "items": items}


EXPORT_COLUMNS = [
    "email", "status", "sender", "message_id", "attempts", "error", "bounce_type", "queued_at", "sent_at",
    "delivered_at", "bounced_at", "complained_at", "unsubscribed_at", "opened_at", "open_count",
    "clicked_at", "click_count",
]


@router.get("/{campaign_id}/export.csv")
async def export_campaign(campaign_id: int, session: AsyncSession = Depends(get_session)):
    camp = await _get(session, campaign_id)
    senders = await _sender_map(session)

    async def generate():
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(EXPORT_COLUMNS)
        last_id = 0
        async with SessionLocal() as s:
            while True:
                yield buf.getvalue()
                buf.seek(0)
                buf.truncate()
                q = (
                    select(CampaignLead)
                    .where(CampaignLead.campaign_id == campaign_id, CampaignLead.id > last_id)
                    .order_by(CampaignLead.id)
                    .limit(5000)
                )
                rows = (await s.execute(q)).scalars().all()
                if not rows:
                    break
                for r in rows:
                    d = _row_dict(r, senders)
                    writer.writerow(["" if d[c] is None else d[c] for c in EXPORT_COLUMNS])
                last_id = rows[-1].id
                s.expunge_all()

    safe_name = "".join(ch if ch.isalnum() else "-" for ch in camp.name).strip("-") or "campaign"
    return StreamingResponse(
        generate(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}-results.csv"'},
    )
