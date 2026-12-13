"use client";

import { Ban, CheckCircle2, Clock, MailOpen, Send, UserMinus, Users } from "lucide-react";

import { Card } from "@/components/ui/card";
import { fmtCompact, fmtNum } from "@/lib/utils";

export interface KpiData {
  total_leads: number;
  sent: number;
  delivered: number;
  delivered_estimated: boolean;
  bounced: number;
  bounce_rate: number;
  opened: number;
  open_rate: number;
  unsubscribed: number;
  remaining: number;
}

export function KpiCards({ data, bounceThreshold }: { data: KpiData | null; bounceThreshold?: number }) {
  const overThreshold = !!data && bounceThreshold !== undefined && data.sent > 0 && data.bounce_rate > bounceThreshold;
  const items = [
    { label: "Total Leads", icon: Users, value: data?.total_leads, sub: "" },
    { label: "Emails Sent", icon: Send, value: data?.sent, sub: "" },
    {
      label: "Delivered",
      icon: CheckCircle2,
      value: data?.delivered,
      sub: data?.delivered_estimated ? "estimated: sent − bounced" : "",
    },
    {
      label: "Bounced",
      icon: Ban,
      value: data?.bounced,
      sub: data ? `${data.bounce_rate.toFixed(2)}% of sent` : "",
      alert: overThreshold,
    },
    { label: "Opens", icon: MailOpen, value: data?.opened, sub: data ? `${data.open_rate.toFixed(2)}% of sent` : "" },
    { label: "Unsubscribed", icon: UserMinus, value: data?.unsubscribed, sub: "" },
    { label: "Remaining in Queue", icon: Clock, value: data?.remaining, sub: "" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      {items.map((item) => (
        <Card key={item.label} className="p-4">
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span className="text-xs font-medium">{item.label}</span>
            <item.icon className="h-3.5 w-3.5 shrink-0" />
          </div>
          <div
            className="tabular mt-2 text-2xl font-semibold tracking-tight"
            title={item.value !== undefined ? fmtNum(item.value) : undefined}
          >
            {item.value === undefined ? <span className="text-muted-foreground">—</span> : fmtCompact(item.value)}
          </div>
          <div className={`mt-0.5 min-h-4 text-xs ${item.alert ? "font-medium text-destructive" : "text-muted-foreground"}`}>
            {item.sub}
            {item.alert ? " · above threshold" : ""}
          </div>
        </Card>
      ))}
    </div>
  );
}
