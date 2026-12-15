"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";

import { Chip } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { api } from "@/lib/api";
import type { Lead } from "@/lib/types";
import { errMsg, fmtNum } from "@/lib/utils";

type Place = "top" | "end" | "row";

/** Top / End / Row number picker shared by the add and move dialogs. */
function PlacePicker({
  place, row, total, onPlace, onRow,
}: {
  place: Place;
  row: string;
  total: number;
  onPlace: (p: Place) => void;
  onRow: (r: string) => void;
}) {
  const n = parseInt(row, 10);
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="text-sm font-medium">Position in the list</div>
      <div className="flex flex-wrap items-center gap-2">
        <Chip selected={place === "top"} onClick={() => onPlace("top")}>
          Top of the list
        </Chip>
        <Chip selected={place === "end"} onClick={() => onPlace("end")}>
          End of the list
        </Chip>
        <Chip selected={place === "row"} onClick={() => onPlace("row")}>
          Row number
        </Chip>
        {place === "row" ? (
          <Input
            type="number"
            min={1}
            max={total + 1}
            aria-label="Row number"
            className="w-28"
            value={row}
            onChange={(e) => onRow(e.target.value)}
          />
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {place === "top"
          ? "It becomes row 1 and is the first lead emailed by the next campaign."
          : place === "end"
            ? `It goes after the current last row (${fmtNum(total)} leads in the list).`
            : n >= 1
              ? n > total
                ? `The list has ${fmtNum(total)} leads, so it goes at the end.`
                : `It becomes row ${fmtNum(n)}; the lead now at row ${fmtNum(n)} and everything after it move down by one.`
              : "Enter a row number, starting at 1."}{" "}
        Campaigns send in list order.
      </p>
    </div>
  );
}

function toPosition(place: Place, row: string): number | null | undefined {
  if (place === "top") return 1;
  if (place === "end") return null;
  const n = parseInt(row, 10);
  return n >= 1 ? n : undefined; // undefined = not valid yet
}

const BLANK = {
  email: "", first_name: "", last_name: "", company_name: "", mc_number: "", dot_number: "", city: "", state: "", phone: "",
};

export function AddLeadDialog({
  open, listId, total, startRow, customKeys, onClose, onSaved,
}: {
  open: boolean;
  listId: number;
  total: number;
  /** Row to pre-select (from "Add above/below" on a row); null opens with "End of the list". */
  startRow: number | null;
  customKeys: string[];
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const [form, setForm] = useState(BLANK);
  const [custom, setCustom] = useState<{ key: string; value: string }[]>([]);
  const [place, setPlace] = useState<Place>("end");
  const [row, setRow] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setForm(BLANK);
    setCustom(customKeys.map((key) => ({ key, value: "" })));
    setPlace(startRow ? "row" : "end");
    setRow(String(startRow ?? 1));
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, startRow]);

  const position = toPosition(place, row);
  const text = (key: keyof typeof BLANK, label: string, type = "text") => (
    <Field label={label}>
      <Input type={type} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
    </Field>
  );

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (position === undefined) return;
    setBusy(true);
    setError("");
    try {
      const lead = await api.post<Lead>(`/api/lists/${listId}/leads`, {
        ...form,
        custom: Object.fromEntries(custom.filter((c) => c.key.trim() && c.value.trim()).map((c) => [c.key.trim(), c.value.trim()])),
        position,
      });
      toast.success(`Lead added at row ${fmtNum(lead.row ?? 0)}`);
      onSaved(lead);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add a lead</DialogTitle>
          <DialogDescription>Only the email is required. The lead is checked against this list and the suppression list.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <Field label="Email">
            <Input type="email" required autoFocus value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            {text("first_name", "First name")}
            {text("last_name", "Last name")}
            {text("company_name", "Company")}
            {text("phone", "Phone")}
            {text("mc_number", "MC #")}
            {text("dot_number", "DOT #")}
            {text("city", "City")}
            {text("state", "State")}
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Custom fields</div>
            {custom.map((c, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  aria-label="Custom field name"
                  placeholder="field_name"
                  className="w-44 font-mono text-xs"
                  value={c.key}
                  onChange={(e) => setCustom((list) => list.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}
                />
                <Input
                  aria-label={`Value for ${c.key || "custom field"}`}
                  placeholder="value"
                  value={c.value}
                  onChange={(e) => setCustom((list) => list.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                />
                <Button type="button" variant="ghost" size="icon" aria-label="Remove custom field" onClick={() => setCustom((list) => list.filter((_, j) => j !== i))}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setCustom((list) => [...list, { key: "", value: "" }])}>
              <Plus className="h-4 w-4" /> Add custom field
            </Button>
            <p className="text-xs text-muted-foreground">
              Use the same names as your imported columns so merge variables like {"{{field_name}}"} work for this lead too.
            </p>
          </div>

          <PlacePicker place={place} row={row} total={total} onPlace={setPlace} onRow={setRow} />

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || position === undefined}>
              {busy ? "Adding…" : "Add lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveLeadDialog({
  lead, total, onClose, onSaved,
}: {
  lead: Lead | null;
  total: number;
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const [place, setPlace] = useState<Place>("row");
  const [row, setRow] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!lead) return;
    setPlace("row");
    setRow(String(lead.row ?? 1));
    setError("");
  }, [lead]);

  const position = toPosition(place, row);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lead || position === undefined) return;
    setBusy(true);
    setError("");
    try {
      const moved = await api.post<Lead>(`/api/leads/${lead.id}/move`, { position });
      toast.success(`Moved to row ${fmtNum(moved.row ?? 0)}`);
      onSaved(moved);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!lead} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Move lead</DialogTitle>
          <DialogDescription>
            {lead?.email}
            {lead?.row ? ` is at row ${fmtNum(lead.row)} of ${fmtNum(total)}.` : ""}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <PlacePicker place={place} row={row} total={total} onPlace={setPlace} onRow={setRow} />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || position === undefined}>
              {busy ? "Moving…" : "Move"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
