"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Banner, Button, Checkbox, Disclosure, Section, Segmented, Switch, toast, Tooltip } from "@/components/ui";
import { bytes, dataRpc, LoadError, Loading, num, RunningJobs, useData, useDataJobs, useStart, when } from "../data/data-ui";

// Admin › Directory › Export (the Mac app; owner, 2026-12-06): choose datasets,
// the merged people and companies, a format, and where the one file goes (the
// system's Save panel). The engine's climbos_data_dir_export_* calls
// (apps/mac/src-tauri/src/data/dir_export.rs) check the role, Excel's limit and
// the disk, and write the file as a data job with a live bar and Stop.

export const EXPORT_KIND = "data_dir_export";

type Col = { name: string; provenance: boolean };
type Dataset = { id: string; name: string; source: string | null; rows: number; bytes: number; kept: boolean };
type Recent = { job_id: string; file: string | null; path: string; exists: boolean; rows: number | null; bytes: number | null; format: string | null; finished_at: string | null };
export type ExportOptions = {
  role: "owner" | "admin";
  people: { rows: number; bytes: number };
  companies: { rows: number } | null;
  datasets: Dataset[];
  columns: Record<"people" | "dataset" | "companies", Col[]>;
  limits: { excel_sheet_rows: number; excel_max_rows: number };
  recent: Recent[];
};
type Estimate = {
  rows: number;
  bytes: number;
  need_bytes: number;
  excel: { ok: boolean; reason: string | null; sheets: number };
  suggested: Format;
};
export type Format = "csv" | "xlsx" | "sql" | "parquet" | "jsonl";
type Kind = "people" | "dataset" | "companies";

export const FORMATS: { value: Format; label: string; about: string }[] = [
  { value: "csv", label: "CSV", about: "One UTF-8 file; a dataset column when you choose several" },
  { value: "xlsx", label: "Excel", about: "One sheet per dataset, split into numbered sheets past a million rows" },
  { value: "sql", label: "SQL", about: "PostgreSQL: one table per dataset, loaded with COPY (fast, small)" },
  { value: "parquet", label: "Parquet", about: "Smallest and typed; a dataset column when you choose several" },
  { value: "jsonl", label: "JSON Lines", about: "One JSON object per line; a dataset column when you choose several" },
];
const ZIPPABLE: Format[] = ["csv", "sql", "jsonl"];

const WORDS: Record<string, string> = { id: "Id", linkedin_url: "LinkedIn", geo: "Geo location", src_tok: "Source token", prov: "Where each value came from", tok: "Source token", dataset_ids: "Datasets", merged_ids: "Merged records", merged_keys: "Merged companies", person_id: "Person id", row: "Row in the file", imported_at: "Imported" };
/** "full_name" → "Full name". */
export function colLabel(name: string): string {
  if (WORDS[name]) return WORDS[name];
  const t = name.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const kindOf = (key: string): Kind => (key === "people" ? "people" : key === "companies" ? "companies" : "dataset");

export function DirectoryExport() {
  const { data, error, reload } = useData<ExportOptions>("climbos_data_dir_export_options");
  const { jobs, kick } = useDataJobs((j) => {
    if (j.kind === EXPORT_KIND) void reload();
  });
  const { start, busy } = useStart(kick);
  if (error) return <LoadError message={error} retry={() => void reload()} />;
  if (!data) return <Loading stages={["Reading the datasets", "Counting rows"]} />;
  return (
    <div className="flex flex-col gap-4">
      <ExportForm data={data} start={start} busy={busy} />
      <RunningJobs jobs={jobs} kick={kick} filter={(j) => j.kind === EXPORT_KIND} />
      <RecentExports recent={data.recent} />
    </div>
  );
}

function ExportForm({ data, start, busy }: { data: ExportOptions; start: (name: string, args?: Record<string, unknown>) => Promise<{ job_id?: string; cancelled?: boolean } | null>; busy: string | null }) {
  const [parts, setParts] = useState<string[]>(["people"]);
  const [format, setFormat] = useState<Format>("csv");
  const touched = useRef(false);
  const [zip, setZip] = useState(false);
  const [provenance, setProvenance] = useState(false);
  // Columns left out, per kind (all in by default).
  const [off, setOff] = useState<Record<Kind, string[]>>({ people: [], dataset: [], companies: [] });
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);

  const kinds = useMemo(() => Array.from(new Set(parts.map(kindOf))), [parts]);
  const columns = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const k of kinds) out[k] = data.columns[k].filter((c) => (provenance || !c.provenance) && !off[k].includes(c.name)).map((c) => c.name);
    return out;
  }, [kinds, data.columns, provenance, off]);
  const args = useMemo(() => ({ parts, format, zip: zip && ZIPPABLE.includes(format), provenance, columns }), [parts, format, zip, provenance, columns]);
  const key = JSON.stringify({ parts, columns, provenance, zip: args.zip, format });

  useEffect(() => {
    if (!parts.length) return;
    let live = true;
    const t = setTimeout(() => {
      setEstimating(true);
      dataRpc<Estimate>("climbos_data_dir_export_estimate", JSON.parse(key) as Record<string, unknown>)
        .then((e) => {
          if (!live) return;
          setEstimate(e);
          setEstimateError(null);
          if (!touched.current) setFormat(e.suggested);
        })
        .catch((e) => live && setEstimateError(e instanceof Error ? e.message : String(e)))
        .finally(() => live && setEstimating(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, parts.length]);

  const shown = parts.length ? estimate : null;
  const excelOff = !!shown && !shown.excel.ok;
  const chosenFormat: Format = excelOff && format === "xlsx" ? "csv" : format;
  const toggle = (k: string, on: boolean) => setParts((p) => (on ? [...p, k] : p.filter((x) => x !== k)));
  const allDatasets = data.datasets.length > 0 && data.datasets.every((d) => parts.includes(d.id));

  return (
    <Section card title="Export the Directory" description="One file of the datasets you choose. Hidden people are always left out.">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-ui font-medium">What goes in</h3>
            {data.datasets.length ? (
              <Button variant="ghost" size="sm" onClick={() => setParts((p) => (allDatasets ? p.filter((x) => !data.datasets.some((d) => d.id === x)) : Array.from(new Set([...p, ...data.datasets.map((d) => d.id)]))))}>
                {allDatasets ? "Clear datasets" : "Select every dataset"}
              </Button>
            ) : null}
          </div>
          <ul className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto rounded-card border border-line">
            <PartRow label="All people (merged)" about="One row per person, best value of each field" rows={data.people.rows} size={data.people.bytes} checked={parts.includes("people")} onChange={(on) => toggle("people", on)} />
            {data.companies ? <PartRow label="Companies (merged)" about="One row per company" rows={data.companies.rows} checked={parts.includes("companies")} onChange={(on) => toggle("companies", on)} /> : null}
            {data.datasets.map((d) => (
              <PartRow
                key={d.id}
                label={d.name}
                about={d.kept ? (d.source ?? "Rows as imported and cleaned") : "Rows rebuilt from the merged records (the file's rows weren't kept)"}
                rows={d.rows}
                size={d.kept ? d.bytes : undefined}
                checked={parts.includes(d.id)}
                onChange={(on) => toggle(d.id, on)}
              />
            ))}
          </ul>
          <p className="truncate text-meta text-fg-2">Company-only datasets are in Companies (merged).</p>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-ui font-medium">Format</h3>
          <Segmented
            aria-label="Format"
            options={FORMATS.map((f) => ({ value: f.value, label: f.label, disabled: f.value === "xlsx" && excelOff }))}
            value={chosenFormat}
            onValueChange={(v) => {
              touched.current = true;
              setFormat(v as Format);
            }}
          />
          <p className="truncate text-meta text-fg-2">{FORMATS.find((f) => f.value === chosenFormat)?.about}</p>
          {excelOff && shown?.excel.reason ? <p className="text-meta text-fg-2">{shown.excel.reason}</p> : null}
          {ZIPPABLE.includes(chosenFormat) ? <Switch checked={zip} onCheckedChange={setZip} label="Pack into a .zip" description="About a quarter of the size" /> : null}
          <Switch checked={provenance} onCheckedChange={setProvenance} label="Include where values came from" description="Source datasets, tokens and merged records" />
          {kinds.length ? (
            <Disclosure summary={<span className="text-ui">Columns</span>} className="rounded-card border border-line px-3 py-2">
              <div className="flex flex-col gap-3 pt-2">
                {kinds.map((k) => (
                  <div key={k} className="flex flex-col gap-1.5">
                    <p className="text-meta font-medium text-fg-2">{k === "people" ? "All people (merged)" : k === "companies" ? "Companies (merged)" : "Datasets"}</p>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
                      {data.columns[k]
                        .filter((c) => provenance || !c.provenance)
                        .map((c) => (
                          <Checkbox
                            key={c.name}
                            label={colLabel(c.name)}
                            checked={!off[k].includes(c.name)}
                            onCheckedChange={(on) => setOff((o) => ({ ...o, [k]: on ? o[k].filter((x) => x !== c.name) : [...o[k], c.name] }))}
                          />
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            </Disclosure>
          ) : null}
        </div>
      </div>

      {estimateError ? <Banner tone="bad">{estimateError}</Banner> : null}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <Button
          disabled={!parts.length || (chosenFormat === "xlsx" && excelOff)}
          pending={busy === "climbos_data_dir_export"}
          onClick={async () => {
            const r = await start("climbos_data_dir_export", { ...args, format: chosenFormat, zip: args.zip && ZIPPABLE.includes(chosenFormat) });
            if (r?.job_id) toast("Export started", { description: "The bar below shows how it's going.", tone: "success" });
          }}
        >
          Export…
        </Button>
        <span className="tnum min-w-0 truncate text-meta text-fg-2">
          {!parts.length ? "Choose at least one thing to export." : shown ? `Up to ${num(shown.rows)} rows · about ${bytes(shown.bytes)} · needs about ${bytes(shown.need_bytes)} free while writing` : null}
        </span>
      </div>
      {estimating && !shown ? <Loading stages={["Working out the size"]} expectedMs={1500} /> : null}
    </Section>
  );
}

function PartRow({ label, about, rows, size, checked, onChange }: { label: string; about: string; rows: number; size?: number; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <Checkbox aria-label={label} checked={checked} onCheckedChange={onChange} />
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onChange(!checked)}>
        <span className="block truncate text-ui">{label}</span>
        <span className="block truncate text-meta text-fg-2">{about}</span>
      </button>
      <span className="tnum shrink-0 text-right text-meta text-fg-2">
        {num(rows)} rows{size ? ` · ${bytes(size)}` : ""}
      </span>
    </li>
  );
}

function RecentExports({ recent }: { recent: Recent[] }) {
  const [revealing, setRevealing] = useState<string | null>(null);
  if (!recent.length) return null;
  return (
    <Section card flush title="Recent exports">
      <ul className="divide-y divide-line">
        {recent.map((x) => (
          <li key={x.job_id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui">{x.file ?? "Export"}</p>
              <p className="tnum truncate text-meta text-fg-2">
                {when(x.finished_at)} · {num(x.rows ?? 0)} rows · {bytes(x.bytes)}
                {x.format ? ` · ${FORMATS.find((f) => f.value === x.format)?.label ?? x.format}` : ""}
              </p>
            </div>
            {x.exists ? (
              <Button
                variant="ghost"
                size="sm"
                pending={revealing === x.job_id}
                onClick={async () => {
                  setRevealing(x.job_id);
                  try {
                    await dataRpc("climbos_data_dir_export_reveal", { job_id: x.job_id });
                  } catch (e) {
                    toast("Couldn't show it", { description: e instanceof Error ? e.message : String(e), tone: "error" });
                  } finally {
                    setRevealing(null);
                  }
                }}
              >
                Reveal in Finder
              </Button>
            ) : (
              <Tooltip content="The file was moved or deleted" className="inline-flex">
                <span className="text-meta text-fg-2">Not there any more</span>
              </Tooltip>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
