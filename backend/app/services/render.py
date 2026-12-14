"""Spintax, merge variables and MIME message construction."""
import html as html_lib
import random
import re
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from urllib.parse import quote

from ..config import settings
from ..security import sign_url

VAR_RE = re.compile(r"\{\{\s*([A-Za-z0-9_]+)\s*(?:\|([^{}]*))?\}\}")
SPIN_RE = re.compile(r"\{([^{}]*\|[^{}]*)\}")
HREF_RE = re.compile(r"""(<a\b[^>]*?\bhref\s*=\s*)(["'])(https?://[^"']+)\2""", re.IGNORECASE)

LEAD_FIELDS = ["email", "first_name", "last_name", "company_name", "mc_number", "dot_number", "city", "state", "phone"]

SAMPLE_CONTEXT = {
    "email": "mike@northstarfreight.com",
    "first_name": "Mike",
    "last_name": "Reynolds",
    "company_name": "Northstar Freight LLC",
    "mc_number": "MC-784512",
    "dot_number": "2948113",
    "city": "Dallas",
    "state": "TX",
    "phone": "(214) 555-0142",
}


def spin(text: str, rng: random.Random) -> str:
    """Resolve {a|b|c} spintax (nested supported) while leaving {{variables}} untouched."""
    held: list[str] = []

    def hold(m: re.Match) -> str:
        held.append(m.group(0))
        return f"\x00{len(held) - 1}\x01"

    text = VAR_RE.sub(hold, text)
    while True:
        text, n = SPIN_RE.subn(lambda m: rng.choice(m.group(1).split("|")), text)
        if n == 0:
            break
    return re.sub(r"\x00(\d+)\x01", lambda m: held[int(m.group(1))], text)


def merge(text: str, ctx: dict, escape: bool = False) -> str:
    """Replace {{var}} and {{var|fallback}}."""

    def repl(m: re.Match) -> str:
        name = m.group(1).lower()
        value = ctx.get(name)
        value = str(value).strip() if value is not None else ""
        if not value:
            value = (m.group(2) or "").strip()
        if escape and name != "unsubscribe_link":
            value = html_lib.escape(value)
        return value

    return VAR_RE.sub(repl, text)


def lead_context(lead) -> dict:
    ctx = {k.lower(): v for k, v in (lead.custom or {}).items()}
    for f in LEAD_FIELDS:
        ctx[f] = getattr(lead, f, "") or ""
    return ctx


def sender_context(sender) -> dict:
    """{{sender_name}} / {{sender_email}}: the mailbox this particular email is sent from."""
    name = (getattr(sender, "from_name", "") or "").strip()
    email = getattr(sender, "email", "") or ""
    return {"sender_name": name or email.split("@")[0], "sender_email": email}


def html_to_text(html: str) -> str:
    text = re.sub(r"(?is)<(script|style)\b.*?</\1>", "", html)
    text = re.sub(
        r"""(?is)<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>""",
        lambda m: m.group(2) if m.group(1) in m.group(2) else f"{m.group(2)} ({m.group(1)})",
        text,
    )
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|h[1-6]|tr)>", "\n\n", text)
    text = re.sub(r"(?i)<li[^>]*>", "- ", text)
    text = re.sub(r"(?i)</li>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = html_lib.unescape(text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def render_email(
    subject: str,
    body: str,
    is_html: bool,
    ctx: dict,
    token: str | None,
    seed: int | None = None,
    track_opens: bool = False,
    track_clicks: bool = False,
    auto_footer: bool = True,
) -> tuple[str, str, str | None, str]:
    """Returns (subject, text_body, html_body_or_None, unsubscribe_url).

    auto_footer=False leaves the body without a visible unsubscribe line when the template has none;
    the List-Unsubscribe headers are still added by build_message().
    """
    rng = random.Random(seed)
    base = settings.public_url
    unsub_url = f"{base}/unsubscribe/{token}" if token else f"{base}/unsubscribe/preview"
    ctx = {**ctx, "unsubscribe_link": unsub_url}

    out_subject = merge(spin(subject or "", rng), ctx)
    out_subject = re.sub(r"[\r\n]+", " ", out_subject).strip()

    has_unsub = "unsubscribe_link" in (body or "") or not auto_footer
    out_body = merge(spin(body or "", rng), ctx, escape=is_html)

    if not is_html:
        if not has_unsub:
            out_body = out_body.rstrip() + f"\n\n--\nUnsubscribe: {unsub_url}"
        return out_subject, out_body, None, unsub_url

    if not has_unsub:
        out_body += (
            f'<p style="font-size:12px;color:#888;margin-top:24px">'
            f'<a href="{unsub_url}" style="color:#888">Unsubscribe</a></p>'
        )
    text = html_to_text(out_body)
    if track_clicks and token:

        def wrap(m: re.Match) -> str:
            url = html_lib.unescape(m.group(3))
            if url.startswith(base + "/unsubscribe/"):
                return m.group(0)
            tracked = f"{base}/t/c/{token}?u={quote(url, safe='')}&s={sign_url(token, url)}"
            return f"{m.group(1)}{m.group(2)}{html_lib.escape(tracked)}{m.group(2)}"

        out_body = HREF_RE.sub(wrap, out_body)
    if track_opens and token:
        out_body += f'<img src="{base}/t/o/{token}.gif" width="1" height="1" alt="" style="display:none" />'
    html = out_body if "<html" in out_body.lower() else f"<!DOCTYPE html><html><body>{out_body}</body></html>"
    return out_subject, text, html, unsub_url


def build_message(sender, to_email: str, subject: str, text: str, html: str | None, unsub_url: str | None) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = formataddr((sender.from_name or "", sender.email))
    msg["To"] = to_email
    msg["Subject"] = subject
    reply_to = sender.reply_to or settings.DEFAULT_REPLY_TO
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=sender.email.split("@")[-1])
    if unsub_url:
        msg["List-Unsubscribe"] = f"<{unsub_url}>"
        msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    if settings.SES_CONFIGURATION_SET:
        msg["X-SES-CONFIGURATION-SET"] = settings.SES_CONFIGURATION_SET
    msg.set_content(text or "")
    if html:
        msg.add_alternative(html, subtype="html")
    return msg
