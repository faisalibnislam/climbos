import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "../directory/duck";
import type { DirectoryMapping } from "@climbos/leads/directory";
import { lit, rows } from "../directory/duck";
import { short, type ImportTask } from "../directory/import";
import type { DirectoryModel } from "../directory/merged";
import { freeMailFromDefinition, planColumns, prepareLookups } from "../directory/normalise";
import { previewSource, type SourcePayload } from "../directory/sources";
import type { DbConnections } from "../directory/databases";
import type { DirectoryStore } from "../directory/store";
import { applyDataset, readSource, writeRejects, type DiffCounts } from "./diff";
import { fingerprintFile, fingerprintOfRows } from "./fingerprint";
import { audit, makeDataTask, Permanent, type DataJobContext, type DataJobDeps } from "./jobs";
import { datasetSourceFiles, lastRun, recordRun, rowHashSql, syncRuns } from "./runs";

// Re-importing and re-cleaning a dataset (docs/Plan.md 10.20), as jobs:
//   data_reimport  the same file (or a newer one, or the database again):
//                  an unchanged fingerprint means nothing to do; else read
//                  it and apply only the rows that were added, changed or
//                  removed (diff.ts), as the dataset's next version
//   data_reclean   the dataset's file or database read again with the
//                  current normaliser (and clean-up rules, once they land),
//                  every row replaced; when the file isn't on this Mac any
//                  more, its people are merged again from their source rows
// Both resumable from their checkpoint, with progress every 0.5 s.

export type ImportsDeps = DataJobDeps & { store: DirectoryStore; model: DirectoryModel; importTask: ImportTask; connections?: DbConnections; chunkBytes?: number };

type Dataset = { id: string; name: string; mapping: DirectoryMapping; headers: string[]; keep_blocked: boolean; status: string };

async function dataset(db: PGlite, id: string | null | undefined): Promise<Dataset> {
  const d = id ? (await db.query<Dataset>("select id, name, mapping, headers, keep_blocked, status from public.directory_datasets where id = $1", [id])).rows[0] : undefined;
  if (!d) throw new Permanent("This dataset was deleted.");
  return d;
}

/** Builds the normaliser's lookups (free-mail domains, the platform suppression list) on this connection. */
export async function prepareNormaliser(c: DuckDBConnection, db: PGlite): Promise<void> {
  const def = (await db.query<{ d: string }>("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d")).rows[0]?.d ?? "";
  const supps = (await db.query<{ value: string }>("select value from public.outreach_platform_suppressions")).rows.map((r) => r.value);
  await prepareLookups(c, freeMailFromDefinition(def), supps);
}

/** Where a dataset's last import read from (a file on this Mac or a saved database connection). */
export async function lastSource(db: PGlite, datasetId: string): Promise<SourcePayload | null> {
  const r = (
    await db.query<{ payload: Record<string, unknown> }>(
      `select payload from public.directory_jobs where dataset_id = $1 and status = 'done'
         and ((kind = 'directory_import' and coalesce(payload->>'data_child', '') = '') or kind = 'data_reimport')
        order by created_at desc limit 1`,
      [datasetId],
    )
  ).rows[0]?.payload;
  const src = r ? ((r.source ?? r) as SourcePayload) : null;
  if (src && (src.local_path || src.connection_id)) return src;
  // A restored dataset's jobs went with it: its recorded runs still say which file it came from.
  const run = (
    await db.query<{ file_path: string; format: string | null }>(
      "select file_path, format from public.data_import_runs where dataset_id = $1 and file_path is not null order by version desc limit 1",
      [datasetId],
    )
  ).rows[0];
  return run ? { local_path: run.file_path, format: (run.format ?? "csv") as SourcePayload["format"] } : null;
}

export const isDb = (p: SourcePayload) => p.format === "postgres" || p.format === "mysql";

/** Checks a file is still there with the dataset's columns. */
async function checkFile(store: DirectoryStore, file: string | null, source: SourcePayload, headers: string[]): Promise<void> {
  if (!file || !existsSync(file)) throw new Permanent(file ? `The file isn't there any more: ${file}` : "This dataset was uploaded, so there's no file to read again. Choose the file.");
  const pv = await previewSource(file, source.table ?? null, { duck: store.duck });
  const now = pv.headers.map(String);
  if (now.length !== headers.length || now.some((h, i) => h.trim().toLowerCase() !== (headers[i] ?? "").trim().toLowerCase()))
    throw new Permanent(`The file's columns changed (${now.slice(0, 6).join(", ")}${now.length > 6 ? ", …" : ""}). Import it as a new dataset to map them again.`);
}

export function makeReimportTask(deps: ImportsDeps) {
  return makeDataTask(
    deps,
    "data_reimport",
    async (ctx) => {
      const db = deps.pg.db;
      const store = deps.store;
      const ds = await dataset(db, ctx.job.dataset_id ?? (ctx.job.payload.dataset_id as string));
      const source = (ctx.job.payload.source ?? {}) as SourcePayload;
      const refresh = ctx.job.payload.refresh === true;
      const fromDb = isDb(source);
      const file = fromDb ? null : (source.local_path ?? null);
      const cp = ctx.checkpoint as { phase?: string; fp?: { fingerprint: string; bytes: number; mtime: string } | null };
      cp.phase ??= "check";
      const work = join(store.root, "imports", ctx.job.id);
      const headers = (ds.headers ?? []).map(String);
      const c = await store.duck.connect();
      try {
        if (cp.phase === "check") {
          ctx.stage("Checking the file", fromDb ? "Connecting to the database" : `Checking ${file ? basename(file) : "the file"}`, 1);
          await syncRuns(db, store);
          if (!fromDb) {
            await checkFile(store, file, source, headers);
            const fp = fingerprintFile(file!);
            const last = await lastRun(db, ds.id);
            if (ctx.job.payload.force !== true && last?.fingerprint === fp.fingerprint) {
              ctx.result.unchanged = true;
              await noteRefresh(db, ds.id, refresh, true, "No changes since the last import.");
              return `No changes: ${basename(file!)} is the same as at the last import.`;
            }
            cp.fp = fp;
          }
          cp.phase = "read";
          await ctx.save();
        }
        if (cp.phase === "read") {
          await prepareNormaliser(c, db);
          await c.run("set preserve_insertion_order = true");
          await readSource(ctx, c, deps, { source: file, payload: source, width: Math.max(headers.length, 1), plan: planColumns(ds.mapping ?? {}, headers), work, stageName: "Reading rows", from: 2, span: 38 });
          ctx.check();
          cp.phase = "apply";
          await ctx.save();
        }
        return await applyAndFinish(ctx, c, deps, ds, { work, kind: refresh ? "refresh" : "reimport", source, fingerprint: cp.fp ?? null, mode: ctx.job.payload.all === true ? "all" : "diff" });
      } finally {
        c.closeSync();
      }
    },
    {
      onFail: async (job, message) => {
        rmSync(join(deps.store.root, "imports", job.id), { recursive: true, force: true });
        if (job.payload.refresh === true && job.dataset_id) await noteRefresh(deps.pg.db, job.dataset_id, true, false, message);
      },
    },
  );
}

/**
 * data_reclean: the dataset's file or database read again, every row
 * through the current normaliser, its old rows replaced (people keep their
 * ids: the new rows find them through the key indexes). Without its file,
 * its people are merged again from their source rows with the current rules.
 */
export function makeRecleanTask(deps: ImportsDeps) {
  return makeDataTask(deps, "data_reclean", async (ctx) => {
    const db = deps.pg.db;
    const store = deps.store;
    const ds = await dataset(db, ctx.job.dataset_id ?? (ctx.job.payload.dataset_id as string));
    const cp = ctx.checkpoint as { phase?: string; source?: SourcePayload | null };
    if (!cp.phase) {
      const src = await lastSource(db, ds.id);
      const available = src && (isDb(src) ? !!src.connection_id : !!src.local_path && existsSync(src.local_path));
      cp.source = available ? src : null;
      cp.phase = available ? "read" : "merge";
      await ctx.save();
    }
    const work = join(store.root, "imports", ctx.job.id);
    const headers = (ds.headers ?? []).map(String);
    const c = await store.duck.connect();
    try {
      if (cp.phase === "merge") {
        // No file to read: merge the dataset's people again from their source rows and change rows.
        const files = datasetSourceFiles(deps.model, ds.id);
        if (!files.length) throw new Permanent("This dataset has no stored rows and its file isn't on this Mac. Re-import it from its file.");
        ctx.stage("Merging again", store.locked ? "Waiting for another change to the directory to finish" : "Finding the dataset's people", 5);
        const n = await store.withLock(async () => {
          const ids = (
            await rows<{ id: number }>(c, `select distinct person_id as id from read_parquet([${files.map(lit).join(", ")}], union_by_name = true) where dataset_id = ${lit(ds.id)} and person_id is not null`)
          ).map((r) => Number(r.id));
          for (let i = 0; i < ids.length; i += 50_000) {
            ctx.check();
            await deps.model.recompute(c, ids.slice(i, i + 50_000));
            ctx.stage("Merging again", `${short(Math.min(ids.length, i + 50_000))} of ${short(ids.length)} people`, 5 + 90 * (Math.min(ids.length, i + 50_000) / Math.max(1, ids.length)));
          }
          return ids.length;
        });
        ctx.result.people_updated = n;
        await audit(deps.pg, ctx.job.requested_by, "admin.data_dataset_recleaned", "directory_dataset", ds.id, { job_id: ctx.job.id, merged_only: true, people: n });
        return `${short(n)} people merged again with the current rules. Its file isn't on this Mac, so its rows weren't normalised again; re-import the file for that.`;
      }
      const source = cp.source!;
      const file = isDb(source) ? null : (source.local_path ?? null);
      if (cp.phase === "read") {
        if (file) await checkFile(store, file, source, headers);
        await prepareNormaliser(c, db);
        await c.run("set preserve_insertion_order = true");
        await readSource(ctx, c, deps, { source: file, payload: source, width: Math.max(headers.length, 1), plan: planColumns(ds.mapping ?? {}, headers), work, stageName: "Cleaning rows", from: 2, span: 38 });
        ctx.check();
        cp.phase = "apply";
        await ctx.save();
      }
      const last = await lastRun(db, ds.id);
      return await applyAndFinish(ctx, c, deps, ds, { work, kind: "reclean", source, fingerprint: null, keepFingerprint: last?.fingerprint ?? null, mode: "all" });
    } finally {
      c.closeSync();
    }
  });
}

async function applyAndFinish(
  ctx: DataJobContext,
  c: DuckDBConnection,
  deps: ImportsDeps,
  ds: Dataset,
  o: { work: string; kind: "reimport" | "refresh" | "reclean"; source: SourcePayload; fingerprint: { fingerprint: string; bytes: number; mtime: string } | null; keepFingerprint?: string | null; mode: "diff" | "all" },
): Promise<string> {
  const db = deps.pg.db;
  const store = deps.store;
  const cp = ctx.checkpoint as { phase?: string; counts?: DiffCounts; before?: { imported: number; merged: number } };
  if (cp.phase === "apply") {
    // The dataset's counts before the child import overwrites them with its own.
    cp.before ??= (await db.query<{ imported: number; merged: number }>("select rows_imported as imported, rows_merged as merged from public.directory_datasets where id = $1", [ds.id])).rows[0] ?? { imported: 0, merged: 0 };
    cp.counts = await applyDataset(ctx, c, deps, { datasetId: ds.id, keepBlocked: ds.keep_blocked, headers: (ds.headers ?? []).map(String), work: o.work, mode: o.mode, from: 40, span: 55 });
    const n = cp.counts;
    if (o.mode === "diff" && !n.rows_added && !n.rows_changed && !n.rows_removed) {
      ctx.result.unchanged = true;
      if (o.kind === "refresh") await noteRefresh(db, ds.id, true, true, "No changes since the last import.");
      rmSync(o.work, { recursive: true, force: true });
      return "No changes: every row is the same as at the last import.";
    }
    ctx.history.push(`${short(n.rows_added)} rows added, ${short(n.rows_changed)} changed, ${short(n.rows_removed)} removed, ${short(n.rows_unchanged)} unchanged`);
    cp.phase = "finish";
    await ctx.save();
  }
  const n = cp.counts ?? ({} as DiffCounts);
  ctx.stage("Finishing", "Saving the rejects file", 96);
  n.rejected = await writeRejects(c, o.work, join(store.root, "rejects", `${ds.id}.csv`));
  ctx.stage("Finishing", "Updating the dataset", 98);
  await db.query(
    `update public.directory_datasets set status = 'ready', error = null, imported_at = now(), rows_read = $2, rows_invalid = $3, rows_suppressed = $4,
       rows_blocked = $5, rows_imported = $6, rows_merged = $7, updated_at = now() where id = $1`,
    [ds.id, Math.min(n.rows_total + n.invalid + n.suppressed, 2_147_483_647), n.invalid ?? 0, n.suppressed ?? 0, n.blocked ?? 0, (cp.before?.imported ?? 0) + (n.people_added ?? 0), cp.before?.merged ?? 0],
  );
  let fp = o.fingerprint?.fingerprint ?? o.keepFingerprint ?? null;
  if (!fp && isDb(o.source)) {
    const [h] = await rows<{ h: string }>(c, `select md5(string_agg(${rowHashSql("", false, true)}, '' order by ord)) as h from read_parquet(${lit(join(o.work, "stage-*.parquet"))}) where reason is null`);
    fp = fingerprintOfRows(h?.h ?? "");
  }
  const local = o.source.local_path ?? null;
  await recordRun(db, {
    datasetId: ds.id,
    kind: o.kind,
    jobId: ctx.job.id,
    format: o.source.format ?? null,
    fileName: local ? basename(local) : isDb(o.source) ? (o.source.query ? "Custom query" : (o.source.db_table?.name ?? null)) : null,
    filePath: local,
    fileBytes: o.fingerprint?.bytes ?? null,
    fileMtime: o.fingerprint?.mtime ?? null,
    fingerprint: fp,
    rowsTotal: n.rows_total ?? 0,
    counts: {
      read: n.rows_total ?? 0,
      added: n.people_added ?? 0,
      updated: n.people_updated ?? 0,
      removed: n.people_removed ?? 0,
      rows_added: n.rows_added ?? 0,
      rows_changed: n.rows_changed ?? 0,
      rows_removed: n.rows_removed ?? 0,
      unchanged: n.rows_unchanged ?? 0,
      rejected: n.rejected ?? 0,
      blocked: n.blocked ?? 0,
      suppressed: n.suppressed ?? 0,
      invalid: n.invalid ?? 0,
    },
    importedBy: ctx.job.requested_by,
    startedAt: ctx.job.started_at,
  });
  const line =
    o.kind === "reclean"
      ? `${short(n.rows_total ?? 0)} rows cleaned again: ${short(n.people_added ?? 0)} new people, ${short(n.people_removed ?? 0)} removed`
      : `${short(n.rows_added ?? 0)} rows added, ${short(n.rows_changed ?? 0)} changed, ${short(n.rows_removed ?? 0)} removed (${short(n.people_added ?? 0)} new people, ${short(n.people_removed ?? 0)} removed)`;
  if (o.kind === "refresh") await noteRefresh(db, ds.id, true, true, line);
  await audit(deps.pg, ctx.job.requested_by, o.kind === "reclean" ? "admin.data_dataset_recleaned" : "admin.data_dataset_reimported", "directory_dataset", ds.id, { job_id: ctx.job.id, kind: o.kind, ...n });
  Object.assign(ctx.result, n);
  rmSync(o.work, { recursive: true, force: true });
  return line;
}

/** Records a database refresh's last run on the dataset (Admin › Data › Imports shows it). */
export async function noteRefresh(db: PGlite, datasetId: string, refresh: boolean, ok: boolean, result: string): Promise<void> {
  if (!refresh) return;
  await db.query(
    `insert into public.data_dataset_meta (dataset_id, refresh_last_at, refresh_last_ok, refresh_last_result, updated_at) values ($1, now(), $2, left($3, 1000), now())
     on conflict (dataset_id) do update set refresh_last_at = now(), refresh_last_ok = $2, refresh_last_result = left($3, 1000), updated_at = now()`,
    [datasetId, ok, result],
  );
}
