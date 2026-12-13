"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { CampaignWizard } from "@/components/campaign-wizard";
import { PageHeader } from "@/components/common";

export default function NewCampaignPage() {
  return (
    <>
      <Link href="/campaigns" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> Campaigns
      </Link>
      <PageHeader title="New campaign" description="Leads, email, sender rotation and schedule. Nothing is sent until you press Start." />
      <CampaignWizard />
    </>
  );
}
