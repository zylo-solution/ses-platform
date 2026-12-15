"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Loader2, Play, RefreshCw, Save } from "lucide-react";
import { toast } from "sonner";

import { Banner, Chip, EmptyBlock, LoadingBlock } from "@/components/common";
import { BodyEditor, htmlToPlain, plainToHtml, type EditorHandle } from "@/components/rich-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDebounced, usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type {
  AppSettings, Campaign, CampaignInput, Facet, LeadList, PacingEstimate, PacingMode, PreviewResult, Sender,
} from "@/lib/types";
import { cn, errMsg, fmtDuration, fmtNum } from "@/lib/utils";

const STEPS = ["Leads", "Sequence", "Senders", "Schedule"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const STANDARD_VARS = ["first_name", "company_name", "mc_number", "city", "state", "sender_name"];
const KNOWN_KEYS = new Set([
  "email", "first_name", "last_name", "company_name", "mc_number", "dot_number", "city", "state", "phone", "unsubscribe_link",
  "sender_name", "sender_email",
]);
const PER_DAY_PRESETS = [50, 100, 300, 500, 1000, 2000];
const JITTER_PRESETS = [0, 15, 30, 50];
const DELAY_PRESETS: { label: string; min: number; max: number }[] = [
  { label: "30–90 sec", min: 30, max: 90 },
  { label: "1–3 min", min: 60, max: 180 },
  { label: "3–6 min", min: 180, max: 360 },
  { label: "5–10 min", min: 300, max: 600 },
  { label: "15–30 min", min: 900, max: 1800 },
  { label: "45–60 min", min: 2700, max: 3600 },
];
const PACING_OPTIONS: { mode: PacingMode; title: string; text: string }[] = [
  {
    mode: "auto",
    title: "Automatic",
    text: "Spreads the daily number evenly over the sending window. More emails per day means a shorter gap.",
  },
  {
    mode: "custom",
    title: "Custom delay",
    text: "You choose how long each mailbox waits between its emails. A random value in your range is used every time.",
  },
  {
    mode: "sender",
    title: "Per-mailbox settings",
    text: "Each mailbox uses the min/max delay saved on its Sender account.",
  },
];

const DEFAULT_BODY = `{Hi|Hello|Hey} {{first_name|there}},

I noticed {{company_name}} runs out of {{city}}, {{state}}. {We help|Our team helps} carriers like yours keep trucks loaded on the lanes you prefer.

{Would it make sense to|Open to} a quick call this week?

Thanks,
Dispatch Team`;

function blankCampaign(timezone: string): CampaignInput {
  return {
    name: "",
    list_ids: [],
    filter_states: [],
    filter_cities: [],
    subject: "{Quick question|A question} for {{company_name|your team}}",
    body: DEFAULT_BODY,
    is_html: false,
    track_opens: false,
    track_clicks: false,
    sender_ids: [],
    timezone,
    start_local: "",
    end_date: "",
    active_days: [0, 1, 2, 3, 4],
    window_start: "08:00",
    window_end: "17:00",
    max_per_day: 500,
    rate_per_minute: 10,
    bounce_threshold: null,
    pacing_mode: "auto",
    delay_min: 60,
    delay_max: 180,
    jitter_percent: 30,
    unsub_footer: true,
  };
}

function toInput(c: Campaign): CampaignInput {
  return {
    name: c.name,
    list_ids: c.list_ids,
    filter_states: c.filter_states,
    filter_cities: c.filter_cities,
    subject: c.subject,
    body: c.body,
    is_html: c.is_html,
    track_opens: c.track_opens,
    track_clicks: c.track_clicks,
    sender_ids: c.sender_ids,
    timezone: c.timezone,
    start_local: c.start_local,
    end_date: c.end_date,
    active_days: c.active_days,
    window_start: c.window_start,
    window_end: c.window_end,
    max_per_day: c.max_per_day,
    rate_per_minute: c.rate_per_minute,
    bounce_threshold: c.bounce_threshold,
    pacing_mode: c.pacing_mode,
    delay_min: c.delay_min,
    delay_max: c.delay_max,
    jitter_percent: c.jitter_percent,
    unsub_footer: c.unsub_footer,
  };
}

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

export function CampaignWizard({ campaign }: { campaign?: Campaign }) {
  const router = useRouter();
  const editorRef = useRef<EditorHandle>(null);
  const subjectRef = useRef<HTMLInputElement>(null);

  /** Puts text into the subject at the cursor (or over the selection), then restores the cursor after it. */
  const insertInSubject = (text: string) => {
    const el = subjectRef.current;
    const start = el?.selectionStart ?? form.subject.length;
    const end = el?.selectionEnd ?? start;
    set("subject", form.subject.slice(0, start) + text + form.subject.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };
  const audienceLocked = !!campaign && campaign.status !== "draft";

  const [step, setStep] = useState(audienceLocked ? 1 : 0);
  const [form, setForm] = useState<CampaignInput>(campaign ? toInput(campaign) : blankCampaign("America/New_York"));
  const [saving, setSaving] = useState<"draft" | "start" | null>(null);
  const [error, setError] = useState("");
  const [spin, setSpin] = useState(0);
  const [delayUnit, setDelayUnit] = useState<"sec" | "min">("min");
  const [numbers, setNumbers] = useState({
    max_per_day: String(form.max_per_day),
    rate_per_minute: String(form.rate_per_minute),
    bounce_threshold: form.bounce_threshold === null ? "" : String(form.bounce_threshold),
  });

  const set = <K extends keyof CampaignInput>(key: K, value: CampaignInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const lists = usePolling<LeadList[]>(() => api.get("/api/lists"), 0);
  const senders = usePolling<Sender[]>(() => api.get("/api/senders"), 0);
  const settings = usePolling<AppSettings>(() => api.get("/api/settings"), 0);

  // New campaigns adopt the server's default timezone once settings arrive.
  useEffect(() => {
    if (!campaign && settings.data?.default_timezone) {
      setForm((f) => (f.timezone === "America/New_York" ? { ...f, timezone: settings.data!.default_timezone } : f));
    }
  }, [campaign, settings.data]);

  const listKey = form.list_ids.join(",");
  const facets = usePolling<{ states: Facet[]; cities: Facet[] }>(
    () => (listKey ? api.get(`/api/leads/facets${qs({ list_ids: listKey })}`) : Promise.resolve({ states: [], cities: [] })),
    0,
    [listKey],
  );

  const audienceKey = useDebounced(JSON.stringify([form.list_ids, form.filter_states, form.filter_cities]), 400);
  const audience = usePolling<{ count: number } | null>(
    () => {
      const [list_ids, filter_states, filter_cities] = JSON.parse(audienceKey) as [number[], string[], string[]];
      return list_ids.length
        ? api.post<{ count: number }>("/api/campaigns/audience", { list_ids, filter_states, filter_cities })
        : Promise.resolve(null);
    },
    0,
    [audienceKey],
  );

  const previewKey = useDebounced(
    JSON.stringify([form.subject, form.body, form.is_html, form.list_ids, form.sender_ids, form.unsub_footer]),
    500,
  );
  const preview = usePolling<PreviewResult>(
    () => {
      const [subject, body, is_html, list_ids, sender_ids, unsub_footer] = JSON.parse(previewKey) as [
        string, string, boolean, number[], number[], boolean,
      ];
      return api.post<PreviewResult>("/api/campaigns/preview", { subject, body, is_html, list_ids, sender_ids, unsub_footer });
    },
    0,
    [previewKey, spin],
  );

  const customVars = useMemo(
    () => Object.keys(preview.data?.context ?? {}).filter((k) => !KNOWN_KEYS.has(k)).sort(),
    [preview.data],
  );

  const hasUnsub = form.body.includes("unsubscribe_link");

  const switchMode = (toHtml: boolean) => {
    if (toHtml === form.is_html) return;
    setForm((f) => ({
      ...f,
      is_html: toHtml,
      body: toHtml ? plainToHtml(f.body) : htmlToPlain(f.body),
      track_opens: toHtml ? f.track_opens : false,
      track_clicks: toHtml ? f.track_clicks : false,
    }));
  };

  const addUnsubscribe = () => {
    if (form.is_html) {
      set(
        "body",
        `${form.body}<p style="font-size:12px;color:#888888">Not interested? <a href="{{unsubscribe_link}}">Unsubscribe</a></p>`,
      );
    } else {
      set("body", `${form.body.replace(/\s+$/, "")}\n\n--\nNot interested? Unsubscribe here: {{unsubscribe_link}}`);
    }
  };

  const problems = useMemo(() => {
    const p: { step: number; text: string }[] = [];
    if (!form.list_ids.length) p.push({ step: 0, text: "Select at least one lead list" });
    if (!form.name.trim()) p.push({ step: 1, text: "Give the campaign a name" });
    if (!form.subject.trim()) p.push({ step: 1, text: "Add a subject line" });
    if (!form.body.trim()) p.push({ step: 1, text: "Write the email body" });
    if (!form.sender_ids.length) p.push({ step: 2, text: "Select at least one sender account" });
    if (!form.active_days.length) p.push({ step: 3, text: "Select at least one active day" });
    if (form.pacing_mode === "custom" && form.delay_max < form.delay_min) {
      p.push({ step: 3, text: "The maximum delay must not be smaller than the minimum delay" });
    }
    return p;
  }, [form]);

  const payload = (): CampaignInput => {
    const bounce = parseFloat(numbers.bounce_threshold);
    return {
      ...form,
      name: form.name.trim(),
      max_per_day: Math.max(1, parseInt(numbers.max_per_day, 10) || 1),
      rate_per_minute: Math.max(1, parseInt(numbers.rate_per_minute, 10) || 1),
      bounce_threshold: Number.isFinite(bounce) ? bounce : null,
    };
  };

  const save = async (andStart: boolean) => {
    setError("");
    if (!form.name.trim()) {
      setStep(1);
      setError("Give the campaign a name before saving.");
      return;
    }
    if (andStart && problems.length) {
      setStep(problems[0].step);
      setError(problems[0].text + ".");
      return;
    }
    setSaving(andStart ? "start" : "draft");
    let saved: Campaign;
    try {
      saved = campaign
        ? await api.put<Campaign>(`/api/campaigns/${campaign.id}`, payload())
        : await api.post<Campaign>("/api/campaigns", payload());
    } catch (e) {
      setError(errMsg(e));
      setSaving(null);
      return;
    }
    if (!andStart) {
      toast.success(campaign ? "Campaign saved" : "Draft saved");
      router.push(`/campaigns/${saved.id}`);
      return;
    }
    try {
      await api.post(`/api/campaigns/${saved.id}/start`);
      toast.success(saved.status === "paused" ? "Campaign saved and resumed" : "Campaign started");
      router.push(`/campaigns/${saved.id}`);
    } catch (e) {
      toast.error(`Saved, but it could not be started: ${errMsg(e)}`);
      router.push(campaign ? `/campaigns/${saved.id}` : `/campaigns/${saved.id}/edit`);
    }
  };

  const st = settings.data;
  const timezones = useMemo(() => {
    const zones = st?.timezones ?? ["America/New_York"];
    return zones.includes(form.timezone) ? zones : [form.timezone, ...zones];
  }, [st, form.timezone]);

  const activeSenders = (senders.data ?? []).filter((s) => form.sender_ids.includes(s.id));
  const senderCapacity = activeSenders.reduce((sum, s) => sum + (s.is_active ? s.effective_daily_limit : 0), 0);

  const perDay = Math.max(1, parseInt(numbers.max_per_day, 10) || 1);
  const ratePerMinute = Math.max(1, parseInt(numbers.rate_per_minute, 10) || 1);
  const pacingKey = useDebounced(
    JSON.stringify({
      pacing_mode: form.pacing_mode,
      sender_ids: form.sender_ids,
      max_per_day: perDay,
      rate_per_minute: ratePerMinute,
      window_start: form.window_start,
      window_end: form.window_end,
      delay_min: Math.min(form.delay_min, form.delay_max),
      delay_max: Math.max(form.delay_min, form.delay_max),
      jitter_percent: form.jitter_percent,
    }),
    300,
  );
  const pacing = usePolling<PacingEstimate>(() => api.post("/api/campaigns/pacing", JSON.parse(pacingKey)), 0, [pacingKey]);
  const est = pacing.data;

  const unitFactor = delayUnit === "min" ? 60 : 1;
  const setDelay = (key: "delay_min" | "delay_max", raw: string) => {
    const value = parseFloat(raw);
    set(key, Number.isFinite(value) ? Math.min(86400, Math.max(0, Math.round(value * unitFactor))) : 0);
  };
  const shownDelay = (seconds: number) => String(Math.round((seconds / unitFactor) * 100) / 100);

  return (
    <div className="space-y-5">
      <ol className="flex flex-wrap gap-2">
        {STEPS.map((label, i) => {
          const bad = problems.some((p) => p.step === i);
          return (
            <li key={label}>
              <button
                type="button"
                onClick={() => setStep(i)}
                className={cn(
                  "flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  i === step ? "border-primary bg-accent text-accent-foreground" : "bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex h-5 w-5 items-center justify-center rounded-full text-[11px]",
                    i === step ? "bg-primary text-primary-foreground" : bad ? "bg-secondary" : "bg-emerald-600 text-white",
                  )}
                >
                  {i === step || bad ? i + 1 : "✓"}
                </span>
                {label}
              </button>
            </li>
          );
        })}
      </ol>

      {error ? <Banner tone="danger">{error}</Banner> : null}

      {/* ------------------------------------------------ Step 1: leads */}
      {step === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Who receives this campaign?</CardTitle>
            <CardDescription>
              Pick one or more lead lists, then optionally narrow by state or city. Suppressed, invalid and duplicate
              addresses are excluded automatically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {audienceLocked ? (
              <Banner tone="info">The audience is locked because this campaign has already been started.</Banner>
            ) : null}
            {lists.loading && !lists.data ? (
              <LoadingBlock />
            ) : (lists.data ?? []).length === 0 ? (
              <EmptyBlock title="No lead lists yet" description="Import a CSV or XLSX file first.">
                <Button asChild size="sm">
                  <Link href="/leads/import">Import leads</Link>
                </Button>
              </EmptyBlock>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {(lists.data ?? []).map((l) => {
                  const checked = form.list_ids.includes(l.id);
                  return (
                    <label
                      key={l.id}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 rounded-md border p-3 transition-colors",
                        checked ? "border-primary bg-accent/60" : "hover:bg-muted/50",
                        audienceLocked && "cursor-not-allowed opacity-60",
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={audienceLocked}
                        onCheckedChange={() =>
                          setForm((f) => ({ ...f, list_ids: toggle(f.list_ids, l.id), filter_states: [], filter_cities: [] }))
                        }
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{l.name}</span>
                        <span className="tabular block text-xs text-muted-foreground">
                          {fmtNum(l.active)} sendable of {fmtNum(l.total)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            {form.list_ids.length > 0 ? (
              <>
                <FacetChips
                  title="States / provinces"
                  hint="None selected means all states."
                  facets={facets.data?.states ?? []}
                  selected={form.filter_states}
                  disabled={audienceLocked}
                  onToggle={(v) => set("filter_states", toggle(form.filter_states, v))}
                  onClear={() => set("filter_states", [])}
                />
                <FacetChips
                  title="Cities"
                  hint="None selected means all cities. Showing the most common ones."
                  facets={facets.data?.cities ?? []}
                  selected={form.filter_cities}
                  disabled={audienceLocked}
                  limit={40}
                  onToggle={(v) => set("filter_cities", toggle(form.filter_cities, v))}
                  onClear={() => set("filter_cities", [])}
                />
              </>
            ) : null}

            <div className="flex items-center justify-between rounded-md border bg-muted/40 px-4 py-3">
              <span className="text-sm text-muted-foreground">
                {audienceLocked ? "Recipients in this campaign" : "Eligible recipients right now"}
              </span>
              <span className="tabular text-xl font-semibold">
                {audienceLocked
                  ? fmtNum(campaign?.total_leads)
                  : !form.list_ids.length
                    ? "—"
                    : audience.error
                      ? "?"
                      : audience.data
                        ? fmtNum(audience.data.count)
                        : "…"}
              </span>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* ------------------------------------------------ Step 2: sequence */}
      {step === 1 ? (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle>Email</CardTitle>
              <CardDescription>
                Merge variables like <code className="font-mono text-xs">{"{{first_name}}"}</code> are filled per lead;
                add a fallback with <code className="font-mono text-xs">{"{{first_name|there}}"}</code>. Spintax like{" "}
                <code className="font-mono text-xs">{"{Hi|Hello|Hey}"}</code> picks one option at random for every
                email, so no two messages are identical.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Campaign name">
                <Input value={form.name} maxLength={200} onChange={(e) => set("name", e.target.value)} placeholder="Texas carriers, week 1" />
              </Field>
              <div className="space-y-2">
                <Field label="Subject">
                  <Input ref={subjectRef} value={form.subject} onChange={(e) => set("subject", e.target.value)} />
                </Field>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Insert in subject:</span>
                  {[...STANDARD_VARS, ...customVars].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertInSubject(`{{${v}}}`)}
                      className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] hover:bg-secondary"
                    >
                      {`{{${v}}}`}
                    </button>
                  ))}
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertInSubject("{Quick question|Question}")}
                    className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] hover:bg-secondary"
                    title="Insert a spintax example"
                  >
                    {"{Quick question|Question}"}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">Body</span>
                  <div className="inline-flex gap-1 rounded-md bg-secondary p-1">
                    {[false, true].map((html) => (
                      <button
                        key={String(html)}
                        type="button"
                        onClick={() => switchMode(html)}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs font-medium",
                          form.is_html === html ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {html ? "Rich text (HTML)" : "Plain text"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Insert:</span>
                  {[...STANDARD_VARS, ...customVars].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editorRef.current?.insert(`{{${v}}}`)}
                      className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] hover:bg-secondary"
                    >
                      {`{{${v}}}`}
                    </button>
                  ))}
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => editorRef.current?.insert("{Hi|Hello|Hey}")}
                    className="rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] hover:bg-secondary"
                    title="Insert a spintax example"
                  >
                    {"{Hi|Hello|Hey}"}
                  </button>
                </div>

                <BodyEditor
                  ref={editorRef}
                  value={form.body}
                  onChange={(v) => set("body", v)}
                  isHtml={form.is_html}
                  placeholder="Write your email…"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={hasUnsub} onClick={addUnsubscribe}>
                    {hasUnsub ? "Unsubscribe footer added" : "Add unsubscribe footer"}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {hasUnsub
                      ? "{{unsubscribe_link}} becomes each lead's personal one-click link."
                      : form.unsub_footer
                        ? "If you leave it out, an unsubscribe line is added at the bottom automatically."
                        : "No unsubscribe line will appear in the email body."}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  <code className="font-mono">{"{{sender_name}}"}</code> becomes the From name of whichever mailbox sends
                  that email, so each rotating mailbox signs with its own name.
                </p>
              </div>

              <div className="space-y-3 rounded-md border p-4">
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>
                    Add an unsubscribe line automatically
                    <span className="block text-xs text-muted-foreground">
                      Used when the body has no {"{{unsubscribe_link}}"}. The hidden List-Unsubscribe header is sent either way.
                    </span>
                  </span>
                  <Switch checked={form.unsub_footer} disabled={hasUnsub} onCheckedChange={(v) => set("unsub_footer", v)} />
                </label>
                {!form.unsub_footer && !hasUnsub ? (
                  <Banner>
                    The email will have no visible unsubscribe link. US (CAN-SPAM) and Canadian (CASL) rules require a
                    clear way to opt out in commercial email, and recipients with no link tend to press Spam instead,
                    which counts against your SES complaint rate.
                  </Banner>
                ) : null}
              </div>

              <div className="space-y-3 rounded-md border p-4">
                <div className="text-sm font-medium">Tracking</div>
                <Banner>
                  For a cold domain that is still warming up, send <b>plain text with tracking off</b>. Tracking pixels
                  and rewritten links are common spam signals and can hurt inbox placement.
                </Banner>
                <label className={cn("flex items-center justify-between gap-3 text-sm", !form.is_html && "opacity-60")}>
                  <span>
                    Open tracking
                    <span className="block text-xs text-muted-foreground">Adds an invisible 1×1 image.</span>
                  </span>
                  <Switch checked={form.track_opens} disabled={!form.is_html} onCheckedChange={(v) => set("track_opens", v)} />
                </label>
                <label className={cn("flex items-center justify-between gap-3 text-sm", !form.is_html && "opacity-60")}>
                  <span>
                    Click tracking
                    <span className="block text-xs text-muted-foreground">Routes links through your tracking URL.</span>
                  </span>
                  <Switch checked={form.track_clicks} disabled={!form.is_html} onCheckedChange={(v) => set("track_clicks", v)} />
                </label>
                {!form.is_html ? (
                  <p className="text-xs text-muted-foreground">Tracking needs rich text (HTML) mode; plain-text emails cannot carry a pixel.</p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card className="xl:sticky xl:top-6 xl:self-start">
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Live preview</CardTitle>
                <CardDescription>
                  {preview.data?.is_sample_data === false ? "Rendered with a lead from your lists" : "Rendered with sample lead data"}
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={() => setSpin((n) => n + 1)} title="Pick new spintax variations and another lead">
                <RefreshCw className={cn(preview.loading && "animate-spin")} /> Re-spin
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {preview.error ? (
                <p className="text-sm text-destructive">{preview.error}</p>
              ) : !preview.data ? (
                <LoadingBlock />
              ) : (
                <>
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    <div className="text-xs text-muted-foreground">To: {preview.data.context.email || "lead@example.com"}</div>
                    <div className="mt-0.5 font-medium">{preview.data.subject || <span className="text-muted-foreground">(no subject)</span>}</div>
                  </div>
                  {preview.data.html ? (
                    <iframe
                      title="Email preview"
                      sandbox=""
                      srcDoc={preview.data.html}
                      className="h-[420px] w-full rounded-md border bg-white"
                    />
                  ) : (
                    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-white p-4 font-sans text-sm leading-relaxed">
                      {preview.data.text}
                    </pre>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* ------------------------------------------------ Step 3: senders */}
      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle>Sender rotation</CardTitle>
            <CardDescription>
              Emails are spread round-robin across the selected addresses. Each mailbox keeps its own daily limit; the
              time between emails is set on the Schedule step.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {senders.loading && !senders.data ? (
              <LoadingBlock />
            ) : (senders.data ?? []).length === 0 ? (
              <EmptyBlock title="No sender accounts yet" description="Add at least one SES-verified sending address.">
                <Button asChild size="sm">
                  <Link href="/senders">Add sender</Link>
                </Button>
              </EmptyBlock>
            ) : (
              <>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => set("sender_ids", (senders.data ?? []).filter((s) => s.is_active).map((s) => s.id))}>
                    Select all active
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => set("sender_ids", [])}>
                    Clear
                  </Button>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  {(senders.data ?? []).map((s) => {
                    const checked = form.sender_ids.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        className={cn(
                          "flex cursor-pointer items-center gap-3 rounded-md border p-3 transition-colors",
                          checked ? "border-primary bg-accent/60" : "hover:bg-muted/50",
                        )}
                      >
                        <Checkbox checked={checked} onCheckedChange={() => set("sender_ids", toggle(form.sender_ids, s.id))} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {s.from_name ? `${s.from_name} <${s.email}>` : s.email}
                          </span>
                          <span className="tabular block text-xs text-muted-foreground">
                            {fmtNum(s.effective_daily_limit)}/day · {s.min_delay}–{s.max_delay}s delay · reply-to {s.reply_to || "not set"}
                          </span>
                        </span>
                        {!s.is_active ? <Badge variant="neutral">Disabled</Badge> : null}
                        {s.last_test_ok === false ? <Badge variant="danger">Test failed</Badge> : null}
                      </label>
                    );
                  })}
                </div>
                <p className="tabular text-sm text-muted-foreground">
                  {form.sender_ids.length} selected · combined capacity about <b className="text-foreground">{fmtNum(senderCapacity)}</b> emails/day
                </p>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* ------------------------------------------------ Step 4: schedule */}
      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>Schedule & throttling</CardTitle>
            <CardDescription>The campaign only sends inside this window, in the selected timezone.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Timezone">
                <Select value={form.timezone} onChange={(e) => set("timezone", e.target.value)}>
                  {timezones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, " ")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Start date & time" hint="Blank starts as soon as you press Start.">
                <Input type="datetime-local" value={form.start_local} onChange={(e) => set("start_local", e.target.value)} />
              </Field>
              <Field label="End date" hint="Blank runs until every lead is sent.">
                <Input type="date" value={form.end_date} min={form.start_local.slice(0, 10) || undefined} onChange={(e) => set("end_date", e.target.value)} />
              </Field>
            </div>

            <div>
              <div className="mb-2 text-sm font-medium">Active days of the week</div>
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((d, i) => (
                  <Chip key={d} selected={form.active_days.includes(i)} onClick={() => set("active_days", toggle(form.active_days, i).sort())}>
                    {d}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Daily window start">
                <Input type="time" required value={form.window_start} onChange={(e) => set("window_start", e.target.value || "08:00")} />
              </Field>
              <Field label="Daily window end">
                <Input type="time" required value={form.window_end} onChange={(e) => set("window_end", e.target.value || "17:00")} />
              </Field>
            </div>

            {/* ---------------- volume */}
            <div className="space-y-3 rounded-md border p-4">
              <div>
                <div className="text-sm font-medium">Emails per day</div>
                <p className="text-xs text-muted-foreground">
                  The most this campaign sends in one day, across all selected mailboxes.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {PER_DAY_PRESETS.map((n) => (
                  <Chip key={n} selected={perDay === n} onClick={() => setNumbers((v) => ({ ...v, max_per_day: String(n) }))}>
                    {fmtNum(n)}
                  </Chip>
                ))}
                <span className="text-xs text-muted-foreground">or</span>
                <Input
                  type="number"
                  min={1}
                  max={1000000}
                  aria-label="Custom emails per day"
                  className="w-32"
                  value={numbers.max_per_day}
                  onChange={(e) => setNumbers((n) => ({ ...n, max_per_day: e.target.value }))}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="tabular">
                  {activeSenders.filter((s) => s.is_active).length} mailbox(es) selected · they allow {fmtNum(senderCapacity)} emails today
                </span>
                <Button variant="ghost" size="sm" onClick={() => setStep(2)}>
                  Change mailboxes
                </Button>
              </div>
            </div>

            {/* ---------------- pacing */}
            <div className="space-y-4 rounded-md border p-4">
              <div>
                <div className="text-sm font-medium">Time between emails</div>
                <p className="text-xs text-muted-foreground">Mailboxes take turns, so each one waits longer than the gap between two emails.</p>
              </div>
              <div className="grid gap-2 md:grid-cols-3">
                {PACING_OPTIONS.map((o) => (
                  <button
                    key={o.mode}
                    type="button"
                    aria-pressed={form.pacing_mode === o.mode}
                    onClick={() => set("pacing_mode", o.mode)}
                    className={cn(
                      "rounded-md border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      form.pacing_mode === o.mode ? "border-primary bg-accent/60" : "hover:bg-muted/50",
                    )}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium">
                      {o.title}
                      {o.mode === "auto" ? <Badge variant="neutral">Recommended</Badge> : null}
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{o.text}</span>
                  </button>
                ))}
              </div>

              {form.pacing_mode === "auto" ? (
                <div className="space-y-2">
                  <div className="text-sm font-medium">Randomness</div>
                  <div className="flex flex-wrap items-center gap-2">
                    {JITTER_PRESETS.map((j) => (
                      <Chip key={j} selected={form.jitter_percent === j} onClick={() => set("jitter_percent", j)}>
                        {j === 0 ? "None (exact)" : `±${j}%`}
                      </Chip>
                    ))}
                    <span className="text-xs text-muted-foreground">or ±</span>
                    <Input
                      type="number"
                      min={0}
                      max={90}
                      aria-label="Custom randomness percent"
                      className="w-24"
                      value={form.jitter_percent}
                      onChange={(e) => set("jitter_percent", Math.min(90, Math.max(0, parseInt(e.target.value, 10) || 0)))}
                    />
                    <span className="text-xs text-muted-foreground">%</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Each gap is shortened or lengthened by a random amount up to this percentage, so sends never follow a fixed rhythm.
                  </p>
                </div>
              ) : null}

              {form.pacing_mode === "custom" ? (
                <div className="space-y-3">
                  <div className="text-sm font-medium">Delay per mailbox</div>
                  <div className="flex flex-wrap gap-2">
                    {DELAY_PRESETS.map((p) => (
                      <Chip
                        key={p.label}
                        selected={form.delay_min === p.min && form.delay_max === p.max}
                        onClick={() => {
                          setForm((f) => ({ ...f, delay_min: p.min, delay_max: p.max }));
                          setDelayUnit(p.max >= 120 ? "min" : "sec");
                        }}
                      >
                        {p.label}
                      </Chip>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-28">
                      <Field label="Minimum">
                        <Input type="number" min={0} step="any" value={shownDelay(form.delay_min)} onChange={(e) => setDelay("delay_min", e.target.value)} />
                      </Field>
                    </div>
                    <div className="w-28">
                      <Field label="Maximum">
                        <Input type="number" min={0} step="any" value={shownDelay(form.delay_max)} onChange={(e) => setDelay("delay_max", e.target.value)} />
                      </Field>
                    </div>
<div className="w-36">
                    <Field label="Unit">
                      <Select value={delayUnit} onChange={(e) => setDelayUnit(e.target.value as "sec" | "min")}>
                        <option value="sec">seconds</option>
                        <option value="min">minutes</option>
                      </Select>
                    </Field>
                    </div>
                  </div>
                  {form.delay_max < form.delay_min ? (
                    <p className="text-xs text-destructive">The maximum must not be smaller than the minimum.</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      After each email a mailbox waits a random time between {fmtDuration(form.delay_min)} and {fmtDuration(form.delay_max)}.
                      Set both to the same value for a fixed delay.
                    </p>
                  )}
                </div>
              ) : null}

              {form.pacing_mode === "sender" ? (
                <p className="text-xs text-muted-foreground">
                  Edit each mailbox's delay under{" "}
                  <Link href="/senders" className="underline">
                    Sender accounts
                  </Link>
                  . Use this when mailboxes need different speeds.
                </p>
              ) : null}

              {/* live estimate */}
              <div className="rounded-md bg-muted/50 p-4">
                {pacing.error ? (
                  <p className="text-sm text-destructive">{pacing.error}</p>
                ) : !est ? (
                  <LoadingBlock />
                ) : (
                  <div className="space-y-3">
                    <div className="grid gap-4 sm:grid-cols-3">
                      <div>
                        <div className="text-xs text-muted-foreground">One email about every</div>
                        <div className="tabular text-lg font-semibold">{fmtDuration(est.gap_seconds)}</div>
                        {est.gap_seconds !== null && est.gap_min_seconds !== est.gap_max_seconds ? (
                          <div className="tabular text-xs text-muted-foreground">
                            varies {fmtDuration(est.gap_min_seconds)} – {fmtDuration(est.gap_max_seconds)}
                          </div>
                        ) : null}
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">Each mailbox sends about every</div>
                        <div className="tabular text-lg font-semibold">{fmtDuration(est.mailbox_gap_seconds)}</div>
                        {est.mailbox_gap_seconds !== null && est.mailbox_gap_min_seconds !== est.mailbox_gap_max_seconds ? (
                          <div className="tabular text-xs text-muted-foreground">
                            varies {fmtDuration(est.mailbox_gap_min_seconds)} – {fmtDuration(est.mailbox_gap_max_seconds)}
                          </div>
                        ) : null}
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">A full day sends about</div>
                        <div className="tabular text-lg font-semibold">{fmtNum(est.expected_per_day)} emails</div>
                        <div className="tabular text-xs text-muted-foreground">
                          about {fmtNum(est.per_mailbox_per_day)} per mailbox · {est.mailboxes} mailbox(es) · {fmtDuration(est.window_seconds)} window
                        </div>
                      </div>
                    </div>
                    {est.warnings.map((w) => (
                      <Banner key={w}>{w}</Banner>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field
                label="Safety rate limit (emails / minute)"
                hint={st ? `Hard ceiling in every mode. Account-wide cap: ${st.ses_max_send_rate}/second.` : "Hard ceiling in every mode."}
              >
                <Input type="number" min={1} max={3000} value={numbers.rate_per_minute} onChange={(e) => setNumbers((n) => ({ ...n, rate_per_minute: e.target.value }))} />
              </Field>

              <Field label="Bounce auto-pause threshold (%)" hint="Blank uses the server default. AWS reviews accounts at 5%.">
                <Input
                  type="number"
                  min={0.1}
                  max={100}
                  step={0.1}
                  placeholder={st ? String(st.bounce_threshold_percent) : "4.5"}
                  value={numbers.bounce_threshold}
                  onChange={(e) => setNumbers((n) => ({ ...n, bounce_threshold: e.target.value }))}
                />
              </Field>
            </div>

            <p className="rounded-md border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
              Sends are paced so Amazon SES throttling (<code className="font-mono text-xs">454 Throttling failure</code>)
              is not triggered. If SES still answers 454, the campaign backs off exponentially and retries on its own.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {/* ------------------------------------------------ footer */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
            <ArrowLeft /> Back
          </Button>
          {step < STEPS.length - 1 ? (
            <Button variant="outline" onClick={() => setStep((s) => s + 1)}>
              Next <ArrowRight />
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {problems.length && step === STEPS.length - 1 ? (
            <span className="text-xs text-muted-foreground">Before starting: {problems[0].text.toLowerCase()}</span>
          ) : null}
          <Button variant="outline" disabled={saving !== null} onClick={() => save(false)}>
            {saving === "draft" ? <Loader2 className="animate-spin" /> : <Save />}
            {campaign && campaign.status !== "draft" ? "Save changes" : "Save as draft"}
          </Button>
          <Button disabled={saving !== null} onClick={() => save(true)}>
            {saving === "start" ? <Loader2 className="animate-spin" /> : <Play />}
            {campaign?.status === "paused" ? "Save and resume" : "Save and start"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function FacetChips({
  title,
  hint,
  facets,
  selected,
  onToggle,
  onClear,
  disabled,
  limit = 80,
}: {
  title: string;
  hint: string;
  facets: Facet[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
  disabled?: boolean;
  limit?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  if (facets.length === 0 && selected.length === 0) return null;
  const known = new Set(facets.map((f) => f.value));
  const extra = selected.filter((s) => !known.has(s)).map((value) => ({ value, count: 0 }));
  const all = [...extra, ...facets];
  const visible = showAll ? all : all.filter((f, i) => i < limit || selected.includes(f.value));
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-medium">{title}</span>
          <span className="ml-2 text-xs text-muted-foreground">{hint}</span>
        </div>
        {selected.length ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onClear}>
            Clear ({selected.length})
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {visible.map((f) => (
          <Chip key={f.value} selected={selected.includes(f.value)} disabled={disabled} onClick={() => onToggle(f.value)}>
            {f.value}
            {f.count ? <span className="tabular opacity-70">{fmtNum(f.count)}</span> : null}
          </Chip>
        ))}
        {all.length > visible.length ? (
          <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
            Show {all.length - visible.length} more
          </Button>
        ) : null}
      </div>
    </div>
  );
}
