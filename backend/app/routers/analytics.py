from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session, utcnow
from ..models import Campaign, Lead, StatBucket, Suppression
from ..security import require_auth
from ..services.engine import safe_tz, to_local, to_utc_naive
from ..services.events import totals, totals_by_campaign
from .campaigns import compute_stats

router = APIRouter(prefix="/api/analytics", tags=["analytics"], dependencies=[Depends(require_auth)])

SERIES = ["sent", "delivered", "bounced", "opened"]


@router.get("/overview")
async def overview(campaign_id: int | None = None, session: AsyncSession = Depends(get_session)):
    if campaign_id is not None:
        camp = await session.get(Campaign, campaign_id)
        if not camp:
            raise HTTPException(404, "Campaign not found")
        stats = compute_stats(camp, await totals(session, campaign_id))
        return {**stats, "total_leads": camp.total_leads, "active_campaigns": int(camp.status == "running")}

    camps = (await session.execute(select(Campaign))).scalars().all()
    by_campaign = await totals_by_campaign(session)
    t: dict[str, int] = {}
    remaining = 0
    for c in camps:
        ct = by_campaign.get(c.id, {})
        for k, v in ct.items():
            t[k] = t.get(k, 0) + v
        if c.status in ("running", "paused"):
            remaining += compute_stats(c, ct)["remaining"]
    sent, bounced = t.get("sent", 0), t.get("bounced", 0)
    delivered_events = t.get("delivered", 0)
    opened = t.get("opened", 0)
    total_leads = (await session.execute(select(func.count(Lead.id)))).scalar_one()
    suppressed = (await session.execute(select(func.count(Suppression.id)))).scalar_one()
    return {
        "total_leads": total_leads,
        "sent": sent,
        "delivered": delivered_events if delivered_events else max(sent - bounced, 0),
        "delivered_estimated": delivered_events == 0 and sent > 0,
        "bounced": bounced,
        "hard_bounced": t.get("hard_bounced", 0),
        "bounce_rate": round(bounced / sent * 100, 2) if sent else 0.0,
        "opened": opened,
        "open_rate": round(opened / sent * 100, 2) if sent else 0.0,
        "clicked": t.get("clicked", 0),
        "unsubscribed": t.get("unsubscribed", 0),
        "complained": t.get("complained", 0),
        "failed": t.get("failed", 0),
        "remaining": remaining,
        "suppressed": suppressed,
        "active_campaigns": sum(1 for c in camps if c.status == "running"),
        "bounce_threshold": settings.BOUNCE_THRESHOLD_PERCENT,
    }


@router.get("/timeseries")
async def timeseries(
    range: str = "7d",
    start: str = "",
    end: str = "",
    campaign_id: int | None = None,
    tz: str = "",
    session: AsyncSession = Depends(get_session),
):
    zone = safe_tz(tz or settings.DEFAULT_TIMEZONE)
    today = to_local(utcnow(), zone).date()
    if range == "today":
        first, last = today, today
    elif range == "30d":
        first, last = today - timedelta(days=29), today
    elif range == "custom":
        try:
            first, last = date.fromisoformat(start), date.fromisoformat(end)
        except ValueError:
            raise HTTPException(422, "Custom range needs start and end as YYYY-MM-DD")
        if last < first:
            first, last = last, first
        if (last - first).days > 366:
            raise HTTPException(422, "Custom range is limited to 366 days")
    else:
        first, last = today - timedelta(days=6), today
    hourly = (last - first).days <= 1

    start_utc = to_utc_naive(datetime.combine(first, time.min, tzinfo=zone))
    end_utc = to_utc_naive(datetime.combine(last + timedelta(days=1), time.min, tzinfo=zone))
    q = select(StatBucket.hour, StatBucket.type, func.sum(StatBucket.count)).where(
        StatBucket.hour >= start_utc - timedelta(hours=1), StatBucket.hour < end_utc, StatBucket.type.in_(SERIES)
    )
    if campaign_id is not None:
        q = q.where(StatBucket.campaign_id == campaign_id)
    rows = (await session.execute(q.group_by(StatBucket.hour, StatBucket.type))).all()

    # Buckets are stored per UTC hour; regroup them into local hours or local days here.
    points: dict[str, dict] = {}
    if hourly:
        cursor = datetime.combine(first, time.min)
        stop = datetime.combine(last + timedelta(days=1), time.min)
        multi_day = first != last
        while cursor < stop:
            key = cursor.strftime("%Y-%m-%dT%H")
            label = cursor.strftime("%b %d %I%p" if multi_day else "%I %p").replace(" 0", " ").lstrip("0")
            points[key] = {"key": key, "label": label, **{s: 0 for s in SERIES}}
            cursor += timedelta(hours=1)
    else:
        d = first
        while d <= last:
            points[d.isoformat()] = {"key": d.isoformat(), "label": d.strftime("%b %d").replace(" 0", " "), **{s: 0 for s in SERIES}}
            d += timedelta(days=1)

    for hour, type_, count in rows:
        local = to_local(hour, zone)
        key = local.strftime("%Y-%m-%dT%H") if hourly else local.date().isoformat()
        if key in points:
            points[key][type_] += int(count or 0)

    out = list(points.values())
    estimated = sum(p["delivered"] for p in out) == 0 and sum(p["sent"] for p in out) > 0
    if estimated:  # no SES Delivery notifications configured: delivered = sent - bounced
        for p in out:
            p["delivered"] = max(p["sent"] - p["bounced"], 0)
    return {
        "granularity": "hour" if hourly else "day",
        "timezone": str(zone),
        "start": first.isoformat(),
        "end": last.isoformat(),
        "delivered_estimated": estimated,
        "points": out,
    }
