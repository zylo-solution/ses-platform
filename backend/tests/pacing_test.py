"""Pacing tests: estimate maths + a live engine run in auto and custom modes against a fake SMTP server.

    python tests/pacing_test.py
"""
import asyncio, os, shutil, sys, tempfile, time
from pathlib import Path

DATA = Path(tempfile.gettempdir()) / "ses-outreach-pacing-data"
shutil.rmtree(DATA, ignore_errors=True)
os.environ.update(DATA_DIR=str(DATA), DATABASE_URL="", REDIS_URL="", SES_SMTP_HOST="127.0.0.1", SES_SMTP_PORT="1026",
                  ENGINE_TICK_SECONDS="0.25", SNS_VERIFY_SIGNATURE="false", ADMIN_PASSWORD="", SES_MAX_SEND_RATE="50",
                  SES_SMTP_USER="", SES_SMTP_PASS="", SECRET_KEY="pacing-test-key", PUBLIC_BASE_URL="http://test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx
from aiosmtpd.controller import Controller

SENT: list[tuple[float, str, str]] = []  # (time, from, body)


class Handler:
    async def handle_DATA(self, server, session, envelope):
        SENT.append((time.monotonic(), envelope.mail_from, envelope.content.decode("utf8", "replace")))
        return f"250 Ok fake-{len(SENT):05d}"


FAILED = 0


def check(cond, label, extra=""):
    global FAILED
    print(("PASS " if cond else "FAIL ") + label, "" if cond else extra)
    FAILED += not cond


def unit_tests():
    from app.services.pacing import Mailbox, estimate, window_seconds

    check(window_seconds("08:00", "17:00") == 540 * 60 and window_seconds("22:00", "06:00") == 8 * 3600, "window length incl. overnight")
    five = [Mailbox(100, 30, 90)] * 5
    e = estimate("auto", 300, "08:00", "17:00", 10, five, 60, 180, 30)
    check(abs(e["gap_seconds"] - 108) < 0.01 and abs(e["mailbox_gap_seconds"] - 540) < 0.01 and e["expected_per_day"] == 300 and not e["warnings"],
          "auto: 300/day over 9h with 5 mailboxes = 108s gap, 9 min per mailbox", str(e))
    e2 = estimate("auto", 600, "08:00", "17:00", 10, five, 60, 180, 30)
    check(abs(e2["gap_seconds"] - 64.8) < 0.01 and e2["expected_per_day"] == 500 and e2["warnings"], "auto: capacity below target warns and paces to capacity", str(e2))
    e3 = estimate("auto", 6000, "08:00", "17:00", 10, [Mailbox(5000, 0, 0)] * 2, 60, 180, 30)
    check(e3["gap_seconds"] == 6 and e3["expected_per_day"] == 5400 and any("rate limit" in w for w in e3["warnings"]), "auto: rate limit floors the gap", str(e3))
    e4 = estimate("auto", 300, "08:00", "17:00", 10, [Mailbox(200, 0, 0), Mailbox(200, 0, 0), Mailbox(20, 0, 0)], 60, 180, 30)
    check(e4["expected_per_day"] == 300 and any("even share" in w for w in e4["warnings"]), "auto: uneven mailbox limits flagged", str(e4))
    e5 = estimate("custom", 300, "08:00", "17:00", 10, five, 3000, 3000, 0)
    check(e5["expected_per_day"] == 54 and abs(e5["mailbox_gap_seconds"] - 3000) < 1 and any("below your 300" in w for w in e5["warnings"]),
          "custom: 50 min per mailbox cannot reach 300/day and says so", str(e5))
    e6 = estimate("custom", 300, "08:00", "17:00", 10, five, 60, 120, 0)
    check(e6["expected_per_day"] == 300 and e6["hours_to_finish_day"] and any("reached about" in w for w in e6["warnings"]), "custom: short delay hits the daily max early", str(e6))
    e7 = estimate("auto", 300, "08:00", "17:00", 10, [], 60, 180, 30)
    check(e7["expected_per_day"] == 0 and e7["warnings"], "no mailboxes selected warns")


async def run_campaign(c, body, seconds):
    camp = (await c.post("/api/campaigns", json=body)).json()
    start = len(SENT)
    r = await c.post(f"/api/campaigns/{camp['id']}/start")
    assert r.status_code == 200, r.text
    await asyncio.sleep(seconds)
    await c.post(f"/api/campaigns/{camp['id']}/stop")
    await asyncio.sleep(0.6)
    return camp["id"], SENT[start:]


async def main():
    unit_tests()
    ctl = Controller(Handler(), hostname="127.0.0.1", port=1026)
    ctl.start()
    from app.main import app

    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=60) as c:
            sids = []
            for name, local in (("Alice", "dispatch"), ("Bob", "lanes")):
                r = await c.post("/api/senders", json={"from_name": name, "email": f"{local}@truck75ops.com", "daily_limit": 50000, "min_delay": 0, "max_delay": 0})
                sids.append(r.json()["id"])
            rows = ["email,first_name"] + [f"lead{i}@carrier{i}.com,N{i}" for i in range(400)]
            uid = (await c.post("/api/imports/new-upload")).json()["upload_id"]
            await c.post("/api/imports/chunk", data={"upload_id": uid, "index": "0"}, files={"chunk": ("b", "\n".join(rows).encode())})
            job = (await c.post("/api/imports/start", json={"upload_id": uid, "filename": "l.csv", "list_name": "L", "mapping": {"email": "email", "first_name": "first_name"}})).json()
            while (await c.get(f"/api/imports/{job['id']}")).json()["status"] != "completed":
                await asyncio.sleep(0.1)
            lid = (await c.get("/api/lists")).json()[0]["id"]
            base = {"list_ids": [lid], "subject": "Hi", "body": "Hello {{first_name}}\n\n{{sender_name}}", "sender_ids": sids,
                    "active_days": [0, 1, 2, 3, 4, 5, 6], "window_start": "00:00", "window_end": "23:59", "rate_per_minute": 3000}

            # auto: 86,340s window / 43,170 a day = one email every 2s (+-30%)
            est = (await c.post("/api/campaigns/pacing", json={"pacing_mode": "auto", "sender_ids": sids, "max_per_day": 43170, "rate_per_minute": 3000, "window_start": "00:00", "window_end": "23:59"})).json()
            check(abs(est["gap_seconds"] - 2) < 0.01 and est["mailboxes"] == 2, "estimate endpoint", str(est))
            _, sent = await run_campaign(c, {**base, "name": "auto", "pacing_mode": "auto", "max_per_day": 43170, "jitter_percent": 30}, 12.5)
            gaps = [b[0] - a[0] for a, b in zip(sent, sent[1:])]
            check(5 <= len(sent) <= 9, f"auto mode: about one email per 2s ({len(sent)} in 12.5s)", str(gaps))
            check(gaps and min(gaps) > 1.0 and max(gaps) < 3.4, "auto mode: every gap inside the +-30% band", str([round(g, 2) for g in gaps]))
            check(len({round(g, 1) for g in gaps}) > 1, "auto mode: gaps are randomised", str(gaps))
            check({s[1] for s in sent} == {"dispatch@truck75ops.com", "lanes@truck75ops.com"}, "auto mode: both mailboxes used")
            check(any("Alice" in s[2] for s in sent) and any("Bob" in s[2] for s in sent), "{{sender_name}} filled per mailbox")
            check("Unsubscribe: http://test/unsubscribe/" in sent[0][2], "unsubscribe line added by default")

            # custom: each mailbox rests 3-4s, so two mailboxes give one email about every 1.75s
            _, sent = await run_campaign(c, {**base, "name": "custom", "pacing_mode": "custom", "delay_min": 3, "delay_max": 4, "max_per_day": 100000, "unsub_footer": False}, 12.5)
            per_box: dict[str, list[float]] = {}
            for t, frm, _ in sent:
                per_box.setdefault(frm, []).append(t)
            box_gaps = [b - a for ts in per_box.values() for a, b in zip(ts, ts[1:])]
            check(5 <= len(sent) <= 9, f"custom mode: 2 mailboxes x 3-4s delay ({len(sent)} in 12.5s)")
            check(box_gaps and min(box_gaps) >= 2.9, "custom mode: a mailbox never sends sooner than its minimum delay", str([round(g, 2) for g in box_gaps]))
            check(len(per_box) == 2, "custom mode: both mailboxes used")
            check("unsubscribe" not in sent[0][2].replace("\r\n", "\n").split("\n\n", 1)[-1].lower() and "List-Unsubscribe:" in sent[0][2], "unsubscribe line removed from body, header kept")

            # sender mode with no delay: unpaced, limited only by rate
            _, sent = await run_campaign(c, {**base, "name": "sender", "pacing_mode": "sender", "max_per_day": 100000}, 7)
            check(len(sent) >= 10, f"sender mode keeps the old behaviour ({len(sent)} in 7s, mailboxes resting ~4s first)")

            # daily max is a hard cap in every mode
            cid, sent = await run_campaign(c, {**base, "name": "cap", "pacing_mode": "custom", "delay_min": 0, "delay_max": 0, "max_per_day": 4}, 4)
            check(len(sent) == 4, f"daily maximum respected ({len(sent)} sent with max 4)")
            r = await c.post("/api/campaigns", json={**base, "name": "bad", "pacing_mode": "custom", "delay_min": 50, "delay_max": 10, "max_per_day": 10})
            check(r.status_code == 422, "min delay above max delay rejected")
    ctl.stop()
    print("FAILED:", FAILED)
    sys.exit(1 if FAILED else 0)


asyncio.run(main())
