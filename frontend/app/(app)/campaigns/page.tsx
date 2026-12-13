"use client";

import Link from "next/link";
import { Plus } from "lucide-react";

import { CampaignTable } from "@/components/campaign-table";
import { ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { Campaign } from "@/lib/types";

export default function CampaignsPage() {
  const campaigns = usePolling<Campaign[]>(() => api.get("/api/campaigns"), 4000);
  return (
    <>
      <PageHeader title="Campaigns" description="Start, pause, resume or stop any campaign. Changes reach the sending worker within seconds.">
        <Button asChild>
          <Link href="/campaigns/new">
            <Plus /> New campaign
          </Link>
        </Button>
      </PageHeader>
      <Card>
        {campaigns.loading && !campaigns.data ? (
          <LoadingBlock />
        ) : campaigns.error && !campaigns.data ? (
          <ErrorBlock message={campaigns.error} onRetry={campaigns.refresh} />
        ) : (
          <CampaignTable campaigns={campaigns.data ?? []} onChanged={() => void campaigns.refresh()} />
        )}
      </Card>
    </>
  );
}
