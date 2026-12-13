"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Pencil, Plus, Send, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Banner, EmptyBlock, ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { useConfirm } from "@/components/confirm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { AppSettings, Sender } from "@/lib/types";
import { errMsg, fmtDateTime, fmtNum } from "@/lib/utils";

interface SenderForm {
  from_name: string;
  email: string;
  reply_to: string;
  transport: "smtp" | "ses_api";
  smtp_host: string;
  smtp_port: string;
  smtp_user: string;
  smtp_pass: string;
  clear_pass: boolean;
  daily_limit: string;
  min_delay: string;
  max_delay: string;
  warmup_enabled: boolean;
  warmup_start: string;
  warmup_increment: string;
  is_active: boolean;
}

function blankForm(replyTo: string): SenderForm {
  return {
    from_name: "",
    email: "",
    reply_to: replyTo,
    transport: "smtp",
    smtp_host: "",
    smtp_port: "",
    smtp_user: "",
    smtp_pass: "",
    clear_pass: false,
    daily_limit: "50",
    min_delay: "30",
    max_delay: "90",
    warmup_enabled: false,
    warmup_start: "50",
    warmup_increment: "25",
    is_active: true,
  };
}

function formFrom(s: Sender): SenderForm {
  return {
    from_name: s.from_name,
    email: s.email,
    reply_to: s.reply_to,
    transport: s.transport,
    smtp_host: s.smtp_host,
    smtp_port: s.smtp_port ? String(s.smtp_port) : "",
    smtp_user: s.smtp_user,
    smtp_pass: "",
    clear_pass: false,
    daily_limit: String(s.daily_limit),
    min_delay: String(s.min_delay),
    max_delay: String(s.max_delay),
    warmup_enabled: s.warmup_enabled,
    warmup_start: String(s.warmup_start),
    warmup_increment: String(s.warmup_increment),
    is_active: s.is_active,
  };
}

const toInt = (v: string, fallback: number) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

function SenderDialog({
  open,
  sender,
  settings,
  onClose,
  onSaved,
}: {
  open: boolean;
  sender: Sender | null;
  settings: AppSettings | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<SenderForm>(blankForm(""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setForm(sender ? formFrom(sender) : blankForm(settings?.default_reply_to ?? ""));
      setError("");
    }
  }, [open, sender, settings]);

  const set = <K extends keyof SenderForm>(key: K, value: SenderForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const payload = {
      from_name: form.from_name,
      email: form.email,
      reply_to: form.reply_to,
      transport: form.transport,
      smtp_host: form.smtp_host,
      smtp_port: toInt(form.smtp_port, 0),
      smtp_user: form.smtp_user,
      // null keeps the stored password, "" clears it so the .env credentials are used
      smtp_pass: form.clear_pass ? "" : form.smtp_pass ? form.smtp_pass : null,
      daily_limit: toInt(form.daily_limit, 50),
      min_delay: toInt(form.min_delay, 30),
      max_delay: toInt(form.max_delay, 90),
      warmup_enabled: form.warmup_enabled,
      warmup_start: toInt(form.warmup_start, 50),
      warmup_increment: toInt(form.warmup_increment, 25),
      is_active: form.is_active,
    };
    try {
      if (sender) await api.put(`/api/senders/${sender.id}`, payload);
      else await api.post("/api/senders", payload);
      toast.success(sender ? "Sender updated" : "Sender added");
      onSaved();
      onClose();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const envHost = settings ? `${settings.ses_smtp_host}:${settings.ses_smtp_port}` : "the .env SES settings";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{sender ? "Edit sender account" : "Add sender account"}</DialogTitle>
          <DialogDescription>
            The address must belong to a domain or identity verified in Amazon SES ({settings?.aws_region ?? "us-east-1"}).
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From name">
              <Input value={form.from_name} onChange={(e) => set("from_name", e.target.value)} placeholder="Truck75 Dispatch" />
            </Field>
            <Field label="From email">
              <Input type="email" required value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="dispatch@truck75ops.com" />
            </Field>
            <Field label="Reply-To" hint="Replies go to this inbox.">
              <Input type="email" value={form.reply_to} onChange={(e) => set("reply_to", e.target.value)} placeholder="truck75dispatch@gmail.com" />
            </Field>
            <Field label="Transport">
              <Select value={form.transport} onChange={(e) => set("transport", e.target.value as "smtp" | "ses_api")}>
                <option value="smtp">SES SMTP (port 587 STARTTLS)</option>
                <option value="ses_api">SES API (boto3 SESv2)</option>
              </Select>
            </Field>
          </div>

          {form.transport === "smtp" ? (
            <fieldset className="rounded-md border p-4">
              <legend className="px-1 text-sm font-medium">SMTP override (optional)</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Leave these blank to use {envHost} and the SES_SMTP_USER / SES_SMTP_PASS credentials from .env.
                Passwords entered here are stored encrypted.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="SMTP host">
                  <Input value={form.smtp_host} onChange={(e) => set("smtp_host", e.target.value)} placeholder={settings?.ses_smtp_host ?? "email-smtp.us-east-1.amazonaws.com"} />
                </Field>
                <Field label="SMTP port">
                  <Input type="number" min={0} max={65535} value={form.smtp_port} onChange={(e) => set("smtp_port", e.target.value)} placeholder={String(settings?.ses_smtp_port ?? 587)} />
                </Field>
                <Field label="SMTP username">
                  <Input autoComplete="off" value={form.smtp_user} onChange={(e) => set("smtp_user", e.target.value)} placeholder="AKIA…" />
                </Field>
                <Field label="SMTP password" hint={sender?.has_password ? "A password is stored. Leave blank to keep it." : undefined}>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={form.smtp_pass}
                    disabled={form.clear_pass}
                    onChange={(e) => set("smtp_pass", e.target.value)}
                    placeholder={sender?.has_password ? "••••••••" : ""}
                  />
                </Field>
              </div>
              {sender?.has_password ? (
                <label className="mt-3 flex items-center gap-2 text-sm">
                  <Switch checked={form.clear_pass} onCheckedChange={(v) => set("clear_pass", v)} />
                  Remove the stored password and use .env credentials
                </label>
              ) : null}
            </fieldset>
          ) : (
            <p className="rounded-md border bg-muted/50 p-3 text-xs text-muted-foreground">
              Uses AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY from .env (or the instance role) in {settings?.aws_region ?? "us-east-1"}.
              {settings && !settings.ses_api_configured ? " No access keys are set in .env right now." : ""}
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Daily sending limit" hint="Emails per day from this address.">
              <Input type="number" min={1} max={50000} required value={form.daily_limit} onChange={(e) => set("daily_limit", e.target.value)} />
            </Field>
            <Field label="Min delay (seconds)">
              <Input type="number" min={0} max={86400} required value={form.min_delay} onChange={(e) => set("min_delay", e.target.value)} />
            </Field>
            <Field label="Max delay (seconds)" hint="A random pause between min and max follows each email.">
              <Input type="number" min={0} max={86400} required value={form.max_delay} onChange={(e) => set("max_delay", e.target.value)} />
            </Field>
          </div>

          <div className="rounded-md border p-4">
            <label className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-sm font-medium">Gradual warm-up</span>
                <span className="block text-xs text-muted-foreground">
                  Start low and raise the daily cap each day until it reaches the daily limit above.
                </span>
              </span>
              <Switch checked={form.warmup_enabled} onCheckedChange={(v) => set("warmup_enabled", v)} />
            </label>
            {form.warmup_enabled ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label="Starting emails per day">
                  <Input type="number" min={1} max={50000} value={form.warmup_start} onChange={(e) => set("warmup_start", e.target.value)} />
                </Field>
                <Field label="Daily increase">
                  <Input type="number" min={0} max={50000} value={form.warmup_increment} onChange={(e) => set("warmup_increment", e.target.value)} />
                </Field>
              </div>
            ) : null}
          </div>

          <label className="flex items-center gap-2 text-sm">
            <Switch checked={form.is_active} onCheckedChange={(v) => set("is_active", v)} />
            Active (available for campaign rotation)
          </label>

          {error ? <Banner tone="danger">{error}</Banner> : null}

          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {sender ? "Save changes" : "Add sender"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface TestResult {
  ok: boolean;
  message_id: string | null;
  error: string;
  via: string;
}

function TestDialog({ sender, onClose, onDone }: { sender: Sender | null; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (sender) {
      setResult(null);
      setError("");
      setTo((prev) => prev || sender.reply_to || "");
    }
  }, [sender]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sender) return;
    setBusy(true);
    setResult(null);
    setError("");
    try {
      const res = await api.post<TestResult>(`/api/senders/${sender.id}/test`, { to });
      setResult(res);
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={sender !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Send test email</DialogTitle>
          <DialogDescription>
            Sends one real email from <b>{sender?.email}</b> to check the SES connection.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={send} className="space-y-4">
          <Field label="Recipient" hint="In the SES sandbox the recipient must be a verified address.">
            <Input type="email" required autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" />
          </Field>
          {result?.ok ? (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4" /> Accepted by Amazon SES
              </div>
              <div className="mt-1 text-xs">Sent via {result.via}</div>
              {result.message_id ? <div className="mt-1 break-all font-mono text-xs">Message-ID: {result.message_id}</div> : null}
            </div>
          ) : null}
          {result && !result.ok ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <div className="flex items-center gap-2 font-medium">
                <XCircle className="h-4 w-4" /> Sending failed
              </div>
              <div className="mt-1 text-xs">Tried {result.via}</div>
              <div className="mt-1 break-words font-mono text-xs">{result.error}</div>
            </div>
          ) : null}
          {error ? <Banner tone="danger">{error}</Banner> : null}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" disabled={busy || !to}>
              {busy ? <Loader2 className="animate-spin" /> : <Send />} Send test
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function SendersPage() {
  const confirm = useConfirm();
  const senders = usePolling<Sender[]>(() => api.get("/api/senders"), 5000);
  const settings = usePolling<AppSettings>(() => api.get("/api/settings"), 0);
  const [editing, setEditing] = useState<Sender | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [testing, setTesting] = useState<Sender | null>(null);

  const remove = async (s: Sender) => {
    const ok = await confirm({
      title: `Delete ${s.email}?`,
      description: "Campaigns using this sender will continue with their remaining senders.",
      confirmLabel: "Delete sender",
    });
    if (!ok) return;
    try {
      await api.del(`/api/senders/${s.id}`);
      toast.success("Sender deleted");
      void senders.refresh();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const rows = senders.data ?? [];
  const st = settings.data;

  return (
    <>
      <PageHeader title="Sender accounts" description="Sending identities under your SES-verified domains, rotated round-robin by campaigns.">
        <Button
          onClick={() => {
            setEditing(null);
            setDialogOpen(true);
          }}
        >
          <Plus /> Add sender
        </Button>
      </PageHeader>

      {st && !st.ses_smtp_configured ? (
        <Banner className="mb-4">
          SES_SMTP_USER / SES_SMTP_PASS are not set in .env. SMTP senders need those, or their own SMTP credentials,
          before they can send.
        </Banner>
      ) : null}

      <Card>
        {senders.loading && !senders.data ? (
          <LoadingBlock />
        ) : senders.error && !senders.data ? (
          <ErrorBlock message={senders.error} onRetry={senders.refresh} />
        ) : rows.length === 0 ? (
          <EmptyBlock title="No sender accounts yet" description="Add an address such as dispatch@truck75ops.com, then press Send Test Email to verify the SES connection." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sender</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Sent today</TableHead>
                <TableHead>Delay</TableHead>
                <TableHead>Connection</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    <div className="font-medium">{s.email}</div>
                    <div className="text-xs text-muted-foreground">
                      {s.from_name || "No from name"} · reply-to {s.reply_to || "not set"}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <Badge variant={s.is_active ? "success" : "neutral"}>{s.is_active ? "Active" : "Disabled"}</Badge>
                      {s.warmup_enabled ? <Badge variant="info">Warm-up</Badge> : null}
                      {!s.credentials_configured ? <Badge variant="warning">No credentials</Badge> : null}
                    </div>
                  </TableCell>
                  <TableCell className="tabular">
                    {fmtNum(s.sent_today)} / {fmtNum(s.effective_daily_limit)}
                    {s.effective_daily_limit !== s.daily_limit ? (
                      <div className="text-xs text-muted-foreground">ramping to {fmtNum(s.daily_limit)}</div>
                    ) : null}
                    <div className="text-xs text-muted-foreground">{fmtNum(s.total_sent)} total</div>
                  </TableCell>
                  <TableCell className="tabular whitespace-nowrap">
                    {s.min_delay}–{s.max_delay}s
                  </TableCell>
                  <TableCell className="max-w-[300px]">
                    <div className="text-xs text-muted-foreground">
                      {s.transport === "ses_api" ? "SES API" : `${s.effective_host}:${s.effective_port}`}
                    </div>
                    {s.last_test_at ? (
                      <div className={`flex items-center gap-1 text-xs ${s.last_test_ok ? "text-emerald-700" : "text-destructive"}`}>
                        {s.last_test_ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                        Test {s.last_test_ok ? "passed" : "failed"} · {fmtDateTime(s.last_test_at)}
                      </div>
                    ) : null}
                    {s.last_error ? (
                      <div className="truncate text-xs text-destructive" title={s.last_error}>
                        {s.last_error}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="outline" onClick={() => setTesting(s)}>
                        <Send /> Send Test Email
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${s.email}`}
                        onClick={() => {
                          setEditing(s);
                          setDialogOpen(true);
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button size="icon" variant="ghost" aria-label={`Delete ${s.email}`} onClick={() => remove(s)}>
                        <Trash2 className="text-destructive" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <SenderDialog
        open={dialogOpen}
        sender={editing}
        settings={st}
        onClose={() => setDialogOpen(false)}
        onSaved={() => void senders.refresh()}
      />
      <TestDialog sender={testing} onClose={() => setTesting(null)} onDone={() => void senders.refresh()} />
    </>
  );
}
