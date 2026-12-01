// Dead rows in the Mac's database.
//
// Postgres's autovacuum also vacuums: it makes the space of deleted and
// updated rows reusable and gives back empty pages at a table's end. PGlite
// has no background workers, so nothing ever did that here: the job queue,
// signals, website visits, alerts, the outbox and sync changes kept every dead
// row, and the database only grew.
//
// This does autovacuum's vacuum part with its rule: a table is due when its
// dead rows pass 50 + 20% of its live rows (and at least `minDead`, so small
// tables aren't vacuumed for a handful). Chosen from the statistics, not a
// list, so new tables are covered. It runs only at a quiet time (the engine's
// event loop mostly idle for half a minute), one table per statement with the
// event loop free in between, the most dead rows first, and stops starting new
// tables once a round has used its time budget. Each VACUUM also analyzes the
// table. PGlite runs on the engine's thread, so a statement holds it for its
// length: plain VACUUM (never FULL, which rewrites and locks the table) skips
// pages it knows are clean, which keeps that short.

import { performance } from "node:perf_hooks";

type Db = { query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>; exec: (sql: string) => Promise<unknown> };

/** Tables with enough dead rows, most first (schema-qualified and quoted), and their size on disk. */
export const DEAD_TABLES_SQL = `
  select format('%I.%I', s.schemaname, s.relname) as name, s.n_dead_tup::float8 as dead,
         pg_catalog.pg_total_relation_size(s.relid)::float8 as bytes
  from pg_catalog.pg_stat_user_tables s
  where s.schemaname not in ('pg_catalog', 'information_schema')
    and s.n_dead_tup >= greatest($2::float8, 50 + 0.2 * s.n_live_tup)
  order by s.n_dead_tup desc
  limit $1`;

export type VacuumResult = {
  tables: { name: string; dead: number; ms: number; freedBytes: number }[];
  /** The longest single VACUUM statement (it holds the engine's thread that long). */
  maxMs: number;
  ms: number;
  freedBytes: number;
  /** Due tables left for the next round (time budget used up, or stopped). */
  left: number;
};

export type VacuumOptions = {
  maxTables?: number;
  /** Fewest dead rows that make a table worth vacuuming. */
  minDead?: number;
  /** No new table is started once a round has used this long. */
  budgetMs?: number;
  stopped?: () => boolean;
  yieldEach?: () => Promise<void>;
};

const sizeOf = async (db: Db, name: string) =>
  Number((await db.query<{ bytes: number }>(`select pg_catalog.pg_total_relation_size($1::regclass)::float8 as bytes`, [name])).rows[0]?.bytes ?? 0);

/** Vacuums (and analyzes) the tables that have enough dead rows, within the round's budget. */
export async function vacuumDead(db: Db, opts: VacuumOptions = {}): Promise<VacuumResult> {
  const t0 = performance.now();
  const due = (await db.query<{ name: string; dead: number; bytes: number }>(DEAD_TABLES_SQL, [opts.maxTables ?? 50, opts.minDead ?? 1000])).rows;
  const out: VacuumResult = { tables: [], maxMs: 0, ms: 0, freedBytes: 0, left: 0 };
  const budget = opts.budgetMs ?? 5_000;
  for (let i = 0; i < due.length; i++) {
    if (opts.stopped?.() || performance.now() - t0 > budget) {
      out.left = due.length - i;
      break;
    }
    const { name, dead, bytes } = due[i]!;
    const s0 = performance.now();
    // Names come from the catalog, quoted by format('%I.%I'). Not FULL: that rewrites and locks the table.
    await db.exec(`vacuum (analyze) ${name}`);
    const ms = Math.round(performance.now() - s0);
    const freed = Math.max(0, Number(bytes) - (await sizeOf(db, name)));
    out.tables.push({ name, dead: Number(dead), ms, freedBytes: freed });
    out.maxMs = Math.max(out.maxMs, ms);
    out.freedBytes += freed;
    await (opts.yieldEach ?? (() => new Promise<void>((r) => setImmediate(r))))();
  }
  out.ms = Math.round(performance.now() - t0);
  return out;
}

/** True when anything is due (one catalog read; cheap enough for every round). */
export async function vacuumDue(db: Db, minDead = 1000): Promise<boolean> {
  return (await db.query(DEAD_TABLES_SQL, [1, minDead])).rows.length > 0;
}

/**
 * Quiet: the event loop was busy less than `maxBusy` of the last `windowMs`
 * (no screens being used, no big job running).
 */
export async function eventLoopQuiet(windowMs = 30_000, maxBusy = 0.15): Promise<boolean> {
  const start = performance.eventLoopUtilization();
  await new Promise((r) => setTimeout(r, windowMs).unref?.());
  return performance.eventLoopUtilization(start).utilization < maxBusy;
}
