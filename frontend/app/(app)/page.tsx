"use client";

import Link from "next/link";
import { Plus } from "lucide-react";

import { CampaignTable } from "@/components/campaign-table";
import { Banner, ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { KpiCards } from "@/components/kpi-cards";
import { StatsChart } from "@/components/stats-chart";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { Campaign, Overview } from "@/lib/types";

export default function DashboardPage() {
  const overview = usePolling<Overview>(() => api.get("/api/analytics/overview"), 4000);
  const campaigns = usePolling<Campaign[]>(() => api.get("/api/campaigns"), 4000);
  const o = overview.data;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          o
            ? `${o.active_campaigns} campaign${o.active_campaigns === 1 ? "" : "s"} running · updates live`
            : "Live sending overview"
        }
      >
        <Button asChild>
          <Link href="/campaigns/new">
            <Plus /> New campaign
          </Link>
        </Button>
      </PageHeader>

      <div className="space-y-5">
        {overview.error && !o ? <Banner tone="danger">{overview.error}</Banner> : null}
        {o && o.bounce_threshold !== undefined && o.sent > 0 && o.bounce_rate > o.bounce_threshold ? (
          <Banner tone="danger">
            Overall bounce rate is {o.bounce_rate.toFixed(2)}%, above your {o.bounce_threshold}% safety threshold. AWS
            reviews accounts at 5%: clean your lists before sending more.
          </Banner>
        ) : null}

        <KpiCards data={o} bounceThreshold={o?.bounce_threshold} />
        <StatsChart />

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Campaigns</CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href="/campaigns">View all</Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {campaigns.loading && !campaigns.data ? (
              <LoadingBlock />
            ) : campaigns.error && !campaigns.data ? (
              <ErrorBlock message={campaigns.error} onRetry={campaigns.refresh} />
            ) : (
              <CampaignTable
                campaigns={campaigns.data ?? []}
                onChanged={() => {
                  void campaigns.refresh();
                  void overview.refresh();
                }}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
