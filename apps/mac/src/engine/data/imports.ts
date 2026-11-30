import { existsSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { DirectoryMapping } from "@climbos/leads/directory";
import { short } from "../directory/import";
import { freeMailFromDefinition, planColumns, prepareLookups } from "../directory/normalise";
import { previewSource, type SourcePayload } from "../directory/sources";
import type { DbConnections } from "../directory/databases";
import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { applyDataset, normaliseStored, readSource, removedIds, sameRows, writeRejects, type DiffCounts } from "./diff";
import { fingerprintFile, fingerprintOfRows } from "./fingerprint";
import { audit, makeDataTask, Permanent, type DataJobContext, type DataJobDeps } from "./jobs";
import { lastRun, recordRun, saveSourceRows, sourceFile } from "./source-rows";
import { lit, rows } from "../directory/duck";

// Re-importing and re-cleaning a dataset (docs/Plan.md 10.20), as jobs:
//   data_reimport  the same file (or a newer one, or the database again):
//                  unchanged fingerprint -> nothing to do; else read it, and
//                  apply only the rows that were added, changed or removed
//                  (diff.ts), as the dataset's next version
//   data_reclean   the dataset's stored source rows through the current
//                  normaliser (the clean-up rules hook in here once they land)
// Both: resumable from their checkpoint, progress every 0.5 s.

export type ImportsDeps = DataJobDeps & { store: DirectoryStore; connections?: DbConnections; chunkBytes?: number };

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
      `select payload from public.directory_jobs where dataset_id = $1 and (kind = 'directory_import' or kind = 'data_reimport') and status = 'done'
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

export function makeReimportTask(deps: ImportsDeps) {
  return makeDataTask(deps, "data_reimport", async (ctx) => {
    const db = deps.pg.db;
    const store = deps.store;
    const ds = await dataset(db, ctx.job.dataset_id ?? (ctx.job.payload.dataset_id as string));
    const source = (ctx.job.payload.source ?? {}) as SourcePayload;
    const refresh = ctx.job.payload.refresh === true;
    const fromDb = isDb(source);
    const file = fromDb ? null : (source.local_path ?? null);
    const cp = ctx.checkpoint as { phase?: string; fp?: { fingerprint: string; bytes: number; mtime: string } | null; counts?: DiffCounts };
    cp.phase ??= "check";
    const work = join(store.root, "imports", ctx.job.id);
    const headers = (ds.headers ?? []).map(String);
    const plan = planColumns(ds.mapping ?? {}, headers);
    const width = Math.max(headers.length, 1);
    const c = await store.duck.connect();
    try {
      await c.run("set preserve_insertion_order = true");
      if (cp.phase === "check") {
        ctx.stage("Checking the file", fromDb ? "Connecting to the database" : `Checking ${file ? basename(file) : "the file"}`, 1);
        if (!fromDb) {
          if (!file || !existsSync(file)) throw new Permanent(file ? `The file isn't there any more: ${file}` : "This dataset was uploaded, so there's no file to read again. Choose the file.");
          const fp = fingerprintFile(file);
          const last = await lastRun(db, ds.id);
          if (ctx.job.payload.force !== true && last?.fingerprint === fp.fingerprint) {
            ctx.result.unchanged = true;
            await noteRefresh(db, ds.id, refresh, true, "No changes since the last import.");
            return `No changes: ${basename(file)} is the same as at the last import.`;
          }
          const pv = await previewSource(file, source.table ?? null, { duck: store.duck });
          const now = pv.headers.map(String);
          if (now.length !== headers.length || now.some((h, i) => h.trim().toLowerCase() !== (headers[i] ?? "").trim().toLowerCase()))
            throw new Permanent(`The file's columns changed (${now.slice(0, 6).join(", ")}${now.length > 6 ? ", …" : ""}). Import it as a new dataset to map them again.`);
          cp.fp = fp;
        }
        cp.phase = "read";
        await ctx.save();
      }
      if (cp.phase === "read") {
        await prepareNormaliser(c, db);
        await readSource(ctx, c, { store, connections: deps.connections, chunkBytes: deps.chunkBytes }, { source: file, payload: source, width, plan, work, stageName: "Reading rows", from: 2, span: 58 });
        ctx.check();
        if (fromDb && ctx.job.payload.force !== true && (await sameRows(c, sourceFile(store, ds.id), join(work, "src-*.parquet")))) {
          ctx.result.unchanged = true;
          rmSync(work, { recursive: true, force: true });
          await noteRefresh(db, ds.id, refresh, true, "No changes since the last import.");
          return "No changes: the database sent the same rows as last time.";
        }
        cp.phase = "apply";
        await ctx.save();
      }
      return await applyAndFinish(ctx, c, deps, ds, {
        work,
        kind: refresh ? "refresh" : "reimport",
        source,
        fingerprint: cp.fp ?? null,
        mode: "diff",
      });
    } finally {
      c.closeSync();
    }
  }, {
    onFail: async (job, message) => {
      rmSync(join(deps.store.root, "imports", job.id), { recursive: true, force: true });
      if (job.payload.refresh === true && job.dataset_id) await noteRefresh(deps.pg.db, job.dataset_id, true, false, message);
    },
  });
}

export function makeRecleanTask(deps: ImportsDeps) {
  return makeDataTask(deps, "data_reclean", async (ctx) => {
    const db = deps.pg.db;
    const store = deps.store;
    const ds = await dataset(db, ctx.job.dataset_id ?? (ctx.job.payload.dataset_id as string));
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "clean";
    const work = join(store.root, "imports", ctx.job.id);
    const stored = sourceFile(store, ds.id);
    if (!existsSync(stored)) throw new Permanent("climbOS didn't keep this dataset's rows (it was imported before Admin › Data). Re-import it from its file instead.");
    const headers = (ds.headers ?? []).map(String);
    const c = await store.duck.connect();
    try {
      if (cp.phase === "clean") {
        rmSync(work, { recursive: true, force: true });
        await prepareNormaliser(c, db);
        await normaliseStored(ctx, c, { file: stored, width: Math.max(headers.length, 1), plan: planColumns(ds.mapping ?? {}, headers), work, from: 2, span: 48 });
        ctx.check();
        cp.phase = "apply";
        await ctx.save();
      }
      const last = await lastRun(db, ds.id);
      return await applyAndFinish(ctx, c, deps, ds, { work, kind: "reclean", source: null, fingerprint: null, keepFingerprint: last?.fingerprint ?? null, mode: "all" });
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
  o: { work: string; kind: "reimport" | "refresh" | "reclean"; source: SourcePayload | null; fingerprint: { fingerprint: string; bytes: number; mtime: string } | null; keepFingerprint?: string | null; mode: "diff" | "all" },
): Promise<string> {
  const db = deps.pg.db;
  const store = deps.store;
  const cp = ctx.checkpoint as { phase?: string; counts?: DiffCounts };
  const stored = sourceFile(store, ds.id);
  if (cp.phase === "apply") {
    ctx.stage("Applying changes", store.locked ? "Waiting for another change to the directory to finish" : "Comparing rows with the last import", 60);
    if (!store.manifest.applied_jobs.includes(ctx.job.id)) {
      cp.counts = await applyDataset(ctx, c, store, {
        datasetId: ds.id,
        keepBlocked: ds.keep_blocked,
        srcGlob: join(o.work, "src-*.parquet"),
        stageGlob: join(o.work, "stage-*.parquet"),
        oldFile: existsSync(stored) ? stored : null,
        mode: o.mode,
        work: o.work,
        from: 60,
        span: 35,
      });
    }
    const n = cp.counts!;
    ctx.history.push(`${short(n.rows_added)} rows added, ${short(n.rows_changed)} changed, ${short(n.rows_removed)} removed, ${short(n.rows_unchanged)} unchanged`);
    cp.phase = "finish";
    await ctx.save();
  }
  const n = cp.counts ?? ({} as DiffCounts);
  ctx.stage("Finishing", "Keeping the rows for the next re-import", 96);
  const total = readdirSync(o.work).some((f) => f.startsWith("src-")) ? await saveSourceRows(c, store, ds.id, join(o.work, "src-*.parquet"), join(o.work, "stage-*.parquet")) : n.rows_total;
  ctx.stage("Finishing", "Saving the rejects file", 97);
  n.rejected = await writeRejects(c, o.work, join(store.root, "rejects", `${ds.id}.csv`));
  ctx.stage("Finishing", "Updating the dataset", 98);
  const gone = await removedIds(c, o.work);
  await deps.pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
    if (gone.length) {
      await tx.query("delete from public.directory_people p where p.id = any($1::bigint[]) and p.dataset_ids = array[$2::uuid]", [gone, ds.id]);
    }
    await tx.query(
      `update public.directory_datasets set status = 'ready', error = null, imported_at = now(), rows_read = $2, rows_invalid = $3, rows_suppressed = $4,
         rows_blocked = $5, rows_imported = rows_imported + $6, updated_at = now() where id = $1`,
      [ds.id, Math.min(total, 2_147_483_647), n.invalid ?? 0, n.suppressed ?? 0, n.blocked ?? 0, n.people_added ?? 0],
    );
  });
  let fp = o.fingerprint?.fingerprint ?? o.keepFingerprint ?? null;
  if (!fp && o.source && isDb(o.source) && existsSync(stored)) {
    const [h] = await rows<{ h: string }>(c, `select md5(string_agg(row_hash, '' order by ord)) as h from read_parquet(${lit(stored)})`);
    fp = fingerprintOfRows(h?.h ?? "");
  }
  const local = o.source?.local_path ?? null;
  await recordRun(db, {
    datasetId: ds.id,
    kind: o.kind,
    jobId: ctx.job.id,
    format: o.source?.format ?? null,
    fileName: local ? basename(local) : o.source && isDb(o.source) ? (o.source.query ? "Custom query" : (o.source.db_table?.name ?? null)) : null,
    filePath: local,
    fileBytes: o.fingerprint?.bytes ?? null,
    fileMtime: o.fingerprint?.mtime ?? null,
    fingerprint: fp,
    rowsTotal: total,
    counts: {
      read: n.rows_total ?? total,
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
      ? `${short(n.people_updated ?? 0)} people cleaned again, ${short(n.people_added ?? 0)} new, ${short(n.people_removed ?? 0)} removed`
      : `${short(n.rows_added ?? 0)} rows added, ${short(n.rows_changed ?? 0)} changed, ${short(n.rows_removed ?? 0)} removed (${short(n.people_added ?? 0)} new people, ${short(n.people_removed ?? 0)} removed)`;
  if (o.kind === "refresh") await noteRefresh(db, ds.id, true, true, line);
  await audit(deps.pg, ctx.job.requested_by, o.kind === "reclean" ? "admin.data_dataset_recleaned" : "admin.data_dataset_reimported", "directory_dataset", ds.id, {
    job_id: ctx.job.id,
    kind: o.kind,
    ...Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v])),
  });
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
