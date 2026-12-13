from zoneinfo import available_timezones

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..config import settings
from ..security import check_password, create_session_token, require_auth

router = APIRouter(prefix="/api", tags=["system"])

COMMON_TIMEZONES = [
    "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
    "America/Anchorage", "Pacific/Honolulu", "America/Toronto", "America/Winnipeg", "America/Edmonton",
    "America/Vancouver", "America/Halifax", "America/Mexico_City", "Europe/London", "UTC",
]


class LoginIn(BaseModel):
    password: str


@router.get("/health")
async def health():
    return {"ok": True}


@router.get("/auth/status")
async def auth_status():
    return {"auth_required": bool(settings.ADMIN_PASSWORD)}


@router.post("/auth/login")
async def login(data: LoginIn):
    if not settings.ADMIN_PASSWORD:
        return {"token": "", "auth_required": False}
    if not check_password(data.password):
        raise HTTPException(401, "Wrong password")
    return {"token": create_session_token(), "auth_required": True}


@router.get("/settings", dependencies=[Depends(require_auth)])
async def get_settings():
    zones = available_timezones()
    return {
        "ses_smtp_host": settings.SES_SMTP_HOST,
        "ses_smtp_port": settings.SES_SMTP_PORT,
        "ses_smtp_configured": bool(settings.SES_SMTP_USER and settings.SES_SMTP_PASS),
        "aws_region": settings.AWS_REGION,
        "ses_api_configured": bool(settings.AWS_ACCESS_KEY_ID and settings.AWS_SECRET_ACCESS_KEY),
        "ses_configuration_set": settings.SES_CONFIGURATION_SET,
        "ses_max_send_rate": settings.SES_MAX_SEND_RATE,
        "public_base_url": settings.public_url,
        "webhook_url": f"{settings.public_url}/api/webhooks/ses-sns",
        "public_url_is_local": any(h in settings.public_url for h in ("localhost", "127.0.0.1")),
        "bounce_threshold_percent": settings.BOUNCE_THRESHOLD_PERCENT,
        "complaint_threshold_percent": settings.COMPLAINT_THRESHOLD_PERCENT,
        "bounce_min_sample": settings.BOUNCE_MIN_SAMPLE,
        "sns_verify_signature": settings.SNS_VERIFY_SIGNATURE,
        "default_timezone": settings.DEFAULT_TIMEZONE,
        "default_reply_to": settings.DEFAULT_REPLY_TO,
        "worker_mode": settings.worker_mode,
        "database": "sqlite" if settings.is_sqlite else "postgresql",
        "auth_enabled": bool(settings.ADMIN_PASSWORD),
        "timezones": [z for z in COMMON_TIMEZONES if z in zones],
    }
