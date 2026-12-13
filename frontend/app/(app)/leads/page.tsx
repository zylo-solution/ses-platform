"use client";

import Link from "next/link";
import { Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { EmptyBlock, ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { useConfirm } from "@/components/confirm";
import { ImportJobView } from "@/components/import-job";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { ImportJob, LeadList } from "@/lib/types";
import { errMsg, fmtDate, fmtNum } from "@/lib/utils";

export default function LeadsPage() {
  const confirm = useConfirm();
  const jobs = usePolling<ImportJob[]>(() => api.get("/api/imports"), 3000);
  const anyActive = (jobs.data ?? []).some((j) => j.status === "queued" || j.status === "processing");
  const lists = usePolling<LeadList[]>(() => api.get("/api/lists"), anyActive ? 4000 : 15000);

  const remove = async (l: LeadList) => {
    const ok = await confirm({
      title: `Delete “${l.name}”?`,
      description: `This permanently removes the list and its ${fmtNum(l.total)} leads. Campaign history is kept.`,
      confirmLabel: "Delete list",
    });
    if (!ok) return;
    try {
      await api.del(`/api/lists/${l.id}`);
      toast.success("List deleted");
      void lists.refresh();
      void jobs.refresh();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const rows = lists.data ?? [];
  const recent = (jobs.data ?? []).slice(0, 6);

  return (
    <>
      <PageHeader title="Leads" description="Lead lists and CSV/XLSX imports. Segment by list, state or city when building a campaign.">
        <Button asChild>
          <Link href="/leads/import">
            <Upload /> Import leads
          </Link>
        </Button>
      </PageHeader>

      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle>Lead lists</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {lists.loading && !lists.data ? (
              <LoadingBlock />
            ) : lists.error && !lists.data ? (
              <ErrorBlock message={lists.error} onRetry={lists.refresh} />
            ) : rows.length === 0 ? (
              <EmptyBlock title="No lead lists yet" description="Upload a CSV or XLSX file. Files with millions of rows are streamed in chunks.">
                <Button asChild size="sm">
                  <Link href="/leads/import">Import leads</Link>
                </Button>
              </EmptyBlock>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>List</TableHead>
                    <TableHead className="text-right">Leads</TableHead>
                    <TableHead className="text-right">Sendable</TableHead>
                    <TableHead>Other statuses</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <Link href={`/leads/${l.id}`} className="font-medium hover:text-primary hover:underline">
                          {l.name}
                        </Link>
                      </TableCell>
                      <TableCell className="tabular text-right">{fmtNum(l.total)}</TableCell>
                      <TableCell className="tabular text-right">{fmtNum(l.active)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(l.by_status)
                            .filter(([status, n]) => status !== "active" && n > 0)
                            .map(([status, n]) => (
                              <Badge key={status} variant="neutral" className="capitalize">
                                {status} {fmtNum(n)}
                              </Badge>
                            ))}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{fmtDate(l.created_at)}</TableCell>
                      <TableCell className="text-right">
                        <Button size="icon" variant="ghost" aria-label={`Delete ${l.name}`} onClick={() => remove(l)}>
                          <Trash2 className="text-destructive" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent imports</CardTitle>
          </CardHeader>
          <CardContent>
            {jobs.loading && !jobs.data ? (
              <LoadingBlock />
            ) : jobs.error && !jobs.data ? (
              <ErrorBlock message={jobs.error} onRetry={jobs.refresh} />
            ) : recent.length === 0 ? (
              <EmptyBlock title="No imports yet" />
            ) : (
              <div className="divide-y">
                {recent.map((j) => (
                  <div key={j.id} className="py-4 first:pt-0 last:pb-0">
                    <ImportJobView job={j} compact />
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
