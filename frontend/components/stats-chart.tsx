"use client";

import { useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipProps,
} from "recharts";

import { ErrorBlock, LoadingBlock } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type { Timeseries } from "@/lib/types";
import { cn, fmtCompact, fmtNum } from "@/lib/utils";

type RangeKey = "today" | "7d" | "30d" | "custom";

const RANGES: { key: RangeKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 Days" },
  { key: "30d", label: "Last 30 Days" },
  { key: "custom", label: "Custom" },
];

// Categorical palette validated for colour-vision-deficiency separation on a white surface.
const SERIES = [
  { key: "sent", label: "Sent", color: "#257de0", kind: "line" },
  { key: "delivered", label: "Delivered", color: "#00b894", kind: "bar" },
  { key: "bounced", label: "Bounced", color: "#f47230", kind: "bar" },
  { key: "opened", label: "Opened", color: "#6a4ce2", kind: "line" },
] as const;

function isoDay(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function ChartTooltip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload as Record<string, number>;
  return (
    <div className="rounded-md border bg-card px-3 py-2 text-xs shadow-md">
      <div className="mb-1.5 font-medium">{label}</div>
      {SERIES.map((s) => (
        <div key={s.key} className="flex items-center justify-between gap-6 py-0.5">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </span>
          <span className="tabular font-medium">{fmtNum(row[s.key])}</span>
        </div>
      ))}
    </div>
  );
}

export function StatsChart({ campaignId, timezone }: { campaignId?: number; timezone?: string }) {
  const [range, setRange] = useState<RangeKey>("7d");
  const [start, setStart] = useState(isoDay(-13));
  const [end, setEnd] = useState(isoDay(0));
  const [view, setView] = useState<"chart" | "table">("chart");

  const customReady = range !== "custom" || (!!start && !!end);
  const { data, error, loading, refresh } = usePolling<Timeseries | null>(
    () =>
      customReady
        ? api.get<Timeseries>(
            `/api/analytics/timeseries${qs({
              range,
              start: range === "custom" ? start : "",
              end: range === "custom" ? end : "",
              campaign_id: campaignId,
              tz: timezone,
            })}`,
          )
        : Promise.resolve(null),
    5000,
    [range, start, end, campaignId, timezone],
  );

  const points = data?.points ?? [];
  const hasData = points.some((p) => p.sent || p.delivered || p.bounced || p.opened);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <div>
          <CardTitle>Sending activity</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            {data ? `Per ${data.granularity} · ${data.timezone}` : " "}
            {data?.delivered_estimated ? " · delivered is estimated (sent − bounced) until SES delivery notifications arrive" : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap gap-1 rounded-md bg-secondary p-1">
            {RANGES.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setRange(r.key)}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  range === r.key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
          {range === "custom" ? (
            <div className="flex items-center gap-1.5">
              <Input type="date" aria-label="Start date" className="h-8 w-[140px] text-xs" value={start} max={end} onChange={(e) => setStart(e.target.value)} />
              <span className="text-xs text-muted-foreground">to</span>
              <Input type="date" aria-label="End date" className="h-8 w-[140px] text-xs" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
            </div>
          ) : null}
          <Button
            variant="outline"
            size="icon"
            onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}
            title={view === "chart" ? "Show as table" : "Show as chart"}
            aria-label={view === "chart" ? "Show as table" : "Show as chart"}
          >
            {view === "chart" ? <Table2 /> : <BarChart3 />}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {loading && !data ? (
          <LoadingBlock />
        ) : error && !data ? (
          <ErrorBlock message={error} onRetry={refresh} />
        ) : view === "table" ? (
          <div className="max-h-[320px] overflow-y-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{data?.granularity === "hour" ? "Hour" : "Day"}</TableHead>
                  {SERIES.map((s) => (
                    <TableHead key={s.key} className="text-right">
                      {s.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {points.map((p) => (
                  <TableRow key={p.key}>
                    <TableCell>{p.label}</TableCell>
                    {SERIES.map((s) => (
                      <TableCell key={s.key} className="tabular text-right">
                        {fmtNum(p[s.key])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="relative h-[320px] w-full">
            {!hasData ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-sm text-muted-foreground">
                No sending activity in this period yet
              </div>
            ) : null}
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={points} margin={{ top: 8, right: 8, left: -8, bottom: 0 }} barCategoryGap="28%">
                <CartesianGrid stroke="#e7e7e7" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "#666666" }}
                  tickLine={false}
                  axisLine={{ stroke: "#c2c2c2" }}
                  minTickGap={18}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: "#666666" }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => fmtCompact(v)}
                  width={52}
                />
                <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(15,23,42,0.05)" }} />
                <Legend
                  verticalAlign="top"
                  align="right"
                  height={32}
                  iconSize={9}
                  formatter={(value: string) => <span className="text-xs text-muted-foreground">{value}</span>}
                />
                <Bar dataKey="delivered" name="Delivered" stackId="outcome" fill="#00b894" stroke="#ffffff" strokeWidth={1} maxBarSize={36} isAnimationActive={false} />
                <Bar dataKey="bounced" name="Bounced" stackId="outcome" fill="#f47230" stroke="#ffffff" strokeWidth={1} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
                <Line dataKey="sent" name="Sent" type="monotone" stroke="#257de0" strokeWidth={2} dot={points.length <= 31 ? { r: 2.5, strokeWidth: 0, fill: "#257de0" } : false} activeDot={{ r: 4 }} isAnimationActive={false} />
                <Line dataKey="opened" name="Opened" type="monotone" stroke="#6a4ce2" strokeWidth={2} strokeDasharray="5 3" dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
