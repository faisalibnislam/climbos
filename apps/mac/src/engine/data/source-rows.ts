import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows } from "../directory/duck";
import type { ImportFinished, ImportHooks } from "../directory/import";
import type { DirectoryStore } from "../directory/store";
import { fingerprintFile, fingerprintOfRows } from "./fingerprint";

// Each dataset's rows as they arrived (docs/Plan.md 10.17 layer 1, 10.20):
// <directory>/sources/<dataset id>/rows.parquet with
//   ord       the row's place in the file
//   row_hash  md5 of the row's text (re-imports compare these)
//   k         the person it became ('e:' + email or 'l:' + LinkedIn URL; null for a rejected row)
//   c0..cN    the columns as text, as read
// Written by the first import (hooks below) and replaced by each re-import
// or re-clean. Re-imports apply only the rows whose hash changed; re-cleaning
// runs the current normaliser over these rows.

export const sourcesRoot = (store: DirectoryStore) => join(store.root, "sources");
export const sourceDir = (store: DirectoryStore, datasetId: string) => join(sourcesRoot(store), datasetId);
export const sourceFile = (store: DirectoryStore, datasetId: string) => join(sourceDir(store, datasetId), "rows.parquet");

/** The columns c0..c<width-1>. */
export const colList = (width: number) => Array.from({ length: Math.max(1, width) }, (_, i) => `c${i}`).join(", ");

/** md5 of a raw row's columns (a null differs from an empty string). */
export const rowHashSql = (width: number) =>
  `md5(concat_ws(chr(31), ${Array.from({ length: Math.max(1, width) }, (_, i) => `coalesce(c${i}, chr(30))`).join(", ")}))`;

/** The person key of a normalised (staged) row, as the merge uses it. */
export const STAGE_KEY = "case when reason is null then (case when email is not null then 'e:' || email else 'l:' || linkedin_url end) end";

/** The person key of a stored person (columns of `alias` when given). */
export const personKey = (alias = "") => {
  const a = alias ? `${alias}.` : "";
  return `case when ${a}email is not null then 'e:' || ${a}email else 'l:' || ${a}linkedin_url end`;
};
export const PERSON_KEY = personKey();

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
};

/** Records one import of a dataset (once per job) as the dataset's next version. */
export async function recordRun(db: PGlite, r: RunRecord): Promise<void> {
  await db.query(
    `insert into public.data_import_runs (dataset_id, version, kind, job_id, format, file_name, file_path, file_bytes, file_mtime, fingerprint,
       rows_total, counts, status, error, imported_by, started_at, finished_at)
     select $1, coalesce((select max(version) from public.data_import_runs where dataset_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10, $11::jsonb, $12, $13, $14, coalesce($15::timestamptz, now()), now()
     where $3::uuid is null or not exists (select 1 from public.data_import_runs where job_id = $3::uuid)`,
    [
      r.datasetId, r.kind, r.jobId, r.format ?? null, r.fileName?.slice(0, 300) ?? null, r.filePath?.slice(0, 4096) ?? null, r.fileBytes ?? null, r.fileMtime ?? null,
      r.fingerprint ?? null, r.rowsTotal, JSON.stringify(r.counts), r.status ?? "done", r.error ?? null, r.importedBy, r.startedAt,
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

/** Writes the source rows of `srcGlob` (ord, row_hash, c*) joined to their keys from `stageGlob` to the dataset's rows.parquet, atomically. */
export async function saveSourceRows(c: DuckDBConnection, store: DirectoryStore, datasetId: string, srcGlob: string, stageGlob: string): Promise<number> {
  const dir = sourceDir(store, datasetId);
  mkdirSync(dir, { recursive: true });
  const out = join(dir, "rows.parquet");
  await c.run(
    `copy (select s.*, st.k from read_parquet(${lit(srcGlob)}, union_by_name = true) s
       left join (select ord, ${STAGE_KEY} as k from read_parquet(${lit(stageGlob)})) st using (ord) order by s.ord)
     to ${lit(`${out}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`,
  );
  renameSync(`${out}.tmp`, out);
  const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(out)})`);
  return n?.n ?? 0;
}

/** The import hooks that keep source rows and record the run. */
export function sourceRowHooks(db: PGlite, store: DirectoryStore): ImportHooks {
  return {
    onChunk: async (c, { view, width, file }) => {
      await c.run(`copy (select ord, ${rowHashSql(width)} as row_hash, ${colList(width)} from ${view}) to ${lit(file)} (format parquet, compression zstd)`);
    },
    onFinish: async (c, done) => {
      await keepImported(c, db, store, done);
    },
  };
}

async function keepImported(c: DuckDBConnection, db: PGlite, store: DirectoryStore, done: ImportFinished): Promise<void> {
  const has = (prefix: string) => readdirSync(done.work).some((f) => f.startsWith(prefix) && f.endsWith(".parquet"));
  let total = done.counts.rows_read;
  let fp: { fingerprint: string | null; bytes: number | null; mtime: string | null } = { fingerprint: null, bytes: null, mtime: null };
  if (has("src-") && has("stage-")) {
    total = await saveSourceRows(c, store, done.datasetId, join(done.work, "src-*.parquet"), join(done.work, "stage-*.parquet"));
    if (!done.source) {
      const [h] = await rows<{ h: string }>(c, `select md5(string_agg(row_hash, '' order by ord)) as h from read_parquet(${lit(sourceFile(store, done.datasetId))})`);
      fp = { fingerprint: fingerprintOfRows(h?.h ?? ""), bytes: null, mtime: null };
    }
  }
  if (done.source && existsSync(done.source)) {
    const f = fingerprintFile(done.source);
    fp = { fingerprint: f.fingerprint, bytes: f.bytes, mtime: f.mtime };
  }
  const p = done.payload;
  const fromDb = p.format === "postgres" || p.format === "mysql";
  const local = typeof p.local_path === "string" ? p.local_path : null;
  await recordRun(db, {
    datasetId: done.datasetId,
    kind: "import",
    jobId: done.jobId,
    format: p.format ?? "csv",
    fileName: fromDb ? (p.query ? "Custom query" : (p.db_table?.name ?? p.table ?? null)) : local ? basename(local) : done.source ? basename(done.source) : null,
    filePath: local,
    fileBytes: fp.bytes ?? (done.source && existsSync(done.source) ? statSync(done.source).size : null),
    fileMtime: fp.mtime,
    fingerprint: fp.fingerprint,
    rowsTotal: total,
    counts: {
      read: done.counts.rows_read,
      added: done.counts.inserted,
      updated: 0,
      duplicate: done.counts.merged,
      rejected: done.counts.rejected,
      blocked: done.counts.blocked,
      suppressed: done.counts.suppressed,
      invalid: done.counts.invalid,
    },
    importedBy: done.requestedBy,
    startedAt: done.startedAt,
  });
}

/** Removes a dataset's source rows (after it's deleted for good). */
export function dropSourceRows(store: DirectoryStore, datasetId: string): void {
  rmSync(sourceDir(store, datasetId), { recursive: true, force: true });
}
