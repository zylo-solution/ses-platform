"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Search } from "lucide-react";

import { EmptyBlock, ErrorBlock, LoadingBlock, PageHeader, Pager, StatusBadge } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced, usePolling } from "@/hooks/use-polling";
import { api, qs } from "@/lib/api";
import type { Facet, Lead, LeadList, Paged } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

const STATUSES = ["active", "invalid", "bounced", "complained", "unsubscribed"];

export default function LeadListPage() {
  const params = useParams<{ id: string }>();
  const listId = Number(params.id);
  const [search, setSearch] = useState("");
  const [state, setState] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebounced(search, 350);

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

  return (
    <>
      <Link href="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> All lists
      </Link>
      <PageHeader
        title={list?.name ?? `List #${listId}`}
        description={list ? `${fmtNum(list.total)} leads · ${fmtNum(list.active)} sendable` : undefined}
      />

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
          <EmptyBlock title="No leads match" description="Change the search or filters." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>MC #</TableHead>
                <TableHead>DOT #</TableHead>
                <TableHead>City</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((l) => {
                const custom = Object.entries(l.custom ?? {});
                return (
                  <TableRow key={l.id}>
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
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {leads.data ? <Pager page={page} pageSize={leads.data.page_size} total={leads.data.total} onPage={setPage} /> : null}
      </Card>
    </>
  );
}
