"""AWS SNS message signature verification and subscription confirmation."""
import base64
import re
from urllib.parse import urlparse

import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

SNS_HOST_RE = re.compile(r"^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$")
_cert_cache: dict[str, x509.Certificate] = {}


class SnsError(Exception):
    pass


def is_sns_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    return parsed.scheme == "https" and bool(SNS_HOST_RE.match(parsed.hostname or ""))


def _string_to_sign(msg: dict) -> bytes:
    if msg.get("Type") == "Notification":
        keys = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
    else:  # SubscriptionConfirmation / UnsubscribeConfirmation
        keys = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
    parts = []
    for key in keys:
        if key in msg and msg[key] is not None:
            parts.append(f"{key}\n{msg[key]}\n")
    return "".join(parts).encode("utf-8")


async def _get_cert(url: str) -> x509.Certificate:
    if url in _cert_cache:
        return _cert_cache[url]
    if not is_sns_url(url) or not urlparse(url).path.endswith(".pem"):
        raise SnsError("SigningCertURL is not an AWS SNS certificate URL")
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.get(url)
        resp.raise_for_status()
    cert = x509.load_pem_x509_certificate(resp.content)
    _cert_cache[url] = cert
    return cert


async def verify_signature(msg: dict) -> None:
    """Raises SnsError unless the message was really signed by AWS SNS."""
    try:
        signature = base64.b64decode(msg["Signature"])
        cert_url = msg.get("SigningCertURL") or msg["SigningCertUrl"]
    except (KeyError, ValueError) as e:
        raise SnsError("Missing signature fields") from e
    algo = hashes.SHA256() if str(msg.get("SignatureVersion")) == "2" else hashes.SHA1()  # noqa: S303 - SNS v1 is SHA1
    try:
        cert = await _get_cert(cert_url)
        cert.public_key().verify(signature, _string_to_sign(msg), padding.PKCS1v15(), algo)
    except SnsError:
        raise
    except Exception as e:  # noqa: BLE001
        raise SnsError(f"Invalid SNS signature: {e}") from e


async def confirm_subscription(msg: dict) -> None:
    url = msg.get("SubscribeURL", "")
    if not is_sns_url(url):
        raise SnsError("SubscribeURL is not an AWS SNS URL")
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.get(url)
        resp.raise_for_status()
