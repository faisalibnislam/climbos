// Planner statistics for the Mac's database.
//
// Postgres keeps its tables' statistics fresh with autovacuum's background
// worker. PGlite runs Postgres in one process without background workers, so
// autovacuum never runs and no table is ever analyzed: the planner guesses
// every row count. With 5,000 companies that turned intel_due_companies(), run
// by the hourly intel_refresh, into a 4.5 s nested scan that held up the
// engine's only thread (12 ms once analyzed).
//
// This does autovacuum's analyze part: a table is analyzed when it never was,
// or when more than 50 + 10% of its rows changed since (Postgres's own
// defaults). One table per statement, with the event loop free in between, a
// few minutes after launch and then every 15 minutes. The same rounds vacuum
// tables with many dead rows when the engine is quiet (vacuum.ts).

import { eventLoopQuiet, vacuumDead, vacuumDue, type VacuumOptions } from "./vacuum";

type Db = { query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>; exec: (sql: string) => Promise<unknown> };

/** The tables due for statistics, most changed first (schema-qualified and quoted). */
export const STALE_TABLES_SQL = `
  select format('%I.%I', s.schemaname, s.relname) as name
  from pg_catalog.pg_stat_user_tables s
  where s.schemaname not in ('pg_catalog', 'information_schema')
    and (s.n_live_tup > 0 or s.n_mod_since_analyze > 0)
    and (s.last_analyze is null and s.last_autoanalyze is null
         or s.n_mod_since_analyze > 50 + 0.1 * s.n_live_tup)
  order by s.n_mod_since_analyze desc
  limit $1`;

export type AnalyzeResult = { tables: string[]; ms: number };

/** Analyzes up to `max` tables that need it. */
export async function analyzeStale(db: Db, opts: { max?: number; yieldEach?: () => Promise<void> } = {}): Promise<AnalyzeResult> {
  const t0 = performance.now();
  const due = (await db.query<{ name: string }>(STALE_TABLES_SQL, [opts.max ?? 200])).rows.map((r) => r.name);
  const done: string[] = [];
  for (const name of due) {
    // Names come from the catalog, quoted by format('%I.%I').
    await db.exec(`analyze ${name}`);
    done.push(name);
    // Between tables the thread is free (setImmediate in Node; a zero timer in the background window).
    await (opts.yieldEach ?? (() => new Promise<void>((r) => (typeof setImmediate === "function" ? setImmediate(r) : setTimeout(r, 0)))))();
  }
  return { tables: done, ms: Math.round(performance.now() - t0) };
}

const mb = (b: number) => `${(b / 1_048_576).toFixed(1)} MB`;

/**
 * Runs analyzeStale a little after launch and then every `everyMs`, one round
 * at a time; in a round where tables have many dead rows and the engine is
 * quiet (`quiet`, by default the event loop under 15% busy for 30 s), vacuums
 * them too (`vacuum: false` turns that off).
 */
export function startAnalyzer(deps: {
  db: Db;
  log: (m: string) => void;
  stopped: () => boolean;
  firstMs?: number;
  everyMs?: number;
  vacuum?: false | Omit<VacuumOptions, "stopped">;
  quiet?: () => Promise<boolean>;
  /** Called after each round (tests). */
  onRound?: () => void;
}): () => void {
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const round = async () => {
    if (deps.stopped() || running) return;
    running = true;
    try {
      const r = await analyzeStale(deps.db);
      if (r.tables.length) deps.log(`analyzed ${r.tables.length} table${r.tables.length === 1 ? "" : "s"} in ${r.ms} ms`);
      if (deps.vacuum !== false && !deps.stopped() && (await vacuumDue(deps.db, deps.vacuum?.minDead)) && (await (deps.quiet ?? (() => eventLoopQuiet()))())) {
        const v = await vacuumDead(deps.db, { ...deps.vacuum, stopped: deps.stopped });
        if (v.tables.length) {
          deps.log(
            `vacuumed ${v.tables.length} table${v.tables.length === 1 ? "" : "s"} in ${v.ms} ms (longest ${v.maxMs} ms, ${mb(v.freedBytes)} given back${v.left ? `, ${v.left} left for the next round` : ""})`,
          );
        }
      }
    } catch (e) {
      deps.log(`analyze failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    } finally {
      running = false;
      deps.onRound?.();
    }
    if (!deps.stopped()) timer = setTimeout(() => void round(), deps.everyMs ?? 15 * 60_000);
  };
  timer = setTimeout(() => void round(), deps.firstMs ?? 90_000);
  return () => {
    if (timer) clearTimeout(timer);
  };
}
