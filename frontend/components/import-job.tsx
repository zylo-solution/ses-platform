"use client";

import { StatusBadge } from "@/components/common";
import { Progress } from "@/components/ui/progress";
import type { ImportJob } from "@/lib/types";
import { fmtDateTime, fmtNum } from "@/lib/utils";

const STAT_LABELS: [string, string][] = [
  ["invalid", "Invalid syntax"],
  ["duplicates", "Duplicates"],
  ["role_based", "Role-based"],
  ["suppressed", "Suppressed"],
  ["no_mx", "No MX (skipped)"],
  ["flagged_no_mx", "No MX (flagged)"],
  ["empty", "Empty email"],
];

export function ImportJobView({ job, compact = false }: { job: ImportJob; compact?: boolean }) {
  const active = job.status === "queued" || job.status === "processing";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium" title={job.filename}>
            {job.filename}
          </div>
          <div className="text-xs text-muted-foreground">
            into “{job.list_name || `list #${job.list_id}`}” · started {fmtDateTime(job.created_at)}
            {job.finished_at ? ` · finished ${fmtDateTime(job.finished_at)}` : ""}
          </div>
        </div>
        <StatusBadge status={job.status} />
      </div>

      {active ? <Progress indeterminate aria-label="Import in progress" /> : null}

      <div className="tabular flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span>
          <span className="text-muted-foreground">Rows read </span>
          <b>{fmtNum(job.rows_processed)}</b>
        </span>
        <span>
          <span className="text-muted-foreground">Imported </span>
          <b className="text-emerald-700">{fmtNum(job.imported)}</b>
        </span>
        <span>
          <span className="text-muted-foreground">Removed </span>
          <b>{fmtNum(Math.max(job.rows_processed - job.imported, 0))}</b>
        </span>
      </div>

      <div className={`grid gap-2 ${compact ? "grid-cols-2 sm:grid-cols-4 xl:grid-cols-7" : "grid-cols-2 sm:grid-cols-4"}`}>
        {STAT_LABELS.map(([key, label]) => (
          <div key={key} className="rounded-md border bg-muted/40 px-3 py-2">
            <div className="text-[11px] text-muted-foreground">{label}</div>
            <div className="tabular text-sm font-semibold">{fmtNum(job.stats?.[key] ?? 0)}</div>
          </div>
        ))}
      </div>

      {job.error ? <p className="break-words text-sm text-destructive">{job.error}</p> : null}
    </div>
  );
}
