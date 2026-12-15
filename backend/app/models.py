from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, Index, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, utcnow


class SenderAccount(Base):
    __tablename__ = "sender_accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    from_name: Mapped[str] = mapped_column(String(200), default="")
    email: Mapped[str] = mapped_column(String(320), unique=True)
    reply_to: Mapped[str] = mapped_column(String(320), default="")
    transport: Mapped[str] = mapped_column(String(20), default="smtp")  # smtp | ses_api
    # Blank SMTP fields fall back to the SES_SMTP_* values from .env
    smtp_host: Mapped[str] = mapped_column(String(255), default="")
    smtp_port: Mapped[int] = mapped_column(Integer, default=0)
    smtp_user: Mapped[str] = mapped_column(String(255), default="")
    smtp_pass_enc: Mapped[str] = mapped_column(Text, default="")
    daily_limit: Mapped[int] = mapped_column(Integer, default=50)
    min_delay: Mapped[int] = mapped_column(Integer, default=30)
    max_delay: Mapped[int] = mapped_column(Integer, default=90)
    warmup_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    warmup_start: Mapped[int] = mapped_column(Integer, default=50)
    warmup_increment: Mapped[int] = mapped_column(Integer, default=25)
    warmup_started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    next_available_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    sent_day: Mapped[str] = mapped_column(String(10), default="")
    sent_today: Mapped[int] = mapped_column(Integer, default=0)
    total_sent: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str] = mapped_column(Text, default="")
    last_test_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class LeadList(Base):
    __tablename__ = "lead_lists"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Lead(Base):
    __tablename__ = "leads"
    __table_args__ = (
        Index("ix_leads_list_email", "list_id", "email"),
        Index("ix_leads_list_state", "list_id", "state"),
        Index("ix_leads_email", "email"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    list_id: Mapped[int] = mapped_column(Integer)
    email: Mapped[str] = mapped_column(String(320))
    first_name: Mapped[str] = mapped_column(String(200), default="")
    last_name: Mapped[str] = mapped_column(String(200), default="")
    company_name: Mapped[str] = mapped_column(String(300), default="")
    mc_number: Mapped[str] = mapped_column(String(50), default="")
    dot_number: Mapped[str] = mapped_column(String(50), default="")
    city: Mapped[str] = mapped_column(String(120), default="")
    state: Mapped[str] = mapped_column(String(120), default="")
    phone: Mapped[str] = mapped_column(String(60), default="")
    custom: Mapped[dict] = mapped_column(JSON, default=dict)
    # active | invalid | bounced | complained | unsubscribed
    status: Mapped[str] = mapped_column(String(20), default="active")
    mx_valid: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Place in the list. NULL means "where the import put it" (ordered by id); leads added or moved by
    # hand get a value between their neighbours. Always sort with lead_order().
    position: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


def lead_order():
    """Sort key for a lead's place in its list (matches the ix_leads_list_order index)."""
    return func.coalesce(Lead.position, Lead.id)


class ImportJob(Base):
    __tablename__ = "import_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    list_id: Mapped[int] = mapped_column(Integer)
    filename: Mapped[str] = mapped_column(String(400))
    path: Mapped[str] = mapped_column(String(600))
    status: Mapped[str] = mapped_column(String(20), default="queued")  # queued|processing|completed|failed
    mapping: Mapped[dict] = mapped_column(JSON, default=dict)
    custom_columns: Mapped[list] = mapped_column(JSON, default=list)
    options: Mapped[dict] = mapped_column(JSON, default=dict)
    rows_processed: Mapped[int] = mapped_column(Integer, default=0)
    imported: Mapped[int] = mapped_column(Integer, default=0)
    stats: Mapped[dict] = mapped_column(JSON, default=dict)
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class Suppression(Base):
    __tablename__ = "suppressions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    reason: Mapped[str] = mapped_column(String(20))  # bounce | complaint | unsubscribe | manual
    source: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Campaign(Base):
    __tablename__ = "campaigns"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft|running|paused|stopped|completed
    pause_reason: Mapped[str] = mapped_column(Text, default="")
    # audience
    list_ids: Mapped[list] = mapped_column(JSON, default=list)
    filter_states: Mapped[list] = mapped_column(JSON, default=list)
    filter_cities: Mapped[list] = mapped_column(JSON, default=list)
    total_leads: Mapped[int] = mapped_column(Integer, default=0)
    # content
    subject: Mapped[str] = mapped_column(Text, default="")
    body: Mapped[str] = mapped_column(Text, default="")
    is_html: Mapped[bool] = mapped_column(Boolean, default=False)
    track_opens: Mapped[bool] = mapped_column(Boolean, default=False)
    track_clicks: Mapped[bool] = mapped_column(Boolean, default=False)
    # senders
    sender_ids: Mapped[list] = mapped_column(JSON, default=list)
    rr_index: Mapped[int] = mapped_column(Integer, default=0)
    # schedule
    timezone: Mapped[str] = mapped_column(String(64), default="America/New_York")
    start_local: Mapped[str] = mapped_column(String(20), default="")  # "YYYY-MM-DDTHH:MM" in campaign tz
    end_date: Mapped[str] = mapped_column(String(10), default="")  # "YYYY-MM-DD" in campaign tz
    start_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)  # UTC
    end_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)  # UTC
    active_days: Mapped[list] = mapped_column(JSON, default=lambda: [0, 1, 2, 3, 4])  # 0=Mon
    window_start: Mapped[str] = mapped_column(String(5), default="08:00")
    window_end: Mapped[str] = mapped_column(String(5), default="17:00")
    max_per_day: Mapped[int] = mapped_column(Integer, default=500)
    rate_per_minute: Mapped[int] = mapped_column(Integer, default=10)
    bounce_threshold: Mapped[float | None] = mapped_column(Float, nullable=True)
    # pacing: auto = spread max_per_day evenly over the window; custom = delay_min..delay_max per mailbox;
    # sender = each mailbox's own min/max delay
    pacing_mode: Mapped[str | None] = mapped_column(String(10), default="auto", nullable=True)
    delay_min: Mapped[int | None] = mapped_column(Integer, default=60, nullable=True)  # seconds, per mailbox
    delay_max: Mapped[int | None] = mapped_column(Integer, default=180, nullable=True)
    jitter_percent: Mapped[int | None] = mapped_column(Integer, default=30, nullable=True)  # auto-mode randomness
    unsub_footer: Mapped[bool | None] = mapped_column(Boolean, default=True, nullable=True)
    next_send_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # throttling state
    throttle_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    throttle_level: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class CampaignLead(Base):
    """One row per (campaign, recipient). This table is the durable send queue and the delivery log."""

    __tablename__ = "campaign_leads"
    __table_args__ = (
        Index("ix_cl_campaign_status", "campaign_id", "status", "id"),
        Index("ix_cl_campaign_sent", "campaign_id", "sent_at"),
        Index("ix_cl_campaign_email", "campaign_id", "email"),
        Index("ix_cl_message_id", "message_id"),
        Index("ix_cl_email", "email"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    campaign_id: Mapped[int] = mapped_column(Integer)
    lead_id: Mapped[int] = mapped_column(Integer)
    email: Mapped[str] = mapped_column(String(320))
    sender_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # queued|sending|sent|delivered|bounced|complained|unsubscribed|failed|skipped
    status: Mapped[str] = mapped_column(String(20), default="queued")
    message_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    bounce_type: Mapped[str | None] = mapped_column(String(20), nullable=True)  # hard | soft
    queued_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    bounced_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    complained_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    unsubscribed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    opened_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    open_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    clicked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    click_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class StatBucket(Base):
    """Hourly (UTC) counters per campaign and event type. Powers KPI cards and charts without table scans."""

    __tablename__ = "stat_buckets"
    __table_args__ = (UniqueConstraint("campaign_id", "hour", "type", name="uq_stat_bucket"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    campaign_id: Mapped[int] = mapped_column(Integer)
    hour: Mapped[datetime] = mapped_column(DateTime)
    # sent|delivered|bounced|hard_bounced|complained|opened|clicked|unsubscribed|failed|skipped
    type: Mapped[str] = mapped_column(String(20))
    count: Mapped[int] = mapped_column(Integer, default=0)
