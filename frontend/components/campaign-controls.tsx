"use client";

import { useState } from "react";
import { Loader2, Pause, Play, Square } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { Campaign } from "@/lib/types";
import { errMsg } from "@/lib/utils";

type Action = "start" | "pause" | "resume" | "stop";

const DONE: Record<Action, string> = {
  start: "Campaign started",
  pause: "Campaign paused",
  resume: "Campaign resumed",
  stop: "Campaign stopped",
};

export function CampaignControls({
  campaign,
  onChanged,
  size = "sm",
}: {
  campaign: Pick<Campaign, "id" | "status" | "name">;
  onChanged: (updated: Campaign) => void;
  size?: "sm" | "default";
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<Action | null>(null);

  const run = async (action: Action) => {
    if (action === "stop") {
      const ok = await confirm({
        title: `Stop "${campaign.name}"?`,
        description: "A stopped campaign cannot be resumed. Recipients still in the queue will not be emailed.",
        confirmLabel: "Stop campaign",
      });
      if (!ok) return;
    }
    setBusy(action);
    try {
      const updated = await api.post<Campaign>(`/api/campaigns/${campaign.id}/${action}`);
      toast.success(DONE[action]);
      onChanged(updated);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const icon = (action: Action, Icon: typeof Play) =>
    busy === action ? <Loader2 className="animate-spin" /> : <Icon />;
  const disabled = busy !== null;
  const { status } = campaign;

  if (status === "stopped" || status === "completed") return null;

  return (
    <div className="flex items-center gap-1.5">
      {status === "draft" ? (
        <Button size={size} disabled={disabled} onClick={() => run("start")}>
          {icon("start", Play)} Start
        </Button>
      ) : null}
      {status === "running" ? (
        <Button size={size} variant="outline" disabled={disabled} onClick={() => run("pause")}>
          {icon("pause", Pause)} Pause
        </Button>
      ) : null}
      {status === "paused" ? (
        <Button size={size} disabled={disabled} onClick={() => run("resume")}>
          {icon("resume", Play)} Resume
        </Button>
      ) : null}
      {status === "running" || status === "paused" ? (
        <Button
          size={size}
          variant="outline"
          className="text-destructive hover:bg-red-50 hover:text-destructive"
          disabled={disabled}
          onClick={() => run("stop")}
        >
          {icon("stop", Square)} Stop
        </Button>
      ) : null}
    </div>
  );
}
