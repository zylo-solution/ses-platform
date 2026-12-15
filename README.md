# SES Outreach

Self-hosted cold email outreach platform built for **Amazon SES (`us-east-1`)**: sender pool with
warm-up limits, large CSV/XLSX lead imports with data hygiene, a campaign builder with spintax and
scheduling, bounce/complaint/unsubscribe protection, and a live analytics dashboard.

```
ses-outreach/
├── backend/                 FastAPI + async SQLAlchemy
│   ├── app/
│   │   ├── main.py          app + lifespan (starts the embedded worker when there is no Redis)
│   │   ├── config.py        all settings (.env)
│   │   ├── models.py        tables
│   │   ├── celery_app.py    Celery worker + beat (Redis mode)
│   │   ├── tasks.py         embedded asyncio worker (zero-config mode)
│   │   ├── routers/         senders, leads/imports/suppression, campaigns, analytics, public, system
│   │   └── services/        engine (scheduler/throttling), mailer (SES SMTP + SESv2), importer,
│   │                        render (spintax/merge/MIME), events (bounces, suppression), sns
│   └── tests/smoke_test.py  end-to-end test against a fake SMTP server
├── frontend/                Next.js 14 (App Router) + Tailwind + shadcn-style UI + Recharts
├── docker-compose.yml       frontend, backend, Celery worker, Redis, PostgreSQL
├── start-local.ps1 / .sh    run without Docker (SQLite + embedded worker)
└── .env.example
```

## 1. Run it

### Option A — Docker (PostgreSQL + Redis + Celery)

```bash
cp .env.example .env        # then edit: SES_SMTP_USER, SES_SMTP_PASS, SECRET_KEY, ADMIN_PASSWORD
docker compose up --build
```

- Dashboard: http://localhost:3000
- API docs: http://localhost:8000/docs

### Option B — No Docker (SQLite + in-process worker)

Needs Python 3.11+ and Node 18+.

```powershell
powershell -ExecutionPolicy Bypass -File .\start-local.ps1
```

```bash
./start-local.sh
```

The script creates `.env`, a virtualenv, installs dependencies and starts both servers. With
`DATABASE_URL` and `REDIS_URL` empty the backend uses `backend/data/outreach.db` and runs the send
engine inside the API process. Queue state is in the database, so a running campaign continues
where it left off after a restart in either mode.

> In embedded mode run exactly one backend process (no `--workers`), otherwise each process would
> run its own send engine.

## 2. Amazon SES setup

1. **Verify your domain** (SES console → Identities → Create identity → Domain) and publish the
   DKIM records. Add SPF/DMARC for the domain. Every sender address on a verified domain
   (`dispatch@…`, `lanes@…`, `freight@…`) can then send without individual verification.
2. **Request production access** (Account dashboard). In the sandbox you can only send to verified
   addresses at 1 email/second.
3. **Create SMTP credentials** (SMTP settings → Create SMTP credentials) and put them in `.env`:

   ```
   SES_SMTP_HOST=email-smtp.us-east-1.amazonaws.com
   SES_SMTP_PORT=587
   SES_SMTP_USER=AKIA...
   SES_SMTP_PASS=...
   ```
4. Set `SES_MAX_SEND_RATE` below the "maximum send rate" shown on your SES account dashboard.
5. In the dashboard open **Senders → Add sender**, then press **Send Test Email** on the row.

Per-sender SMTP credentials are optional (leave blank to use `.env`); when set, the password is
stored encrypted with a key derived from `SECRET_KEY`. A sender can also use the SES API (boto3
SESv2) instead of SMTP — set `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` for that.

## 3. Connect SNS to `/api/webhooks/ses-sns`

Bounces and complaints only reach the platform through this webhook. **Set it up before sending
real campaigns** — without it nobody is suppressed and the bounce-rate auto-pause never triggers.

### 3.1 Make the backend reachable

SNS must be able to reach the backend over HTTPS. For local testing use a tunnel to port 8000:

```bash
ngrok http 8000
# or
cloudflared tunnel --url http://localhost:8000
```

Put the HTTPS URL you get into `.env` and restart the backend:

```
PUBLIC_BASE_URL=https://your-subdomain.ngrok-free.app
```

`PUBLIC_BASE_URL` is also what unsubscribe and tracking links in outgoing emails point at, so in
production set it to a stable domain for the backend (for example `https://api.yourdomain.com`).
The **Settings** page shows the exact webhook URL and warns while it is still a localhost URL.

### 3.2 Create the topic and subscription

1. **SNS console (us-east-1) → Topics → Create topic** → type **Standard**, name e.g. `ses-feedback`.
2. **Create subscription** on that topic:
   - Protocol: **HTTPS**
   - Endpoint: `https://<PUBLIC_BASE_URL>/api/webhooks/ses-sns`
   - Leave **"Enable raw message delivery" OFF** (raw delivery strips the signature).
3. The endpoint confirms the subscription automatically; after a few seconds its status changes to
   **Confirmed**. If it stays *Pending confirmation*, check the backend log and that the tunnel is up.

### 3.3 Point SES at the topic

**SES console → Identities → your domain → Notifications → Feedback notifications → Edit**:

- Bounce feedback → `ses-feedback`
- Complaint feedback → `ses-feedback`
- Delivery feedback → `ses-feedback` (optional; enables exact "Delivered" numbers. Without it,
  Delivered is shown as Sent − Bounced and marked *estimated*.)
- Tick **Include original email headers** if you like; it is not required.

Alternatively use a **configuration set** with an SNS event destination and set
`SES_CONFIGURATION_SET` in `.env`; both notification formats are understood.

### 3.4 Test it

Send a test email from a sender to the SES mailbox simulator:

- `bounce@simulator.amazonses.com` → a hard bounce
- `complaint@simulator.amazonses.com` → a complaint
- `success@simulator.amazonses.com` → a delivery

Simulator addresses don't count against your bounce rate. To see the whole loop, import a small
list containing those addresses, run a campaign, and watch the lead rows flip to **Bounced** /
**Complained** and appear under **Suppression**.

### What the webhook does

| Event | Lead status | Suppression list | Campaign |
|---|---|---|---|
| Hard bounce (`Permanent`, `Undetermined`) | Bounced | added | paused if hard-bounce rate > `BOUNCE_THRESHOLD_PERCENT` |
| Soft bounce (`Transient`) | (row marked bounced/soft) | not added | counted in Bounced, not in the pause rule |
| Complaint | Complained | added | paused if complaint rate > `COMPLAINT_THRESHOLD_PERCENT` |
| Delivery | Delivered | – | – |

Every call is verified against the AWS signing certificate (`SNS_VERIFY_SIGNATURE=true`). You can
additionally restrict accepted topics with `SNS_TOPIC_ARN`. Thresholds are not evaluated until
`BOUNCE_MIN_SAMPLE` emails were sent in the campaign, and each campaign can override the bounce
threshold in its Schedule step.

## 4. Using it

1. **Senders** — add each address, set its daily limit, min/max delay between emails (a random value
   in that range is used after every send) and Reply-To. Optional warm-up ramp: start at N/day and
   add M/day automatically up to the daily limit.
2. **Leads → Import** — drop a CSV/XLSX. The file is uploaded in 5 MB chunks and processed as a
   stream on the server (about 10k rows/second on SQLite, flat memory). Map the columns, tick the
   cleaning rules, choose a list. Unmapped columns can be kept as custom variables
   (`Fleet Size` → `{{fleet_size}}`).
3. **Campaigns → New** — pick lists (optionally narrow by state/city), write the email, select
   senders for round-robin, set the schedule, then **Start**.

### Personalization

- Merge variables: `{{first_name}}`, `{{company_name}}`, `{{mc_number}}`, `{{dot_number}}`,
  `{{city}}`, `{{state}}`, `{{phone}}`, `{{email}}`, any custom column.
- Fallbacks: `{{first_name|there}}`.
- Spintax: `{Hi|Hello|Hey}`, nesting allowed. Each recipient gets a stable variation.
- `{{unsubscribe_link}}` — if the body doesn't contain it, an unsubscribe footer is appended
  automatically. `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058 one-click) headers are
  always added.

### How sending is throttled

A recipient is sent only when all of these allow it: campaign status is Running, now is inside the
start/end dates, active weekdays and daily window (in the campaign timezone), the campaign's
max-per-day and emails-per-minute, the sender's daily limit and cool-down, and the account-wide
`SES_MAX_SEND_RATE`. On `454 Throttling failure` the send is retried with exponential backoff
(1s, 2s, 4s); if SES still refuses, the recipient goes back to the queue and the whole campaign
backs off (30s, 60s, … up to 15 min; 1 hour for a daily-quota error). Pause/Stop take effect on the
next engine tick (`ENGINE_TICK_SECONDS`, 2s by default).

### Adding leads by hand and list order

Open a lead list and press **Add lead** to enter one lead (only the email is required) and choose its
place: top of the list, end of the list, or a row number. Each row also has buttons to add a lead above
it, move it to another row, or delete it. Rows can also be dragged by the grip next to the row number. Manual leads get the same checks as an import: an invalid
address, a duplicate in the list or a suppressed address is refused.

Campaigns queue leads in list order when you press Start, so a lead placed at row 1 is emailed first.
A lead added after a campaign has started joins the next campaign, not the running one.

### Time between emails (pacing)

Chosen per campaign on the Schedule step:

- **Automatic** (default): the daily number is spread evenly over the sending window, so the gap is
  `window length / emails per day` (300 a day over 08:00-17:00 = one email every 1 min 48 s). Mailboxes
  take turns, so each one waits `gap x number of mailboxes`. Every gap is varied by a random +-30%
  (adjustable, 0-90%).
- **Custom delay**: each mailbox waits a random time between your minimum and maximum after every email.
- **Per-mailbox settings**: each mailbox uses the min/max delay saved on its Sender account.

The wizard shows the resulting gap, per-mailbox gap and expected emails per day, and warns when the
settings can't reach the daily number (mailbox limits too low, delay too long, rate limit too low).
The daily maximum, each mailbox's daily limit and the safety rate limit are hard caps in every mode.

`{{sender_name}}` in the subject or body becomes the From name of the mailbox that sends that email.
The automatic unsubscribe line can be switched off per campaign; the `List-Unsubscribe` headers are
still sent.

### Tracking

Open and click tracking are off by default and only available for rich-text emails. Keep them off
(plain text) while warming up a new domain: tracking pixels and rewritten links hurt cold-email
deliverability, and open numbers are unreliable anyway (Apple Mail Privacy Protection, scanners).

## 5. Production notes

- Set `ADMIN_PASSWORD` and a long random `SECRET_KEY`. With an empty `ADMIN_PASSWORD` the API is
  open to anyone who can reach it.
- Put the backend and frontend behind HTTPS (Caddy, nginx, Cloudflare). Set `PUBLIC_BASE_URL`,
  `FRONTEND_URL` and `NEXT_PUBLIC_API_URL` (the last one is baked in at frontend build time, so
  rebuild the frontend image after changing it).
- Tables are created automatically on first start, and columns added in later versions are added in
  place on startup (`ADDED_COLUMNS` in `backend/app/db.py`). There is no full migration tool; for other
  schema changes add Alembic or alter the tables by hand.
- Back up the `pgdata` volume. Uploaded files are deleted after a successful import.
- You are responsible for complying with CAN-SPAM / CASL / GDPR and the AWS Acceptable Use Policy:
  include a physical postal address in your emails and only mail contacts you may lawfully contact.

## 6. Tests

```bash
cd backend
pip install -r requirements-dev.txt
python tests/smoke_test.py
```

Runs the whole flow in-process on SQLite against a fake SMTP server: import + hygiene, campaign
send with sender rotation, 454 backoff, tracking, unsubscribe, SNS bounce/complaint handling,
auto-pause and CSV export.
