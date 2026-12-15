export interface Sender {
  id: number;
  from_name: string;
  email: string;
  reply_to: string;
  transport: "smtp" | "ses_api";
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  has_password: boolean;
  effective_host: string;
  effective_port: number;
  credentials_configured: boolean;
  daily_limit: number;
  effective_daily_limit: number;
  min_delay: number;
  max_delay: number;
  warmup_enabled: boolean;
  warmup_start: number;
  warmup_increment: number;
  is_active: boolean;
  sent_today: number;
  total_sent: number;
  last_error: string;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  created_at: string | null;
}

export interface LeadList {
  id: number;
  name: string;
  created_at: string | null;
  total: number;
  active: number;
  by_status: Record<string, number>;
}

export interface Lead {
  id: number;
  list_id: number;
  email: string;
  first_name: string;
  last_name: string;
  company_name: string;
  mc_number: string;
  dot_number: string;
  city: string;
  state: string;
  phone: string;
  custom: Record<string, string>;
  status: string;
  mx_valid: boolean | null;
  /** 1-based place in its list; null when the view is filtered or spans lists. */
  row?: number | null;
}

export interface Paged<T> {
  total: number;
  page: number;
  page_size: number;
  items: T[];
}

export interface Facet {
  value: string;
  count: number;
}

export interface ImportOptions {
  trim_lowercase: boolean;
  remove_invalid: boolean;
  dedupe_email: boolean;
  dedupe_mc: boolean;
  dedupe_domain: boolean;
  filter_role: boolean;
  mx_check: boolean;
  mx_action: "skip" | "flag";
  check_suppression: boolean;
}

export interface ImportPreview {
  headers: string[];
  sample: Record<string, string>[];
  suggested_mapping: Record<string, string>;
  size_bytes: number;
  fields: string[];
  default_options: ImportOptions;
}

export interface ImportJob {
  id: number;
  list_id: number;
  list_name: string;
  filename: string;
  status: "queued" | "processing" | "completed" | "failed";
  rows_processed: number;
  imported: number;
  stats: Record<string, number>;
  options: Partial<ImportOptions>;
  error: string;
  created_at: string | null;
  finished_at: string | null;
}

export interface Suppression {
  id: number;
  email: string;
  reason: string;
  source: string;
  created_at: string | null;
}

export interface SuppressionPage extends Paged<Suppression> {
  by_reason: Record<string, number>;
}

export interface CampaignStats {
  total: number;
  sent: number;
  delivered: number;
  delivered_estimated: boolean;
  bounced: number;
  hard_bounced: number;
  bounce_rate: number;
  opened: number;
  open_rate: number;
  clicked: number;
  unsubscribed: number;
  complained: number;
  failed: number;
  skipped: number;
  remaining: number;
}

export type CampaignStatus = "draft" | "running" | "paused" | "stopped" | "completed";

export interface CampaignInput {
  name: string;
  list_ids: number[];
  filter_states: string[];
  filter_cities: string[];
  subject: string;
  body: string;
  is_html: boolean;
  track_opens: boolean;
  track_clicks: boolean;
  sender_ids: number[];
  timezone: string;
  start_local: string;
  end_date: string;
  active_days: number[];
  window_start: string;
  window_end: string;
  max_per_day: number;
  rate_per_minute: number;
  bounce_threshold: number | null;
  pacing_mode: PacingMode;
  delay_min: number;
  delay_max: number;
  jitter_percent: number;
  unsub_footer: boolean;
}

export type PacingMode = "auto" | "custom" | "sender";

export interface PacingEstimate {
  mode: PacingMode;
  window_seconds: number;
  mailboxes: number;
  capacity: number;
  target: number;
  expected_per_day: number;
  gap_seconds: number | null;
  gap_min_seconds: number | null;
  gap_max_seconds: number | null;
  mailbox_gap_seconds: number | null;
  mailbox_gap_min_seconds: number | null;
  mailbox_gap_max_seconds: number | null;
  per_mailbox_per_day: number;
  hours_to_finish_day: number | null;
  warnings: string[];
}

export interface Campaign extends CampaignInput {
  id: number;
  status: CampaignStatus;
  pause_reason: string;
  total_leads: number;
  start_at: string | null;
  end_at: string | null;
  effective_bounce_threshold: number;
  throttle_until: string | null;
  next_send_at: string | null;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  stats: CampaignStats;
}

export interface CampaignLeadRow {
  id: number;
  email: string;
  status: string;
  sender: string;
  message_id: string | null;
  attempts: number;
  error: string | null;
  bounce_type: string | null;
  queued_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  bounced_at: string | null;
  complained_at: string | null;
  unsubscribed_at: string | null;
  opened_at: string | null;
  open_count: number;
  clicked_at: string | null;
  click_count: number;
  first_name: string;
  company_name: string;
}

export interface Overview {
  total_leads: number;
  sent: number;
  delivered: number;
  delivered_estimated: boolean;
  bounced: number;
  hard_bounced: number;
  bounce_rate: number;
  opened: number;
  open_rate: number;
  clicked: number;
  unsubscribed: number;
  complained: number;
  failed: number;
  remaining: number;
  active_campaigns: number;
  suppressed?: number;
  bounce_threshold?: number;
}

export interface SeriesPoint {
  key: string;
  label: string;
  sent: number;
  delivered: number;
  bounced: number;
  opened: number;
}

export interface Timeseries {
  granularity: "hour" | "day";
  timezone: string;
  start: string;
  end: string;
  delivered_estimated: boolean;
  points: SeriesPoint[];
}

export interface PreviewResult {
  subject: string;
  text: string;
  html: string | null;
  context: Record<string, string>;
  is_sample_data: boolean;
}

export interface AppSettings {
  ses_smtp_host: string;
  ses_smtp_port: number;
  ses_smtp_configured: boolean;
  aws_region: string;
  ses_api_configured: boolean;
  ses_configuration_set: string;
  ses_max_send_rate: number;
  public_base_url: string;
  webhook_url: string;
  public_url_is_local: boolean;
  bounce_threshold_percent: number;
  complaint_threshold_percent: number;
  bounce_min_sample: number;
  sns_verify_signature: boolean;
  default_timezone: string;
  default_reply_to: string;
  worker_mode: string;
  database: string;
  auth_enabled: boolean;
  timezones: string[];
}
