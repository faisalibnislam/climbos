import { cpus, totalmem } from "node:os";
import { mkdirSync, readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { dirHost, type DirHost } from "./host";
import { boost as globalBoost, type BoostSource, type Limits } from "../compute/boost";

// DuckDB for the Directory (docs/Plan.md 10.7, 10.14, 10.17; docs/mac-architecture-plan.md stage 2): a DuckDB
// instance with a memory cap and a spill folder, so a 30 GB import or a scan of 300M rows never needs the data in
// memory. PGlite keeps the directory's metadata (datasets, jobs, reveals); the people live in Parquet files.
//
// DuckDB runs in Rust (src-tauri/directory, duckdb-rs): inside the app's shell, or in climbos-dirhost when the engine
// runs without the app (host.ts). The engine sends SQL with `duck.*` requests; connections here are proxies that
// keep the API the engine used with @duckdb/node-api (run, runAndReadAll, appenders, progress, interrupt).

/** A parameter for $1, $2... */
export type DuckDBValue = string | number | boolean | null;

/** A column's type as DuckDB's C API describes it (typeId, plus entries for structs and the value type of lists). */
export type DuckDBType = { typeId: number; entryNames?: string[]; entryTypes?: DuckDBType[]; valueType?: DuckDBType; keyType?: DuckDBType };

/** DuckDB's type ids (duckdb.h duckdb_type) for the ones the engine looks at. */
export const DuckDBTypeId = { BOOLEAN: 1, BIGINT: 5, DOUBLE: 11, VARCHAR: 17, BLOB: 18, LIST: 24, STRUCT: 25, MAP: 26, UNION: 28, ARRAY: 33 } as const;

export type DuckDBResult = {
  /** Rows as objects; integers past 2^53 as text, dates as ISO text (what rows() made of node-api's values). */
  getRowObjectsJS(): Record<string, unknown>[];
  columnNames(): string[];
  columnTypes(): DuckDBType[];
  getColumnsJS(): unknown[][];
};

export type DuckDBAppender = {
  appendNull(): void;
  appendBoolean(v: boolean): void;
  appendInteger(v: number): void;
  appendDouble(v: number): void;
  appendVarchar(v: string): void;
  appendBigInt(v: bigint | number): void;
  endRow(): void;
  /** Sends the rows; the connection's next statement waits for them. */
  closeSync(): void;
  flushSync(): void;
};

export type DuckDBConnection = {
  /** The connection's name in the Rust host (for dir.* commands that work on the engine's own connection). */
  readonly id: string;
  /** The database it belongs to (dir.* commands that open their own connection take it). */
  readonly db: string;
  run(sql: string, params?: DuckDBValue[]): Promise<void>;
  runAndReadAll(sql: string, params?: DuckDBValue[]): Promise<DuckDBResult>;
  createAppender(table: string): Promise<DuckDBAppender>;
  /** DuckDB's estimate for the running statement, refreshed in the background (a read returns the last one). */
  readonly progress: { percentage: number; rows_processed: bigint; total_rows_to_process: bigint };
  interrupt(): void;
  closeSync(): void;
};

export type Duck = {
  /** The database's name in the Rust host (dir.* commands that open their own connection take it). */
  readonly id: string;
  /** The Rust host this database lives in. */
  readonly host: DirHost;
  /** A new connection (one per concurrent query: imports and searches each use their own). */
  connect(): Promise<DuckDBConnection>;
  close(): void;
  /** The cap for imports, rebuilds and other heavy jobs (heavy()). */
  memoryLimit: string;
  /** The everyday cap for searches and small changes. */
  readonly everydayLimit: string;
  /** Changes the search cap (applied at once unless a heavy job is running). */
  setEverydayLimit(limit: string): Promise<void>;
  /**
   * The everyday heavy-job thread count. Batch sizes and partition budgets are worked out from it (and from
   * memoryLimit), never from the boosted numbers, so dropping back to everyday in the middle of a step stays safe.
   */
  threads: number;
  /** The threads DuckDB runs with right now (more while boosted, fewer under limitThreads). */
  readonly threadsNow: number;
  /** The heavy cap right now (memoryLimit, or more while boosted). */
  readonly heavyLimitNow: string;
  /**
   * At most `n` threads until the returned release is called (an import's read under a small cap: each thread holds
   * about 250 MB of working rows). Boost never goes above it.
   */
  limitThreads(n: number): Promise<() => Promise<void>>;
  /** Runs `sql` now and again whenever DuckDB restarts (macros), replacing what was defined under `key`. */
  define(key: string, sql: string): Promise<void>;
  /** Runs a heavy job with the larger memory cap; the everyday cap comes back when the last heavy job ends. */
  heavy<T>(fn: () => Promise<T>): Promise<T>;
  /** After a heavy job: closes the database once no connection is open, giving its memory back; it reopens on use. */
  recycle(): void;
  /**
   * Between steps of a long job: when no connection is open and DuckDB's process holds more than the heavy cap plus
   * 1 GB (macOS keeps freed pages in the process), closes the database so the next connection starts a fresh one.
   * Also runs whenever the last connection closes.
   */
  relieve(): Promise<void>;
  /** Memory used by the process DuckDB runs in (macOS physical footprint). */
  rss(): Promise<number>;
  /** That process's id (the app's shell or climbos-dirhost; null before it starts). */
  pid(): number | null;
  /**
   * Spill files under `dir` (a working space on another drive) from now on, or back under the Directory's own temp
   * folder with null. Takes effect at once when nothing is running (DuckDB restarts on next use), else at the next open.
   */
  setSpillRoot(dir: string | null): void;
  /** Also stop jobs when the disk holding `dir` gets down to the free floor (an import's working folder); null removes it. */
  watchDir(dir: string, on?: boolean): void;
  /** The folder spill files go under now. */
  readonly spillRoot: string;
};

/**
 * The heavy cap: about an eighth of this computer's memory, between 1 and 8 GB (2 GB on a 16 GB Mac). Only imports,
 * rebuilds, deletes and enrichment runs get it (Duck.heavy); searches run within EVERYDAY_LIMIT and spill to disk.
 */
export function defaultMemoryLimit(total = totalmem()): string {
  const gb = Math.min(8, Math.max(1, Math.floor((total / 1024 ** 3) * 0.125)));
  return `${gb}GB`;
}

/** Everyday searches and small changes (docs/mac-architecture-plan.md stage 2: about 512 MB). */
export const EVERYDAY_LIMIT = "512MB";

/**
 * The everyday cap by the Mac's memory: 512 MB up to 16 GB, 1 GB from 24 GB (32 GB and up). It is a ceiling, not memory
 * taken: an idle Directory holds little, and DuckDB's process restarts after heavy jobs, so idle memory stays within
 * apps/mac/perf-budgets.json either way; searches and small changes on a bigger Mac just get more room before spilling.
 */
export function defaultEverydayLimit(total = totalmem()): string {
  return total >= 24 * 1024 ** 3 ? "1GB" : EVERYDAY_LIMIT;
}

/**
 * The search cap for a directory of this many people: the everyday cap (above), and at least 1 GB from 20M people,
 * where a keyword search's parallel queries (page, total, facets) ran out of memory at 512 MB (50M people). Never above
 * the heavy cap.
 */
export function everydayLimitFor(people: number, heavy: string, total = totalmem()): string {
  const base = defaultEverydayLimit(total);
  const want = people >= 20_000_000 && parseBytes(base) < parseBytes("1GB") ? "1GB" : base;
  return parseBytes(want) > parseBytes(heavy) ? heavy : want;
}

/**
 * What every disk the Directory writes to keeps free, whatever a job needs: 10 GB (the owner, 2026-12-02: "no limit
 * please while importing", so imports may use everything else). CLIMBOS_DUCK_FREE_FLOOR overrides it (tests).
 */
export const FREE_FLOOR = 10e9;

export function freeFloor(): number {
  const env = process.env.CLIMBOS_DUCK_FREE_FLOOR;
  return env && parseBytes(env) > 0 ? parseBytes(env) : FREE_FLOOR;
}

/**
 * DuckDB's spill limit (max_temp_directory_size), in bytes, for a database opening now: the free space where it spills
 * less the floor (at least 256 MB). DuckDB alone doesn't hold to it, so openDuck() also watches every disk the
 * Directory writes to and stops a job when one gets down to the floor. CLIMBOS_DUCK_MAX_TEMP overrides it (tests).
 */
export function maxTempFor(dir: string, free = freeBytes(dir)): number {
  const env = process.env.CLIMBOS_DUCK_MAX_TEMP;
  if (env && parseBytes(env) > 0) return parseBytes(env);
  return Math.max(256e6, free - freeFloor());
}

/** Free space on the disk holding `dir` (the nearest folder that exists), in bytes; Infinity when it can't be read. */
export function freeBytes(dir: string): number {
  for (let d = dir; ; d = dirname(d)) {
    try {
      const s = statfsSync(d);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      if (dirname(d) === d) return Number.POSITIVE_INFINITY;
    }
  }
}

/** What the files under `dir` take on disk (allocated blocks, so sparse files count only what they hold). */
export function diskUsed(dir: string): number {
  let n = 0;
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true }) as string[];
  } catch {
    return 0;
  }
  for (const name of names) {
    try {
      const st = statSync(join(dir, name));
      if (st.isFile()) n += st.blocks * 512;
    } catch {
      // Removed while counting.
    }
  }
  return n;
}

const gb = (b: number) => `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB`;

/** Why climbOS stopped a statement for disk space: the folder whose disk got down to the floor, and the spill so far. */
export type DiskStop = { dir: string; free: number; spilled: number; limit?: number };

/** Where to choose a working space on another drive, for the out-of-space messages. */
export const WORKING_SPACE_HINT = "Choose a working space for big imports on another drive in Admin › Directory › Settings, or free up space, then retry.";

/**
 * DuckDB's resource errors in plain words, for the job's error and the log. Out of memory keeps "Out of memory" at the
 * start (callers retry on it). `stop` is set when climbOS stopped the statement because a disk got down to its last
 * 10 GB (or past CLIMBOS_DUCK_MAX_TEMP). Anything else comes back as it was.
 */
export function plainDuckError(e: unknown, memoryCap: string, stop: DiskStop | null): Error {
  const msg = e instanceof Error ? e.message : String(e);
  const first = msg.split("\n")[0]!;
  if (stop !== null && /interrupt/i.test(msg))
    return new Error(
      stop.limit !== undefined
        ? `Not enough disk space: this step needed more than ${gb(stop.limit)} of temporary files, so climbOS stopped it and deleted them. ${WORKING_SPACE_HINT}`
        : `Not enough disk space: the disk with ${stop.dir} was down to its last ${gb(freeFloor())} (${gb(stop.free)} free) after this step had written ${gb(stop.spilled)} of temporary files, and it needed more, so climbOS stopped it and deleted them. ${WORKING_SPACE_HINT}`,
    );
  if (/max_temp_directory_size|could not (?:write|offload).*temp|No space left on device/i.test(msg))
    return new Error(`Not enough disk space for temporary files: this step stopped and its temporary files were deleted. (${first})`);
  if (/^Out of Memory Error/i.test(msg))
    return new Error(`Out of memory: this step needed more than the Directory's memory cap (${memoryCap.replace(/(\d)([KMGT]i?B)$/i, "$1 $2")}) and stopped. (${first})`);
  return e instanceof Error ? e : new Error(msg);
}

type Progress = { percentage: number; rows_processed: number; total_rows_to_process: number } | null;
type ReadResult = { names: string[]; types: DuckDBType[]; rows: unknown[][] };

export async function openDuck(opts: {
  tempDir: string;
  memoryLimit?: string;
  everydayLimit?: string;
  threads?: number;
  host?: DirHost;
  watchDirs?: string[];
  /** Who says whether heavy jobs may boost now (compute/boost.ts); null: never. The engine's governor by default. */
  boost?: BoostSource | null;
}): Promise<Duck> {
  mkdirSync(opts.tempDir, { recursive: true });
  const host = opts.host ?? dirHost();
  const memoryLimit = opts.memoryLimit || defaultMemoryLimit();
  // Never above the heavy cap (tests run with small caps).
  let everydayLimit = opts.everydayLimit || (parseBytes(memoryLimit) < parseBytes(defaultEverydayLimit()) ? memoryLimit : defaultEverydayLimit());
  // Leave a core or two for the interface and the rest of the engine.
  // At most 8: each thread keeps its own Parquet read and write buffers, which DuckDB's memory cap doesn't count.
  const threads = opts.threads ?? Math.min(8, Math.max(1, cpus().length - 2));
  const id = `d${randomBytes(6).toString("hex")}`;
  const config = {
    threads: String(threads),
    // A partitioned write (people by country and block, search rows by country, merge batches) keeps up to this many
    // rows per thread and partition before writing them out; the default (524,288) grows with the data, outside the cap.
    partitioned_write_flush_threshold: "50000",
    // Never fetch extensions from the internet behind the user's back.
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "true",
  };
  const defs = new Map<string, string>([["macros", MACROS]]);
  let isOpen = false;
  let opening: Promise<void> | null = null;
  let generation = 0;
  let seq = 0;
  let open = 0;
  let heavyJobs = 0;
  let releaseBoost: (() => void) | null = null;
  let offBoost: (() => void) | null = null;
  let recycleWanted = false;
  let spill = "";
  // Where spill files go: opts.tempDir, or a working space on another drive (setSpillRoot), from the next open.
  let spillRoot = opts.tempDir;
  // DuckDB's max_temp_directory_size alone doesn't hold the folder to its size (measured: 46 GB of spill files under
  // a 5 GB limit, DuckDB 1.5.6), so every second while a statement runs the free space of every disk the Directory
  // writes to is read (the spill folder's, the Directory's own, an import's working space), and when one gets down to
  // the floor every running statement is interrupted and the process restarted (which deletes the spill folder).
  let spillLimit = 0;
  let spillHit: DiskStop | null = null;
  const watched = new Set<string>(opts.watchDirs ?? []);
  const explicitLimit = () => {
    const env = process.env.CLIMBOS_DUCK_MAX_TEMP;
    return env && parseBytes(env) > 0 ? parseBytes(env) : null;
  };
  const running = new Set<string>();
  let watching: ReturnType<typeof setInterval> | null = null;
  const watchSpill = () => {
    if (watching) return;
    watching = setInterval(() => {
      if (!running.size) {
        clearInterval(watching!);
        watching = null;
        return;
      }
      if (spillHit !== null) return;
      const floor = freeFloor();
      const limit = explicitLimit();
      let hit: DiskStop | null = null;
      if (limit !== null && diskUsed(spill) > limit) hit = { dir: spill, free: freeBytes(spill), spilled: diskUsed(spill), limit };
      for (const dir of limit === null ? [spill, ...watched] : []) {
        const free = freeBytes(dir);
        if (free < floor) {
          hit = { dir: dir === spill ? spillRoot : dir, free, spilled: diskUsed(spill) };
          break;
        }
      }
      if (!hit) return;
      spillHit = hit;
      recycleWanted = true;
      for (const conn of running) void call("interrupt", { conn }).catch(() => {});
    }, 1000);
    watching.unref?.();
  };
  // Boost (compute/boost.ts): while heavy jobs run and the governor says the Mac is plugged in and idle, more threads
  // and a larger cap; never below this database's own numbers, never above a limitThreads ceiling.
  const boostSource = opts.boost === undefined ? globalBoost : opts.boost;
  const ceilings: number[] = [];
  const boosted = (): Limits | null => {
    if (heavyJobs === 0 || !boostSource) return null;
    const l = boostSource.current();
    return l.profile === "boost" ? l : null;
  };
  const heavyCap = () => {
    const b = boosted();
    return b && b.duckMemory > parseBytes(memoryLimit) ? (b.duckMemory % 1024 ** 3 === 0 ? `${b.duckMemory / 1024 ** 3}GB` : `${Math.floor(b.duckMemory / 1024 ** 2)}MB`) : memoryLimit;
  };
  const threadsNow = () => {
    const b = boosted();
    const want = b ? Math.max(threads, b.duckThreads) : threads;
    return Math.max(1, Math.min(want, ...ceilings));
  };
  const cap = () => (heavyJobs > 0 ? heavyCap() : everydayLimit);
  const call = <T = unknown>(op: string, params: Record<string, unknown> = {}) => host.request<T>(`duck.${op}`, { db: id, ...params });

  const start = (): Promise<void> => {
    if (isOpen) return Promise.resolve();
    if (opening) return opening;
    opening = (async () => {
      // A spill folder of its own each time it opens (an old one finishing must not remove the new one's spill files).
      spill = join(spillRoot, `p${++generation}-${process.pid}`);
      mkdirSync(spill, { recursive: true });
      spillLimit = maxTempFor(spill);
      spillHit = null;
      applied = { memory: cap(), threads: threadsNow() };
      await call("open", { config: { ...config, threads: String(applied.threads), memory_limit: applied.memory, temp_directory: spill, max_temp_directory_size: `${Math.floor(spillLimit / 1e6)}MB` } });
      const c = `${id}:setup-${++seq}`;
      await call("connect", { conn: c });
      try {
        for (const sql of defs.values()) await call("run", { conn: c, sql });
      } finally {
        await call("close", { conn: c });
      }
      isOpen = true;
    })();
    return opening.finally(() => (opening = null));
  };

  const stop = () => {
    if (!isOpen) return;
    isOpen = false;
    const dir = spill;
    void call("exit")
      .catch(() => {})
      .finally(() => rmSync(dir, { recursive: true, force: true }));
  };

  // Past this, an idle database is closed (the process's footprint otherwise only grows from job to job).
  const relieveAt = () => parseBytes(heavyCap()) + 1024 ** 3;
  const relieve = async () => {
    if (!isOpen || open > 0 || opening) return;
    const rss = await call<number>("rss").catch(() => 0);
    if (rss > relieveAt() && open === 0) {
      recycleWanted = true;
      maybeStop();
    }
  };
  const maybeStop = () => {
    if (!recycleWanted || open > 0 || !isOpen) return;
    recycleWanted = false;
    stop();
  };

  // One cap change at a time, each setting the cap and threads of the moment: two overlapping changes (a heavy job
  // ending as the next starts, boost ending) could otherwise land in the wrong order and leave a heavy job under the
  // everyday cap. Going up, memory first and then threads; going down, threads first (fewer threads hold less), then
  // memory. DuckDB applies a thread change as soon as the statement setting it ends, also to a statement running on
  // another connection (task_scheduler.cpp RelaunchThreads); a lower cap frees what it can at once, and when it can't
  // (pinned buffers) it is tried again at the next change (and the database restarts after the job in any case).
  let applied: { memory: string; threads: number } = { memory: "", threads: 0 };
  let capChain: Promise<void> = Promise.resolve();
  const setCap = (): Promise<void> => {
    const next = capChain.then(async () => {
      if (!isOpen) return;
      const want = { memory: cap(), threads: threadsNow() };
      if (want.memory === applied.memory && want.threads === applied.threads) return;
      const c = `${id}:cap-${++seq}`;
      await call("connect", { conn: c });
      try {
        const setThreads = async () => {
          if (want.threads === applied.threads) return;
          await call("run", { conn: c, sql: `set global threads = ${want.threads}` });
          applied = { ...applied, threads: want.threads };
        };
        const setMemory = async () => {
          if (want.memory === applied.memory) return;
          await call("run", { conn: c, sql: `set global memory_limit = ${lit(want.memory)}` });
          applied = { ...applied, memory: want.memory };
        };
        const up = parseBytes(want.memory) >= parseBytes(applied.memory || want.memory);
        if (up) {
          await setMemory();
          await setThreads();
        } else {
          await setThreads();
          await setMemory();
        }
      } finally {
        await call("close", { conn: c });
      }
    });
    capChain = next.catch(() => {});
    return next;
  };

  const connect = async (): Promise<DuckDBConnection> => {
    // Counted from the start, so a recycle can't close the database while this connection is being opened.
    open++;
    const conn = `${id}:c${++seq}`;
    try {
      await start();
      await call("connect", { conn });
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
    // A statement: watched for spill while it runs, DuckDB's resource errors put plainly.
    const statement = <T>(op: string, sql: string, params: unknown) =>
      inTurn(async () => {
        running.add(conn);
        watchSpill();
        try {
          return await call<T>(op, { conn, sql, params: params ?? null });
        } catch (e) {
          throw plainDuckError(e, cap(), spillHit);
        } finally {
          running.delete(conn);
          // Once the stopped statements have all ended, later ones are on their own again (the process restarts when idle).
          if (!running.size) spillHit = null;
        }
      });
    const proxy: DuckDBConnection = {
      id: conn,
      db: id,
      run: async (sql, params) => {
        await statement("run", sql, params);
      },
      runAndReadAll: async (sql, params) => {
        const got = await statement<ReadResult>("read", sql, params);
        let objects: Record<string, unknown>[] | null = null;
        return {
          getRowObjectsJS: () => (objects ??= got.rows.map((r) => Object.fromEntries(got.names.map((n, i) => [n, r[i]])))),
          columnNames: () => got.names,
          columnTypes: () => got.types,
          getColumnsJS: () => got.names.map((_, i) => got.rows.map((r) => r[i])),
        };
      },
      createAppender: async (table) => {
        const cells: [kind: string, value: unknown][][] = [];
        let row: [string, unknown][] = [];
        const add = (kind: string) => (v?: unknown) => void row.push([kind, v ?? null]);
        return {
          appendNull: add("null"),
          appendBoolean: add("boolean"),
          appendInteger: add("integer"),
          appendDouble: add("double"),
          appendVarchar: add("varchar"),
          appendBigInt: (v) => void row.push(["bigint", typeof v === "bigint" ? v.toString() : v]),
          endRow: () => {
            cells.push(row);
            row = [];
          },
          closeSync: () => void inTurn(() => call("append", { conn, table, rows: cells })).catch(() => {}),
          flushSync: () => {},
        };
      },
      get progress() {
        void call<Progress>("progress", { conn })
          .then((x) => {
            if (x) progress = { percentage: x.percentage, rows_processed: BigInt(x.rows_processed), total_rows_to_process: BigInt(x.total_rows_to_process) };
          })
          .catch(() => {});
        return progress;
      },
      interrupt: () => void call("interrupt", { conn }).catch(() => {}),
      closeSync: () => {
        if (closed) return;
        closed = true;
        open--;
        // After the statements already sent on it.
        void inTurn(() => call("close", { conn }))
          .catch(() => {})
          .finally(() => {
            maybeStop();
            if (open === 0) void relieve();
          });
      },
    };
    return proxy;
  };

  await start();
  return {
    id,
    host,
    connect,
    close: () => stop(),
    memoryLimit,
    get threadsNow() {
      return threadsNow();
    },
    get heavyLimitNow() {
      return heavyCap();
    },
    limitThreads: async (n) => {
      const ceiling = Math.max(1, Math.floor(n));
      ceilings.push(ceiling);
      await setCap().catch(() => {});
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        const i = ceilings.indexOf(ceiling);
        if (i >= 0) ceilings.splice(i, 1);
        await setCap().catch(() => {});
      };
    },
    get everydayLimit() {
      return everydayLimit;
    },
    setEverydayLimit: async (limit) => {
      if (limit === everydayLimit) return;
      everydayLimit = limit;
      if (heavyJobs === 0) await setCap().catch(() => {});
    },
    threads,
    define: async (key, sql) => {
      defs.set(key, sql);
      if (!isOpen) return;
      const c = await connect();
      try {
        await c.run(sql);
      } finally {
        c.closeSync();
      }
    },
    heavy: async (fn) => {
      heavyJobs++;
      if (heavyJobs === 1) {
        // The governor follows the Mac while heavy jobs run; each change of profile resets the cap and threads.
        if (boostSource) {
          releaseBoost = boostSource.hold();
          offBoost = boostSource.onChange(() => void setCap().catch(() => {}));
        }
        await setCap().catch(() => {});
      }
      try {
        return await fn();
      } finally {
        heavyJobs--;
        if (heavyJobs === 0) {
          offBoost?.();
          offBoost = null;
          releaseBoost?.();
          releaseBoost = null;
          await setCap().catch(() => {});
        }
      }
    },
    recycle: () => {
      recycleWanted = true;
      maybeStop();
    },
    relieve,
    rss: () => call<number>("rss").catch(() => 0),
    pid: () => host.pid(),
    setSpillRoot: (dir) => {
      const next = dir ?? opts.tempDir;
      if (next === spillRoot) return;
      mkdirSync(next, { recursive: true });
      spillRoot = next;
      recycleWanted = true;
      maybeStop();
    },
    watchDir: (dir, on = true) => void (on ? watched.add(dir) : watched.delete(dir)),
    get spillRoot() {
      return spillRoot;
    },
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

/**
 * The newest row per `key` (highest `seq`) of a relation of change rows (people, search rows or companies deltas).
 * A semi join to the small (key, max seq) list, not a window over whole rows: the window held every delta row, with
 * extras and email lists, in memory at once.
 */
export function latestPerKey(rel: string, key: string): string {
  return `(select d.* from ${rel} d semi join (select ${key} as k, max(seq) as s from ${rel} group by ${key}) m on m.k = d.${key} and m.s = d.seq)`;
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
