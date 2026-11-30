"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CsvStream,
  DIRECTORY_FIELDS,
  DIRECTORY_FIELD_LABELS,
  guessDirectoryMapping,
  mappingHasKey,
  type DirectoryMapping,
  type DirectoryTarget,
} from "@climbos/leads/directory";
import { createDatasetUpload, startDatasetImport } from "@/app/admin-directory-actions";
import { Button, Checkbox, ErrorText, Field, FileDrop, Select, inputClass, textareaClass, type SelectOption } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { CLIMBOS_LOCAL, supabaseEnv } from "@/lib/supabase/env";
import { LocalSourcePicker, localRpc, sizeLabel, type LocalPreview } from "./local-file";

const MAX_BYTES = 262_144_000;
const BUCKET = "directory-imports";

/** A browser file to upload, or (Mac app) a file on this computer the engine reads in place. */
type Picked = { name: string; bytes: number; headers: string[]; sample: string[]; file?: File; local?: LocalPreview };

const TARGET_OPTIONS: SelectOption[] = [
  ...DIRECTORY_FIELDS.map((f) => ({ value: f, label: DIRECTORY_FIELD_LABELS[f] })),
  { value: "extra", label: "Keep as extra" },
  { value: "ignore", label: "Leave out" },
];

/**
 * Upload a dataset: pick a CSV, check the column guesses (read from the file's
 * first bytes, in the browser), then the file goes straight to Storage with a
 * signed upload link and the worker imports it.
 */
export function UploadDataset() {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [mapping, setMapping] = useState<DirectoryMapping>({});
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [licence, setLicence] = useState("");
  const [keepBlocked, setKeepBlocked] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped after an import starts, to clear the file chooser.
  const [fileKey, setFileKey] = useState(0);

  const choose = async (f: File | undefined) => {
    setError(null);
    setOk(null);
    setPicked(null);
    if (!f) return;
    if (!/\.(csv|tsv|txt)$/i.test(f.name)) return setError("Choose a CSV file (.csv, .tsv or .txt). Save spreadsheets as CSV first.");
    if (f.size > MAX_BYTES) return setError("Files can be at most 250 MB. Split it into parts.");
    if (f.size === 0) return setError("That file is empty.");
    const s = new CsvStream();
    const rows = [...s.push(await f.slice(0, 256 * 1024).text())];
    if (f.size <= 256 * 1024) rows.push(...s.end());
    if (!rows[0]?.length) return setError("The file needs a header row.");
    setPicked({ name: f.name, bytes: f.size, file: f, headers: rows[0], sample: rows[1] ?? [] });
    setMapping(guessDirectoryMapping(rows[0]));
    if (!name) setName(f.name.replace(/\.(csv|tsv|txt)$/i, "").slice(0, 120));
  };

  const setTarget = (i: number, t: DirectoryTarget) =>
    setMapping((m) => {
      const next: DirectoryMapping = { ...m };
      // A field belongs to one column: the column that had it goes back to extra.
      if (t !== "extra" && t !== "ignore") for (const [k, v] of Object.entries(next)) if (v === t) next[k] = "extra";
      next[String(i)] = t;
      return next;
    });

  const upload = (path: string, token: string, file: File) =>
    new Promise<void>((resolve, reject) => {
      const { url, key } = supabaseEnv();
      const xhr = new XMLHttpRequest();
      const target = `${url.replace(/\/+$/, "")}/storage/v1/object/upload/sign/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(token)}`;
      xhr.open("PUT", target);
      xhr.setRequestHeader("apikey", key);
      xhr.setRequestHeader("x-upsert", "false");
      xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(uploadError(xhr.status, xhr.responseText))));
      xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
      const body = new FormData();
      body.append("cacheControl", "3600");
      // Typed as CSV whatever the browser says (Windows calls CSV files Excel files).
      body.append("", new Blob([file], { type: "text/csv" }), file.name);
      xhr.send(body);
    });

  const chooseLocal = (p: LocalPreview | null) => {
    setError(null);
    setOk(null);
    if (!p) return setPicked(null);
    if (!p.headers.length) return setError(p.kind === "csv" ? "The file needs a header row." : "That table has no columns.");
    setPicked({ name: p.filename, bytes: p.bytes, headers: p.headers, sample: p.sample[0] ?? [], local: p });
    setMapping(guessDirectoryMapping(p.headers));
    const fromDb = !!p.connection_id;
    if (!name) setName((fromDb ? (p.query ? "Query" : (p.table ?? "")) : p.filename.replace(/\.(csv|tsv|txt|sql|sqlite|sqlite3|db|xlsx|xlsm|json|ndjson|jsonl|parquet|dump|backup)$/i, "")).slice(0, 120));
  };

  const submit = async () => {
    if (!picked) return;
    setError(null);
    setOk(null);
    if (!mappingHasKey(mapping)) return setError("Map a column to Email or LinkedIn: people are matched by them.");
    setBusy(true);
    if (picked.local) {
      try {
        await localRpc("climbos_directory_import_local", {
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
        setOk("Import started. It runs in the background; its progress shows under Recent jobs.");
        setPicked(null);
        setName("");
        setSource("");
        setLicence("");
        setFileKey((k) => k + 1);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "The import didn't start.");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!picked.file) return setBusy(false);
    try {
      const ticket = await createDatasetUpload({ name, source, licence, filename: picked.name, bytes: picked.bytes });
      if ("error" in ticket) return setError(ticket.error);
      setProgress(0);
      await upload(ticket.path, ticket.token, picked.file);
      const started = await startDatasetImport({ id: ticket.id, mapping, headers: picked.headers, keepBlocked });
      if (started.error) return setError(started.error);
      setOk(started.ok ?? "Import started.");
      setPicked(null);
      setName("");
      setSource("");
      setLicence("");
      setFileKey((k) => k + 1);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {CLIMBOS_LOCAL ? (
          <LocalSourcePicker key={fileKey} disabled={busy} picked={picked?.local ?? null} onPicked={chooseLocal} />
        ) : (
        <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
          <p className="text-ui font-medium text-fg">CSV file</p>
          <FileDrop
            key={fileKey}
            accept=".csv,.tsv,.txt,text/csv"
            maxSize={MAX_BYTES}
            typeHint="CSV"
            compact
            disabled={busy}
            hint="Up to 250 MB. Save Excel files as CSV (UTF-8) first."
            onFiles={(files) => void choose(files[0])}
          />
        </div>
        )}
        <Field label="Dataset name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={inputClass} placeholder="e.g. US SaaS founders" disabled={busy} />
        </Field>
        <Field label="Where it came from" hint="Which sites or lists, and how it was collected.">
          <textarea value={source} onChange={(e) => setSource(e.target.value)} maxLength={2000} className={textareaClass} disabled={busy} />
        </Field>
        <Field label="Licence or terms" hint="The licence or terms the data was collected under.">
          <textarea value={licence} onChange={(e) => setLicence(e.target.value)} maxLength={2000} className={textareaClass} disabled={busy} />
        </Field>
      </div>

      {picked ? (
        <div className="flex flex-col gap-2">
          <p className="text-meta font-medium text-fg-2">
            Columns in {picked.local?.query ? "the query" : (picked.local?.table ?? picked.name)}
            {picked.local ? (picked.bytes ? ` (${sizeLabel(picked.bytes)})` : "") : ` (${(picked.bytes / 1_000_000).toFixed(1)} MB)`}. Columns left as &quot;Keep as extra&quot; are stored with each person.
          </p>
          <div className="overflow-x-auto rounded-control border border-line">
            <table className="w-full text-ui">
              <thead className="bg-surface-2 text-left text-meta text-fg-2">
                <tr>
                  <th className="px-3 py-2 font-medium">Column</th>
                  <th className="px-3 py-2 font-medium">First row</th>
                  <th className="px-3 py-2 font-medium">Use as</th>
                </tr>
              </thead>
              <tbody>
                {picked.headers.map((h, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="px-3 py-1.5">{h || `Column ${i + 1}`}</td>
                    <td className="max-w-56 truncate px-3 py-1.5 text-fg-2">{picked.sample[i] ?? ""}</td>
                    <td className="px-3 py-1.5">
                      <Select
                        value={mapping[String(i)] ?? "extra"}
                        onValueChange={(v) => setTarget(i, v as DirectoryTarget)}
                        options={TARGET_OPTIONS}
                        aria-label={`Use ${h || `column ${i + 1}`} as`}
                        disabled={busy}
                        className="min-w-40"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="flex items-start gap-2 text-ui text-fg-2">
            <Checkbox checked={keepBlocked} onCheckedChange={setKeepBlocked} className="mt-0.5" disabled={busy} />
            <span>
              Keep people in the EU, EEA, UK or Switzerland, marked as blocked (never shown to customers). Untick to leave them out of the
              database altogether: they are counted, not stored, which saves space.
            </span>
          </label>
        </div>
      ) : null}

      <ErrorText>{error}</ErrorText>
      {ok ? <p role="status" className="text-meta text-sage">{ok}</p> : null}
      <div className="flex items-center gap-3">
        <Button type="button" onClick={() => void submit()} disabled={!picked || busy || !name.trim()}>
          {busy ? (progress !== null && progress < 100 ? `Uploading… ${progress}%` : "Starting the import…") : CLIMBOS_LOCAL ? "Import" : "Upload and import"}
        </Button>
        {busy && picked?.local ? (
          <div className="w-48">
            <PendingProgress pending stages={["Checking the file", "Starting the import"]} expectedMs={1500} />
          </div>
        ) : null}
        {busy && progress !== null ? (
          <div className="h-1.5 w-48 overflow-hidden rounded-full bg-hover" aria-hidden>
            <div className="h-full bg-sage transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        ) : null}
      </div>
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
