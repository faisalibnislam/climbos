import { cpus, totalmem } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DuckDBInstance, type DuckDBConnection, type DuckDBValue } from "@duckdb/node-api";

// DuckDB for the Directory (docs/Plan.md 10.7, 10.14, 10.17): one in-process
// instance with a memory cap and a spill folder, so a 30 GB import or a scan
// of 300M rows never needs the data in memory. PGlite keeps the directory's
// metadata (datasets, jobs, reveals); the people live in Parquet files.

export type Duck = {
  /** The in-process instance (absent when DuckDB runs in its own process). */
  instance?: DuckDBInstance;
  /** A new connection (one per concurrent query: imports and searches each use their own). */
  connect(): Promise<DuckDBConnection>;
  close(): void;
  memoryLimit: string;
  threads: number;
  /** Runs `sql` now and again whenever DuckDB restarts (macros), replacing what was defined under `key`. */
  define(key: string, sql: string): Promise<void>;
  /** After a heavy job: restarts DuckDB's process once no connection is open, giving its memory back. No-op in process. */
  recycle(): void;
  /**
   * Between steps of a long job: when no connection is open and DuckDB's process holds more than its cap plus 1 GB
   * (macOS keeps freed pages in the process), stops it so the next connection starts a fresh one. Also runs on its
   * own whenever the last connection closes. No-op in process.
   */
  relieve(): Promise<void>;
  /** Memory used by DuckDB's own process (0 in process). */
  rss(): Promise<number>;
  /** DuckDB's own process id (null in process or before it starts). */
  pid(): number | null;
};

/**
 * About an eighth of this computer's memory, between 1 and 8 GB: 2 GB on a
 * 16 GB Mac. DuckDB's process peaks at about its cap plus 1.5 GB (Parquet
 * buffers per thread aren't counted), so with the engine's ~2 GB the whole
 * app stays under 6 GB there (Plan 10.14, 10.17).
 */
export function defaultMemoryLimit(total = totalmem()): string {
  const gb = Math.min(8, Math.max(1, Math.floor((total / 1024 ** 3) * 0.125)));
  return `${gb}GB`;
}

export async function openDuck(opts: { tempDir: string; memoryLimit?: string; threads?: number; child?: boolean }): Promise<Duck> {
  mkdirSync(opts.tempDir, { recursive: true });
  const memoryLimit = opts.memoryLimit || defaultMemoryLimit();
  // Leave a core or two for the interface and the rest of the engine.
  // At most 8: each thread keeps its own Parquet read and write buffers, which DuckDB's memory cap doesn't count.
  const threads = opts.threads ?? Math.min(8, Math.max(1, cpus().length - 2));
  const config = {
    memory_limit: memoryLimit,
    threads: String(threads),
    temp_directory: opts.tempDir,
    // A partitioned write (people by country and block, search rows by country, merge batches) keeps up to this many
    // rows per thread and partition before writing them out; the default (524,288) grows with the data, outside the cap.
    partitioned_write_flush_threshold: "50000",
    // Never fetch extensions from the internet behind the user's back.
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "true",
  };
  // DuckDB's own process gets a spill folder of its own each time it starts (an old one finishing must not remove
  // the new one's spill files).
  if (opts.child) return openChildDuck(config, memoryLimit, threads);
  const instance = await DuckDBInstance.create(":memory:", config);
  const setup = await instance.connect();
  await setup.run(MACROS);
  setup.closeSync();
  return {
    instance,
    connect: () => instance.connect(),
    close: () => instance.closeSync(),
    memoryLimit,
    threads,
    define: async (_key, sql) => {
      const c = await instance.connect();
      try {
        await c.run(sql);
      } finally {
        c.closeSync();
      }
    },
    recycle: () => {},
    relieve: async () => {},
    rss: async () => 0,
    pid: () => null,
  };
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/**
 * DuckDB in its own process (duck-child.mjs): connections are proxies that
 * send SQL over IPC. Started on first use; after recycle() it stops once no
 * connection is open and starts again with the next one, replaying define()d
 * setup (macros live in the instance).
 */
async function openChildDuck(config: Record<string, string>, memoryLimit: string, threads: number): Promise<Duck> {
  const script = fileURLToPath(new URL("./duck-child.mjs", import.meta.url));
  const defs = new Map<string, string>([["macros", MACROS]]);
  let proc: ChildProcess | null = null;
  let starting: Promise<ChildProcess> | null = null;
  let seq = 0;
  let open = 0;
  let recycleWanted = false;
  // Calls waiting for an answer, per process (an old process stopping fails only its own calls).
  const waiting = new WeakMap<ChildProcess, Map<number, Pending>>();

  const call = (p: ChildProcess, msg: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const pending = waiting.get(p)!;
      pending.set(id, { resolve, reject });
      p.send({ ...msg, id }, (err) => {
        if (err) {
          pending.delete(id);
          reject(err);
        }
      });
    });

  const start = (): Promise<ChildProcess> => {
    if (proc) return Promise.resolve(proc);
    if (starting) return starting;
    starting = (async () => {
      const p = fork(script, [], { serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"] });
      const pending = new Map<number, Pending>();
      waiting.set(p, pending);
      p.on("message", (m: { id: number; ok: boolean; value: unknown }) => {
        const w = pending.get(m.id);
        if (!w) return;
        pending.delete(m.id);
        if (m.ok) w.resolve(m.value);
        else w.reject(new Error(String(m.value)));
      });
      p.on("exit", () => {
        if (proc === p) proc = null;
        for (const [id, w] of pending) {
          pending.delete(id);
          w.reject(new Error("DuckDB's process stopped."));
        }
      });
      const spill = join(config.temp_directory!, `p${p.pid}`);
      mkdirSync(spill, { recursive: true });
      p.once("exit", () => rmSync(spill, { recursive: true, force: true }));
      await call(p, { op: "open", config: { ...config, temp_directory: spill } });
      const c = `setup-${++seq}`;
      await call(p, { op: "connect", conn: c });
      for (const sql of defs.values()) await call(p, { op: "run", conn: c, sql });
      await call(p, { op: "close", conn: c });
      proc = p;
      return p;
    })();
    try {
      return starting;
    } finally {
      void starting.finally(() => (starting = null));
    }
  };

  // Past this, an idle process is restarted (its footprint otherwise only grows from job to job).
  const relieveAt = parseBytes(memoryLimit) + 1024 ** 3;
  const relieve = async () => {
    const p = proc;
    if (!p || open > 0 || starting) return;
    const rss = (await call(p, { op: "rss" }).catch(() => 0)) as number;
    if (rss > relieveAt && proc === p && open === 0) {
      recycleWanted = true;
      maybeStop();
    }
  };

  const maybeStop = () => {
    if (!recycleWanted || open > 0 || !proc) return;
    recycleWanted = false;
    const p = proc;
    proc = null;
    void call(p, { op: "exit" }).catch(() => {});
  };

  const connect = async (): Promise<DuckDBConnection> => {
    // Counted from the start, so a recycle can't stop the process while this connection is being opened.
    open++;
    let p: ChildProcess;
    const conn = `c${++seq}`;
    try {
      p = await start();
      await call(p, { op: "connect", conn });
    } catch (e) {
      open--;
      throw e;
    }
    let progress = { percentage: -1, rows_processed: 0n, total_rows_to_process: 0n };
    let closed = false;
    // Statements on one connection run in order (an appender's rows land before the next statement).
    let queue: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = queue.then(fn, fn);
      queue = next.catch(() => {});
      return next;
    };
    const proxy = {
      run: async (sql: string, params?: DuckDBValue[]) => {
        await inTurn(() => call(p, { op: "run", conn, sql, params: params ?? null }));
      },
      runAndReadAll: async (sql: string, params?: DuckDBValue[]) => {
        const got = (await inTurn(() => call(p, { op: "read", conn, sql, params: params ?? null }))) as { rows: Record<string, unknown>[]; names: string[]; types: unknown[] };
        return {
          getRowObjectsJS: () => got.rows,
          columnNames: () => got.names,
          columnTypes: () => got.types,
          getColumnsJS: () => got.names.map((n) => got.rows.map((r) => r[n])),
        };
      },
      /** Rows kept here with their cell types and sent in one go on closeSync (the next statement waits for them). */
      createAppender: async (table: string) => {
        const cells: [kind: string, value: unknown][][] = [];
        let row: [string, unknown][] = [];
        const add = (kind: string) => (v?: unknown) => void row.push([kind, v ?? null]);
        return {
          appendNull: add("null"),
          appendBoolean: add("boolean"),
          appendInteger: add("integer"),
          appendDouble: add("double"),
          appendVarchar: add("varchar"),
          appendBigInt: add("bigint"),
          endRow: () => {
            cells.push(row);
            row = [];
          },
          closeSync: () => void inTurn(() => call(p, { op: "append", conn, table, rows: cells })).catch(() => {}),
          flushSync: () => {},
        };
      },
      /** DuckDB's estimate, refreshed in the background (a read returns the last one). */
      get progress() {
        void call(p, { op: "progress", conn })
          .then((v) => {
            const x = v as { percentage: number; rows_processed: number; total_rows_to_process: number } | null;
            if (x) progress = { percentage: x.percentage, rows_processed: BigInt(x.rows_processed), total_rows_to_process: BigInt(x.total_rows_to_process) };
          })
          .catch(() => {});
        return progress;
      },
      interrupt: () => void call(p, { op: "interrupt", conn }).catch(() => {}),
      closeSync: () => {
        if (closed) return;
        closed = true;
        open--;
        void call(p, { op: "close", conn })
          .catch(() => {})
          .finally(() => {
            maybeStop();
            if (open === 0) void relieve();
          });
      },
    };
    return proxy as unknown as DuckDBConnection;
  };

  await start();
  return {
    connect,
    close: () => {
      const p = proc;
      proc = null;
      if (p) void call(p, { op: "exit" }).catch(() => {});
    },
    memoryLimit,
    threads,
    define: async (key, sql) => {
      defs.set(key, sql);
      if (!proc) return;
      const c = await connect();
      try {
        await c.run(sql);
      } finally {
        c.closeSync();
      }
    },
    recycle: () => {
      recycleWanted = true;
      maybeStop();
    },
    relieve,
    rss: async () => (proc ? ((await call(proc, { op: "rss" }).catch(() => 0)) as number) : 0),
    pid: () => proc?.pid ?? null,
  };
}

/**
 * Before a partitioned write: DuckDB keeps up to partitioned_write_flush_threshold rows per thread and partition
 * before writing them out (outside its memory cap), so with many partitions (countries x id blocks, index buckets,
 * merge buckets) memory grew with the directory. This sets the threshold so the rows held stay within about 512 MB
 * (partitions x threads x threshold x rowBytes), whatever the size. When the write has only `rows` rows in all, it
 * can't hold more than that, so small writes keep the full threshold (tiny flushes are ~50x slower per row).
 */
export function partitionBudgetSql(partitions: number, threads = 8, rowBytes = 350, rows = Infinity): string {
  const allowed = Math.floor(PARTITION_BUDGET_BYTES / Math.max(1, rowBytes));
  const perPartition = rows <= allowed ? 50_000 : Math.max(512, Math.min(50_000, Math.floor(allowed / Math.max(1, partitions * threads))));
  return `set partitioned_write_flush_threshold = ${perPartition}`;
}

const PARTITION_BUDGET_BYTES = 512 * 1024 * 1024;

/**
 * At most this many partitions are written by one statement. Wider writes with many threads and small flushes slowed
 * down sharply with size (64 buckets: 22 s at 50M, 856 s at 100M); 16 keep each flush thousands of rows.
 */
export const MAX_PARTITIONS_PER_WRITE = 16;

/**
 * COPY ... PARTITION_BY (col) with memory that doesn't grow with the number of partitions: up to 16 partitions are
 * written directly; more are first split into up to 16 groups of neighbouring values (col // per), and each group is
 * split the same way in turn, until a write has 16 partitions or fewer. `col` is an integer expression column of
 * `select` (kept in the output as the folder name, like PARTITION_BY), `n` the number of partitions expected (values
 * 0 to n-1), `options` the COPY options (format, compression, filename pattern...), `rowBytes` about how big a row is
 * in memory (index keys ~64, people ~350) and `rows` how many there are, when known. Calls `onPass(done, total)` as
 * top-level groups finish.
 */
export async function partitionedCopy(
  c: DuckDBConnection,
  o: {
    select: string;
    col: string;
    n: number;
    out: string;
    tmp: string;
    options: string;
    threads?: number;
    rowBytes?: number;
    rows?: number;
    /** The first value of `col` (inner levels of the split). */
    base?: number;
    onPass?: (done: number, total: number) => void;
    run?: (sql: string) => Promise<void>;
  },
): Promise<void> {
  const run = o.run ?? ((sql: string) => c.run(sql).then(() => undefined));
  mkdirSync(o.out, { recursive: true });
  const base = o.base ?? 0;
  if (o.n <= MAX_PARTITIONS_PER_WRITE) {
    await c.run(partitionBudgetSql(o.n, o.threads, o.rowBytes, o.rows));
    await run(`copy (${o.select}) to ${lit(o.out)} (${o.options}, partition_by (${o.col}), overwrite_or_ignore true)`);
    return;
  }
  // Up to 16 groups of `per` neighbouring values.
  const per = Math.ceil(o.n / MAX_PARTITIONS_PER_WRITE);
  const { rmSync: rm, readdirSync: ls } = await import("node:fs");
  rm(o.tmp, { recursive: true, force: true });
  await c.run(partitionBudgetSql(MAX_PARTITIONS_PER_WRITE, o.threads, o.rowBytes, o.rows));
  await run(`copy (select *, ((${o.col}) - ${base}) // ${per} as pgroup from (${o.select})) to ${lit(o.tmp)} (format parquet, compression zstd, row_group_size 100000, partition_by (pgroup))`);
  const groups = ls(o.tmp).filter((d) => d.startsWith("pgroup="));
  for (let i = 0; i < groups.length; i++) {
    const g = Number(groups[i]!.slice("pgroup=".length));
    const files = lit(`${o.tmp}/${groups[i]}/*.parquet`);
    // The group's own row count (from the file footers) lets a small group keep the full flush threshold.
    const [cnt] = await rows<{ n: number }>(c, `select coalesce(sum(num_rows), 0)::bigint as n from parquet_file_metadata(${files})`);
    // Values base+g*per .. base+g*per+per-1 (the column keeps its value), split again if there are more than 16.
    await partitionedCopy(c, {
      ...o,
      select: `select * from read_parquet(${files}, hive_partitioning = false)`,
      n: per,
      base: base + g * per,
      tmp: `${o.tmp}-${g}`,
      rows: cnt?.n,
      onPass: undefined,
      run: undefined,
    });
    rm(`${o.tmp}/${groups[i]}`, { recursive: true, force: true });
    o.onPass?.(i + 1, groups.length);
  }
  rm(o.tmp, { recursive: true, force: true });
}

/** "2GB", "512MB", "1.5GiB" as bytes (0 when unreadable). */
export function parseBytes(v: string): number {
  const m = /^\s*([\d.]+)\s*([kmgt]?)i?b?\s*$/i.exec(v);
  if (!m) return 0;
  return Number(m[1]) * 1024 ** "_kmgt".indexOf((m[2] || "_").toLowerCase());
}

/** A SQL string literal. */
export const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Rows as plain JSON-friendly objects (BIGINT and HUGEINT as numbers when they fit, lists as arrays). */
export async function rows<T = Record<string, unknown>>(c: DuckDBConnection, sql: string, params?: DuckDBValue[]): Promise<T[]> {
  const r = await c.runAndReadAll(sql, params);
  return r.getRowObjectsJS().map((o) => plain(o) as T);
}

function plain(v: unknown): unknown {
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

export type QueryProgress = { percent: number | null; rows: number; total: number };

/**
 * Runs a long statement and calls onProgress about every `everyMs` with DuckDB's
 * own estimate, so a 300M-row step still moves a progress bar. `cancel` lets the
 * caller stop it (the statement then fails with an interrupt error).
 */
export async function runWithProgress(
  c: DuckDBConnection,
  sql: string,
  onProgress: (p: QueryProgress) => void,
  opts: { everyMs?: number; params?: DuckDBValue[]; shouldStop?: () => boolean } = {},
): Promise<void> {
  const timer = setInterval(() => {
    if (opts.shouldStop?.()) {
      c.interrupt();
      return;
    }
    const p = c.progress;
    onProgress({ percent: p.percentage >= 0 ? p.percentage : null, rows: Number(p.rows_processed), total: Number(p.total_rows_to_process) });
  }, opts.everyMs ?? 500);
  try {
    await c.run(sql, opts.params);
  } finally {
    clearInterval(timer);
  }
}

// Text clean-up shared by the import and the search, kept identical to
// packages/leads/src/directory.ts (directory-normalise.test.ts checks them
// against normaliseDirectoryRow on tricky rows).
const WS = String.raw`[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]`;
const EMAIL_RE = String.raw`[a-z0-9.!#$%&''*+/=?^_` + "`" + String.raw`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)`;
const DOMAIN_RE = String.raw`[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}`;

export const MACROS = String.raw`
create or replace macro jtrim(s) as regexp_replace(s, '^${WS}+|${WS}+$', '', 'g');
create or replace macro field(s) as nullif(jtrim(s), '');
create or replace macro cut(s, n) as nullif(left(trim(regexp_replace(s, '${WS}+', ' ', 'g')), n), '');

create or replace macro email_pick(raw) as lower(regexp_replace(jtrim(list_filter(regexp_split_to_array(regexp_replace(raw, '^mailto:', '', 'i'), '[;,${WS.slice(1, -1)}]+'), x -> contains(x, '@'))[1]), '^<|>$', '', 'g'));
create or replace macro email_ok(e) as case when length(e) <= 254 and regexp_full_match(e, '${EMAIL_RE}') and length(split_part(e, '@', 1)) <= 64 then e end;
create or replace macro norm_email(raw) as email_ok(email_pick(raw));

create or replace macro domain_pick(raw) as regexp_replace(regexp_replace(regexp_extract(regexp_replace(regexp_replace(lower(jtrim(raw)), '^[a-z][a-z0-9+.-]*://', ''), '^[^@/]*@', ''), '^[^/?#:${WS.slice(1, -1)}]*'), '^www\d?\.', ''), '\.$', '');
create or replace macro domain_ok(d) as case when length(d) <= 253 and regexp_full_match(d, '${DOMAIN_RE}') then d end;
create or replace macro domain_from(raw) as domain_ok(domain_pick(raw));

create or replace macro url_of(t) as case when regexp_matches(t, '^https?://', 'i') then t else 'https://' || t end;
create or replace macro url_rest(u) as regexp_replace(u, '^[a-zA-Z][a-zA-Z0-9+.-]*://', '');
create or replace macro url_host(u) as lower(regexp_replace(regexp_replace(regexp_extract(url_rest(u), '^[^/?#]*'), '^.*@', ''), ':\d*$', ''));
create or replace macro url_path(u) as regexp_extract(url_rest(u), '^[^/?#]*(/[^?#]*)?', 1);
create or replace macro norm_website(raw) as case when domain_from(raw) is not null then left(
  (case when regexp_matches(jtrim(raw), '^http://', 'i') then 'http' else 'https' end) || '://' || url_host(url_of(jtrim(raw)))
  || (case when url_path(url_of(jtrim(raw))) in ('', '/') then '' else url_path(url_of(jtrim(raw))) end), 300) end;

create or replace macro phone_t(raw) as regexp_replace(jtrim(raw), '\s*(?:ext\.?|x|#)\s*\d+$', '', 'i');
create or replace macro phone_d1(plus, d) as case when not plus and starts_with(d, '00') then substr(d, 3) else d end;
create or replace macro phone_p1(plus, d) as plus or starts_with(d, '00');
create or replace macro phone_p2(p1, d1, cc) as p1 or (cc in ('US', 'CA') and (length(d1) = 10 or (length(d1) = 11 and starts_with(d1, '1'))));
create or replace macro phone_d2(p1, d1, cc) as case when not p1 and cc in ('US', 'CA') and length(d1) = 10 then '1' || d1 else d1 end;
create or replace macro phone_fin(p, d) as case when length(d) between 6 and 15 then (case when p then '+' || d else d end) end;
create or replace macro phone_x(plus, d, cc) as phone_fin(phone_p2(phone_p1(plus, d), phone_d1(plus, d), cc), phone_d2(phone_p1(plus, d), phone_d1(plus, d), cc));
create or replace macro norm_phone(raw, cc) as case when raw is not null then phone_x(starts_with(phone_t(raw), '+'), regexp_replace(phone_t(raw), '\D', '', 'g'), cc) end;

create or replace macro li_slug(raw) as lower(try(url_decode(regexp_extract(url_path(url_of(jtrim(raw))), '^/[iI][nN]/([^/?#]+)', 1))));
create or replace macro norm_linkedin(raw) as case when raw is not null
  and regexp_full_match(url_host(url_of(jtrim(raw))), '(?:.*\.)?linkedin\.com')
  and length(li_slug(raw)) between 2 and 100 and regexp_full_match(li_slug(raw), '[\p{L}\p{N}_.%-]+') then 'https://www.linkedin.com/in/' || li_slug(raw) end;

create or replace macro name_part(s) as regexp_replace(lower(replace(replace(replace(replace(replace(replace(replace(strip_accents(s), 'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'ø', 'o'), 'Ø', 'o'), 'ł', 'l'), 'Ł', 'l')), '[^a-z]', '', 'g');
create or replace macro name_clean(nm) as trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(nm, '\s*\([^)]*\)', '', 'g'), ',\s*(jr|sr)\.?\b', '', 'i'), ',.*$', ''), '\s+', ' ', 'g'));
create or replace macro name_bare(w) as regexp_replace(lower(w), '\.$', '');
create or replace macro name_words(nm) as list_filter(string_split(name_clean(nm), ' '), w -> w <> '' and not list_contains(['dr', 'mr', 'mrs', 'ms', 'miss', 'mx', 'prof', 'professor', 'sir', 'dame', 'rev', 'gov', 'sen', 'rep', 'hon', 'col', 'gen', 'lt', 'ret', 'capt', 'cpt', 'maj', 'sgt', 'adm', 'cmdr', 'fr', 'judge', 'amb'], name_bare(w)));
-- Drops trailing "Jr", "III"... but keeps at least one word. Takes a column, not an expression: macros repeat their arguments.
create or replace macro name_pop(ws) as ws[1:greatest(coalesce(list_max(list_transform(ws, (w, i) -> case when list_contains(['jr', 'sr', 'ii', 'iii', 'iv'], name_bare(w)) then 0 else i end)), 0), least(len(ws), 1))];
create or replace macro name_kept(ws) as list_filter(ws, (w, i) -> i = 1 or i = len(ws) or not regexp_full_match(w, '\p{Lu}\.?'));
create or replace macro split_first(k) as case when len(k) > 0 and name_part(k[1]) <> '' then k[1] end;
create or replace macro split_last(k) as case when len(k) > 1 and name_part(k[1]) <> '' and name_part(k[-1]) <> '' then k[-1] end;

create or replace macro tld_of(d) as lower(regexp_extract(d, '\.([^.]*)$', 1));
create or replace macro mask_email(e) as case when e is null or strpos(e, '@') < 2 then null else left(e, 1) || '•••@' || split_part(e, '@', 2) end;
`;
