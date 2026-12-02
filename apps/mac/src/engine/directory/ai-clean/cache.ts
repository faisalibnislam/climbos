import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CleanField } from "@climbos/leads/directory-clean";
import type { DuckDBConnection } from "../duck";
import { lit, rows } from "../duck";

// The AI clean-up's value cache on disk (decided 2026-12-02, "Faster AI clean-up").
//
// One row per distinct value the pass worked on (title, company name variant,
// industry text, place text): the suggestion, who made it (rule, e5, gliner,
// qwen), how sure, the pipeline it was worked out with, its stage and the
// machine's status (auto, review, none). These rows used to live in Postgres
// (public.directory_clean_values), where 3.1M of them on the owner's Mac made
// every read and write of the pass hold the window's single-threaded database
// for minutes. They are now Parquet files under <directory>/aiclean/values/,
// read and written with DuckDB like the rest of the Directory:
//
//   manifest.json      { version, seq, base, deltas[] }, written atomically
//   base-v<N>.parquet  every value, sorted by field and key
//   d<seq>.parquet     changes since the base (each key once per file; the highest seq wins)
//
// Only this job writes here (one clean-up job runs at a time). Readers (the
// review page, the apply step) read whatever the manifest names when they start;
// files a new manifest no longer names are deleted 30 s later.
//
// What people decide (accepted, rejected, undone, with who and when) stays in
// Postgres and syncs to the team (rpc.ts, effective.ts). The cache only holds
// what the machine worked out, which each Mac can work out again.

export type CacheStatus = "auto" | "review" | "none";

/** A value as the machine left it. suggestion and context are JSON text; times are milliseconds since 1970. */
export type CacheRow = {
  field: CleanField;
  value_key: string;
  value: string;
  suggestion: string | null;
  context: string;
  cleaned_by: string;
  confidence: number;
  model: string;
  pipeline: string;
  /** 1 rules done, 2 models done, 3 finished. */
  stage: number;
  status: string;
  reason: string | null;
  rows_seen: number;
  first_dataset: string | null;
  run_id: string | null;
  batch: number;
  /** When the value was first worked out on this Mac (kept across later writes). */
  first_at: number;
  /** When its machine status last changed (kept while the status stays): what a bulk decision is compared with. */
  status_at: number;
  updated_at: number;
};

/** The columns of every cache file, in order, with their DuckDB types. */
export const CACHE_COLUMNS: [keyof CacheRow | "seq", string][] = [
  ["field", "VARCHAR"],
  ["value_key", "VARCHAR"],
  ["value", "VARCHAR"],
  ["suggestion", "VARCHAR"],
  ["context", "VARCHAR"],
  ["cleaned_by", "VARCHAR"],
  ["confidence", "DOUBLE"],
  ["model", "VARCHAR"],
  ["pipeline", "VARCHAR"],
  ["stage", "INTEGER"],
  ["status", "VARCHAR"],
  ["reason", "VARCHAR"],
  ["rows_seen", "BIGINT"],
  ["first_dataset", "VARCHAR"],
  ["run_id", "VARCHAR"],
  ["batch", "INTEGER"],
  ["first_at", "BIGINT"],
  ["status_at", "BIGINT"],
  ["updated_at", "BIGINT"],
  ["seq", "BIGINT"],
];
const ROW_COLUMNS = CACHE_COLUMNS.filter(([c]) => c !== "seq");
const COLUMN_LIST = CACHE_COLUMNS.map(([c]) => c).join(", ");
/** The columns compared to tell whether a write changes anything (rows_seen counts only when it grows). */
const COMPARED = ["value", "suggestion", "context", "cleaned_by", "confidence", "model", "pipeline", "stage", "status", "reason"];

/** An empty relation with the cache's columns. */
export const EMPTY_CACHE_SQL = `(select ${CACHE_COLUMNS.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;

type Manifest = { version: number; seq: number; base: string | null; deltas: string[]; updated_at: string };

/** How a write treats a value the cache already has. */
export type WriteMode =
  /** The pass's own results: the new row wins; nothing is written when nothing changed. */
  | "pass"
  /** Rows moved in from Postgres (old installs, or a teammate on an older climbOS): only when newer than what's here. */
  | "absorb";

export class ValueCache {
  private m: Manifest;
  private readonly file: string;
  private buffer: (CacheRow & { ord: number })[] = [];
  private ord = 0;

  constructor(
    readonly root: string,
    /** Where write buffers go while they're read in (a folder backups leave out). */
    readonly workRoot: string,
  ) {
    mkdirSync(root, { recursive: true });
    this.file = join(root, "manifest.json");
    this.m = this.read();
  }

  private read(): Manifest {
    const fresh: Manifest = { version: 0, seq: 0, base: null, deltas: [], updated_at: new Date().toISOString() };
    if (!existsSync(this.file)) return fresh;
    try {
      return { ...fresh, ...(JSON.parse(readFileSync(this.file, "utf8")) as Manifest) };
    } catch {
      return fresh;
    }
  }

  /** Reads the manifest again (a backup restore put the files back). */
  reload(): void {
    mkdirSync(this.root, { recursive: true });
    this.m = this.read();
    this.buffer = [];
  }

  /** Changes with every write: lets readers keep results worked out from the same files. */
  get version(): number {
    return this.m.version;
  }

  get deltaCount(): number {
    return this.m.deltas.length;
  }

  /** Rows waiting in memory for the next flush. */
  get pending(): number {
    return this.buffer.length;
  }

  private path(f: string): string {
    return join(this.root, f);
  }

  /** Files the manifest names that are on disk (a file a restore couldn't bring back is skipped: the cache is rebuilt as needed). */
  private live(): { base: string | null; deltas: string[] } {
    const base = this.m.base && existsSync(this.path(this.m.base)) ? this.path(this.m.base) : null;
    return { base, deltas: this.m.deltas.map((d) => this.path(d)).filter((p) => existsSync(p)) };
  }

  /** A FROM-able relation with every cached value once (the newest write of each), all columns. */
  sql(): string {
    const { base, deltas } = this.live();
    if (!base && !deltas.length) return EMPTY_CACHE_SQL;
    const b = base ? `read_parquet(${lit(base)})` : null;
    if (!deltas.length) return `(select ${COLUMN_LIST} from ${b})`;
    const d = `read_parquet([${deltas.map(lit).join(", ")}])`;
    // The newest row per key: a semi join to the (key, max seq) list, never a window over whole rows.
    const latest = `select x.* from ${d} x semi join (select field, value_key, max(seq) as s from ${d} group by all) m on m.field = x.field and m.value_key = x.value_key and m.s = x.seq`;
    if (!b) return `(select ${COLUMN_LIST} from (${latest}))`;
    return `(select ${COLUMN_LIST} from ${b} o anti join (select distinct field, value_key from ${d}) k on k.field = o.field and k.value_key = o.value_key
      union all by name ${latest})`;
  }

  /** Adds rows to the next write (the last one added for a key wins). */
  add(list: CacheRow[]): void {
    // Exactly the file's columns (read_json reads these keys only).
    for (const r of list) this.buffer.push({ ...(Object.fromEntries(ROW_COLUMNS.map(([c]) => [c, r[c as keyof CacheRow] ?? null])) as CacheRow), ord: this.ord++ });
  }

  /**
   * Writes the buffered rows as one change file, merged with what the cache has: rows_seen keeps the larger count,
   * first_dataset and first_at the first ones, status_at the time the status last changed. Rows that change nothing
   * aren't written. Returns how many rows were written.
   */
  async flush(c: DuckDBConnection, mode: WriteMode = "pass"): Promise<number> {
    if (!this.buffer.length) return 0;
    mkdirSync(this.workRoot, { recursive: true });
    const seq = this.m.seq + 1;
    const json = join(this.workRoot, `cache-${seq}.ndjson`);
    const target = `d${seq}.parquet`;
    const list = this.buffer;
    // Written in parts: a single string of hundreds of thousands of rows can be bigger than a string may be.
    writeFileSync(json, "");
    for (let i = 0; i < list.length; i += 20_000) {
      const part = list.slice(i, i + 20_000).map((r) => JSON.stringify(r)).join("\n") + "\n";
      writeFileSync(json, part, { flag: "a" });
    }
    const spec = `{${[...ROW_COLUMNS, ["ord", "BIGINT"] as [string, string]].map(([n, t]) => `'${n}': '${t}'`).join(", ")}}`;
    const fresh = `(select * from read_json(${lit(json)}, format = 'newline_delimited', columns = ${spec}) qualify row_number() over (partition by field, value_key order by ord desc) = 1)`;
    const cur = this.sql();
    const keep =
      mode === "absorb"
        ? "o.field is null or o.updated_at < n.updated_at"
        : `o.field is null or (${COMPARED.map((x) => `o.${x}`).join(", ")}) is distinct from (${COMPARED.map((x) => `n.${x}`).join(", ")}) or n.rows_seen > o.rows_seen`;
    const cols = ROW_COLUMNS.map(([col]) => {
      if (col === "rows_seen") return "greatest(coalesce(o.rows_seen, 0), n.rows_seen) as rows_seen";
      if (col === "first_dataset") return "coalesce(o.first_dataset, n.first_dataset) as first_dataset";
      if (col === "first_at") return "least(coalesce(o.first_at, n.first_at), n.first_at) as first_at";
      if (col === "status_at") return "case when o.status is not distinct from n.status then least(coalesce(o.status_at, n.status_at), n.status_at) else n.status_at end as status_at";
      return `n.${col}`;
    });
    try {
      await c.run(`copy (
          select ${cols.join(", ")}, ${seq}::bigint as seq
            from ${fresh} n
            left join (select o.* from ${cur} o semi join ${fresh} k on k.field = o.field and k.value_key = o.value_key) o on o.field = n.field and o.value_key = n.value_key
           where ${keep}
           order by n.field, n.value_key
        ) to ${lit(this.path(`${target}.tmp`))} (format parquet, compression zstd)`);
      const written = Number((await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(this.path(`${target}.tmp`))})`))[0]!.n);
      this.buffer = [];
      if (!written) {
        rmSync(this.path(`${target}.tmp`), { force: true });
        return 0;
      }
      renameSync(this.path(`${target}.tmp`), this.path(target));
      this.save({ ...this.m, seq, deltas: [...this.m.deltas, target] });
      return written;
    } finally {
      rmSync(json, { force: true });
    }
  }

  /**
   * Folds every change file into a new base, sorted by field and key. `set` rewrites columns on the way
   * (e.g. { stage: "case when stage = 1 then 2 else stage end" }).
   */
  async compact(c: DuckDBConnection, set: Partial<Record<keyof CacheRow, string>> = {}): Promise<void> {
    const { base, deltas } = this.live();
    if (!base && !deltas.length) return;
    if (!deltas.length && !Object.keys(set).length) return;
    const v = this.m.version + 1;
    const target = `base-v${v}.parquet`;
    const cols = CACHE_COLUMNS.map(([col]) => (col === "seq" ? "0::bigint as seq" : set[col as keyof CacheRow] ? `${set[col as keyof CacheRow]} as ${col}` : col));
    await c.run(`copy (select ${cols.join(", ")} from ${this.sql()} order by field, value_key) to ${lit(this.path(`${target}.tmp`))} (format parquet, compression zstd)`);
    renameSync(this.path(`${target}.tmp`), this.path(target));
    this.save({ ...this.m, base: target, deltas: [] });
  }

  /** Compacts when the change files pile up (each read opens every one). */
  async compactIfMany(c: DuckDBConnection, max = 16): Promise<boolean> {
    if (this.m.deltas.length < max) return false;
    await this.compact(c);
    return true;
  }

  private save(next: Omit<Manifest, "version" | "updated_at">): void {
    const old = [this.m.base, ...this.m.deltas].filter((f): f is string => !!f);
    this.m = { ...next, version: this.m.version + 1, updated_at: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.m, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    const now = new Set([this.m.base, ...this.m.deltas]);
    // Files the manifest no longer names go a little later (a read that started on them finishes first).
    for (const f of old) if (!now.has(f)) setTimeout(() => rmSync(this.path(f), { force: true }), 30_000).unref?.();
  }

  /** Every file and the buffer go (a full reset). */
  clear(): void {
    rmSync(this.root, { recursive: true, force: true });
    mkdirSync(this.root, { recursive: true });
    this.m = { version: 0, seq: 0, base: null, deltas: [], updated_at: new Date().toISOString() };
    this.buffer = [];
  }
}

/** A cache row as read back with rows() (JSON text parsed by the caller where needed). */
export type CachedRow = CacheRow & { seq: number };

/** JSON text for the cache (objects only; anything else is stored as null). */
export const jsonText = (v: unknown): string | null => (v && typeof v === "object" ? JSON.stringify(v) : typeof v === "string" ? v : null);

/** Parses a cache row's JSON text column. */
export function parseJson<T = Record<string, unknown>>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") return v as T;
  try {
    return JSON.parse(String(v)) as T;
  } catch {
    return null;
  }
}
