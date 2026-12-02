import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "../directory/duck";
import { lit, rows } from "../directory/duck";
import { left, oneAhead, short, type ImportTask } from "../directory/import";
import type { DirectoryModel } from "../directory/merged";
import { normaliseChunk, rejectReasonSql, type ColumnPlan } from "../directory/normalise";
import { openSource, type Chunk, type SourceCursor, type SourceKind, type SourcePayload } from "../directory/sources";
import type { DbConnections } from "../directory/databases";
import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { Paused, Permanent, type DataJobContext } from "./jobs";
import { datasetSourceFiles, rowHashSql, STAGE_KEY } from "./runs";
import { withStub } from "../directory/schema";

// Re-importing a dataset applies only what changed (docs/Plan.md 10.20), on
// the merged-records layer (directory/merged.ts):
//
//   1. the file (or database) is read and normalised as an import does;
//   2. its rows are compared with the dataset's source rows by a hash of
//      their normalised fields: unchanged, added (a new hash) and removed (a
//      stored hash that's gone);
//   3. the added rows go through the Directory's own import job (a child
//      directory_import of the same dataset), so they are matched through
//      the key indexes, merged with provenance and indexed like any import;
//   4. the removed rows are taken out of the source files and the people they
//      belonged to are recomputed from their remaining source rows and change
//      rows (DirectoryModel.recompute): a changed row's person keeps their id
//      and takes the new values; a person left with no rows goes.
//
// Re-cleaning is the same with every row "added" and every old row
// "removed": the dataset's people are rebuilt from a fresh normalisation.

export type DiffCounts = {
  rows_total: number;
  rows_added: number;
  rows_changed: number;
  rows_removed: number;
  rows_unchanged: number;
  people_added: number;
  people_updated: number;
  people_removed: number;
  invalid: number;
  suppressed: number;
  blocked: number;
  rejected: number;
};

type ReadCheckpoint = { chunk?: number; cursor?: SourceCursor; rows_before?: number; bytes?: number };

/**
 * Loads one chunk into the temp table `raw` (c0..c<width-1>, text) and the
 * lines DuckDB couldn't read into `rej`, with the same options as the
 * Directory's import (directory/import.ts reads its chunks the same way).
 */
async function loadChunk(conn: DuckDBConnection, chunk: Chunk, o: { kind: SourceKind; delimiter: string; encoding: string; width: number }): Promise<void> {
  const header = chunk.header && o.kind === "csv";
  const colsDef = `{${Array.from({ length: o.width }, (_, i) => `'c${i}': 'VARCHAR'`).join(", ")}}`;
  const opts = (parallel: boolean) =>
    [
      `header = ${header}`,
      `delim = ${lit(o.kind === "csv" ? o.delimiter : ",")}`,
      `quote = '"'`,
      `escape = '"'`,
      `auto_detect = false`,
      `columns = ${colsDef}`,
      `null_padding = true`,
      `strict_mode = false`,
      `ignore_errors = true`,
      `store_rejects = true`,
      `rejects_table = 'rej'`,
      `rejects_scan = 'rej_scan'`,
      `max_line_size = 10000000`,
      `parallel = ${parallel}`,
      `encoding = ${lit(o.kind === "csv" ? o.encoding : "utf-8")}`,
    ].join(", ");
  const load = async (parallel: boolean) => {
    if (chunk.format === "parquet") {
      const cols = Array.from({ length: o.width }, (_, i) => `c${i}`).join(", ");
      await conn.run(`create or replace temp table raw as select ${cols} from read_parquet(${lit(chunk.file)}) where ok`);
      await conn.run(
        `create or replace temp table rej as select (file_row_number + 1)::bigint as line, 'UNREADABLE' as error_type,
           'not valid JSON' as error_message, line as csv_line from read_parquet(${lit(chunk.file)}, file_row_number = true) where not ok`,
      );
      return;
    }
    await conn.run(`create or replace temp table raw as select * from read_csv(${lit(chunk.file)}, ${opts(parallel)})`);
  };
  await conn.run("drop table if exists rej; drop table if exists rej_scan");
  try {
    await load(chunk.parallel);
  } catch (e) {
    if (!chunk.parallel || !/parallel/i.test(String((e as Error).message))) throw e;
    await load(false);
  }
}

export const colList = (width: number) => Array.from({ length: Math.max(1, width) }, (_, i) => `c${i}`).join(", ");

/** Reads a file or database into the job's work folder: src-<n>.parquet (ord + raw columns) and stage-<n>.parquet (normalised). */
export async function readSource(
  ctx: DataJobContext,
  conn: DuckDBConnection,
  deps: { store: DirectoryStore; connections?: DbConnections; chunkBytes?: number },
  o: { source: string | null; payload: SourcePayload; width: number; plan: ColumnPlan; work: string; stageName: string; from: number; span: number },
): Promise<{ rows: number; unreadable: number }> {
  const cp = ((ctx.checkpoint.read as ReadCheckpoint | undefined) ??= {}) as ReadCheckpoint;
  cp.chunk ??= 0;
  cp.rows_before ??= 0;
  mkdirSync(o.work, { recursive: true });
  for (const f of readdirSync(o.work)) {
    const m = /^(?:stage|prej|src)-(\d+)\./.exec(f);
    if (m && Number(m[1]) >= cp.chunk) rmSync(join(o.work, f), { force: true });
  }
  const kind = (o.payload.format ?? "csv") as SourceKind;
  const live = { bytes: 0, note: "" };
  const opened = await openSource(o.source, o.payload, { duck: deps.store.duck, connections: deps.connections }, {
    work: o.work,
    cursor: cp.cursor ?? {},
    width: o.width,
    chunkBytes: deps.chunkBytes ?? 128 * 1024 * 1024,
    firstIndex: cp.chunk,
    signal: ctx.signal,
    onBytes: (n, note) => {
      live.bytes = n;
      live.note = note ?? "";
    },
  });
  let unreadable = Number(ctx.result.unreadable) || 0;
  const t0 = Date.now();
  const startRows = cp.rows_before;
  const show = () => {
    const done = opened.unit === "rows" ? cp.rows_before! : Math.max(cp.bytes ?? 0, live.bytes);
    const frac = opened.total ? Math.min(0.99, done / opened.total) : 1 - Math.exp(-cp.rows_before! / 1e6);
    const rate = (cp.rows_before! - startRows) / Math.max(0.001, (Date.now() - t0) / 1000);
    const remain = frac > 0.02 ? ((Date.now() - t0) / frac) * (1 - frac) : NaN;
    ctx.stage(
      o.stageName,
      [`${short(cp.rows_before!)} rows`, rate > 0 ? `${short(Math.round(rate))} rows/s` : "", left(remain), live.note, !opened.total ? "the source doesn't say how many rows it has" : ""].filter(Boolean).join(" · "),
      o.from + frac * o.span,
    );
  };
  const timer = setInterval(show, ctx.every);
  try {
    show();
    for await (const chunk of oneAhead(opened.chunks)) {
      ctx.check();
      const pad = String(cp.chunk).padStart(6, "0");
      await loadChunk(conn, chunk, { kind, delimiter: typeof o.payload.delimiter === "string" ? o.payload.delimiter : ",", encoding: o.payload.encoding ?? "utf-8", width: o.width });
      await conn.run(`create or replace temp view rawv as select (${cp.rows_before} + rowid)::bigint as ord, * from raw`);
      await conn.run(`copy (select ord, ${colList(o.width)} from rawv) to ${lit(join(o.work, `src-${pad}.parquet`))} (format parquet, compression zstd)`);
      const people = await normaliseChunk(conn, "rawv", o.plan);
      await conn.run(`copy (${people}) to ${lit(join(o.work, `stage-${pad}.parquet`))} (format parquet, compression zstd)`);
      const [st] = await rows<{ n: number }>(conn, "select count(*) as n from raw");
      const header = chunk.header && kind === "csv";
      const [pr] = await rows<{ n: number }>(conn, "select count(*) as n from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')");
      if (pr!.n) {
        await conn.run(
          `copy (select ${cp.rows_before} + line - ${header ? 1 : 0} as row, 'Couldn''t read this row: ' || error_message as reason, left(csv_line, 500) as line
             from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) to ${lit(join(o.work, `prej-${pad}.parquet`))} (format parquet)`,
        );
        unreadable += pr!.n;
      }
      rmSync(chunk.file, { force: true });
      cp.rows_before += st!.n + pr!.n;
      cp.chunk += 1;
      cp.cursor = chunk.next;
      cp.bytes = chunk.bytesDone;
      ctx.result.unreadable = unreadable;
      show();
      await ctx.save();
    }
  } finally {
    clearInterval(timer);
    await opened.close();
  }
  return { rows: cp.rows_before, unreadable };
}

type DiffCheckpoint = {
  diffed?: boolean;
  counts?: DiffCounts;
  /** Source files of the dataset before the child import (the rows to compare with, and to remove from). */
  old_files?: string[];
  child_job?: string | null;
  child_done?: boolean;
  removed_done?: boolean;
  people_before?: number;
};

export type ApplyDeps = { pg: LocalPg; store: DirectoryStore; model: DirectoryModel; importTask: ImportTask };

/**
 * Compares the rows in `work` (src-*, stage-*) with the dataset's source
 * rows and applies the difference (see the top of this file). `mode: "all"`
 * re-imports every row and removes every old one (re-cleaning). Resumable:
 * each step is checkpointed.
 */
export async function applyDataset(
  ctx: DataJobContext,
  conn: DuckDBConnection,
  deps: ApplyDeps,
  o: { datasetId: string; keepBlocked: boolean; headers: string[]; work: string; mode: "diff" | "all"; from: number; span: number },
): Promise<DiffCounts> {
  const { store, model } = deps;
  const cp = ((ctx.checkpoint.diff as DiffCheckpoint | undefined) ??= {}) as DiffCheckpoint;
  const ds = lit(o.datasetId);
  const stageGlob = join(o.work, "stage-*.parquet");
  const srcGlob = join(o.work, "src-*.parquet");
  const width = Math.max(o.headers.length, 1);
  const addedFile = join(o.work, "d_added.parquet");
  const removedFile = join(o.work, "d_removed.parquet");

  // A very large file kept no source rows to compare with (directory/import.ts HUGE_IMPORT_ROWS): it can't be
  // compared or re-cleaned row by row; deleting it and importing it again does the same.
  if (model.notKeptDatasets().includes(o.datasetId))
    throw new Error("This dataset was a very large file, so climbOS didn't keep a copy of its original rows to compare with. To update it, delete it and import the new file.");
  // ------------------------------------------------------------ 1. compare
  if (!cp.diffed) {
    ctx.stage("Comparing rows", "Hashing this file's rows and the dataset's stored rows", o.from);
    cp.old_files = datasetSourceFiles(model, o.datasetId);
    cp.people_before = store.manifest.totals.people;
    const oldRel = cp.old_files.length
      ? `(select filename as file, row, person_id, case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url end as k, ${rowHashSql("")} as h
           from read_parquet(${withStub(store.root, "source", cp.old_files)}, filename = true, union_by_name = true, hive_partitioning = false) where dataset_id = ${ds})`
      : "(select null::varchar as file, null::bigint as row, null::bigint as person_id, null::varchar as k, null::varchar as h where false)";
    // Rows the import keeps: usable, and (unless the dataset keeps them) not region-blocked.
    const newRel = `(select ord, ${STAGE_KEY} as k, ${rowHashSql("", false, true)} as h from read_parquet(${lit(stageGlob)}) where reason is null ${o.keepBlocked ? "" : "and not region_blocked"})`;
    await conn.run(`create or replace temp table d_old as select * from ${oldRel}`);
    await conn.run(`create or replace temp table d_new as select * from ${newRel}`);
    const all = o.mode === "all";
    await conn.run(`copy (select * from d_new n ${all ? "" : "where not exists (select 1 from d_old o where o.h = n.h)"}) to ${lit(addedFile)} (format parquet)`);
    await conn.run(`copy (select * from d_old o ${all ? "" : "where not exists (select 1 from d_new n where n.h = o.h)"}) to ${lit(removedFile)} (format parquet)`);
    const added = `read_parquet(${lit(addedFile)})`;
    const removed = `read_parquet(${lit(removedFile)})`;
    const [rc] = await rows<{ total: number; added: number; changed: number; removed: number; unchanged: number }>(
      conn,
      `select (select count(*) from d_new) as total,
         (select count(*) from ${added} a where a.k is null or a.k not in (select k from ${removed} where k is not null)) as added,
         (select count(*) from ${added} a where a.k in (select k from ${removed} where k is not null)) as changed,
         (select count(*) from ${removed} r where r.k is null or r.k not in (select k from ${added} where k is not null)) as removed,
         (select count(*) from d_new) - (select count(*) from ${added}) as unchanged`,
    );
    const [nc] = await rows<{ invalid: number; suppressed: number; blocked: number }>(
      conn,
      `select count(*) filter (where reason is not null and reason <> 'suppressed') as invalid, count(*) filter (where reason = 'suppressed') as suppressed,
         count(*) filter (where reason is null and region_blocked) as blocked from read_parquet(${lit(stageGlob)})`,
    );
    cp.counts = {
      rows_total: rc!.total,
      rows_added: all ? rc!.total : rc!.added,
      rows_changed: all ? 0 : rc!.changed,
      rows_removed: all ? Number((await rows<{ n: number }>(conn, `select count(*) as n from ${removed}`))[0]!.n) : rc!.removed,
      rows_unchanged: all ? 0 : rc!.unchanged,
      people_added: 0,
      people_updated: 0,
      people_removed: 0,
      invalid: nc!.invalid,
      suppressed: nc!.suppressed,
      blocked: nc!.blocked,
      rejected: 0,
    };
    await conn.run("drop table if exists d_old; drop table if exists d_new");
    cp.diffed = true;
    await ctx.save();
  }
  const counts = cp.counts!;
  const addedN = (await rows<{ n: number }>(conn, `select count(*) as n from read_parquet(${lit(addedFile)})`))[0]!.n;
  const removedN = (await rows<{ n: number }>(conn, `select count(*) as n from read_parquet(${lit(removedFile)})`))[0]!.n;

  // ------------------------------------------------------------ 2. the added rows, through the Directory's import
  if (addedN && !cp.child_done) {
    if (!cp.child_job) {
      const csv = join(o.work, "added.csv");
      // The rows as the file had them (the import reads the first line as the header).
      await conn.run(
        `copy (select ${colList(width)} from read_parquet(${lit(srcGlob)}) where ord in (select ord from read_parquet(${lit(addedFile)})) order by ord)
           to ${lit(csv)} (header, delimiter ',', quote '"', escape '"')`,
      );
      cp.child_job = (
        await deps.pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, (tx) =>
          tx.query<{ id: string }>(
            `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress, enqueued_at)
             values ('directory_import', $1, $2, $3::jsonb, $4::jsonb, now()) returning id`,
            [
              o.datasetId,
              ctx.job.requested_by,
              JSON.stringify({ local_path: csv, format: "csv", delimiter: ",", encoding: "utf-8", rows_estimate: addedN, data_child: ctx.job.id }),
              JSON.stringify({ stage: "Waiting to start", detail: `${short(addedN)} added or changed rows`, percent: 0 }),
            ],
          ),
        )
      ).rows[0]!.id;
      await ctx.save();
    }
    // Run here (it is never queued on its own), mirroring its bar into this job's.
    const child = cp.child_job!;
    const mirror = setInterval(() => {
      void deps.pg.db
        .query<{ progress: { stage?: string; detail?: string; percent?: number } }>("select progress from public.directory_jobs where id = $1", [child])
        .then((r) => {
          const p = r.rows[0]?.progress ?? {};
          ctx.stage("Importing added rows", [p.stage, p.detail].filter(Boolean).join(" · ") || "Starting", o.from + (0.1 + ((p.percent ?? 0) / 100) * 0.55) * o.span);
        })
        .catch(() => {});
    }, ctx.every);
    try {
      await deps.importTask({ directory_job_id: child }, { job: { attempts: 1, max_attempts: 3 }, abortSignal: ctx.signal });
    } catch (e) {
      if (ctx.signal?.aborted) throw new Paused("climbOS is closing.");
      throw e;
    } finally {
      clearInterval(mirror);
    }
    const j = (await deps.pg.db.query<{ status: string; error: string | null }>("select status, error from public.directory_jobs where id = $1", [child])).rows[0];
    if (j?.status !== "done") throw new Permanent(j?.error ?? "Importing the added rows didn't finish.");
    cp.child_done = true;
    await ctx.save();
  }
  counts.people_added = Math.max(0, store.manifest.totals.people - (cp.people_before ?? store.manifest.totals.people));

  // ------------------------------------------------------------ 3. the removed rows: out of the source files, people recomputed
  if (removedN && !cp.removed_done) {
    ctx.stage("Removing old rows", store.locked ? "Waiting for another change to the directory to finish" : `${short(removedN)} rows no longer in the file`, o.from + 0.7 * o.span);
    await store.withLock(async () => {
      ctx.check();
      const removed = `read_parquet(${lit(removedFile)})`;
      const ids = (await rows<{ id: number }>(conn, `select distinct person_id as id from ${removed} where person_id is not null`)).map((r) => Number(r.id));
      // Each old source file without the removed rows (matched by file, row number and hash).
      for (const f of cp.old_files ?? []) {
        if (!existsSync(f)) continue;
        const gone = `(dataset_id = ${ds} and (row::varchar || '|' || ${rowHashSql("")}) in (select row::varchar || '|' || h from ${removed} where file = ${lit(f)}))`;
        // Through the schema stub: a file written before a column existed (directory/schema.ts) reads it as empty.
        const [hit] = await rows<{ n: number; rest: number }>(conn, `select count(*) filter (where ${gone}) as n, count(*) filter (where not ${gone}) as rest from read_parquet(${withStub(store.root, "source", [f])}, union_by_name = true, hive_partitioning = false)`);
        if (!hit!.n) continue;
        if (!hit!.rest) rmSync(f, { force: true });
        else {
          await conn.run(`copy (select * from read_parquet(${withStub(store.root, "source", [f])}, union_by_name = true, hive_partitioning = false) where not ${gone}) to ${lit(`${f}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
          renameSync(`${f}.tmp`, f);
        }
      }
      const t0 = Date.now();
      for (let i = 0; i < ids.length; i += 50_000) {
        ctx.check();
        await model.recompute(conn, ids.slice(i, i + 50_000));
        const done = Math.min(ids.length, i + 50_000);
        ctx.stage(
          "Removing old rows",
          [`Recomputing ${short(done)} of ${short(ids.length)} people from their other rows`, left(((Date.now() - t0) / done) * (ids.length - done))].filter(Boolean).join(" · "),
          o.from + (0.75 + 0.2 * (done / ids.length)) * o.span,
        );
      }
      // People left with no rows anywhere went; the database's copies follow.
      const still = new Set(ids.length ? (await rows<{ id: number }>(conn, `select id from ${store.visibleSql()} where id in (${ids.join(", ")})`)).map((r) => Number(r.id)) : []);
      const gone = ids.filter((i) => !still.has(i));
      counts.people_removed = gone.length;
      counts.people_updated = still.size;
      if (gone.length) await deps.pg.db.query("delete from public.directory_people p where p.id = any($1::bigint[]) and p.dataset_ids = array[$2::uuid]", [gone, o.datasetId]);
    });
    cp.removed_done = true;
    await ctx.save();
  }
  return counts;
}

/** Writes the rejects file for the rows in `work` (stage-* and prej-*); returns how many. */
export async function writeRejects(conn: DuckDBConnection, work: string, out: string): Promise<number> {
  const staged = readdirSync(work).some((f) => /^stage-\d+\.parquet$/.test(f));
  const parse = readdirSync(work).some((f) => f.startsWith("prej-"));
  rmSync(out, { force: true });
  if (!staged && !parse) return 0;
  const parts: string[] = [];
  if (staged)
    parts.push(`select ord + 1 as row, ${rejectReasonSql("reason")} as reason,
        coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
      from read_parquet(${lit(join(work, "stage-*.parquet"))}) where reason is not null`);
  if (parse) parts.push(`select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet(${lit(join(work, "prej-*.parquet"))})`);
  await conn.run(`create or replace temp table d_rej as select * from (${parts.join(" union all ")})`);
  const [r] = await rows<{ n: number }>(conn, "select count(*) as n from d_rej");
  if (r!.n) await conn.run(`copy (select * from d_rej order by row) to ${lit(out)} (header, delimiter ',')`);
  await conn.run("drop table if exists d_rej");
  return r!.n;
}
