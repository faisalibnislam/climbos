import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows, runWithProgress } from "../directory/duck";
import { left, loadChunk, mergeSql, oneAhead, short } from "../directory/import";
import { fillGeo, normaliseSql, type ColumnPlan } from "../directory/normalise";
import { openSource, type SourceKind, type SourcePayload, type SourceCursor } from "../directory/sources";
import type { DbConnections } from "../directory/databases";
import type { DirectoryStore } from "../directory/store";
import type { DataJobContext } from "./jobs";
import { colList, PERSON_KEY, personKey, rowHashSql, STAGE_KEY } from "./source-rows";

// Re-importing a dataset applies only what changed, found by row hash
// (docs/Plan.md 10.20):
//   unchanged  rows whose hash was in the last import: nothing to do
//   added      rows with a new hash
//   removed    rows of the last import whose hash is gone
// People the removed rows made ("touched keys") are rebuilt from the rows the
// dataset still has for them: a person found only in this dataset keeps
// their id and takes the new values (a changed row), or goes when no row is
// left; a person also in other datasets loses this dataset and then merges
// the remaining rows back in (filling gaps, as any import does). Everyone
// else is copied through unchanged.
//
// Re-cleaning is the same with every row of the dataset "touched": its people
// are rebuilt from its source rows with the current normaliser.
//
// Values a shared person took from this dataset's old rows stay until the
// merged-records layer (Plan 10.17) keeps a source for each field.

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

/** Reads a file or database into the job's work folder: src-<n>.parquet (raw rows + hash) and stage-<n>.parquet (normalised). */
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
  const live = { bytes: 0, note: "", rows: 0 };
  const opened = await openSource(o.source, o.payload, { duck: deps.store.duck, connections: deps.connections }, {
    work: o.work,
    cursor: cp.cursor ?? {},
    width: o.width,
    chunkBytes: deps.chunkBytes ?? 128 * 1024 * 1024,
    firstIndex: cp.chunk,
    signal: ctx.signal,
    onBytes: (n, note, r) => {
      live.bytes = n;
      live.note = note ?? "";
      if (r !== undefined) live.rows = r;
    },
  });
  let unreadable = Number(ctx.result.unreadable) || 0;
  const t0 = Date.now();
  const startRows = cp.rows_before;
  const show = () => {
    const done = opened.unit === "rows" ? cp.rows_before! : Math.max(cp.bytes ?? 0, live.bytes);
    const frac = opened.total ? Math.min(0.99, done / opened.total) : 1 - Math.exp(-cp.rows_before! / 1e6);
    const secs = Math.max(0.001, (Date.now() - t0) / 1000);
    const rate = (cp.rows_before! - startRows) / secs;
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
      await conn.run(`copy (select ord, ${rowHashSql(o.width)} as row_hash, ${colList(o.width)} from rawv) to ${lit(join(o.work, `src-${pad}.parquet`))} (format parquet, compression zstd)`);
      await fillGeo(conn, "raw", o.plan);
      await conn.run(`copy (${normaliseSql("rawv", o.plan)}) to ${lit(join(o.work, `stage-${pad}.parquet`))} (format parquet, compression zstd)`);
      const [st] = await rows<{ n: number }>(conn, `select count(*) as n from raw`);
      const header = chunk.header && kind === "csv";
      const [pr] = await rows<{ n: number }>(conn, `select count(*) as n from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')`);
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

/** Normalises stored source rows (re-cleaning) into stage-000000.parquet; copies them as src-000000.parquet. */
export async function normaliseStored(ctx: DataJobContext, conn: DuckDBConnection, o: { file: string; width: number; plan: ColumnPlan; work: string; from: number; span: number }): Promise<number> {
  mkdirSync(o.work, { recursive: true });
  // Only the columns the normaliser reads (the stored file also has the old key).
  await conn.run(`create or replace temp table raw as select ord, row_hash, ${colList(o.width)} from read_parquet(${lit(o.file)})`);
  await fillGeo(conn, "raw", o.plan);
  await conn.run(`create or replace temp view rawv as select * exclude (row_hash) from raw`);
  const [n] = await rows<{ n: number }>(conn, "select count(*) as n from raw");
  const onNorm = ctx.timer("Cleaning rows", `Running the current clean-up over ${short(n!.n)} rows`, o.from, o.span);
  onNorm({ percent: 0 });
  await runWithProgress(conn, `copy (${normaliseSql("rawv", o.plan)}) to ${lit(join(o.work, "stage-000000.parquet"))} (format parquet, compression zstd)`, onNorm, {
    everyMs: ctx.every,
    shouldStop: ctx.halt,
  });
  await conn.run(`copy (select ord, row_hash, ${colList(o.width)} from raw) to ${lit(join(o.work, "src-000000.parquet"))} (format parquet, compression zstd)`);
  await conn.run("drop table if exists raw");
  return n!.n;
}

/** True when the new rows are exactly the stored ones (same hashes in the same order). */
export async function sameRows(conn: DuckDBConnection, oldFile: string | null, srcGlob: string): Promise<boolean> {
  if (!oldFile || !existsSync(oldFile)) return false;
  const [r] = await rows<{ a: string | null; b: string | null }>(
    conn,
    `select (select md5(string_agg(row_hash, '' order by ord)) from read_parquet(${lit(oldFile)})) as a,
            (select md5(string_agg(row_hash, '' order by ord)) from read_parquet(${lit(srcGlob)})) as b`,
  );
  return !!r?.a && r.a === r.b;
}

/**
 * Applies the dataset's new rows to the directory (see the top of this file)
 * and switches searches to the result. Runs under the directory's lock; safe
 * to repeat once applied (the job's id is in the manifest's applied_jobs).
 */
export async function applyDataset(
  ctx: DataJobContext,
  conn: DuckDBConnection,
  store: DirectoryStore,
  o: { datasetId: string; keepBlocked: boolean; srcGlob: string; stageGlob: string; oldFile: string | null; mode: "diff" | "all"; work: string; from: number; span: number },
): Promise<DiffCounts> {
  const ds = lit(o.datasetId);
  const hasOld = !!o.oldFile && existsSync(o.oldFile);
  // Without stored rows (a dataset imported before Admin › Data), every person it made is rebuilt.
  const mode = hasOld ? o.mode : "all";
  const newRows = `(select s.ord, s.row_hash, st.k from read_parquet(${lit(o.srcGlob)}, union_by_name = true) s
    left join (select ord, ${STAGE_KEY} as k from read_parquet(${lit(o.stageGlob)})) st using (ord))`;
  const oldRows = hasOld ? `(select ord, row_hash, k from read_parquet(${lit(o.oldFile!)}))` : `(select null::bigint as ord, null::varchar as row_hash, null::varchar as k where false)`;
  await conn.run(`create or replace temp table d_new as select * from ${newRows}`);
  await conn.run(`create or replace temp table d_old as select * from ${oldRows}`);
  await conn.run(`create or replace temp table d_removed as select * from d_old o where not exists (select 1 from d_new n where n.row_hash = o.row_hash)`);
  await conn.run(`create or replace temp table d_added as select * from d_new n where not exists (select 1 from d_old o where o.row_hash = n.row_hash)`);
  const [rc] = await rows<{ total: number; added: number; changed: number; removed: number; unchanged: number }>(
    conn,
    `select (select count(*) from d_new) as total,
       (select count(*) from d_added a where a.k is null or a.k not in (select k from d_removed where k is not null)) as added,
       (select count(*) from d_added a where a.k in (select k from d_removed where k is not null)) as changed,
       (select count(*) from d_removed r where r.k is null or r.k not in (select k from d_added where k is not null)) as removed,
       (select count(*) from d_new) - (select count(*) from d_added) as unchanged`,
  );
  const [nc] = await rows<{ invalid: number; suppressed: number; blocked: number }>(
    conn,
    `select count(*) filter (where reason in ('invalid_email', 'no_key')) as invalid, count(*) filter (where reason = 'suppressed') as suppressed,
       count(*) filter (where reason is null and region_blocked) as blocked from read_parquet(${lit(o.stageGlob)})`,
  );
  const counts: DiffCounts = {
    rows_total: rc!.total,
    rows_added: mode === "all" ? rc!.total : rc!.added,
    rows_changed: mode === "all" ? 0 : rc!.changed,
    rows_removed: rc!.removed,
    rows_unchanged: mode === "all" ? 0 : rc!.unchanged,
    people_added: 0,
    people_updated: 0,
    people_removed: 0,
    invalid: nc!.invalid,
    suppressed: nc!.suppressed,
    blocked: nc!.blocked,
    rejected: 0,
  };
  if (mode === "diff" && rc!.added === 0 && rc!.changed === 0 && rc!.removed === 0) return counts;

  return store.withLock(async () => {
    ctx.check();
    await conn.run("set preserve_insertion_order = false");
    const people = store.peopleSql();
    // The touched keys: the removed rows' people (diff), or everyone the dataset made (re-clean, or no stored rows).
    await conn.run(
      mode === "diff"
        ? `create or replace temp table d_keys as select distinct k from d_removed where k is not null`
        : `create or replace temp table d_keys as select distinct ${PERSON_KEY} as k from ${people} where list_contains(dataset_ids, ${ds})
           union select distinct k from d_old where k is not null`,
    );
    // People found only in this dataset among them: rebuilt from its rows, keeping their ids.
    await conn.run(
      `create or replace temp table d_gone as select ${PERSON_KEY} as k, id, created_at from ${people} p
        where dataset_ids = [${ds}] and ${PERSON_KEY} in (select k from d_keys)`,
    );
    const base = `(select * replace (case when ${PERSON_KEY} in (select k from d_keys) then list_filter(dataset_ids, x -> x <> ${ds}) else dataset_ids end as dataset_ids)
      from ${people} p where not (dataset_ids = [${ds}] and ${PERSON_KEY} in (select k from d_keys)))`;
    // The rows to merge: new ones, plus the remaining rows of touched people.
    const staged = join(o.work, "d_stage.parquet");
    await conn.run(
      `copy (select st.* from read_parquet(${lit(o.stageGlob)}) st
         where st.ord in (select ord from d_added) or (${STAGE_KEY}) in (select k from d_keys)) to ${lit(staged)} (format parquet, compression zstd)`,
    );
    const view = { manifest: store.manifest, peopleSql: () => base } as unknown as DirectoryStore;
    const plan = mergeSql(view, staged, o.datasetId, o.keepBlocked);
    const merged = join(o.work, "d_merged");
    rmSync(merged, { recursive: true, force: true });
    rmSync(join(o.work, "d_dups"), { recursive: true, force: true });
    mkdirSync(merged, { recursive: true });
    const step = (what: string, at: number, span: number) => ctx.timer("Applying changes", what, o.from + at * o.span, span * o.span);
    await runWithProgress(conn, plan.findDups, step("Finding people already in the directory", 0, 0.1), { everyMs: ctx.every, shouldStop: ctx.halt });
    ctx.check();
    await runWithProgress(conn, plan.singles(join(merged, "single.parquet")), step("Copying people this doesn't change", 0.1, 0.25), { everyMs: ctx.every, shouldStop: ctx.halt });
    ctx.check();
    const [{ n: dupKeys }] = (await rows<{ n: number }>(conn, "select count(*) as n from dup_keys")) as [{ n: number }];
    if (dupKeys > 0) {
      const buckets = Math.max(1, Math.ceil(dupKeys / 300_000));
      await runWithProgress(conn, plan.splitDups(join(o.work, "d_dups"), buckets), step(`Sorting ${short(dupKeys)} people to merge`, 0.35, 0.05), { everyMs: ctx.every, shouldStop: ctx.halt });
      const dirs = readdirSync(join(o.work, "d_dups"));
      for (let i = 0; i < dirs.length; i++) {
        await runWithProgress(conn, plan.mergeBucket(join(o.work, "d_dups", dirs[i]!, "*.parquet"), join(merged, `dup-${i}.parquet`)), step(`Merging batch ${i + 1} of ${dirs.length}`, 0.4 + (i / dirs.length) * 0.15, 0.15 / dirs.length), {
          everyMs: ctx.every,
          shouldStop: ctx.halt,
        });
        ctx.check();
      }
    }
    await conn.run("drop table if exists dup_keys");
    // Ids and creation dates come back for people rebuilt from changed rows.
    const result = `(select m.* replace (coalesce(g.id, m.id) as id, coalesce(g.created_at, m.created_at) as created_at)
      from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) m left join d_gone g on g.k = (${personKey("m")}) where m.keep_row)`;
    const [pc] = await rows<{ added: number; updated: number; removed: number }>(
      conn,
      `with r as (select ${PERSON_KEY} as k, existed, new_rows from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) where keep_row)
       select (select count(*) from r where not existed and k not in (select k from d_gone)) as added,
              (select count(*) from r where (existed and new_rows > 0) or k in (select k from d_gone)) as updated,
              (select count(*) from d_gone where k not in (select k from r)) as removed`,
    );
    counts.people_added = pc!.added;
    counts.people_updated = pc!.updated;
    counts.people_removed = pc!.removed;
    await conn.run(
      `copy (select id from d_gone where k not in (select ${PERSON_KEY} from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) where keep_row))
         to ${lit(join(o.work, "d_removed_ids.parquet"))} (format parquet)`,
    );
    ctx.check();
    const dir = store.nextVersionDir();
    const t1 = Date.now();
    const onWrite = step("Writing the directory's next version", 0.55, 0.3);
    await store.writeVersion(
      conn,
      result,
      dir,
      (sql) => runWithProgress(conn, sql, onWrite, { everyMs: ctx.every, shouldStop: ctx.halt }),
      (done, total) => {
        ctx.check();
        ctx.stage("Applying changes", [`Sorting people by id: file ${done} of ${total}`, left(((Date.now() - t1) / done) * (total - done))].filter(Boolean).join(" · "), o.from + (0.85 + (done / total) * 0.1) * o.span);
      },
    );
    ctx.check();
    ctx.stage("Applying changes", "Switching searches to the new version", o.from + 0.97 * o.span);
    if (hasParquet(join(store.root, dir))) await store.switchTo(conn, dir, { applied_jobs: [...store.manifest.applied_jobs, ctx.job.id].slice(-50) });
    else {
      const old = store.manifest.people;
      store.saveManifest({ version: store.manifest.version + 1, people: null, totals: { people: 0, available: 0, blocked: 0, invalid_email: 0, enriched: 0, with_phone: 0, with_linkedin: 0 }, bytes: 0, applied_jobs: [...store.manifest.applied_jobs, ctx.job.id].slice(-50) });
      rmSync(join(store.root, dir), { recursive: true, force: true });
      if (old) rmSync(join(store.root, old), { recursive: true, force: true });
    }
    if (store.manifest.pending_erase.length) await store.purgeErased();
    return counts;
  });
}

/** Ids of people applyDataset removed (for the database's copies). */
export async function removedIds(conn: DuckDBConnection, work: string): Promise<number[]> {
  const f = join(work, "d_removed_ids.parquet");
  if (!existsSync(f)) return [];
  return (await rows<{ id: number }>(conn, `select id from read_parquet(${lit(f)})`)).map((r) => Number(r.id));
}

/** Writes the rejects file for the rows in `work` (stage-* and prej-*); returns how many. */
export async function writeRejects(conn: DuckDBConnection, work: string, out: string): Promise<number> {
  const staged = readdirSync(work).some((f) => /^stage-\d+\.parquet$/.test(f));
  const parse = readdirSync(work).some((f) => f.startsWith("prej-"));
  rmSync(out, { force: true });
  if (!staged && !parse) return 0;
  const parts: string[] = [];
  if (staged)
    parts.push(`select ord + 1 as row, case reason when 'invalid_email' then 'The email address isn''t valid.' when 'no_key' then 'No email address or LinkedIn profile.'
        else 'On the suppression list (nothing kept)' end as reason,
        coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
      from read_parquet(${lit(join(work, "stage-*.parquet"))}) where reason is not null`);
  if (parse) parts.push(`select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet(${lit(join(work, "prej-*.parquet"))})`);
  await conn.run(`create or replace temp table d_rej as select * from (${parts.join(" union all ")})`);
  const [r] = await rows<{ n: number }>(conn, "select count(*) as n from d_rej");
  if (r!.n) await conn.run(`copy (select * from d_rej order by row) to ${lit(out)} (header, delimiter ',')`);
  await conn.run("drop table if exists d_rej");
  return r!.n;
}

function hasParquet(dir: string): boolean {
  try {
    return readdirSync(dir, { recursive: true }).some((f) => String(f).endsWith(".parquet"));
  } catch {
    return false;
  }
}
