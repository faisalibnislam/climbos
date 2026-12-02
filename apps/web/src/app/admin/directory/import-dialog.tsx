"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CsvStream, mappingHasKey, type DirectoryMapping, type DirectoryTarget } from "@climbos/leads/directory";
import { createDatasetUpload, startDatasetImport } from "@/app/admin-directory-actions";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { Button, buttonClass, Checkbox, ErrorText, Field, FileDrop, inputClass, Segmented, Select, textareaClass } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconAlert, IconCheck } from "@/components/icons";
import { CLIMBOS_LOCAL, supabaseEnv } from "@/lib/supabase/env";
import { tidyDatasetName } from "./dataset-name";
import { LiveDirectoryJob, type LiveRow } from "./live-job";
import { LocalDatabasePicker } from "./local-database";
import { KIND, localRpc, sizeLabel, type LocalPreview } from "./local-file";
import { directoryTargetOptions, suggestDirectoryMapping } from "./mapping-adapter";
import { SpaceCheck } from "./space-check";

// Admin › Directory › Import › Import dataset: one step at a time. 1 Choose a file (a file on this Mac or a
// live database in the Mac app; a CSV upload on the web), 2 its name, source and licence or terms, 3 check
// how its columns are used (problems flagged), 4 import, with the job's live bar.

const MAX_BYTES = 262_144_000;
const BUCKET = "directory-imports";

/** A browser file to upload, or (Mac app) a file on this computer, or a database table, the engine reads in place. */
export type Picked = { name: string; bytes: number; headers: string[]; sample: string[]; rows: string[][]; file?: File; local?: LocalPreview };

export const IMPORT_STEPS = ["Choose file", "Details", "Check columns", "Import"] as const;

export type ColumnCheck = { blocking: string | null; columns: Record<number, string>; used: number; extra: number; ignored: number };

/** What step 3 flags: no column people can be matched by (stops the import), and columns worth a second look. */
export function checkColumns(headers: string[], sample: string[], mapping: DirectoryMapping): ColumnCheck {
  const columns: Record<number, string> = {};
  let used = 0;
  let extra = 0;
  let ignored = 0;
  headers.forEach((h, i) => {
    const t = mapping[String(i)] ?? "extra";
    if (t === "extra") extra++;
    else if (t === "ignore") ignored++;
    else used++;
    if (!h.trim()) columns[i] = "No header in the file: it's called Column " + (i + 1) + " here.";
    else if (t !== "extra" && t !== "ignore" && !(sample[i] ?? "").trim()) columns[i] = "Empty in the first row. Check it's the right column.";
  });
  return { blocking: mappingHasKey(mapping) ? null : "Map a column to Email or LinkedIn: people are matched by them.", columns, used, extra, ignored };
}

export function ImportDatasetButton({ local = CLIMBOS_LOCAL }: { local?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Import dataset</Button>
      <ImportDialog open={open} onOpenChange={setOpen} local={local} />
    </>
  );
}

export function ImportDialog({ open, onOpenChange, local = CLIMBOS_LOCAL }: { open: boolean; onOpenChange: (open: boolean) => void; local?: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [mapping, setMapping] = useState<DirectoryMapping>({});
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [licence, setLicence] = useState("");
  const [keepBlocked, setKeepBlocked] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [upload, setUpload] = useState<number | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const reset = () => {
    setStep(0);
    setPicked(null);
    setMapping({});
    setName("");
    setSource("");
    setLicence("");
    setKeepBlocked(true);
    setError(null);
    setBusy(false);
    setUpload(null);
    setJob(null);
    setResult(null);
  };

  const close = (o: boolean) => {
    if (o) return onOpenChange(true);
    // An upload in flight would be cut off: the dialog stays until it's done. A started import carries on.
    if (busy && !job) return;
    onOpenChange(false);
    reset();
  };

  const pick = (p: Picked | null, suggested?: string) => {
    setError(null);
    setPicked(p);
    if (!p) return;
    // Targets and suggestions come from the shared field catalogue, through mapping-adapter.ts.
    setMapping(suggestDirectoryMapping(p.headers, p.rows));
    // A tidy name from the file's ("93M-US-apollo.io-…-2018.csv" → "Apollo US personal 2018"), to edit in step 2.
    if (!name && suggested) setName(p.local?.connection_id ? suggested.slice(0, 120) : tidyDatasetName(suggested));
  };

  const setTarget = (i: number, t: DirectoryTarget) =>
    setMapping((m) => {
      const next: DirectoryMapping = { ...m };
      // A field belongs to one column: the column that had it goes back to extra.
      if (t !== "extra" && t !== "ignore") for (const [k, v] of Object.entries(next)) if (v === t) next[k] = "extra";
      next[String(i)] = t;
      return next;
    });

  const sendFile = (path: string, token: string, file: File) =>
    new Promise<void>((resolve, reject) => {
      const { url, key } = supabaseEnv();
      const xhr = new XMLHttpRequest();
      const target = `${url.replace(/\/+$/, "")}/storage/v1/object/upload/sign/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(token)}`;
      xhr.open("PUT", target);
      xhr.setRequestHeader("apikey", key);
      xhr.setRequestHeader("x-upsert", "false");
      xhr.upload.onprogress = (e) => e.lengthComputable && setUpload(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(uploadError(xhr.status, xhr.responseText))));
      xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
      const body = new FormData();
      body.append("cacheControl", "3600");
      // Typed as CSV whatever the browser says (Windows calls CSV files Excel files).
      body.append("", new Blob([file], { type: "text/csv" }), file.name);
      xhr.send(body);
    });

  const start = async () => {
    if (!picked) return;
    setError(null);
    if (!mappingHasKey(mapping)) return setError("Map a column to Email or LinkedIn: people are matched by them.");
    setStep(3);
    setBusy(true);
    try {
      if (picked.local) {
        const r = await localRpc<{ job_id: string }>("climbos_directory_import_local", {
          name,
          source,
          licence,
          path: picked.local.path,
          table: picked.local.table ?? null,
          connection_id: picked.local.connection_id ?? null,
          query: picked.local.query ?? null,
          mapping,
          headers: picked.headers,
          keep_blocked: keepBlocked,
        });
        setJob(r.job_id);
        router.refresh();
        return;
      }
      if (!picked.file) return;
      const ticket = await createDatasetUpload({ name, source, licence, filename: picked.name, bytes: picked.bytes });
      if ("error" in ticket) throw new Error(ticket.error);
      setUpload(0);
      await sendFile(ticket.path, ticket.token, picked.file);
      const started = await startDatasetImport({ id: ticket.id, mapping, headers: picked.headers, keepBlocked });
      if (started.error) throw new Error(started.error);
      setResult({ ok: true, text: `${started.ok ?? "Import started."} Its progress shows under Recent jobs on Overview.` });
      router.refresh();
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : "The import didn't start." });
    } finally {
      setBusy(false);
      setUpload(null);
    }
  };

  const ended = (row: LiveRow | null) => {
    if (row?.status === "failed") return setResult({ ok: false, text: row.error ?? "The import failed." });
    const p = (row?.progress ?? {}) as Record<string, unknown>;
    const n = (k: string) => Number(p[k] ?? 0).toLocaleString("en-GB");
    setResult({ ok: true, text: row ? `Imported: ${n("rows_read")} rows, ${n("inserted")} new, ${n("merged")} merged, ${n("blocked")} region-blocked, ${n("invalid")} invalid.` : "Imported." });
  };

  const check = picked ? checkColumns(picked.headers, picked.sample, mapping) : null;
  const canNext = step === 0 ? !!picked : step === 1 ? !!name.trim() : step === 2 ? !!check && !check.blocking : false;

  return (
    <Dialog.Root open={open} onOpenChange={(o) => close(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${dialogPopupClass} flex max-h-[calc(100dvh-max(12vh,1rem)-1rem)] max-w-[640px] flex-col gap-4`}>
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-title font-semibold leading-snug">Import dataset</Dialog.Title>
            <Dialog.Description className="text-ui text-fg-2">People from one file or table become one dataset in the Directory.</Dialog.Description>
          </div>
          <Steps step={step} />

          <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
            {step === 0 ? <ChooseStep local={local} picked={picked} onPicked={pick} onError={setError} disabled={busy} /> : null}
            {step === 1 ? (
              <div className="flex flex-col gap-4">
                <Field label="Dataset name">
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={inputClass} placeholder="e.g. US SaaS founders" autoFocus />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Where it came from" hint="Which sites or lists, and how it was collected.">
                    <textarea value={source} onChange={(e) => setSource(e.target.value)} maxLength={2000} rows={3} className={textareaClass} />
                  </Field>
                  <Field label="Licence or terms" hint="The licence or terms it was collected under.">
                    <textarea value={licence} onChange={(e) => setLicence(e.target.value)} maxLength={2000} rows={3} className={textareaClass} />
                  </Field>
                </div>
                <label className="flex items-start gap-2 text-ui text-fg-2">
                  <Checkbox checked={keepBlocked} onCheckedChange={setKeepBlocked} className="mt-0.5" />
                  <span>Keep people in the EU, EEA, UK or Switzerland, marked as blocked (never shown). Untick to count them without storing them.</span>
                </label>
              </div>
            ) : null}
            {step === 2 && picked && check ? <ColumnsStep picked={picked} mapping={mapping} check={check} onTarget={setTarget} /> : null}
            {step === 3 ? (
              <div className="flex flex-col gap-3">
                <p className="text-ui">
                  <span className="font-medium">{name}</span>
                  <span className="text-fg-2">
                    {" "}
                    from {picked?.local?.query ? "a custom query" : (picked?.local?.table ?? picked?.name)}
                  </span>
                </p>
                {busy && !job && upload === null ? <PendingProgress pending title="Starting the import" stages={["Checking the file", "Starting the import"]} expectedMs={1500} /> : null}
                {upload !== null ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-meta text-fg-2">Uploading the file: {upload}%</p>
                    <ProgressBar percent={upload} label="Upload" />
                  </div>
                ) : null}
                {job && !result ? <LiveDirectoryJob id={job} title={`Importing ${name}`} initial={{ stage: "Waiting to start" }} onEnd={ended} /> : null}
                {job && !result ? <p className="text-meta text-fg-2">You can close this: the import carries on, and its bar is under Recent jobs on Overview.</p> : null}
                {result ? (
                  <p role={result.ok ? "status" : "alert"} className={`flex items-start gap-2 text-ui ${result.ok ? "text-sage" : "text-red"}`}>
                    {result.ok ? <IconCheck className="mt-0.5 shrink-0" aria-hidden="true" /> : <IconAlert className="mt-0.5 shrink-0" aria-hidden="true" />}
                    <span>{result.text}</span>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          <ErrorText>{error}</ErrorText>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {step < 3 ? (
              <>
                {step > 0 ? (
                  <Button variant="ghost" className="mr-auto" onClick={() => setStep((s) => s - 1)}>
                    Back
                  </Button>
                ) : null}
                <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
                {step < 2 ? (
                  <Button disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
                    Next
                  </Button>
                ) : (
                  <Button disabled={!canNext} onClick={() => void start()}>
                    Import
                  </Button>
                )}
              </>
            ) : result && !result.ok && !job ? (
              <>
                <Button variant="ghost" className="mr-auto" onClick={() => (setResult(null), setStep(2))}>
                  Back
                </Button>
                <Dialog.Close className={buttonClass("secondary")}>Close</Dialog.Close>
              </>
            ) : (
              <Dialog.Close className={buttonClass(result ? "primary" : "secondary")} disabled={busy && !job}>
                {result ? "Done" : "Close"}
              </Dialog.Close>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The four steps, numbered because they are a sequence. */
function Steps({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta" aria-label="Steps">
      {IMPORT_STEPS.map((label, i) => (
        <li key={label} aria-current={i === step ? "step" : undefined} className={`flex items-center gap-1.5 ${i === step ? "font-medium text-fg" : i < step ? "text-sage" : "text-fg-2"}`}>
          <span
            className={`tnum grid size-5 place-items-center rounded-full text-caption ${i === step ? "bg-fg text-surface" : i < step ? "bg-lime-soft text-sage" : "bg-hover text-fg-2"}`}
            aria-hidden="true"
          >
            {i < step ? <IconCheck className="size-3" /> : i + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** Step 1: a file on this Mac (read where it is) or a live database; on the web, a CSV to upload. */
function ChooseStep({
  local,
  picked,
  onPicked,
  onError,
  disabled,
}: {
  local: boolean;
  picked: Picked | null;
  onPicked: (p: Picked | null, suggested?: string) => void;
  onError: (e: string | null) => void;
  disabled: boolean;
}) {
  const [from, setFrom] = useState<"file" | "database">(picked?.local?.connection_id ? "database" : "file");
  const [path, setPath] = useState(picked?.local && !picked.local.connection_id ? picked.local.path : "");
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  const fromLocal = (p: LocalPreview | null) => {
    if (!p) return onPicked(null);
    if (!p.headers.length) {
      onPicked(null);
      return onError(p.kind === "csv" ? "The file needs a header row." : "That table has no columns.");
    }
    const fromDb = !!p.connection_id;
    onPicked(
      { name: p.filename, bytes: p.bytes, headers: p.headers, sample: p.sample[0] ?? [], rows: p.sample, local: p },
      fromDb ? (p.query ? "Query" : (p.table ?? "")) : p.filename.replace(/\.(csv|tsv|txt|sql|sqlite|sqlite3|db|xlsx|xlsm|json|ndjson|jsonl|parquet|dump|backup|gz)$/i, ""),
    );
  };

  const read = async (p: string, table?: string | null) => {
    setReadError(null);
    onError(null);
    setReading(true);
    try {
      fromLocal(await localRpc<LocalPreview>("climbos_directory_preview", { path: p, table: table ?? null }));
    } catch (e) {
      onPicked(null);
      setReadError(e instanceof Error ? e.message : "That file can't be read.");
    } finally {
      setReading(false);
    }
  };

  const browse = async () => {
    setReadError(null);
    try {
      const r = await localRpc<{ path: string | null }>("climbos_directory_pick_file");
      if (!r.path) return;
      setPath(r.path);
      await read(r.path);
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "The file chooser didn't open. Type or paste the path instead.");
    }
  };

  const fromBrowser = async (f: File | undefined) => {
    onError(null);
    if (!f) return onPicked(null);
    if (f.size === 0) return onError("That file is empty.");
    const s = new CsvStream();
    const rows = [...s.push(await f.slice(0, 256 * 1024).text())];
    if (f.size <= 256 * 1024) rows.push(...s.end());
    if (!rows[0]?.length) return onError("The file needs a header row.");
    onPicked({ name: f.name, bytes: f.size, file: f, headers: rows[0], sample: rows[1] ?? [], rows: rows.slice(1, 21) }, f.name.replace(/\.(csv|tsv|txt)$/i, ""));
  };

  if (!local) {
    return (
      <FileDrop
        accept=".csv,.tsv,.txt,text/csv"
        maxSize={MAX_BYTES}
        typeHint="CSV"
        disabled={disabled}
        hint="CSV up to 250 MB. Save Excel files as CSV (UTF-8) first."
        onFiles={(files) => void fromBrowser(files[0])}
      />
    );
  }

  const lp = picked?.local ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Segmented
        value={from}
        onValueChange={(v) => {
          setFrom(v as "file" | "database");
          onPicked(null);
        }}
        options={[
          { value: "file", label: "File on this Mac" },
          { value: "database", label: "Database" },
        ]}
        disabled={disabled}
        aria-label="Import from"
      />
      {from === "file" ? (
        <>
          <FileDrop
            label="Choose a contact file on this Mac"
            buttonLabel="Choose file"
            onBrowse={() => void browse()}
            selected={lp && !lp.connection_id ? { name: lp.filename, bytes: lp.bytes || null } : null}
            onClear={() => (onPicked(null), setPath(""))}
            disabled={disabled || reading}
            error={readError}
            hint="CSV of any size, Excel, JSON, Parquet, a SQL dump (read, never run) or SQLite. It's read where it is, not copied."
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && path.trim()) {
                  e.preventDefault();
                  void read(path.trim());
                }
              }}
              className={`${inputClass} min-w-0 flex-1 basis-64`}
              placeholder="Or type its path: /Volumes/Drive/contacts.csv"
              aria-label="Path to the file"
              disabled={disabled || reading}
            />
            <Button type="button" variant="secondary" onClick={() => void read(path.trim())} disabled={disabled || reading || !path.trim()}>
              Read file
            </Button>
          </div>
          <PendingProgress pending={reading} stages={["Opening the file", "Finding its columns and tables", "Reading sample rows"]} expectedMs={2500} />
          {lp && !lp.connection_id ? (
            <div className="flex flex-wrap items-center gap-3 text-meta tnum text-fg-2">
              <span>
                {KIND[lp.kind]}
                {lp.rows && !lp.tables?.length ? ` · about ${lp.rows.toLocaleString("en-GB")} rows` : ""} · {lp.headers.length} columns
                {lp.bytes ? ` · ${sizeLabel(lp.bytes)}` : ""}
              </span>
              {lp.tables?.length ? (
                <Select
                  value={lp.table ?? ""}
                  onValueChange={(t) => void read(lp.path, t)}
                  options={lp.tables.map((t) => ({ value: t.name, label: `${t.name} (${t.columns.length} columns${t.rows ? `, about ${t.rows.toLocaleString("en-GB")} rows` : ""})` }))}
                  aria-label={lp.kind === "xlsx" ? "Sheet to import" : "Table to import"}
                  disabled={disabled || reading}
                  className="min-w-56"
                />
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <LocalDatabasePicker disabled={disabled} picked={lp} onPicked={fromLocal} />
      )}
    </div>
  );
}

/** Step 3: each column, its first value and what it's used as; problems flagged on the column. */
function ColumnsStep({ picked, mapping, check, onTarget }: { picked: Picked; mapping: DirectoryMapping; check: ColumnCheck; onTarget: (i: number, t: DirectoryTarget) => void }) {
  const options = directoryTargetOptions();
  const warnings = Object.keys(check.columns).length;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta tnum text-fg-2">
        {picked.headers.length} columns in {picked.local?.query ? "the query" : (picked.local?.table ?? picked.name)}: {check.used} used, {check.extra} kept as extra, {check.ignored} left out.
        {warnings ? ` ${warnings} to check.` : ""}
      </p>
      <SpaceCheck space={picked.local?.space} />
      {check.blocking ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-red-soft px-3 py-2 text-ui text-red">
          <IconAlert className="mt-0.5 shrink-0" aria-hidden="true" />
          {check.blocking}
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full text-ui">
          <thead className="bg-surface-2 text-left text-meta text-fg-2">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Column
              </th>
              <th scope="col" className="px-3 py-2 font-medium max-sm:hidden">
                First row
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Use as
              </th>
            </tr>
          </thead>
          <tbody>
            {picked.headers.map((h, i) => (
              <tr key={i} className="border-t border-line align-top" data-problem={check.columns[i] ? "" : undefined}>
                <td className="px-3 py-1.5">
                  <span className="block [overflow-wrap:anywhere]">{h || `Column ${i + 1}`}</span>
                  {check.columns[i] ? (
                    <span className="mt-0.5 flex items-start gap-1 text-meta text-amber">
                      <IconAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      {check.columns[i]}
                    </span>
                  ) : null}
                </td>
                <td className="max-w-48 truncate px-3 py-1.5 text-fg-2 max-sm:hidden">{picked.sample[i] ?? ""}</td>
                <td className="px-3 py-1.5">
                  <Select
                    size="sm"
                    value={mapping[String(i)] ?? "extra"}
                    onValueChange={(v) => onTarget(i, v as DirectoryTarget)}
                    options={options}
                    aria-label={`Use ${h || `column ${i + 1}`} as`}
                    className="min-w-40"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-meta text-fg-2">Columns kept as extra are stored with each person.</p>
    </div>
  );
}

function uploadError(status: number, body: string): string {
  if (status === 413 || /exceeded the maximum allowed size|Payload too large/i.test(body)) {
    return "Storage refused the file as too big. Raise the project's upload limit (Storage settings; the Free plan allows 50 MB) or split the file.";
  }
  if (/mime type/i.test(body)) return "Storage refused the file type. Save it as CSV.";
  return `The upload failed (${status}). Try again.`;
}
