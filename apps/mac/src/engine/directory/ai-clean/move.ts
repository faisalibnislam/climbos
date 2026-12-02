import type { PGlite } from "@electric-sql/pglite";
import type { CleanField } from "@climbos/leads/directory-clean";
import type { DuckDBConnection } from "../duck";
import type { ImportLog } from "../import";
import type { CacheRow, ValueCache } from "./cache";

// Moving the clean-up's machine results out of Postgres into the value cache
// (cache.ts), once for existing installs and whenever a teammate's Mac on an
// older climbOS syncs some in.
//
// Until 1.2.06 every value the pass worked on was a row of
// public.directory_clean_values (3.1M rows, 1.1 GB on the owner's Mac), and
// every write of one was also a team sync change (climbos_sync.changes, with the
// whole row) and a version entry (climbos_sync.versions). This job:
//   1. reads those rows by key, 5,000 at a time, and writes them into the cache (50,000 per file);
//   2. after each file is safely in the cache, deletes its rows from Postgres 5,000 at a time, with team sync's
//      capture off (no delete goes to teammates: each Mac moves its own) and their version entries;
//   3. deletes the sync log's copies of rows with a machine status, 20,000 log entries at a time (teammates work
//      these values out again, or keep the copies they already received, which their own climbOS moves the same way);
//   4. shrinks the table (VACUUM FULL when what's left is small, which reads the old table once and writes only the
//      people's decisions; else a plain VACUUM), and VACUUMs the sync log tables.
// Rows people decided on (accepted, rejected, undone) stay where they are. Each step saves where it got to, so a quit
// or a crash carries on from there; a part written twice is merged (the newer row wins).

export const MACHINE_STATUSES = ["auto", "review", "none"] as const;
const TABLE = "public.directory_clean_values";

export type MoveProgress = {
  /** The last key whose rows are out of Postgres. */
  after: [string, string] | null;
  moved: number;
  /** About how many rows were there when it started (the planner's estimate; for the bar). */
  total: number;
  /** The last sync log entry looked at, and the newest when the step started. */
  log_after: number;
  log_max: number | null;
  log_deleted: number;
  step: "rows" | "log" | "vacuum" | "done";
  ms?: number;
};

/** True when Postgres still holds machine results to move (old install, or synced in from an older climbOS). */
export async function machineRowsLeft(db: PGlite): Promise<boolean> {
  const r = await db.query<{ x: boolean }>(`select exists (select 1 from ${TABLE} where status in ('auto', 'review', 'none')) as x`);
  return !!r.rows[0]?.x;
}

/**
 * At startup: when Postgres still holds machine results and no clean-up job is waiting or running (any job moves them
 * first), queues one that moves them and then updates searches. Returns its id, or null.
 */
export async function queueAiCleanMove(db: PGlite, opts: { dispatch?: boolean } = {}): Promise<string | null> {
  if (!(await machineRowsLeft(db))) return null;
  const waiting = (await db.query<{ id: string }>("select id from public.directory_jobs where kind = 'directory_ai_clean' and status in ('queued', 'running') order by created_at limit 1")).rows[0];
  if (waiting) return null;
  const id = (
    await db.query<{ id: string }>(
      "insert into public.directory_jobs (kind, payload, progress) values ('directory_ai_clean', $1::jsonb, $2::jsonb) returning id",
      [JSON.stringify({ mode: "apply", move: true }), JSON.stringify({ stage: "Waiting to start", detail: "Moving the clean-up's values out of the database into files", percent: 0 })],
    )
  ).rows[0]!.id;
  if (opts.dispatch !== false) await db.query("select public.dispatch_directory_job($1::uuid)", [id]).catch(() => undefined);
  return id;
}

export const freshMove = (): MoveProgress => ({ after: null, moved: 0, total: 0, log_after: 0, log_max: null, log_deleted: 0, step: "rows" });

export type MoveDeps = {
  db: PGlite;
  cache: ValueCache;
  connect: () => Promise<DuckDBConnection>;
  /** Saved with the job after every step (resumable). */
  progress: MoveProgress;
  save: () => Promise<void>;
  onStage: (detail: string, fraction: number) => void;
  stop: () => boolean;
  log?: ImportLog;
  /** Rows read from Postgres and deleted per statement. */
  pageRows?: number;
  /** Rows per cache file. */
  flushRows?: number;
  /** Sync log entries looked at per statement. */
  logRows?: number;
  /** VACUUM FULL only when at most this many rows are left (the rewrite copies just those). */
  fullVacuumMaxRows?: number;
};

const breathe = () => new Promise<void>((r) => setImmediate(r));
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : String(n));

type PgRow = Omit<CacheRow, "first_at" | "status_at"> & { updated_at: number };

/** Runs (or carries on) the move. Returns false when stopped part-way. */
export async function moveToCache(d: MoveDeps): Promise<boolean> {
  const { db, cache, progress: p } = d;
  const page = d.pageRows ?? 5_000;
  const flushRows = d.flushRows ?? 50_000;
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  const hasSync = !!(await db.query<{ t: string | null }>("select to_regclass('climbos_sync.changes')::text as t")).rows[0]?.t;
  // Turning team sync's capture off needs the right to set session_replication_role (PGlite's user has it; on a
  // native Postgres where the app's role doesn't, the deletes are captured, so teammates drop the same machine rows,
  // which their next clean-up works out again: slower for them, never wrong).
  const quiet = await db
    .transaction(async (tx) => {
      await tx.exec("set local session_replication_role = replica");
    })
    .then(() => true)
    .catch((e: unknown) => {
      d.log?.warn("directory ai clean-up: moving values with team sync's capture on", { error: e instanceof Error ? e.message : String(e) });
      return false;
    });

  // ------------------------------------------------------------ 1-2. rows into the cache, then out of Postgres
  if (p.step === "rows") {
    const t = Date.now();
    if (!p.total) {
      const est = (await db.query<{ n: number }>(`select greatest(reltuples, 0)::float8 as n from pg_class where oid = '${TABLE}'::regclass`)).rows[0]?.n ?? 0;
      p.total = Math.max(1, Math.round(Number(est)));
    }
    let after: [string, string] = p.after ?? ["", ""];
    // Pages read into the cache's buffer but not yet deleted from Postgres: (from, to] key ranges.
    let ranges: [[string, string], [string, string]][] = [];
    const deletePages = async () => {
      for (const [from, to] of ranges) {
        await db.transaction(async (tx) => {
          // Team sync's capture off: each Mac moves its own rows; nothing is sent to teammates.
          if (quiet) await tx.exec("set local session_replication_role = replica");
          await tx.query(
            hasSync
              ? `with gone as (delete from ${TABLE} where (field, value_key) > ($1, $2) and (field, value_key) <= ($3, $4) and status in ('auto', 'review', 'none') returning field, value_key)
                 delete from climbos_sync.versions v using gone g where v.tbl = '${TABLE}' and v.pk = jsonb_build_object('field', g.field, 'value_key', g.value_key)`
              : `delete from ${TABLE} where (field, value_key) > ($1, $2) and (field, value_key) <= ($3, $4) and status in ('auto', 'review', 'none')`,
            [from[0], from[1], to[0], to[1]],
          );
        });
        p.after = to;
        await breathe();
      }
      // (Starting again from an earlier key is harmless: rows already moved aren't there any more.)
      if (ranges.length) await d.save();
      ranges = [];
    };
    const flush = async () => {
      if (cache.pending) {
        const c = await d.connect();
        try {
          await cache.flush(c, "absorb");
          await cache.compactIfMany(c);
        } finally {
          c.closeSync();
        }
      }
      await deletePages();
    };
    for (;;) {
      if (d.stop()) {
        await flush();
        return false;
      }
      const r = await db.query<PgRow>(
        `select field, value_key, value, suggestion::text as suggestion, context::text as context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen,
                first_dataset::text as first_dataset, run_id::text as run_id, batch, (extract(epoch from updated_at) * 1000)::bigint as updated_at
           from ${TABLE} where (field, value_key) > ($1, $2) order by field, value_key limit ${page}`,
        after,
      );
      if (!r.rows.length) break;
      const last = r.rows[r.rows.length - 1]!;
      const to: [string, string] = [last.field, last.value_key];
      const machine = r.rows.filter((x) => (MACHINE_STATUSES as readonly string[]).includes(x.status));
      cache.add(
        machine.map((x) => {
          const at = Number(x.updated_at);
          return {
            field: x.field as CleanField,
            value_key: x.value_key,
            value: x.value,
            suggestion: x.suggestion ?? null,
            context: x.context ?? "{}",
            cleaned_by: x.cleaned_by,
            confidence: Number(x.confidence),
            model: x.model,
            pipeline: x.pipeline,
            stage: Number(x.stage),
            status: x.status,
            reason: x.reason ?? null,
            rows_seen: Number(x.rows_seen),
            first_dataset: x.first_dataset ?? null,
            run_id: x.run_id ?? null,
            batch: Number(x.batch),
            first_at: at,
            status_at: at,
            updated_at: at,
          };
        }),
      );
      ranges.push([after, to]);
      p.moved += machine.length;
      after = to;
      d.onStage(`Moving the clean-up's values out of the database into files: ${short(p.moved)} of about ${short(Math.max(p.total, p.moved))}`, Math.min(0.9, (p.moved / Math.max(p.total, p.moved)) * 0.9));
      if (cache.pending >= flushRows) await flush();
      await breathe();
    }
    await flush();
    const c = await d.connect();
    try {
      await cache.compact(c);
    } finally {
      c.closeSync();
    }
    p.step = hasSync ? "log" : "vacuum";
    await d.save();
    timings.rows = Date.now() - t;
  }

  // ------------------------------------------------------------ 3. the sync log's copies
  if (p.step === "log") {
    const t = Date.now();
    if (p.log_max === null) p.log_max = Number((await db.query<{ n: string | null }>("select max(seq)::text as n from climbos_sync.changes")).rows[0]?.n ?? 0);
    const step = d.logRows ?? 20_000;
    while (p.log_after < p.log_max) {
      if (d.stop()) return false;
      const to = Math.min(p.log_max, p.log_after + step);
      // Each origin's newest entry is noted first, so what this Mac tells peers it has stays the same.
      const r = await db.query<{ n: number }>(
        `with gone as (
           delete from climbos_sync.changes where seq > $1 and seq <= $2 and tbl = '${TABLE}' and op = 'upsert' and row->>'status' in ('auto', 'review', 'none')
           returning origin, hlc),
         noted as (
           insert into climbos_sync.received (origin, hlc) select origin, max(hlc) from gone group by origin
           on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc))
         select count(*)::int as n from gone`,
        [p.log_after, to],
      );
      p.log_deleted += Number(r.rows[0]?.n ?? 0);
      p.log_after = to;
      d.onStage(`Clearing team sync's copies of those values: ${short(p.log_after)} of ${short(p.log_max)} log entries looked at`, 0.9 + (p.log_after / Math.max(1, p.log_max)) * 0.05);
      await d.save();
      await breathe();
    }
    p.step = "vacuum";
    await d.save();
    timings.log = Date.now() - t;
  }

  // ------------------------------------------------------------ 4. shrink
  if (p.step === "vacuum") {
    const t = Date.now();
    d.onStage("Giving the database's space back", 0.96);
    const left = Number((await db.query<{ n: number }>(`select count(*)::int as n from ${TABLE}`)).rows[0]!.n);
    const full = left <= (d.fullVacuumMaxRows ?? 200_000);
    const tables = [TABLE, ...(hasSync ? ["climbos_sync.versions", "climbos_sync.changes"] : [])];
    for (const name of tables) {
      if (d.stop()) return false;
      const ts = Date.now();
      // Only the clean-up's table is rewritten (what's left is small); the sync log keeps the team's other changes.
      const sql = name === TABLE && full ? `vacuum (full, analyze) ${name}` : `vacuum (analyze) ${name}`;
      try {
        await db.exec(sql);
        d.log?.info("directory ai clean-up: vacuumed", { table: name, full: name === TABLE && full, rows_left: name === TABLE ? left : undefined, ms: Date.now() - ts });
      } catch (e) {
        d.log?.warn("directory ai clean-up: vacuum failed", { table: name, error: e instanceof Error ? e.message : String(e) });
      }
      await breathe();
    }
    p.step = "done";
    timings.vacuum = Date.now() - t;
  }
  p.ms = (p.ms ?? 0) + (Date.now() - t0);
  await d.save();
  d.log?.info("directory ai clean-up: moved values to files", { moved: p.moved, sync_log_deleted: p.log_deleted, ms: Date.now() - t0, ...Object.fromEntries(Object.entries(timings).map(([k, v]) => [`${k}_ms`, v])) });
  return true;
}
