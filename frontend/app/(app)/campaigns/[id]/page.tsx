"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, ChevronDown, ChevronRight, Download, Loader2, Pencil, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { CampaignControls } from "@/components/campaign-controls";
import { Banner, EmptyBlock, ErrorBlock, LoadingBlock, PageHeader, Pager, StatusBadge } from "@/components/common";
import { useConfirm } from "@/components/confirm";
import { KpiCards } from "@/components/kpi-cards";
import { StatsChart } from "@/components/stats-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDebounced, usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type { Campaign, CampaignLeadRow, Paged, Sender } from "@/lib/types";
import { errMsg, fmtDateTime, fmtDuration, fmtNum } from "@/lib/utils";

const STATUS_TABS = ["all", "queued", "sent", "delivered", "bounced", "unsubscribed", "failed", "complained", "skipped", "opened"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-all text-sm">{children}</div>
    </div>
  );
}

export default function CampaignDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const router = useRouter();
  const confirm = useConfirm();

  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const debounced = useDebounced(search, 350);

  const campaign = usePolling<Campaign>(() => api.get(`/api/campaigns/${id}`), 3000, [id]);
  const senders = usePolling<Sender[]>(() => api.get("/api/senders"), 0);
  const c = campaign.data;
  const live = c?.status === "running";
  const leads = usePolling<Paged<CampaignLeadRow>>(
    () =>
      api.get(
        `/api/campaigns/${id}/leads${qs({ status: status === "all" ? "" : status, search: debounced, page, page_size: 50 })}`,
      ),
    live ? 4000 : 0,
    [id, status, debounced, page, live],
  );

  const remove = async () => {
    if (!c) return;
    const ok = await confirm({
      title: `Delete “${c.name}”?`,
      description: "This permanently deletes the campaign with its delivery log and statistics.",
      confirmLabel: "Delete campaign",
    });
    if (!ok) return;
    try {
      await api.del(`/api/campaigns/${c.id}`);
      toast.success("Campaign deleted");
      router.push("/campaigns");
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await api.download(`/api/campaigns/${id}/export.csv`, `campaign-${id}-results.csv`);
      toast.success("Export downloaded");
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setExporting(false);
    }
  };

  if (campaign.loading && !c) return <LoadingBlock />;
  if (campaign.error && !c) return <ErrorBlock message={campaign.error} onRetry={campaign.refresh} />;
  if (!c) return null;

  const s = c.stats;
  const items = leads.data?.items ?? [];
  const campaignSenders = (senders.data ?? []).filter((x) => c.sender_ids.includes(x.id));
  const editable = c.status === "draft" || c.status === "paused";

  return (
    <>
      <Link href="/campaigns" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> Campaigns
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {c.name} <StatusBadge status={c.status} />
          </span>
        }
        description={
          c.status === "draft"
            ? "Draft: recipients are queued when you press Start."
            : `Started ${fmtDateTime(c.started_at)}${c.completed_at ? ` · ended ${fmtDateTime(c.completed_at)}` : ""}`
        }
      >
        <CampaignControls
          campaign={c}
          size="default"
          onChanged={(updated) => {
            campaign.setData(updated);
            void leads.refresh();
          }}
        />
        {editable ? (
          <Button asChild variant="outline">
            <Link href={`/campaigns/${c.id}/edit`}>
              <Pencil /> Edit
            </Link>
          </Button>
        ) : null}
        <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Delete campaign" title={c.status === "running" ? "Pause or stop before deleting" : "Delete campaign"} disabled={c.status === "running"} onClick={remove}>
          <Trash2 className="text-destructive" />
        </Button>
      </PageHeader>

      <div className="space-y-5">
        {c.status === "paused" && c.pause_reason ? (
          <Banner tone={c.pause_reason.startsWith("Auto-paused") ? "danger" : "warning"}>
            <b>Paused.</b> {c.pause_reason}
            {c.pause_reason.startsWith("Auto-paused") ? " Review the bounced recipients below before resuming." : ""}
          </Banner>
        ) : null}
        {(c.status === "stopped" || c.status === "completed") && c.pause_reason ? <Banner tone="info">{c.pause_reason}</Banner> : null}
        {c.status === "running" && c.throttle_until ? (
          <Banner>
            Amazon SES asked us to slow down (throttling). Sending resumes automatically at {fmtDateTime(c.throttle_until)}.
          </Banner>
        ) : null}

        <KpiCards
          data={{
            total_leads: c.total_leads,
            sent: s.sent,
            delivered: s.delivered,
            delivered_estimated: s.delivered_estimated,
            bounced: s.bounced,
            bounce_rate: s.bounce_rate,
            opened: s.opened,
            open_rate: s.open_rate,
            unsubscribed: s.unsubscribed,
            remaining: s.remaining,
          }}
          bounceThreshold={c.effective_bounce_threshold}
        />

        <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <StatsChart campaignId={c.id} timezone={c.timezone} />
          <Card>
            <CardHeader>
              <CardTitle>Setup</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3">
              <div className="col-span-2">
                <Detail label="Subject">{c.subject || "—"}</Detail>
              </div>
              <Detail label="Format">{c.is_html ? "Rich text (HTML)" : "Plain text"}</Detail>
              <Detail label="Tracking">
                {[c.track_opens ? "opens" : "", c.track_clicks ? "clicks" : ""].filter(Boolean).join(" + ") || "Off"}
              </Detail>
              <Detail label="Window">
                {c.window_start}–{c.window_end}
              </Detail>
              <Detail label="Timezone">{c.timezone.replace(/_/g, " ")}</Detail>
              <Detail label="Active days">{c.active_days.map((d) => WEEKDAYS[d]).join(", ") || "—"}</Detail>
              <Detail label="Dates">
                {c.start_local ? c.start_local.replace("T", " ") : "On start"} → {c.end_date || "until done"}
              </Detail>
              <Detail label="Max per day">{fmtNum(c.max_per_day)}</Detail>
              <Detail label="Rate limit">{fmtNum(c.rate_per_minute)} / minute</Detail>
              <Detail label="Pacing">
                {c.pacing_mode === "auto"
                  ? `Automatic, ±${c.jitter_percent}% random`
                  : c.pacing_mode === "custom"
                    ? `Custom, ${fmtDuration(c.delay_min)}–${fmtDuration(c.delay_max)} per mailbox`
                    : "Each mailbox's own delay"}
              </Detail>
              <Detail label="Bounce threshold">{c.effective_bounce_threshold}%</Detail>
              <Detail label="Other outcomes">
                {fmtNum(s.failed)} failed · {fmtNum(s.complained)} complaints · {fmtNum(s.skipped)} skipped · {fmtNum(s.clicked)} clicks
              </Detail>
              <div className="col-span-2">
                <Detail label={`Senders (${c.sender_ids.length})`}>
                  {campaignSenders.length ? (
                    <span className="flex flex-wrap gap-1">
                      {campaignSenders.map((x) => (
                        <Badge key={x.id} variant="neutral">
                          {x.email}
                        </Badge>
                      ))}
                    </span>
                  ) : (
                    "—"
                  )}
                </Detail>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="gap-3 space-y-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle>Recipients</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="w-[220px] pl-8"
                    placeholder="Search email…"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
                <Button variant="outline" disabled={exporting || c.status === "draft"} onClick={exportCsv}>
                  {exporting ? <Loader2 className="animate-spin" /> : <Download />} Export CSV
                </Button>
              </div>
            </div>
            <Tabs
              value={status}
              onValueChange={(v) => {
                setStatus(v);
                setPage(1);
                setExpanded(null);
              }}
            >
              <TabsList>
                {STATUS_TABS.map((t) => (
                  <TabsTrigger key={t} value={t} className="capitalize">
                    {t}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent className="p-0">
            {leads.loading && !leads.data ? (
              <LoadingBlock />
            ) : leads.error && !leads.data ? (
              <ErrorBlock message={leads.error} onRetry={leads.refresh} />
            ) : items.length === 0 ? (
              <EmptyBlock
                title={c.status === "draft" ? "No recipients queued yet" : "No recipients match"}
                description={c.status === "draft" ? "Recipients appear here once the campaign is started." : undefined}
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Email</TableHead>
                    <TableHead>Company</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Sender</TableHead>
                    <TableHead>Sent at</TableHead>
                    <TableHead>SES Message-ID</TableHead>
                    <TableHead>Error</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((r) => {
                    const open = expanded === r.id;
                    return (
                      <Fragment key={r.id}>
                        <TableRow className="cursor-pointer" onClick={() => setExpanded(open ? null : r.id)}>
                          <TableCell className="pr-0">
                            <button type="button" aria-label={open ? "Collapse details" : "Expand details"} aria-expanded={open} className="text-muted-foreground">
                              {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </button>
                          </TableCell>
                          <TableCell className="font-medium">
                            {r.email}
                            {r.first_name ? <span className="ml-2 text-xs font-normal text-muted-foreground">{r.first_name}</span> : null}
                          </TableCell>
                          <TableCell className="max-w-[200px] truncate" title={r.company_name}>
                            {r.company_name || "—"}
                          </TableCell>
                          <TableCell>
                            <span className="flex items-center gap-1">
                              <StatusBadge status={r.status} />
                              {r.bounce_type ? <Badge variant="outline">{r.bounce_type}</Badge> : null}
                              {r.opened_at ? <Badge variant="info">opened</Badge> : null}
                            </span>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-muted-foreground">{r.sender || "—"}</TableCell>
                          <TableCell className="tabular whitespace-nowrap">{fmtDateTime(r.sent_at)}</TableCell>
                          <TableCell className="max-w-[190px] truncate font-mono text-xs" title={r.message_id ?? ""}>
                            {r.message_id || "—"}
                          </TableCell>
                          <TableCell className="max-w-[240px] truncate text-xs text-destructive" title={r.error ?? ""}>
                            {r.error || ""}
                          </TableCell>
                        </TableRow>
                        {open ? (
                          <TableRow className="bg-muted/40 hover:bg-muted/40">
                            <TableCell />
                            <TableCell colSpan={7}>
                              <div className="grid gap-x-6 gap-y-3 py-1 sm:grid-cols-2 lg:grid-cols-4">
                                <Detail label="Queued">{fmtDateTime(r.queued_at)}</Detail>
                                <Detail label="Sent">{fmtDateTime(r.sent_at)}</Detail>
                                <Detail label="Delivered">{fmtDateTime(r.delivered_at)}</Detail>
                                <Detail label="Bounced">
                                  {fmtDateTime(r.bounced_at)}
                                  {r.bounce_type ? ` (${r.bounce_type})` : ""}
                                </Detail>
                                <Detail label="Opened">
                                  {fmtDateTime(r.opened_at)}
                                  {r.open_count ? ` · ${r.open_count}×` : ""}
                                </Detail>
                                <Detail label="Clicked">
                                  {fmtDateTime(r.clicked_at)}
                                  {r.click_count ? ` · ${r.click_count}×` : ""}
                                </Detail>
                                <Detail label="Unsubscribed">{fmtDateTime(r.unsubscribed_at)}</Detail>
                                <Detail label="Complained">{fmtDateTime(r.complained_at)}</Detail>
                                <Detail label="Send attempts">{r.attempts}</Detail>
                                <div className="sm:col-span-2 lg:col-span-3">
                                  <Detail label="SES Message-ID">
                                    <span className="font-mono text-xs">{r.message_id || "—"}</span>
                                  </Detail>
                                </div>
                                {r.error ? (
                                  <div className="sm:col-span-2 lg:col-span-4">
                                    <Detail label="SMTP / SES log">
                                      <span className="whitespace-pre-wrap font-mono text-xs text-destructive">{r.error}</span>
                                    </Detail>
                                  </div>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            )}
            {leads.data ? <Pager page={page} pageSize={leads.data.page_size} total={leads.data.total} onPage={setPage} /> : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
