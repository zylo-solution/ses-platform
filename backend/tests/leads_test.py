"""Manual leads: add at a chosen place, move, delete, and campaigns sending in list order.

    python tests/leads_test.py
"""
import asyncio, os, shutil, sqlite3, sys, tempfile
from pathlib import Path

DATA = Path(tempfile.gettempdir()) / "ses-outreach-leads-data"
shutil.rmtree(DATA, ignore_errors=True)
DATA.mkdir(parents=True)
os.environ.update(DATA_DIR=str(DATA), DATABASE_URL="", REDIS_URL="", SES_SMTP_HOST="127.0.0.1", SES_SMTP_PORT="1027",
                  ENGINE_TICK_SECONDS="0.2", SNS_VERIFY_SIGNATURE="false", ADMIN_PASSWORD="", SES_MAX_SEND_RATE="50",
                  SES_SMTP_USER="", SES_SMTP_PASS="", SECRET_KEY="leads-test-key", PUBLIC_BASE_URL="http://test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx
from aiosmtpd.controller import Controller

SENT: list[str] = []


class Handler:
    async def handle_DATA(self, server, session, envelope):
        SENT.append(envelope.rcpt_tos[0])
        return "250 Ok fake"


FAILED = 0


def check(cond, label, extra=""):
    global FAILED
    print(("PASS " if cond else "FAIL ") + label, "" if cond else extra)
    FAILED += not cond


async def order(c, lid):
    r = (await c.get("/api/leads", params={"list_id": lid, "page_size": 200})).json()
    return [x["email"].split("@")[0] for x in r["items"]], r["items"]


async def main():
    ctl = Controller(Handler(), hostname="127.0.0.1", port=1027)
    ctl.start()
    from app.main import app

    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=60) as c:
            rows = ["email,first_name"] + [f"l{i}@carrier{i}.com,N{i}" for i in range(1, 6)]
            uid = (await c.post("/api/imports/new-upload")).json()["upload_id"]
            await c.post("/api/imports/chunk", data={"upload_id": uid, "index": "0"}, files={"chunk": ("b", "\n".join(rows).encode())})
            job = (await c.post("/api/imports/start", json={"upload_id": uid, "filename": "l.csv", "list_name": "L", "mapping": {"email": "email", "first_name": "first_name"}})).json()
            while (await c.get(f"/api/imports/{job['id']}")).json()["status"] != "completed":
                await asyncio.sleep(0.1)
            lid = job["list_id"]
            add = lambda email, pos=None, **kw: c.post(f"/api/lists/{lid}/leads", json={"email": email, "position": pos, **kw})

            r = await add("Top@x.com", 1, first_name=" Tina ", custom={"fleet": "12", " ": "x"})
            check(r.status_code == 200 and r.json()["row"] == 1 and r.json()["first_name"] == "Tina" and r.json()["custom"] == {"fleet": "12"}, "add at the top", r.text)
            r = await add("mid@x.com", 4)
            check(r.json()["row"] == 4, "add at row 4", r.text)
            r = await add("end@x.com")
            check(r.json()["row"] == 8, "add with no position goes last", r.text)
            r = await add("far@x.com", 999)
            check(r.json()["row"] == 9, "position past the end goes last", r.text)
            names, items = await order(c, lid)
            check(names == ["top", "l1", "l2", "mid", "l3", "l4", "l5", "end", "far"], "list order", str(names))
            check([i["row"] for i in items] == list(range(1, 10)), "row numbers returned")

            check((await add("mid@x.com")).status_code == 409, "duplicate in the list refused")
            check((await add("not-an-email")).status_code == 422, "invalid email refused")
            check((await add("zero@x.com", 0)).status_code == 422, "position 0 refused")
            await c.post("/api/suppressions", json={"emails": ["blocked@x.com"]})
            check((await add("blocked@x.com")).status_code == 409, "suppressed address refused")
            check((await c.post("/api/lists/9999/leads", json={"email": "a@b.com"})).status_code == 404, "unknown list")

            ids = {i["email"].split("@")[0]: i["id"] for i in items}
            move = lambda name, pos: c.post(f"/api/leads/{ids[name]}/move", json={"position": pos})
            check((await move("far", 1)).json()["row"] == 1, "move last to first")
            check((await move("top", None)).json()["row"] == 9, "move to the end")
            check((await move("l5", 3)).json()["row"] == 3, "move up to row 3")
            check((await move("l1", 6)).json()["row"] == 6, "move down to row 6")
            check((await move("mid", 4)).json()["row"] == 4, "move to its own row keeps it there")
            names, _ = await order(c, lid)
            expected = ["far", "l5", "l2", "mid", "l3", "l1", "l4", "end", "top"]
            check(names == expected, "order after moves", str(names))

            # 70 inserts into the same gap exhaust float precision and force a renumber
            for i in range(70):
                r = await add(f"g{i}@x.com", 2)
                if r.status_code != 200 or r.json()["row"] != 2:
                    break
            names, _ = await order(c, lid)
            check(names == ["far"] + [f"g{i}" for i in range(69, -1, -1)] + expected[1:], "70 inserts into one gap stay in order", str(names[:6]))
            for i in range(70):
                gid = next(x["id"] for x in (await c.get("/api/leads", params={"list_id": lid, "search": f"g{i}@x.com"})).json()["items"] if x["email"] == f"g{i}@x.com")
                await c.delete(f"/api/leads/{gid}")
            names, _ = await order(c, lid)
            check(names == expected, "delete lead", str(names))
            check((await c.delete("/api/leads/999999")).status_code == 404, "delete unknown lead")

            # a second list must not disturb the first one's rows
            r = await c.post("/api/imports/new-upload"); uid = r.json()["upload_id"]
            await c.post("/api/imports/chunk", data={"upload_id": uid, "index": "0"}, files={"chunk": ("b", b"email\nz1@other.com\nz2@other.com")})
            job2 = (await c.post("/api/imports/start", json={"upload_id": uid, "filename": "z.csv", "list_name": "Z", "mapping": {"email": "email"}})).json()
            while (await c.get(f"/api/imports/{job2['id']}")).json()["status"] != "completed":
                await asyncio.sleep(0.1)
            r = await c.post(f"/api/lists/{job2['list_id']}/leads", json={"email": "z0@other.com", "position": 2})
            check(r.json()["row"] == 2 and (await order(c, lid))[0] == expected, "lists are ordered independently")

            # campaigns send in list order
            sid = (await c.post("/api/senders", json={"from_name": "A", "email": "a@truck75ops.com", "daily_limit": 1000, "min_delay": 0, "max_delay": 0})).json()["id"]
            camp = (await c.post("/api/campaigns", json={"name": "c", "list_ids": [lid], "subject": "Hi", "body": "Hello", "sender_ids": [sid], "pacing_mode": "sender",
                                                         "active_days": [0, 1, 2, 3, 4, 5, 6], "window_start": "00:00", "window_end": "23:59", "max_per_day": 1000, "rate_per_minute": 3000})).json()
            await c.post(f"/api/campaigns/{camp['id']}/start")
            for _ in range(60):
                if len(SENT) >= 9:
                    break
                await asyncio.sleep(0.2)
            check([s.split("@")[0] for s in SENT] == expected, "campaign sends in list order", str(SENT))

    # upgrade of a database created before the position column existed
    db = next(DATA.glob("*.db"))
    con = sqlite3.connect(db)
    con.execute("DROP INDEX ix_leads_list_order"); con.execute("ALTER TABLE leads DROP COLUMN position"); con.commit(); con.close()
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=60) as c:
            names, _ = await order(c, lid)
            check(len(names) == 9 and names[:5] == ["l1", "l2", "l3", "l4", "l5"], "old database gets the column and still lists leads", str(names))
            r = await c.post(f"/api/lists/{lid}/leads", json={"email": "after@x.com", "position": 1})
            check(r.status_code == 200 and r.json()["row"] == 1, "add works after the upgrade", r.text)
    ctl.stop()
    print("FAILED:", FAILED)
    sys.stdout.flush()
    os._exit(1 if FAILED else 0)


asyncio.run(main())
