"""Amazon SES transports (SMTP via aiosmtplib, optional SESv2 API via boto3) with error classification."""
import asyncio
import random
import re
import time
from dataclasses import dataclass
from email.message import EmailMessage

import aiosmtplib

from ..config import settings
from ..security import decrypt

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "mailhog", "mailpit"}


@dataclass
class SendResult:
    ok: bool
    # ok | throttle | transient | sender | failed
    #   throttle  - SES rate/quota hit (454): back off and retry later
    #   transient - temporary 4xx / network problem: retry later
    #   sender    - auth/config problem with the sending account: retry with the account cooled down
    #   failed    - permanent rejection for this message
    kind: str
    message_id: str | None = None
    error: str = ""
    daily_quota: bool = False


class RateGate:
    """Process-wide limiter: at most SES_MAX_SEND_RATE send starts per second."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._next = 0.0

    async def wait(self) -> None:
        interval = 1.0 / max(settings.SES_MAX_SEND_RATE, 0.1)
        async with self._lock:
            now = time.monotonic()
            wait = self._next - now
            self._next = max(now, self._next) + interval
        if wait > 0:
            await asyncio.sleep(wait)


def smtp_config(sender) -> dict:
    return {
        "host": sender.smtp_host or settings.SES_SMTP_HOST,
        "port": sender.smtp_port or settings.SES_SMTP_PORT,
        "user": sender.smtp_user or settings.SES_SMTP_USER,
        "password": decrypt(sender.smtp_pass_enc) or settings.SES_SMTP_PASS,
    }


def _classify(code: int, message: str) -> SendResult:
    text = f"{code} {message}".strip()
    low = message.lower()
    if code == 454 or "throttl" in low or "maximum sending rate" in low or "quota exceeded" in low:
        return SendResult(False, "throttle", error=text, daily_quota="daily" in low or "quota" in low)
    if code in (530, 534, 535):
        return SendResult(False, "sender", error=text)
    if 400 <= code < 500:
        return SendResult(False, "transient", error=text)
    return SendResult(False, "failed", error=text)


async def _send_smtp(sender, msg: EmailMessage) -> SendResult:
    cfg = smtp_config(sender)
    is_local = cfg["host"] in LOCAL_HOSTS
    if not is_local and not (cfg["user"] and cfg["password"]):
        return SendResult(False, "sender", error="SES SMTP credentials are not configured (set SES_SMTP_USER / SES_SMTP_PASS or per-sender credentials)")
    kwargs: dict = {"hostname": cfg["host"], "port": cfg["port"], "timeout": 30}
    if cfg["user"] and cfg["password"]:
        kwargs["username"] = cfg["user"]
        kwargs["password"] = cfg["password"]
    if cfg["port"] in (465, 2465):
        kwargs["use_tls"] = True
    elif not is_local:
        kwargs["start_tls"] = True  # Port 587 / 2587 / 25: STARTTLS is mandatory for SES
    else:
        kwargs["start_tls"] = False
    try:
        _errors, response = await aiosmtplib.send(msg, sender=sender.email, **kwargs)
        # SES answers DATA with "Ok <message-id>"; that id is what SNS notifications reference.
        m = re.search(r"\bOk\s+(\S+)", response or "", re.IGNORECASE)
        return SendResult(True, "ok", message_id=m.group(1) if m else None)
    except aiosmtplib.SMTPAuthenticationError as e:
        return SendResult(False, "sender", error=f"Authentication failed: {e.code} {e.message}")
    except aiosmtplib.SMTPRecipientsRefused as e:
        first = e.recipients[0] if e.recipients else None
        return _classify(first.code, first.message) if first else SendResult(False, "failed", error=str(e))
    except aiosmtplib.SMTPResponseException as e:
        return _classify(e.code, e.message)
    except (aiosmtplib.SMTPConnectError, aiosmtplib.SMTPTimeoutError, aiosmtplib.SMTPServerDisconnected, OSError, asyncio.TimeoutError) as e:
        return SendResult(False, "transient", error=f"Connection problem: {e}")
    except aiosmtplib.SMTPException as e:
        return SendResult(False, "transient", error=str(e))


_ses_client = None


def _get_ses_client():
    global _ses_client
    if _ses_client is None:
        import boto3

        kwargs: dict = {"region_name": settings.AWS_REGION}
        if settings.AWS_ACCESS_KEY_ID and settings.AWS_SECRET_ACCESS_KEY:
            kwargs["aws_access_key_id"] = settings.AWS_ACCESS_KEY_ID
            kwargs["aws_secret_access_key"] = settings.AWS_SECRET_ACCESS_KEY
        _ses_client = boto3.client("sesv2", **kwargs)
    return _ses_client


def _send_ses_api_sync(sender, msg: EmailMessage) -> SendResult:
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        params: dict = {
            "FromEmailAddress": msg["From"],
            "Destination": {"ToAddresses": [msg["To"]]},
            "Content": {"Raw": {"Data": msg.as_bytes()}},
        }
        if settings.SES_CONFIGURATION_SET:
            params["ConfigurationSetName"] = settings.SES_CONFIGURATION_SET
        resp = _get_ses_client().send_email(**params)
        return SendResult(True, "ok", message_id=resp.get("MessageId"))
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        text = f"{code}: {e.response.get('Error', {}).get('Message', '')}"
        if code in ("ThrottlingException", "Throttling", "TooManyRequestsException", "LimitExceededException"):
            return SendResult(False, "throttle", error=text, daily_quota="daily" in text.lower() or "quota" in text.lower())
        if code in ("AccountSuspendedException", "SendingPausedException", "MailFromDomainNotVerifiedException",
                    "AccessDeniedException", "UnrecognizedClientException", "InvalidClientTokenId", "SignatureDoesNotMatch"):
            return SendResult(False, "sender", error=text)
        return SendResult(False, "failed", error=text)
    except BotoCoreError as e:
        return SendResult(False, "transient", error=f"AWS connection problem: {e}")


async def send_once(sender, msg: EmailMessage) -> SendResult:
    if sender.transport == "ses_api":
        return await asyncio.to_thread(_send_ses_api_sync, sender, msg)
    return await _send_smtp(sender, msg)


async def send_with_backoff(sender, msg: EmailMessage, retries: int = 3) -> SendResult:
    """Retries SES '454 Throttling failure' with exponential backoff + jitter before giving up."""
    result = await send_once(sender, msg)
    attempt = 0
    while result.kind == "throttle" and not result.daily_quota and attempt < retries:
        await asyncio.sleep((2 ** attempt) + random.uniform(0, 0.5))
        attempt += 1
        result = await send_once(sender, msg)
    return result
