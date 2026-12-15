"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowDownUp, ArrowLeft, ArrowUpToLine, GripVertical, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { EmptyBlock, ErrorBlock, LoadingBlock, PageHeader, Pager, StatusBadge } from "@/components/common";
import { useConfirm } from "@/components/confirm";
import { AddLeadDialog, MoveLeadDialog } from "@/components/lead-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced, usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type { Facet, Lead, LeadList, Paged } from "@/lib/types";
import { cn, errMsg, fmtNum } from "@/lib/utils";

const STATUSES = ["active", "invalid", "bounced", "complained", "unsubscribed"];

export default function LeadListPage() {
  const params = useParams<{ id: string }>();
  const listId = Number(params.id);
  const [search, setSearch] = useState("");
  const [state, setState] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebounced(search, 350);
  const [adding, setAdding] = useState<{ row: number | null } | null>(null);
  const [moving, setMoving] = useState<Lead | null>(null);
  const confirm = useConfirm();

  const lists = usePolling<LeadList[]>(() => api.get("/api/lists"), 0);
  const facets = usePolling<{ states: Facet[]; cities: Facet[] }>(
    () => api.get(`/api/leads/facets${qs({ list_ids: listId })}`),
    0,
    [listId],
  );
  const leads = usePolling<Paged<Lead>>(
    () => api.get(`/api/leads${qs({ list_id: listId, search: debouncedSearch, state, status, page, page_size: 50 })}`),
    0,
    [listId, debouncedSearch, state, status, page],
  );

  const list = lists.data?.find((l) => l.id === listId);
  const items = leads.data?.items ?? [];
  const total = list?.total ?? 0;
  const filtered = !!(debouncedSearch || state || status);
  const customKeys = Array.from(new Set(items.flatMap((l) => Object.keys(l.custom ?? {})))).slice(0, 12);

  const refreshAll = () => {
    leads.refresh();
    lists.refresh();
    facets.refresh();
  };

  /** After adding or moving, jump to the page that now holds the lead. */
  const showLead = (lead: Lead) => {
    setAdding(null);
    setMoving(null);
    setSearch("");
    setState("");
    setStatus("");
    const target = Math.max(1, Math.ceil((lead.row ?? 1) / 50));
    if (target !== page) setPage(target);
    refreshAll();
  };

  // ---- drag a row by its grip to a new place on this page
  const [armedId, setArmedId] = useState<number | null>(null); // row whose grip is pressed
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ id: number; below: boolean } | null>(null);
  const [dropping, setDropping] = useState(false);

  const endDrag = () => {
    setArmedId(null);
    setDragId(null);
    setDropAt(null);
  };

  const dropOn = async (target: Lead, below: boolean) => {
    const source = items.find((l) => l.id === dragId);
    endDrag();
    if (!source?.row || !target.row || source.id === target.id) return;
    const before = below ? target.row + 1 : target.row; // the row it is dropped in front of
    const position = source.row < before ? before - 1 : before; // its own row is freed when moving down
    if (position === source.row) return;
    setDropping(true);
    try {
      const moved = await api.post<Lead>(`/api/leads/${source.id}/move`, { position });
      toast.success(`${source.email} moved to row ${fmtNum(moved.row ?? position)}`);
      leads.refresh();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setDropping(false);
    }
  };

  const remove = async (lead: Lead) => {
    const ok = await confirm({
      title: "Delete this lead?",
      description: `${lead.email} is removed from this list. Campaigns that already queued or emailed it keep their history.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/leads/${lead.id}`);
      toast.success("Lead deleted");
      refreshAll();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  return (
    <>
      <Link href="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> All lists
      </Link>
      <PageHeader
        title={list?.name ?? `List #${listId}`}
        description={
          list ? `${fmtNum(list.total)} leads · ${fmtNum(list.active)} sendable · campaigns send in the order shown · drag a row by its grip to reorder` : undefined
        }
      >
        <Button onClick={() => setAdding({ row: null })}>
          <Plus className="h-4 w-4" /> Add lead
        </Button>
      </PageHeader>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-8"
              placeholder="Search email or company…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select
            className="w-auto min-w-[150px]"
            aria-label="Filter by state"
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All states</option>
            {(facets.data?.states ?? []).map((f) => (
              <option key={f.value} value={f.value}>
                {f.value} ({fmtNum(f.count)})
              </option>
            ))}
          </Select>
          <Select
            className="w-auto min-w-[150px]"
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s} className="capitalize">
                {s}
              </option>
            ))}
          </Select>
        </div>

        {leads.loading && !leads.data ? (
          <LoadingBlock />
        ) : leads.error && !leads.data ? (
          <ErrorBlock message={leads.error} onRetry={leads.refresh} />
        ) : items.length === 0 ? (
          <EmptyBlock
            title={filtered ? "No leads match" : "This list is empty"}
            description={filtered ? "Change the search or filters." : "Use Add lead to enter the first one."}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">#</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>MC #</TableHead>
                <TableHead>DOT #</TableHead>
                <TableHead>City</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="sticky right-0 bg-card text-right shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((l) => {
                const custom = Object.entries(l.custom ?? {});
                return (
                  <TableRow
                    key={l.id}
                    draggable={armedId === l.id}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", l.email);
                      setDragId(l.id);
                    }}
                    onDragEnd={endDrag}
                    onDragOver={(e) => {
                      if (dragId === null || !l.row) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const box = e.currentTarget.getBoundingClientRect();
                      const below = e.clientY > box.top + box.height / 2;
                      if (dropAt?.id !== l.id || dropAt.below !== below) setDropAt({ id: l.id, below });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dropAt) void dropOn(l, dropAt.below);
                    }}
                    className={cn(
                      dragId === l.id && "opacity-40",
                      dropping && "pointer-events-none",
                      dropAt?.id === l.id && dragId !== l.id &&
                        (dropAt.below
                          ? "[&>td]:!shadow-[inset_0_-2px_0_0_rgb(37,99,235)]"
                          : "[&>td]:!shadow-[inset_0_2px_0_0_rgb(37,99,235)]"),
                    )}
                  >
                    <TableCell className="tabular whitespace-nowrap text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!l.row}
                          title={l.row ? "Drag to move this lead" : "Clear the filters to reorder"}
                          aria-label={`Drag ${l.email} to another row`}
                          className="cursor-grab rounded p-0.5 text-muted-foreground/70 hover:bg-muted hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-30"
                          onMouseDown={() => l.row && setArmedId(l.id)}
                          onMouseUp={() => setArmedId(null)}
                        >
                          <GripVertical className="h-4 w-4" />
                        </button>
                        {l.row ? fmtNum(l.row) : "–"}
                      </span>
                    </TableCell>
                    <TableCell className="font-medium">
                      {l.email}
                      {custom.length ? (
                        <div className="max-w-[320px] truncate text-xs font-normal text-muted-foreground" title={custom.map(([k, v]) => `${k}: ${v}`).join("\n")}>
                          {custom.map(([k, v]) => `${k}: ${v}`).join(" · ")}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{[l.first_name, l.last_name].filter(Boolean).join(" ") || "—"}</TableCell>
                    <TableCell className="max-w-[220px] truncate" title={l.company_name}>
                      {l.company_name || "—"}
                    </TableCell>
                    <TableCell className="tabular">{l.mc_number || "—"}</TableCell>
                    <TableCell className="tabular">{l.dot_number || "—"}</TableCell>
                    <TableCell>{l.city || "—"}</TableCell>
                    <TableCell>{l.state || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{l.phone || "—"}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <StatusBadge status={l.status} />
                        {l.mx_valid === false ? <Badge variant="warning">No MX</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="sticky right-0 bg-card shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">
                      <div className="flex justify-end">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          disabled={!l.row}
                          title={l.row ? "Add a lead above this row" : "Clear the filters to add at a position"}
                          aria-label={`Add a lead above ${l.email}`}
                          onClick={() => setAdding({ row: l.row ?? null })}
                        >
                          <ArrowUpToLine className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          disabled={!l.row}
                          title={l.row ? "Move to another row" : "Clear the filters to move leads"}
                          aria-label={`Move ${l.email}`}
                          onClick={() => setMoving(l)}
                        >
                          <ArrowDownUp className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8" title="Delete lead" aria-label={`Delete ${l.email}`} onClick={() => remove(l)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {leads.data ? <Pager page={page} pageSize={leads.data.page_size} total={leads.data.total} onPage={setPage} /> : null}
      </Card>

      <AddLeadDialog
        open={!!adding}
        listId={listId}
        total={total}
        startRow={adding?.row ?? null}
        customKeys={customKeys}
        onClose={() => setAdding(null)}
        onSaved={showLead}
      />
      <MoveLeadDialog lead={moving} total={total} onClose={() => setMoving(null)} onSaved={showLead} />
    </>
  );
}
