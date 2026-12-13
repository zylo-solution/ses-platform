"""Unauthenticated endpoints: SES/SNS webhook, unsubscribe, open/click tracking."""
import base64
import html
import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session, utcnow
from ..models import CampaignLead
from ..security import check_url, parse_token
from ..services import sns
from ..services.events import bump, handle_ses_event, unsubscribe_row

log = logging.getLogger("outreach.public")
router = APIRouter(tags=["public"])

PIXEL = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
NO_CACHE = {"Cache-Control": "no-store, no-cache, must-revalidate, private", "Pragma": "no-cache"}


def _page(title: str, body: str) -> HTMLResponse:
    return HTMLResponse(
        f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>{html.escape(title)}</title>
<style>
body{{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f4f5f7;color:#1f2937;
display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}}
.card{{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:36px;max-width:440px;text-align:center}}
h1{{font-size:20px;margin:0 0 10px}}p{{color:#4b5563;line-height:1.55;margin:0 0 18px;font-size:15px}}
button{{background:#111827;color:#fff;border:0;border-radius:8px;padding:11px 22px;font-size:15px;cursor:pointer}}
button:hover{{background:#374151}}
</style></head><body><div class="card"><h1>{html.escape(title)}</h1>{body}</div></body></html>"""
    )


# ------------------------------------------------------------------ SNS webhook

@router.post("/api/webhooks/ses-sns")
async def ses_sns_webhook(request: Request, session: AsyncSession = Depends(get_session)):
    try:
        msg = json.loads(await request.body())
    except ValueError:
        raise HTTPException(400, "Body is not JSON")
    if not isinstance(msg, dict):
        raise HTTPException(400, "Unexpected payload")

    msg_type = msg.get("Type") or request.headers.get("x-amz-sns-message-type", "")

    # "Raw message delivery" subscriptions send the bare SES event with no signature.
    if not msg.get("Type") and (msg.get("notificationType") or msg.get("eventType")):
        if settings.SNS_VERIFY_SIGNATURE:
            raise HTTPException(403, "Raw message delivery cannot be verified; disable it on the SNS subscription")
        result = await handle_ses_event(session, msg)
        await session.commit()
        return {"ok": True, "handled": result}

    allowed = [a.strip() for a in settings.SNS_TOPIC_ARN.split(",") if a.strip()]
    if allowed and msg.get("TopicArn") not in allowed:
        raise HTTPException(403, "Topic is not allowed")
    if settings.SNS_VERIFY_SIGNATURE:
        try:
            await sns.verify_signature(msg)
        except sns.SnsError as e:
            log.warning("Rejected SNS message: %s", e)
            raise HTTPException(403, str(e))

    if msg_type == "SubscriptionConfirmation":
        try:
            await sns.confirm_subscription(msg)
        except Exception as e:  # noqa: BLE001
            log.error("Could not confirm SNS subscription: %s", e)
            raise HTTPException(502, f"Could not confirm subscription: {e}")
        log.info("Confirmed SNS subscription for %s", msg.get("TopicArn"))
        return {"ok": True, "handled": "subscription_confirmed"}
    if msg_type == "UnsubscribeConfirmation":
        return {"ok": True, "handled": "unsubscribe_confirmation"}
    if msg_type != "Notification":
        raise HTTPException(400, "Unknown SNS message type")

    try:
        payload = json.loads(msg.get("Message") or "")
    except ValueError:
        return {"ok": True, "handled": "ignored:non-json"}
    if not isinstance(payload, dict):
        return {"ok": True, "handled": "ignored:non-object"}
    result = await handle_ses_event(session, payload)
    await session.commit()
    return {"ok": True, "handled": result}


# ------------------------------------------------------------------ unsubscribe

async def _row_for(token: str, session: AsyncSession) -> CampaignLead | None:
    cl_id = parse_token(token)
    return await session.get(CampaignLead, cl_id) if cl_id is not None else None


@router.get("/unsubscribe/{token}", response_class=HTMLResponse)
async def unsubscribe_page(token: str, session: AsyncSession = Depends(get_session)):
    if token == "preview":
        return _page("Unsubscribe preview", "<p>This is the page recipients see. Real emails carry a personal link.</p>")
    row = await _row_for(token, session)
    if not row:
        return _page("Link not valid", "<p>This unsubscribe link is invalid or has expired.</p>")
    if row.unsubscribed_at:
        return _page("You're unsubscribed", f"<p><b>{html.escape(row.email)}</b> will not receive further emails from us.</p>")
    # GET only shows a confirmation so that mail-scanner link prefetching can't unsubscribe people.
    return _page(
        "Unsubscribe",
        f"<p>Stop all future emails to <b>{html.escape(row.email)}</b>?</p>"
        f'<form method="post"><button type="submit">Unsubscribe me</button></form>',
    )


@router.post("/unsubscribe/{token}", response_class=HTMLResponse)
async def unsubscribe_confirm(token: str, session: AsyncSession = Depends(get_session)):
    """Handles both the confirmation button and RFC 8058 one-click (List-Unsubscribe-Post) requests."""
    row = await _row_for(token, session)
    if not row:
        return _page("Link not valid", "<p>This unsubscribe link is invalid or has expired.</p>")
    await unsubscribe_row(session, row)
    await session.commit()
    return _page("You're unsubscribed", f"<p><b>{html.escape(row.email)}</b> will not receive further emails from us.</p>")


# ------------------------------------------------------------------ tracking

@router.get("/t/o/{token}.gif")
async def track_open(token: str, session: AsyncSession = Depends(get_session)):
    row = await _row_for(token, session)
    if row and row.sent_at:
        if row.opened_at is None:
            row.opened_at = utcnow()
            await bump(session, row.campaign_id, "opened")
        row.open_count += 1
        await session.commit()
    return Response(content=PIXEL, media_type="image/gif", headers=NO_CACHE)


@router.get("/t/c/{token}")
async def track_click(token: str, u: str, s: str, session: AsyncSession = Depends(get_session)):
    if not check_url(token, u, s) or not u.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "Invalid link")
    row = await _row_for(token, session)
    if row and row.sent_at:
        if row.clicked_at is None:
            row.clicked_at = utcnow()
            await bump(session, row.campaign_id, "clicked")
        row.click_count += 1
        await session.commit()
    return RedirectResponse(u, status_code=302, headers=NO_CACHE)
