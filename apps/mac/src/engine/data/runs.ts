import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { MERGE_FIELDS } from "../directory/model";
import type { DirectoryModel } from "../directory/merged";
import type { SourcePayload } from "../directory/sources";
import type { DirectoryStore } from "../directory/store";
import { fingerprintFile } from "./fingerprint";

// The history of each dataset's imports (data_import_runs), and the helpers
// that compare a file's rows with the dataset's source rows.
//
// Source rows are the merged-records layer's (directory/merged.ts): every
// imported row, normalised, under <directory>/source/ds=<dataset>/<job>.parquet
// with the person it went to. Admin › Data doesn't keep a copy of its own:
// re-imports compare rows by a hash of their normalised fields, and every
// removal goes through DirectoryModel.recompute() so merged records and their
// provenance stay right.

export type RunRecord = {
  datasetId: string;
  kind: "import" | "reimport" | "reclean" | "restore" | "refresh";
  jobId: string | null;
  format?: string | null;
  fileName?: string | null;
  filePath?: string | null;
  fileBytes?: number | null;
  fileMtime?: string | null;
  fingerprint?: string | null;
  rowsTotal: number;
  counts: Record<string, number>;
  status?: "done" | "unchanged" | "failed";
  error?: string | null;
  importedBy: string | null;
  startedAt: string | null;
  finishedAt?: string | null;
};

/** Records one import of a dataset (once per job) as the dataset's next version. */
export async function recordRun(db: PGlite, r: RunRecord): Promise<void> {
  await db.query(
    `insert into public.data_import_runs (dataset_id, version, kind, job_id, format, file_name, file_path, file_bytes, file_mtime, fingerprint,
       rows_total, counts, status, error, imported_by, started_at, finished_at)
     select $1, coalesce((select max(version) from public.data_import_runs where dataset_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10, $11::jsonb, $12, $13, $14, coalesce($15::timestamptz, now()), coalesce($16::timestamptz, now())
     where $3::uuid is null or not exists (select 1 from public.data_import_runs where job_id = $3::uuid)`,
    [
      r.datasetId, r.kind, r.jobId, r.format ?? null, r.fileName?.slice(0, 300) ?? null, r.filePath?.slice(0, 4096) ?? null, r.fileBytes ?? null, r.fileMtime ?? null,
      r.fingerprint ?? null, r.rowsTotal, JSON.stringify(r.counts), r.status ?? "done", r.error ?? null, r.importedBy, r.startedAt, r.finishedAt ?? null,
    ],
  );
}

/** The latest recorded run of a dataset. */
export async function lastRun(db: PGlite, datasetId: string) {
  return (
    await db.query<{ version: number; fingerprint: string | null; file_path: string | null; file_name: string | null; format: string | null }>(
      "select version, fingerprint, file_path, file_name, format from public.data_import_runs where dataset_id = $1 order by version desc limit 1",
      [datasetId],
    )
  ).rows[0];
}

const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/**
 * Records the finished directory_import jobs (Admin › Directory's imports)
 * that have no run yet, with the file's fingerprint. Called every few
 * seconds and before anything reads the history. A file changed after its
 * import finished gets no fingerprint (a re-import then compares rows).
 */
export async function syncRuns(db: PGlite, store: DirectoryStore): Promise<number> {
  const jobs = (
    await db.query<{ id: string; dataset_id: string; payload: SourcePayload; result: Record<string, unknown> | null; requested_by: string | null; started_at: string | null; finished_at: string | null; filename: string | null }>(
      `select j.id, j.dataset_id, j.payload, j.result, j.requested_by, j.started_at::text, j.finished_at::text, d.filename
         from public.directory_jobs j join public.directory_datasets d on d.id = j.dataset_id
        where j.kind = 'directory_import' and j.status = 'done' and coalesce(j.payload->>'data_child', '') = ''
          and not exists (select 1 from public.data_import_runs r where r.job_id = j.id)
        order by j.finished_at limit 50`,
    )
  ).rows;
  for (const j of jobs) {
    const p = j.payload ?? {};
    const local = typeof p.local_path === "string" ? p.local_path : null;
    const fromDb = p.format === "postgres" || p.format === "mysql";
    let fp: { fingerprint: string | null; bytes: number | null; mtime: string | null } = { fingerprint: null, bytes: null, mtime: null };
    if (local && existsSync(local)) {
      const f = fingerprintFile(local);
      const changedSince = j.finished_at && Date.parse(f.mtime) > Date.parse(j.finished_at);
      fp = { fingerprint: changedSince ? null : f.fingerprint, bytes: f.bytes, mtime: f.mtime };
    }
    const r = j.result ?? {};
    const rejects = join(store.root, "rejects", `${j.dataset_id}.csv`);
    await recordRun(db, {
      datasetId: j.dataset_id,
      kind: "import",
      jobId: j.id,
      format: p.format ?? "csv",
      fileName: fromDb ? (p.query ? "Custom query" : (p.db_table?.name ?? p.table ?? null)) : local ? basename(local) : j.filename,
      filePath: local,
      fileBytes: fp.bytes ?? (local && existsSync(local) ? statSync(local).size : null),
      fileMtime: fp.mtime,
      fingerprint: fp.fingerprint,
      rowsTotal: n0(r.rows_read),
      counts: {
        read: n0(r.rows_read),
        added: n0(r.inserted),
        updated: 0,
        duplicate: n0(r.merged),
        rejected: existsSync(rejects) ? n0(r.invalid) + n0(r.suppressed) : 0,
        blocked: n0(r.blocked),
        suppressed: n0(r.suppressed),
        invalid: n0(r.invalid),
      },
      importedBy: j.requested_by,
      startedAt: j.started_at,
      finishedAt: j.finished_at,
    });
  }
  return jobs.length;
}

/** The fields a row's hash covers: every merged field the import keeps (email_status comes from checks, not the file). */
export const HASH_FIELDS = MERGE_FIELDS.filter((f) => f !== "email_status");

/**
 * md5 of a normalised row; with `hideBlocked`, a region-blocked row's fields count as empty, as the import stores them.
 * `staged`: a staged row (normalise.ts output), whose seniority and department include the title's reading; the
 * stored source row keeps only what a seniority or department column said (seniority_column, department_column).
 */
export function rowHashSql(alias: string, hideBlocked = false, staged = false): string {
  const a = alias ? `${alias}.` : "";
  const col = (f: string) => (staged && (f === "seniority" || f === "department") ? `${f}_column` : f);
  const v = (f: string) => (hideBlocked ? `case when not ${a}region_blocked then ${a}${col(f)} end` : `${a}${col(f)}`);
  return `md5(concat_ws(chr(31), ${[...HASH_FIELDS, "extra"].map((f) => `coalesce(${v(f)}, chr(30))`).join(", ")}, ${a}region_blocked::varchar))`;
}

/** The person key of a normalised (staged) row, as the import resolves it. */
export const STAGE_KEY = "case when reason is null then (case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url end) end";

/** The folder of a dataset's source rows. */
export const datasetSourceDir = (model: DirectoryModel, datasetId: string) => join(model.sourceRoot, `ds=${datasetId}`);

/** Every source file holding rows of this dataset (its own folder, plus the one-off "legacy" file of a directory imported before source rows). */
export function datasetSourceFiles(model: DirectoryModel, datasetId: string): string[] {
  const own = datasetSourceDir(model, datasetId);
  return model.sourceFiles().filter((f) => f.startsWith(`${own}/`) || f.includes(`${join("", "ds=legacy")}/`));
}
