"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCircle2, FileSpreadsheet, Loader2, UploadCloud } from "lucide-react";
import { toast } from "sonner";

import { Banner, PageHeader } from "@/components/common";
import { ImportJobView } from "@/components/import-job";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePolling } from "@/hooks/use-polling";
import { api } from "@/lib/api";
import type { ImportJob, ImportOptions, ImportPreview, LeadList } from "@/lib/types";
import { cn, errMsg, fmtBytes } from "@/lib/utils";

const CHUNK_SIZE = 5 * 1024 * 1024;
const ACCEPTED = [".csv", ".txt", ".tsv", ".xlsx", ".xlsm"];

const FIELD_LABELS: Record<string, string> = {
  email: "Email",
  first_name: "First name",
  last_name: "Last name",
  company_name: "Company name",
  mc_number: "MC number",
  dot_number: "DOT number",
  city: "City",
  state: "State / Province",
  phone: "Phone",
};

const CLEANING: { key: keyof ImportOptions; label: string; hint: string }[] = [
  { key: "trim_lowercase", label: "Trim whitespace and lowercase emails", hint: "Normalises addresses so duplicates and suppressions match." },
  { key: "remove_invalid", label: "Remove invalid email syntax", hint: "When off, malformed addresses are kept but marked invalid and never emailed." },
  { key: "dedupe_email", label: "Deduplicate by email address", hint: "Within the file and against leads already in the target list." },
  { key: "dedupe_mc", label: "Deduplicate by MC number", hint: "Keeps the first row per MC number in this file." },
  { key: "dedupe_domain", label: "Deduplicate by email domain", hint: "Keeps one contact per company domain in this file." },
  { key: "filter_role", label: "Filter role-based / junk addresses", hint: "noreply@, abuse@, postmaster@, admin@ and similar." },
  { key: "check_suppression", label: "Check against the global suppression list", hint: "Skips bounced, complained and unsubscribed contacts." },
  { key: "mx_check", label: "DNS MX record check", hint: "Looks up each domain's mail servers in the background. Slower on very large files." },
];

const STEPS = ["Upload", "Map columns", "Clean & target", "Import"];

function slugifyVar(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "field";
}

export default function ImportPage() {
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [uploadId, setUploadId] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [customColumns, setCustomColumns] = useState<string[]>([]);
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [target, setTarget] = useState<"new" | "existing">("new");
  const [listName, setListName] = useState("");
  const [listId, setListId] = useState("");
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const cancelRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const lists = usePolling<LeadList[]>(() => api.get("/api/lists"), 0);
  const job = usePolling<ImportJob | null>(
    () => (jobId ? api.get<ImportJob>(`/api/imports/${jobId}`) : Promise.resolve(null)),
    jobId ? 1500 : 0,
    [jobId],
  );

  useEffect(
    () => () => {
      cancelRef.current = true;
    },
    [],
  );

  const pickFile = (f: File | undefined | null) => {
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (!ACCEPTED.some((ext) => lower.endsWith(ext))) {
      setError("Only CSV and XLSX files are supported.");
      return;
    }
    setError("");
    setFile(f);
    void upload(f);
  };

  /** Slices the File into 5 MB chunks and sends them one by one; the file is never read into memory whole. */
  const upload = async (f: File) => {
    cancelRef.current = false;
    setUploading(true);
    setUploaded(0);
    setPreview(null);
    try {
      const { upload_id } = await api.post<{ upload_id: string }>("/api/imports/new-upload");
      const total = Math.max(1, Math.ceil(f.size / CHUNK_SIZE));
      for (let index = 0; index < total; index += 1) {
        if (cancelRef.current) return;
        const start = index * CHUNK_SIZE;
        const blob = f.slice(start, Math.min(start + CHUNK_SIZE, f.size));
        const form = new FormData();
        form.append("upload_id", upload_id);
        form.append("index", String(index));
        form.append("chunk", blob, "chunk");
        await api.postForm("/api/imports/chunk", form);
        setUploaded(Math.min(start + CHUNK_SIZE, f.size));
      }
      if (cancelRef.current) return;
      const p = await api.post<ImportPreview>("/api/imports/preview", { upload_id, filename: f.name });
      setUploadId(upload_id);
      setPreview(p);
      setMapping(p.suggested_mapping ?? {});
      setCustomColumns([]);
      setOptions(p.default_options);
      setListName(f.name.replace(/\.[^.]+$/, ""));
      setStep(1);
    } catch (e) {
      setError(errMsg(e));
      setFile(null);
    } finally {
      setUploading(false);
    }
  };

  const reset = () => {
    cancelRef.current = true;
    setStep(0);
    setFile(null);
    setUploading(false);
    setUploaded(0);
    setUploadId("");
    setPreview(null);
    setJobId(null);
    setError("");
    job.setData(null);
  };

  const mappedHeaders = useMemo(() => new Set(Object.values(mapping).filter(Boolean)), [mapping]);
  const unmapped = useMemo(() => (preview?.headers ?? []).filter((h) => !mappedHeaders.has(h)), [preview, mappedHeaders]);

  const setField = (field: string, header: string) => {
    setMapping((m) => {
      const next = { ...m };
      if (header) next[field] = header;
      else delete next[field];
      return next;
    });
    if (header) setCustomColumns((cols) => cols.filter((c) => c !== header));
  };

  const start = async () => {
    if (!preview || !file || !options) return;
    setStarting(true);
    setError("");
    try {
      const created = await api.post<ImportJob>("/api/imports/start", {
        upload_id: uploadId,
        filename: file.name,
        list_id: target === "existing" && listId ? Number(listId) : null,
        list_name: target === "new" ? listName : "",
        mapping,
        custom_columns: customColumns.filter((c) => !mappedHeaders.has(c)),
        options,
      });
      setJobId(created.id);
      job.setData(created);
      setStep(3);
      toast.success("Import started");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setStarting(false);
    }
  };

  const pct = file && file.size ? (uploaded / file.size) * 100 : 0;
  const targetValid = target === "new" ? listName.trim().length > 0 : !!listId;
  const currentJob = job.data;
  const jobDone = currentJob && (currentJob.status === "completed" || currentJob.status === "failed");

  return (
    <>
      <Link href="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> Leads
      </Link>
      <PageHeader title="Import leads" description="Upload a CSV or XLSX, map its columns, choose the cleaning rules, and import in the background." />

      <ol className="mb-5 flex flex-wrap gap-2">
        {STEPS.map((label, i) => (
          <li
            key={label}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium",
              i === step ? "border-primary bg-accent text-accent-foreground" : i < step ? "bg-card text-foreground" : "bg-card text-muted-foreground",
            )}
          >
            <span className={cn("flex h-4 w-4 items-center justify-center rounded-full text-[10px]", i < step ? "bg-emerald-600 text-white" : i === step ? "bg-primary text-primary-foreground" : "bg-secondary")}>
              {i < step ? "✓" : i + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>

      {error ? (
        <Banner tone="danger" className="mb-4">
          {error}
        </Banner>
      ) : null}

      {step === 0 ? (
        <Card>
          <CardContent className="p-5">
            <div
              role="button"
              tabIndex={0}
              onClick={() => !uploading && inputRef.current?.click()}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !uploading) inputRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!uploading) pickFile(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                "flex min-h-[260px] cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-8 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                dragging ? "border-primary bg-accent" : "border-input hover:bg-muted/50",
                uploading && "cursor-default",
              )}
            >
              <input
                ref={inputRef}
                type="file"
                accept={ACCEPTED.join(",")}
                className="hidden"
                onChange={(e) => {
                  pickFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              {uploading && file ? (
                <div className="w-full max-w-md space-y-3">
                  <FileSpreadsheet className="mx-auto h-8 w-8 text-primary" />
                  <div className="truncate text-sm font-medium">{file.name}</div>
                  <Progress value={pct} aria-label="Upload progress" />
                  <div className="tabular text-xs text-muted-foreground">
                    {pct >= 100 ? "Reading columns…" : `Uploading ${fmtBytes(uploaded)} of ${fmtBytes(file.size)} (${pct.toFixed(0)}%)`}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      reset();
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <>
                  <UploadCloud className="h-9 w-9 text-muted-foreground" />
                  <div className="text-sm font-medium">Drag and drop a CSV or XLSX file here, or click to browse</div>
                  <div className="max-w-md text-xs text-muted-foreground">
                    Large files (100k to 2M+ rows) are uploaded in 5 MB chunks and processed as a stream, so neither the
                    browser nor the server holds the whole file in memory.
                  </div>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 1 && preview ? (
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Map columns</CardTitle>
              <CardDescription>
                {file?.name} · {fmtBytes(preview.size_bytes)} · {preview.headers.length} columns. Matching columns were
                pre-selected; email is required.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {preview.fields.map((field) => (
                  <Field key={field} label={`${FIELD_LABELS[field] ?? field}${field === "email" ? " *" : ""}`} hint={`{{${field}}}`}>
                    <Select value={mapping[field] ?? ""} onChange={(e) => setField(field, e.target.value)}>
                      <option value="">Not mapped</option>
                      {preview.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ))}
              </div>

              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">Import other columns as custom variables</span>
                  {unmapped.length ? (
                    <span className="flex gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setCustomColumns(unmapped)}>
                        Select all
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setCustomColumns([])}>
                        Clear
                      </Button>
                    </span>
                  ) : null}
                </div>
                {unmapped.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Every column is mapped to a standard field.</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {unmapped.map((h) => {
                      const checked = customColumns.includes(h);
                      return (
                        <label key={h} className="flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm hover:bg-muted/50">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) =>
                              setCustomColumns((cols) => (v === true ? [...cols.filter((c) => c !== h), h] : cols.filter((c) => c !== h)))
                            }
                          />
                          <span className="min-w-0">
                            <span className="block truncate">{h}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{`{{${slugifyVar(h)}}}`}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Sample rows</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {preview.sample.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted-foreground">The file has a header row but no data rows.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {preview.headers.map((h) => (
                        <TableHead key={h} className="normal-case">
                          {h}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.sample.map((row, i) => (
                      <TableRow key={i}>
                        {preview.headers.map((h) => (
                          <TableCell key={h} className="max-w-[220px] truncate whitespace-nowrap text-xs" title={row[h]}>
                            {row[h]}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <div className="flex justify-between">
            <Button variant="outline" onClick={reset}>
              <ArrowLeft /> Choose another file
            </Button>
            <Button disabled={!mapping.email} onClick={() => setStep(2)}>
              Next: cleaning <ArrowRight />
            </Button>
          </div>
        </div>
      ) : null}

      {step === 2 && options ? (
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Data hygiene</CardTitle>
              <CardDescription>These rules run on every row before it is saved.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 md:grid-cols-2">
              {CLEANING.map((item) => (
                <label key={item.key} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 hover:bg-muted/50">
                  <Checkbox
                    className="mt-0.5"
                    checked={options[item.key] === true}
                    onCheckedChange={(v) => setOptions((o) => (o ? { ...o, [item.key]: v === true } : o))}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{item.label}</span>
                    <span className="block text-xs text-muted-foreground">{item.hint}</span>
                    {item.key === "mx_check" && options.mx_check ? (
                      <Select
                        className="mt-2 h-8 w-auto text-xs"
                        aria-label="What to do with domains that have no mail server"
                        value={options.mx_action}
                        onChange={(e) => setOptions((o) => (o ? { ...o, mx_action: e.target.value as "skip" | "flag" } : o))}
                      >
                        <option value="skip">Skip leads whose domain has no mail server</option>
                        <option value="flag">Import but flag them (never emailed)</option>
                      </Select>
                    ) : null}
                  </span>
                </label>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Target list</CardTitle>
              <CardDescription>Lists are the segments you pick when building a campaign.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="inline-flex gap-1 rounded-md bg-secondary p-1">
                {(["new", "existing"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    disabled={t === "existing" && (lists.data ?? []).length === 0}
                    onClick={() => setTarget(t)}
                    className={cn(
                      "rounded px-3 py-1 text-sm font-medium disabled:opacity-50",
                      target === t ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t === "new" ? "New list" : "Existing list"}
                  </button>
                ))}
              </div>
              {target === "new" ? (
                <Field label="List name" hint="For example: Texas carriers Q1, Ontario fleets." className="max-w-md">
                  <Input value={listName} maxLength={200} onChange={(e) => setListName(e.target.value)} />
                </Field>
              ) : (
                <Field label="Add to list" className="max-w-md">
                  <Select value={listId} onChange={(e) => setListId(e.target.value)}>
                    <option value="">Select a list…</option>
                    {(lists.data ?? []).map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.total.toLocaleString()} leads)
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </CardContent>
          </Card>

          <div className="flex justify-between">
            <Button variant="outline" onClick={() => setStep(1)}>
              <ArrowLeft /> Back
            </Button>
            <Button disabled={!targetValid || starting} onClick={start}>
              {starting ? <Loader2 className="animate-spin" /> : null} Start import
            </Button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {currentJob?.status === "completed" ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : null}
              {currentJob?.status === "completed"
                ? "Import finished"
                : currentJob?.status === "failed"
                  ? "Import failed"
                  : "Importing in the background"}
            </CardTitle>
            <CardDescription>
              {jobDone ? "Counts below are final." : "You can leave this page; the import keeps running and shows under Leads."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {currentJob ? <ImportJobView job={currentJob} /> : <Progress indeterminate />}
            {job.error ? <p className="text-sm text-destructive">{job.error}</p> : null}
            <div className="flex flex-wrap gap-2">
              {currentJob ? (
                <Button asChild>
                  <Link href={`/leads/${currentJob.list_id}`}>View list</Link>
                </Button>
              ) : null}
              <Button variant="outline" onClick={reset}>
                Import another file
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
