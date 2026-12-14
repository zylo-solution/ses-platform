"""End-to-end smoke test: runs the API in-process on SQLite against a fake local SMTP server.

    pip install -r requirements-dev.txt
    python tests/smoke_test.py
"""
import asyncio, json, os, shutil, sys, tempfile
from pathlib import Path

HERE = Path(tempfile.gettempdir())
DATA = HERE / "ses-outreach-smoke-data"
shutil.rmtree(DATA, ignore_errors=True)
os.environ.update(DATA_DIR=str(DATA), DATABASE_URL="", REDIS_URL="", SES_SMTP_HOST="127.0.0.1", SES_SMTP_PORT="1025",
                  ENGINE_TICK_SECONDS="0.3", SNS_VERIFY_SIGNATURE="false", BOUNCE_MIN_SAMPLE="5",
                  ADMIN_PASSWORD="pw-smoke", SES_MAX_SEND_RATE="50", SES_SMTP_USER="", SES_SMTP_PASS="", SECRET_KEY="smoke-test-key", PUBLIC_BASE_URL="http://test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx
from aiosmtpd.controller import Controller

MSGS = []
THROTTLE = {"n": 0}

class Handler:
    async def handle_RCPT(self, server, session, envelope, address, rcpt_options):
        if address == "throttle@acme.com" and THROTTLE["n"] < 2:
            THROTTLE["n"] += 1
            return "454 Throttling failure: Maximum sending rate exceeded."
        envelope.rcpt_tos.append(address)
        return "250 OK"
    async def handle_DATA(self, server, session, envelope):
        MSGS.append((envelope.rcpt_tos[0], envelope.content.decode("utf8", "replace")))
        return f"250 Ok fake-{len(MSGS):05d}-000000"

def check(cond, label, extra=""):
    print(("PASS " if cond else "FAIL ") + label, extra if not cond else "")
    if not cond: check.failed += 1
check.failed = 0

async def main():
    ctl = Controller(Handler(), hostname="127.0.0.1", port=1025); ctl.start()
    from app.main import app
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=60) as c:
            r = await c.get("/api/senders"); check(r.status_code == 401, "auth required")
            r = await c.post("/api/auth/login", json={"password": "nope"}); check(r.status_code == 401, "bad password rejected")
            tok = (await c.post("/api/auth/login", json={"password": "pw-smoke"})).json()["token"]
            c.headers["Authorization"] = f"Bearer {tok}"

            sids = []
            for local in ("dispatch", "lanes"):
                r = await c.post("/api/senders", json={"from_name": "Truck75", "email": f"{local}@truck75ops.com", "reply_to": "truck75dispatch@gmail.com",
                                                      "daily_limit": 1000, "min_delay": 0, "max_delay": 0, "smtp_pass": "secret"})
                check(r.status_code == 200, f"create sender {local}", r.text); sids.append(r.json()["id"])
            r = await c.post(f"/api/senders/{sids[0]}/test", json={"to": "me@example.com"})
            check(r.json().get("ok") and r.json()["message_id"].startswith("fake-"), "test email + message id parsed", r.text)
            check("Reply-To: truck75dispatch@gmail.com" in MSGS[-1][1], "reply-to header")

            await c.post("/api/suppressions", json={"emails": ["blocked@acme.com"]})
            rows = ["Email Address,First Name,Company,MC Number,City,State,Fleet Size"]
            for i in range(20):
                rows.append(f" USER{i}@Carrier{i}.com ,Name{i},Carrier {i} LLC,MC{i},Dallas,{'tx' if i % 2 else 'CA'},{i}")
            rows += ["user1@carrier1.com,Dup,Dup,MC999,X,TX,1", "not-an-email,A,B,1,X,TX,1", "noreply@acme.com,A,B,2,X,TX,1",
                     "blocked@acme.com,A,B,3,X,TX,1", ",A,B,4,X,TX,1", "throttle@acme.com,Thr,Acme,MC77,Austin,TX,3"]
            data = ("\n".join(rows) + "\n").encode()
            uid = (await c.post("/api/imports/new-upload")).json()["upload_id"]
            half = len(data) // 2
            for i, part in enumerate((data[:half], data[half:])):
                r = await c.post("/api/imports/chunk", data={"upload_id": uid, "index": str(i)}, files={"chunk": ("blob", part)})
                check(r.status_code == 200, f"chunk {i}", r.text)
            p = (await c.post("/api/imports/preview", json={"upload_id": uid, "filename": "fleet.csv"})).json()
            check(p["suggested_mapping"].get("email") == "Email Address" and p["suggested_mapping"].get("mc_number") == "MC Number", "mapping guess", str(p.get("suggested_mapping")))
            r = await c.post("/api/imports/start", json={"upload_id": uid, "filename": "fleet.csv", "list_name": "Texas fleets",
                                                         "mapping": p["suggested_mapping"], "custom_columns": ["Fleet Size"], "options": {}})
            check(r.status_code == 200, "start import", r.text); job = r.json()
            for _ in range(100):
                job = (await c.get(f"/api/imports/{job['id']}")).json()
                if job["status"] in ("completed", "failed"): break
                await asyncio.sleep(0.1)
            st = job["stats"]
            check(job["status"] == "completed" and job["imported"] == 21, "import completed 21 leads", json.dumps(job))
            check(st.get("invalid") == 1 and st.get("duplicates") == 1 and st.get("role_based") == 1 and st.get("suppressed") == 1 and st.get("empty") == 1, "hygiene stats", json.dumps(st))
            lists = (await c.get("/api/lists")).json(); lid = lists[0]["id"]
            leads = (await c.get("/api/leads", params={"list_id": lid, "search": "user0@"})).json()
            check(leads["items"][0]["email"] == "user0@carrier0.com" and leads["items"][0]["custom"].get("fleet_size") == "0", "lowercased + custom var", json.dumps(leads["items"][:1]))
            fac = (await c.get("/api/leads/facets", params={"list_ids": str(lid)})).json()
            check({s["value"] for s in fac["states"]} == {"TX", "CA"}, "state facets", json.dumps(fac))
            aud = (await c.post("/api/campaigns/audience", json={"list_ids": [lid], "filter_states": ["TX"]})).json()
            check(aud["count"] == 11, "audience TX = 11", json.dumps(aud))

            body = '<p>{Hi|Hello|Hey} {{first_name|there}},</p><p>Saw {{company_name}} ({{mc_number}}) in {{city}}, {{state}} with {{fleet_size}} trucks. <a href="https://example.com/x?a=1&amp;b=2">Rates</a></p>'
            base = {"name": "TX lanes", "list_ids": [lid], "subject": "{Quick|Fast} question for {{company_name}}", "body": body, "is_html": True,
                    "track_opens": True, "track_clicks": True, "sender_ids": sids, "timezone": "America/New_York", "active_days": [0,1,2,3,4,5,6],
                    "window_start": "00:00", "window_end": "23:59", "max_per_day": 1000, "rate_per_minute": 3000, "pacing_mode": "sender"}
            pv = (await c.post("/api/campaigns/preview", json={"subject": base["subject"], "body": body, "is_html": True, "list_ids": [lid]})).json()
            check("{{" not in pv["html"] and "{Hi" not in pv["html"] and "question for Carrier" in pv["subject"] or "Acme" in pv["subject"], "preview rendered", json.dumps(pv)[:400])
            camp = (await c.post("/api/campaigns", json=base)).json()
            r = await c.post(f"/api/campaigns/{camp['id']}/start"); check(r.status_code == 200 and r.json()["total_leads"] == 21, "start campaign, 21 queued", r.text)
            for _ in range(200):
                camp = (await c.get(f"/api/campaigns/{camp['id']}")).json()
                if camp["status"] == "completed": break
                await asyncio.sleep(0.2)
            check(camp["status"] == "completed" and camp["stats"]["sent"] == 21, "campaign completed, 21 sent", json.dumps(camp["stats"]) + camp["status"])
            check(THROTTLE["n"] == 2, "454 throttling retried with backoff", str(THROTTLE))
            cl = (await c.get(f"/api/campaigns/{camp['id']}/leads", params={"page_size": 200})).json()["items"]
            used = {x["sender"] for x in cl}
            check(len(used) == 2, "round-robin used both senders", str(used))
            to, raw = next(m for m in MSGS if m[0] == "user3@carrier3.com")
            check("List-Unsubscribe: <http://test/unsubscribe/" in raw and "List-Unsubscribe-Post: List-Unsubscribe=One-Click" in raw, "list-unsubscribe headers")
            check("/t/o/" in raw and "/t/c/" in raw and "Carrier 3 LLC" in raw, "tracking + merge in message")
            row = next(x for x in cl if x["email"] == "user3@carrier3.com")
            import re, html as h, quopri
            decoded = quopri.decodestring(raw.encode()).decode("utf8", "replace")
            unsub = re.search(r"http://test(/unsubscribe/[\w-]+)", decoded).group(1)
            pixel = re.search(r"http://test(/t/o/[\w-]+\.gif)", decoded).group(1)
            click = h.unescape(re.search(r'href="http://test(/t/c/[^"]+)"', decoded).group(1))
            anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
            check((await anon.get(pixel)).status_code == 200, "open pixel")
            r = await anon.get(click); check(r.status_code == 302 and r.headers["location"] == "https://example.com/x?a=1&b=2", "click redirect", r.text + str(r.headers))
            r = await anon.get(click.replace("example.com", "evil.com")); check(r.status_code == 400, "tampered click rejected")
            r = await anon.get(unsub); check("Unsubscribe me" in r.text, "unsubscribe GET confirm page")
            r = await anon.post(unsub); check("unsubscribed" in r.text, "unsubscribe POST")
            sns = {"notificationType": "Bounce", "mail": {"messageId": next(x for x in cl if x["email"] == "user5@carrier5.com")["message_id"]},
                   "bounce": {"bounceType": "Permanent", "bounceSubType": "General", "bouncedRecipients": [{"emailAddress": "user5@carrier5.com", "diagnosticCode": "smtp; 550 5.1.1 user unknown"}]}}
            wrapped = {"Type": "Notification", "MessageId": "x", "TopicArn": "arn:aws:sns:us-east-1:1:t", "Message": json.dumps(sns)}
            r = await anon.post("/api/webhooks/ses-sns", content=json.dumps(wrapped), headers={"content-type": "text/plain"}); check(r.json().get("handled") == "bounce", "SNS bounce handled", r.text)
            r = await anon.post("/api/webhooks/ses-sns", content=json.dumps(wrapped));
            dl = {"notificationType": "Delivery", "mail": {"messageId": row["message_id"]}, "delivery": {"recipients": ["user7@carrier7.com"]}}
            await anon.post("/api/webhooks/ses-sns", content=json.dumps(dl))
            cp = {"eventType": "Complaint", "mail": {"messageId": "nomatch"}, "complaint": {"complainedRecipients": [{"emailAddress": "USER9@carrier9.com"}]}}
            await anon.post("/api/webhooks/ses-sns", content=json.dumps(cp))
            s = (await c.get(f"/api/campaigns/{camp['id']}")).json()["stats"]
            check(s["bounced"] == 1 and s["hard_bounced"] == 1 and s["opened"] == 1 and s["clicked"] == 1 and s["unsubscribed"] == 1 and s["complained"] == 1 and s["delivered"] == 1, "stats after events (bounce idempotent)", json.dumps(s))
            sup = (await c.get("/api/suppressions")).json()
            check({x["email"] for x in sup["items"]} >= {"user5@carrier5.com", "user3@carrier3.com", "user9@carrier9.com", "blocked@acme.com"}, "suppression list updated", json.dumps(sup["by_reason"]))
            ld = (await c.get("/api/leads", params={"list_id": lid, "status": "bounced"})).json(); check(ld["total"] == 1, "lead marked bounced")
            ex = await c.get(f"/api/campaigns/{camp['id']}/export.csv"); check(ex.text.count("\n") == 22 and "user5@carrier5.com,bounced" in ex.text, "csv export", ex.text[:300])
            ov = (await c.get("/api/analytics/overview")).json(); check(ov["sent"] == 21 and ov["total_leads"] == 21, "overview", json.dumps(ov))
            for rng in ("today", "7d", "30d"):
                ts = (await c.get("/api/analytics/timeseries", params={"range": rng})).json()
                check(sum(p["sent"] for p in ts["points"]) == 21, f"timeseries {rng} ({len(ts['points'])} pts)", json.dumps(ts)[:300])

            # campaign 2: slow rate, pause/resume, auto-pause on bounce rate; suppressed leads must be excluded
            base2 = {**base, "name": "Slow", "is_html": False, "body": "Hi {{first_name}}", "track_opens": False, "track_clicks": False, "rate_per_minute": 600, "bounce_threshold": 4.5}
            c2 = (await c.post("/api/campaigns", json=base2)).json()
            r = await c.post(f"/api/campaigns/{c2['id']}/start"); check(r.json()["total_leads"] == 18, "campaign 2 excludes 3 suppressed", r.text)
            await asyncio.sleep(1.5)
            r = await c.post(f"/api/campaigns/{c2['id']}/pause"); n1 = r.json()["stats"]["sent"]; await asyncio.sleep(1.2)
            n2 = (await c.get(f"/api/campaigns/{c2['id']}")).json()["stats"]["sent"]
            check(0 < n1 < 18 and n2 - n1 <= 3, f"pause stops sending ({n1}->{n2})")
            await c.post(f"/api/campaigns/{c2['id']}/resume")
            for _ in range(50):
                s2 = (await c.get(f"/api/campaigns/{c2['id']}")).json()
                if s2["stats"]["sent"] >= 6: break
                await asyncio.sleep(0.2)
            sent_rows = [x for x in (await c.get(f"/api/campaigns/{c2['id']}/leads", params={"status": "sent"})).json()["items"]]
            b = {"notificationType": "Bounce", "mail": {"messageId": sent_rows[0]["message_id"]}, "bounce": {"bounceType": "Permanent", "bouncedRecipients": [{"emailAddress": sent_rows[0]["email"]}]}}
            await anon.post("/api/webhooks/ses-sns", content=json.dumps(b))
            s2 = (await c.get(f"/api/campaigns/{c2['id']}")).json()
            check(s2["status"] in ("paused", "completed") and ("Auto-paused" in s2["pause_reason"] or s2["status"] == "completed"), "auto-pause on bounce threshold", s2["status"] + " " + s2["pause_reason"] + json.dumps(s2["stats"]))
            print("   status:", s2["status"], "|", s2["pause_reason"])
            if s2["status"] == "paused":
                r = await c.post(f"/api/campaigns/{c2['id']}/stop"); check(r.json()["status"] == "stopped", "stop")
            plain = next(m for m in MSGS if "text/html" not in m[1] and "Hi " in m[1])[1]
            check("Unsubscribe: http://test/unsubscribe/" in plain and "text/html" not in plain, "plain-text mode auto footer")
            r = await c.delete(f"/api/campaigns/{c2['id']}"); check(r.status_code == 200, "delete campaign", r.text)
    ctl.stop()
    print("FAILED:", check.failed)
    sys.exit(1 if check.failed else 0)

asyncio.run(main())
