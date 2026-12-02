import pg from "pg";
import type { PGlite, Results, Transaction } from "@electric-sql/pglite";
import { ARRAY_TYPES_SQL, COUNTED_COMMANDS, parserFor, serializeParam } from "./pg-values";

export { pg };

// Native PostgreSQL behind PGlite's interface, over node-postgres (`pg`): the parts climbOS uses (query, exec, sql,
// transaction, listen, close), with PGlite's value rules (pg-values.ts), so every module and test written against
// PGlite runs unchanged on the bundled Postgres (docs/native-rust-plan.md section 2).
//
// Two ways to connect:
// - "single" (tests): one connection, one statement at a time, transactions hold it, exactly like PGlite. Session
//   settings and temporary tables carry over between calls, as they did.
// - "pool" (the Node engine): many connections, statements run side by side; a transaction gets its own connection.
// Node only (the background window talks to the Rust database service instead: src/window/db-native.ts).

export type NativeConnect = {
  /** Folder holding the server's Unix socket (no TCP). */
  socketDir: string;
  port?: number;
  database: string;
  user: string;
  mode?: "single" | "pool";
  /** Pool size in "pool" mode. */
  max?: number;
  /** "pool" mode: an unused connection closes after this long (each one is a Postgres process). */
  idleMs?: number;
  applicationName?: string;
};

type Field = { name: string; dataTypeID: number };
type Row = Record<string, unknown>;

/** Type parsers by PGlite's rules; `arrays` (array type → element type) fills in as the database is read. */
function typesFor(arrays: Map<number, number>) {
  return {
    getTypeParser: (oid: number, format?: string) => {
      if (format === "binary") return (v: unknown) => v;
      const p = parserFor(oid, arrays);
      return p ?? ((s: string) => s);
    },
  };
}

function clientConfig(c: NativeConnect, arrays: Map<number, number> = new Map()): pg.ClientConfig {
  return { host: c.socketDir, port: c.port ?? 5432, database: c.database, user: c.user, types: typesFor(arrays) as pg.ClientConfig["types"], application_name: c.applicationName ?? "climbos" };
}

/** Reads the database's array types into `arrays` (PGlite does the same when it opens a database). */
async function loadArrayTypes(conn: Pick<pg.Client, "query">, arrays: Map<number, number>): Promise<void> {
  const r = await conn.query<{ a: number; e: number }>(ARRAY_TYPES_SQL);
  for (const row of r.rows) arrays.set(Number(row.a), Number(row.e));
}

function toResults<T>(r: pg.QueryResult, running = 0): Results<T> & { command: string; rowCount?: number } {
  const counted = COUNTED_COMMANDS.has(r.command) ? (r.rowCount ?? 0) : 0;
  return {
    rows: r.rows as T[],
    fields: (r.fields ?? []).map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })) as Field[],
    affectedRows: running + counted,
    command: r.command,
    ...(r.rowCount === null || r.rowCount === undefined ? {} : { rowCount: r.rowCount }),
  } as Results<T> & { command: string; rowCount?: number };
}

function sqlFromTemplate(strings: TemplateStringsArray, values: unknown[]): { text: string; params: unknown[] } {
  let text = strings[0] ?? "";
  values.forEach((_, i) => (text += `$${i + 1}${strings[i + 1] ?? ""}`));
  return { text, params: values };
}

/** One at a time, in order (PGlite's own queue). */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

type Conn = Pick<pg.Client, "query">;

export type NativeDb = PGlite & {
  /** Statements run so far (tests and the perf log read it). */
  readonly stats: { queries: number };
  /** The pool or single client underneath, for code that wants the driver itself. */
  readonly driver: pg.Pool | pg.Client;
};

/**
 * Opens a PGlite-shaped handle on a native database. Parameters are sent as PGlite sends them: by the type Postgres
 * infers for each, so a JS array given for a json/jsonb parameter goes in as JSON, and as an array literal elsewhere
 * (found once per statement by preparing it on a side connection; see paramTypes).
 */
export async function connectNative(c: NativeConnect): Promise<NativeDb> {
  const mode = c.mode ?? "single";
  const arrays = new Map<number, number>();
  const single = mode === "single" ? new pg.Client(clientConfig(c, arrays)) : null;
  const pool = mode === "pool" ? new pg.Pool({ ...clientConfig(c, arrays), max: c.max ?? 8, idleTimeoutMillis: c.idleMs ?? 30_000 }) : null;
  if (single) await single.connect();
  await loadArrayTypes(single ?? pool!, arrays);
  const lock = new Mutex();
  const stats = { queries: 0 };
  let closed = false;
  const listeners: pg.Client[] = [];

  // Parameter types per statement, for statements with array parameters (cached; null when it can't be prepared).
  const typeCache = new Map<string, Promise<number[] | null>>();
  let probe: pg.Client | null = null;
  let probeN = 0;
  const probeLock = new Mutex();
  const paramTypes = (sql: string): Promise<number[] | null> => {
    let hit = typeCache.get(sql);
    if (!hit) {
      hit = probeLock.run(async () => {
        if (!probe) {
          probe = new pg.Client(clientConfig(c));
          await probe.connect();
        }
        const name = `climbos_probe_${++probeN}`;
        try {
          await probe.query(`prepare ${name} as ${sql}`);
          const r = await probe.query<{ t: number[] }>("select parameter_types::oid[] as t from pg_prepared_statements where name = $1", [name]);
          await probe.query(`deallocate ${name}`);
          return r.rows[0]?.t ?? null;
        } catch {
          return null;
        }
      });
      if (typeCache.size > 2000) typeCache.clear();
      typeCache.set(sql, hit);
    }
    return hit;
  };

  const prepareParams = async (sql: string, params: unknown[]): Promise<unknown[]> => {
    if (!params.length) return params;
    const types = params.some((p) => Array.isArray(p)) ? await paramTypes(sql) : null;
    return params.map((p, i) => (p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : serializeParam(p, types?.[i] ?? null)));
  };

  const runQuery = async <T>(conn: Conn, sql: string, params: unknown[] = [], opts?: { rowMode?: "array" | "object" }): Promise<Results<T>> => {
    stats.queries += 1;
    const values = await prepareParams(sql, params);
    const r = (await conn.query({ text: sql, values, ...(opts?.rowMode === "array" ? { rowMode: "array" } : {}) } as pg.QueryConfig)) as pg.QueryResult | pg.QueryResult[];
    const last = Array.isArray(r) ? r[r.length - 1]! : r;
    return toResults<T>(last);
  };

  const runExec = async (conn: Conn, sql: string): Promise<Results[]> => {
    stats.queries += 1;
    const r = (await conn.query(sql)) as pg.QueryResult | pg.QueryResult[];
    const list = Array.isArray(r) ? r : [r];
    let running = 0;
    return list.map((x) => {
      const out = toResults(x, running) as Results;
      running = out.affectedRows ?? 0;
      return out;
    });
  };

  const listen = async (channel: string, cb: (payload: string) => void): Promise<() => Promise<void>> => {
    const l = new pg.Client(clientConfig(c));
    await l.connect();
    l.on("notification", (m) => {
      if (m.channel === channel) cb(m.payload ?? "");
    });
    l.on("error", () => {});
    await l.query(`listen "${channel.replace(/"/g, '""')}"`);
    listeners.push(l);
    return async () => {
      const i = listeners.indexOf(l);
      if (i >= 0) listeners.splice(i, 1);
      await l.end().catch(() => {});
    };
  };

  const top = <R>(fn: (conn: Conn) => Promise<R>): Promise<R> => {
    if (closed) return Promise.reject(new Error("The database is closed."));
    if (single) return lock.run(() => fn(single));
    return fn(pool!);
  };

  async function transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    const body = async (conn: Conn) => {
      await conn.query("begin");
      let ended = false;
      // A transaction's statements run one after another, as on PGlite, even when its code starts several at once.
      const txLock = new Mutex();
      const tx = {
        query: <R>(sql: string, params?: unknown[], opts?: { rowMode?: "array" | "object" }) => txLock.run(() => runQuery<R>(conn, sql, params, opts)),
        exec: (sql: string) => txLock.run(() => runExec(conn, sql)),
        sql: <R>(strings: TemplateStringsArray, ...values: unknown[]) => {
          const q = sqlFromTemplate(strings, values);
          return txLock.run(() => runQuery<R>(conn, q.text, q.params));
        },
        rollback: async () => {
          if (ended) return;
          ended = true;
          await conn.query("rollback");
        },
        get closed() {
          return ended;
        },
        listen,
      } as unknown as Transaction;
      try {
        const out = await fn(tx);
        if (!ended) {
          ended = true;
          await conn.query("commit");
        }
        return out;
      } catch (e) {
        if (!ended) {
          ended = true;
          await conn.query("rollback").catch(() => {});
        }
        throw e;
      }
    };
    if (closed) throw new Error("The database is closed.");
    if (single) return lock.run(() => body(single));
    const client = await pool!.connect();
    try {
      return await body(client);
    } finally {
      client.release();
    }
  }

  const db = {
    query: <T>(sql: string, params?: unknown[], opts?: { rowMode?: "array" | "object" }) => top((conn) => runQuery<T>(conn, sql, params, opts)),
    exec: (sql: string) => top((conn) => runExec(conn, sql)),
    sql: <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = sqlFromTemplate(strings, values);
      return top((conn) => runQuery<T>(conn, q.text, q.params));
    },
    transaction,
    listen,
    get closed() {
      return closed;
    },
    ready: true,
    waitReady: Promise.resolve(),
    stats,
    driver: (single ?? pool)!,
    /** Re-reads the array types (after migrations add types; PGlite's refreshArrayTypes). */
    refreshArrayTypes: () => top((conn) => loadArrayTypes(conn as pg.Client, arrays)),
    async close() {
      if (closed) return;
      closed = true;
      await Promise.all(listeners.splice(0).map((l) => l.end().catch(() => {})));
      const p = probe as pg.Client | null;
      if (p) await p.end().catch(() => {});
      if (single) await lock.run(() => single.end()).catch(() => {});
      if (pool) await pool.end().catch(() => {});
    },
  };
  if (single) single.on("error", () => {});
  if (pool) pool.on("error", () => {});
  return db as unknown as NativeDb;
}
