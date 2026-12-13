import base64
import hashlib
import hmac
import time

from cryptography.fernet import Fernet, InvalidToken
from fastapi import Header, HTTPException

from .config import settings

_key = settings.SECRET_KEY.encode()
_fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(_key).digest()))


def encrypt(value: str) -> str:
    return _fernet.encrypt(value.encode()).decode() if value else ""


def decrypt(value: str) -> str:
    if not value:
        return ""
    try:
        return _fernet.decrypt(value.encode()).decode()
    except InvalidToken:
        return ""


def _sig(payload: str, length: int = 20) -> str:
    return hmac.new(_key, payload.encode(), hashlib.sha256).hexdigest()[:length]


# --- per-recipient tokens (unsubscribe / tracking) ---

def make_token(campaign_lead_id: int) -> str:
    return f"{campaign_lead_id}-{_sig(f'cl:{campaign_lead_id}')}"


def parse_token(token: str) -> int | None:
    try:
        raw_id, sig = token.split("-", 1)
        cl_id = int(raw_id)
    except ValueError:
        return None
    return cl_id if hmac.compare_digest(sig, _sig(f"cl:{cl_id}")) else None


def sign_url(token: str, url: str) -> str:
    return _sig(f"url:{token}:{url}")


def check_url(token: str, url: str, sig: str) -> bool:
    return hmac.compare_digest(sig, sign_url(token, url))


# --- dashboard auth (single admin password) ---

SESSION_TTL = 60 * 60 * 24 * 14


def create_session_token() -> str:
    exp = int(time.time()) + SESSION_TTL
    return f"{exp}.{_sig(f'session:{exp}', 48)}"


def verify_session_token(token: str) -> bool:
    try:
        exp_raw, sig = token.split(".", 1)
        exp = int(exp_raw)
    except ValueError:
        return False
    return exp > time.time() and hmac.compare_digest(sig, _sig(f"session:{exp}", 48))


def check_password(password: str) -> bool:
    return bool(settings.ADMIN_PASSWORD) and hmac.compare_digest(
        password.encode(), settings.ADMIN_PASSWORD.encode()
    )


async def require_auth(authorization: str = Header(default="")) -> None:
    if not settings.ADMIN_PASSWORD:
        return
    token = authorization[7:] if authorization.lower().startswith("bearer ") else ""
    if not token or not verify_session_token(token):
        raise HTTPException(status_code=401, detail="Not authenticated")
