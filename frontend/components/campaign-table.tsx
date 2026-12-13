"use client";

import Link from "next/link";

import { CampaignControls } from "@/components/campaign-controls";
import { EmptyBlock, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Campaign } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

export function CampaignTable({ campaigns, onChanged }: { campaigns: Campaign[]; onChanged: () => void }) {
  if (campaigns.length === 0) {
    return (
      <EmptyBlock title="No campaigns yet" description="Import leads, add a sender account, then create your first campaign.">
        <Button asChild size="sm">
          <Link href="/campaigns/new">Create campaign</Link>
        </Button>
      </EmptyBlock>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Campaign</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="min-w-[180px]">Progress</TableHead>
          <TableHead className="text-right">Sent</TableHead>
          <TableHead className="text-right">Opens</TableHead>
          <TableHead className="text-right">Bounce rate</TableHead>
          <TableHead className="text-right">Controls</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {campaigns.map((c) => {
          const s = c.stats;
          const done = s.sent + s.failed + s.skipped;
          const pct = c.total_leads ? (done / c.total_leads) * 100 : 0;
          const over = s.sent > 0 && s.bounce_rate > c.effective_bounce_threshold;
          return (
            <TableRow key={c.id}>
              <TableCell className="max-w-[280px]">
                <Link href={`/campaigns/${c.id}`} className="block truncate font-medium hover:text-primary hover:underline">
                  {c.name}
                </Link>
                {c.pause_reason && c.status === "paused" ? (
                  <span className="block truncate text-xs text-amber-700" title={c.pause_reason}>
                    {c.pause_reason}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <StatusBadge status={c.status} />
              </TableCell>
              <TableCell>
                {c.status === "draft" ? (
                  <span className="text-xs text-muted-foreground">Not started</span>
                ) : (
                  <div className="space-y-1">
                    <Progress value={pct} aria-label="Campaign progress" />
                    <div className="tabular text-xs text-muted-foreground">
                      {fmtNum(done)} / {fmtNum(c.total_leads)} · {fmtNum(s.remaining)} queued
                    </div>
                  </div>
                )}
              </TableCell>
              <TableCell className="tabular text-right">{fmtNum(s.sent)}</TableCell>
              <TableCell className="tabular text-right">
                {fmtNum(s.opened)}
                <span className="ml-1 text-xs text-muted-foreground">{s.open_rate.toFixed(1)}%</span>
              </TableCell>
              <TableCell className={`tabular text-right ${over ? "font-semibold text-destructive" : ""}`}>
                {s.bounce_rate.toFixed(2)}%
              </TableCell>
              <TableCell>
                <div className="flex justify-end">
                  <CampaignControls campaign={c} onChanged={onChanged} />
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
