import type { PGlite } from "@electric-sql/pglite";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CleanField } from "@climbos/leads/directory-clean";
import type { DuckDBConnection } from "../duck";
import { lit } from "../duck";
import { CACHE_COLUMNS, type ValueCache } from "./cache";

// What each value's status is once people's decisions are counted in.
//
// The machine's results are in the value cache (cache.ts); people's decisions
// are in Postgres, where they sync to the team:
//   public.directory_clean_values  one row per value someone decided on (accepted, rejected, undone), with who and when
//   public.directory_clean_scopes  one row per bulk decision ("Undo" a field, a dataset's or a run's fixes,
//                                  "Accept all above 90%"), so a bulk decision is one row however many values it covers
// A value's status, newest rule first:
//   1. a decision on that value (Postgres row)            -> that decision
//   2. bulk decisions, oldest first, each on the values whose machine status was already what it covers at the time
//      (status_at <= decided_at): undo takes auto/accepted back, accept/reject settle review values above a confidence
//   3. else the machine's status
// Searches, the review list and the counts all read this one relation (DuckDB), so none of them pages through Postgres.

export const DECIDED = ["accepted", "rejected", "undone"] as const;
export const MACHINE = ["auto", "review", "none"] as const;

export type Scope = {
  id: string;
  kind: "undo" | "accept" | "reject";
  field: CleanField | null;
  dataset_id: string | null;
  run_id: string | null;
  batch: number | null;
  min_confidence: number | null;
  decided_by: string | null;
  /** Milliseconds since 1970. */
  at: number;
};

export async function loadScopes(db: PGlite): Promise<Scope[]> {
  const r = await db.query<Omit<Scope, "at"> & { decided_at: string | Date }>(
    "select id::text, kind, field, dataset_id::text, run_id::text, batch, min_confidence, decided_by::text, decided_at from public.directory_clean_scopes order by decided_at, id",
  );
  return r.rows.map((x) => ({ ...x, batch: x.batch === null ? null : Number(x.batch), min_confidence: x.min_confidence === null ? null : Number(x.min_confidence), at: new Date(x.decided_at).getTime() }));
}

/** The SQL condition a bulk decision covers (on a relation with the cache's columns, aliased `alias`). */
export function scopeCovers(s: Scope, alias = "v"): string {
  const conds: string[] = [`${alias}.status_at <= ${Math.floor(s.at)}`];
  if (s.kind === "undo") conds.push(`${alias}.status in ('auto', 'accepted')`);
  else conds.push(`${alias}.status = 'review'`, `${alias}.suggestion is not null`, `${alias}.confidence >= ${Number(s.min_confidence ?? 1) - 1e-6}`);
  if (s.field) conds.push(`${alias}.field = ${lit(s.field)}`);
  if (s.dataset_id) conds.push(`${alias}.first_dataset = ${lit(s.dataset_id)}`);
  if (s.run_id) conds.push(`${alias}.run_id = ${lit(s.run_id)}`);
  if (s.batch !== null) conds.push(`${alias}.batch = ${Number(s.batch)}`);
  return conds.join(" and ");
}

const SCOPE_STATUS = { undo: "undone", accept: "accepted", reject: "rejected" } as const;

const COLS = CACHE_COLUMNS.filter(([c]) => c !== "seq");
const ms = (col: string) => `(extract(epoch from ${col}) * 1000)::bigint`;

/**
 * Copies people's decisions on single values (Postgres) into DuckDB temp table `table`, with the cache's columns. Paged
 * by key, so no statement holds the window's database for long. Returns how many.
 */
export async function loadDecided(db: PGlite, c: DuckDBConnection, workRoot: string, opts: { field?: CleanField | null; table?: string } = {}): Promise<number> {
  const table = opts.table ?? "aic_dec";
  mkdirSync(workRoot, { recursive: true });
  const json = join(workRoot, `decided-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ndjson`);
  let n = 0;
  try {
    writeFileSync(json, "");
    let after: [string, string] = ["", ""];
    for (;;) {
      const r = await db.query<Record<string, unknown>>(
        `select field, value_key, value, suggestion::text as suggestion, context::text as context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen,
                first_dataset::text as first_dataset, run_id::text as run_id, batch,
                ${ms("coalesce(decided_at, updated_at)")} as first_at, ${ms("coalesce(decided_at, updated_at)")} as status_at, ${ms("updated_at")} as updated_at
           from public.directory_clean_values
          where status in ('accepted', 'rejected', 'undone') ${opts.field ? "and field = $3" : ""} and (field, value_key) > ($1, $2)
          order by field, value_key limit 5000`,
        opts.field ? [after[0], after[1], opts.field] : [after[0], after[1]],
      );
      if (r.rows.length) writeFileSync(json, r.rows.map((x) => JSON.stringify(Object.fromEntries(COLS.map(([k]) => [k, x[k] ?? null])))).join("\n") + "\n", { flag: "a" });
      n += r.rows.length;
      if (r.rows.length < 5000) break;
      const last = r.rows[r.rows.length - 1]!;
      after = [String(last.field), String(last.value_key)];
      await new Promise<void>((res) => setImmediate(res));
    }
    const spec = `{${COLS.map(([k, t]) => `'${k}': '${t}'`).join(", ")}}`;
    await c.run(
      n
        ? `create or replace temp table ${table} as select * from read_json(${lit(json)}, format = 'newline_delimited', columns = ${spec})`
        : `create or replace temp table ${table} as select ${COLS.map(([k, t]) => `null::${t} as ${k}`).join(", ")} where false`,
    );
    return n;
  } finally {
    rmSync(json, { force: true });
  }
}

/**
 * Every value with its status once decisions are counted in (the cache's columns, no seq). `dec` is the temp table
 * loadDecided() made on the same connection; `field` narrows it to one field.
 */
export function effectiveSql(cache: ValueCache, scopes: Scope[], dec = "aic_dec", field?: CleanField | null): string {
  const cols = COLS.map(([c]) => c).join(", ");
  let rel = `(select ${cols} from ${cache.sql()} c${field ? ` where c.field = ${lit(field)}` : ""})`;
  // Bulk decisions in the order they were made: each sees the statuses the ones before it left.
  for (const s of scopes) {
    if (field && s.field && s.field !== field) continue;
    rel = `(select * replace (case when ${scopeCovers(s, "v")} then '${SCOPE_STATUS[s.kind]}' else v.status end as status) from ${rel} v)`;
  }
  const decided = `(select ${cols} from ${dec}${field ? ` where field = ${lit(field)}` : ""})`;
  return `(select ${cols} from ${rel} m anti join ${decided} d on d.field = m.field and d.value_key = m.value_key
    union all by name select ${cols} from ${decided})`;
}
