"use client";

import { useState } from "react";
import { Loader2, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { EmptyBlock, ErrorBlock, LoadingBlock, PageHeader, Pager, StatusBadge } from "@/components/common";
import { useConfirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced, usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type { Suppression, SuppressionPage } from "@/lib/types";
import { errMsg, fmtDateTime, fmtNum } from "@/lib/utils";

const REASONS = [
  { key: "bounce", label: "Bounced" },
  { key: "complaint", label: "Complained" },
  { key: "unsubscribe", label: "Unsubscribed" },
  { key: "manual", label: "Manual" },
];

export default function SuppressionPageView() {
  const confirm = useConfirm();
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
  const [bulk, setBulk] = useState("");
  const [adding, setAdding] = useState(false);
  const debounced = useDebounced(search, 350);

  const list = usePolling<SuppressionPage>(
    () => api.get(`/api/suppressions${qs({ search: debounced, reason, page, page_size: 50 })}`),
    10000,
    [debounced, reason, page],
  );

  const bulkEmails = bulk
    .split(/[\s,;]+/)
    .map((e) => e.trim())
    .filter(Boolean);

  const add = async () => {
    setAdding(true);
    try {
      const res = await api.post<{ added: number; invalid: number }>("/api/suppressions", { emails: bulkEmails });
      toast.success(`${fmtNum(res.added)} address${res.added === 1 ? "" : "es"} suppressed${res.invalid ? `, ${fmtNum(res.invalid)} invalid skipped` : ""}`);
      setBulk("");
      setAddOpen(false);
      void list.refresh();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setAdding(false);
    }
  };

  const remove = async (row: Suppression) => {
    const ok = await confirm({
      title: `Remove ${row.email} from the suppression list?`,
      description:
        row.reason === "manual"
          ? "Campaigns will be able to email this address again."
          : `This address was suppressed because of a ${row.reason}. Emailing it again can hurt your SES reputation.`,
      confirmLabel: "Remove",
    });
    if (!ok) return;
    try {
      await api.del(`/api/suppressions/${row.id}`);
      toast.success("Removed from suppression list");
      void list.refresh();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const data = list.data;
  const items = data?.items ?? [];
  const totalAll = Object.values(data?.by_reason ?? {}).reduce((a, b) => a + b, 0);

  return (
    <>
      <PageHeader title="Suppression list" description="Addresses that are never emailed: hard bounces, complaints, unsubscribes and manual entries.">
        <Button onClick={() => setAddOpen(true)}>
          <Plus /> Add addresses
        </Button>
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Card className="p-4">
          <div className="text-xs font-medium text-muted-foreground">Total suppressed</div>
          <div className="tabular mt-1 text-2xl font-semibold">{data ? fmtNum(totalAll) : "—"}</div>
        </Card>
        {REASONS.map((r) => (
          <Card key={r.key} className="p-4">
            <div className="text-xs font-medium text-muted-foreground">{r.label}</div>
            <div className="tabular mt-1 text-2xl font-semibold">{data ? fmtNum(data.by_reason[r.key] ?? 0) : "—"}</div>
          </Card>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-8"
              placeholder="Search email…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select
            className="w-auto min-w-[160px]"
            aria-label="Filter by reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All reasons</option>
            {REASONS.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </Select>
        </div>

        {list.loading && !data ? (
          <LoadingBlock />
        ) : list.error && !data ? (
          <ErrorBlock message={list.error} onRetry={list.refresh} />
        ) : items.length === 0 ? (
          <EmptyBlock
            title={search || reason ? "No entries match" : "The suppression list is empty"}
            description={search || reason ? undefined : "Bounces, complaints and unsubscribes are added here automatically."}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Added</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-medium">{row.email}</TableCell>
                  <TableCell>
                    <StatusBadge status={row.reason} />
                  </TableCell>
                  <TableCell className="max-w-[360px] truncate text-muted-foreground" title={row.source}>
                    {row.source || "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{fmtDateTime(row.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <Button size="icon" variant="ghost" aria-label={`Remove ${row.email}`} onClick={() => remove(row)}>
                      <Trash2 className="text-destructive" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {data ? <Pager page={page} pageSize={data.page_size} total={data.total} onPage={setPage} /> : null}
      </Card>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add addresses</DialogTitle>
            <DialogDescription>Paste emails separated by new lines, commas or spaces. They will never be emailed.</DialogDescription>
          </DialogHeader>
          <Textarea
            rows={9}
            className="font-mono text-xs"
            placeholder={"owner@example.com\nbilling@example.org"}
            value={bulk}
            onChange={(e) => setBulk(e.target.value)}
          />
          <p className="tabular text-xs text-muted-foreground">{fmtNum(bulkEmails.length)} address(es) detected</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button disabled={adding || bulkEmails.length === 0} onClick={add}>
              {adding ? <Loader2 className="animate-spin" /> : null} Add to suppression list
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
