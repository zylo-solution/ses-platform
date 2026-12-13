"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { CampaignWizard } from "@/components/campaign-wizard";
import { Banner, ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { Button } from "@/components/ui/button";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { Campaign } from "@/lib/types";

export default function EditCampaignPage() {
  const params = useParams<{ id: string }>();
  const campaign = usePolling<Campaign>(() => api.get(`/api/campaigns/${params.id}`), 0, [params.id]);
  const c = campaign.data;

  return (
    <>
      <Link href={`/campaigns/${params.id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> Back to campaign
      </Link>
      <PageHeader title={c ? `Edit: ${c.name}` : "Edit campaign"} />
      {campaign.loading && !c ? (
        <LoadingBlock />
      ) : campaign.error && !c ? (
        <ErrorBlock message={campaign.error} onRetry={campaign.refresh} />
      ) : c && c.status !== "draft" && c.status !== "paused" ? (
        <div className="space-y-4">
          <Banner tone="info">
            A {c.status} campaign cannot be edited. {c.status === "running" ? "Pause it first, then edit." : ""}
          </Banner>
          <Button asChild variant="outline">
            <Link href={`/campaigns/${c.id}`}>Back to campaign</Link>
          </Button>
        </div>
      ) : c ? (
        <CampaignWizard key={c.id} campaign={c} />
      ) : null}
    </>
  );
}
