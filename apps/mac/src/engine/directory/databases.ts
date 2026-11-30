import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ChunkWriter, SourceError, type Chunk, type SourceCursor } from "./chunks";
import type { SecretStore } from "./secrets";

// Live Postgres and MySQL/MariaDB connections for importing into the
// Directory (docs/Plan.md 10.14). Read only, three ways over: every query
// runs in a READ ONLY transaction (Postgres also defaults the whole session
// to read only), custom queries must be a single SELECT with nothing that
// writes, locks or reaches outside the database, and the connection details
// are saved without the password, which stays in the Keychain.
//
// Tables with a primary key are read in key order a page at a time (keyset
// pagination), so an import resumes after the last key it saved. Tables
// without one and custom queries are read through a cursor (Postgres) or a
// streamed result (MySQL); resuming skips the rows already taken (on the
// server for Postgres).

export type DbEngine = "postgres" | "mysql";
export type SslMode = "off" | "require" | "verify";

export type DbConnectionInfo = {
  id: string;
  engine: DbEngine;
  host: string;
  port: number;
  database: string;
  user: string;
  ssl: SslMode;
  created_at: string;
};

export const ENGINE_LABEL: Record<DbEngine, string> = { postgres: "Postgres", mysql: "MySQL" };

export const connectionLabel = (c: Pick<DbConnectionInfo, "engine" | "host" | "port" | "database" | "user">) => `${c.user}@${c.host}:${c.port}/${c.database}`;

// ---------------------------------------------------------------- saved connections

export type Connector = (c: DbConnectionInfo, password: string) => Promise<DbClient>;

/** Connection details on this computer (a JSON file without passwords); passwords in the secret store. */
export class DbConnections {
  constructor(
    private readonly file: string,
    readonly secrets: SecretStore,
    /** Opens a client (tests pass their own). */
    private readonly connector: Connector = connectDb,
  ) {}

  /** A read-only client for a connection, with the saved password unless one is given. */
  async open(info: DbConnectionInfo, password?: string): Promise<DbClient> {
    return this.connector(info, password ?? (await this.password(info.id)));
  }

  list(): DbConnectionInfo[] {
    if (!existsSync(this.file)) return [];
    try {
      const all = JSON.parse(readFileSync(this.file, "utf8")) as DbConnectionInfo[];
      return Array.isArray(all) ? all : [];
    } catch {
      return [];
    }
  }

  get(id: string): DbConnectionInfo | null {
    return this.list().find((c) => c.id === id) ?? null;
  }

  private write(all: DbConnectionInfo[]) {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(all, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** Saves the details (and the password, when given) and returns the saved connection. */
  async save(input: unknown, password: string | null): Promise<DbConnectionInfo> {
    const c = validateConnection(input);
    const all = this.list();
    const same = all.find((x) => x.id === c.id) ?? all.find((x) => x.engine === c.engine && x.host === c.host && x.port === c.port && x.database === c.database && x.user === c.user);
    const saved: DbConnectionInfo = { ...c, id: same?.id ?? randomUUID(), created_at: same?.created_at ?? new Date().toISOString() };
    if (password !== null) await this.secrets.set(saved.id, password);
    this.write([saved, ...all.filter((x) => x.id !== saved.id)].slice(0, 50));
    return saved;
  }

  async forget(id: string): Promise<void> {
    await this.secrets.delete(id).catch(() => {});
    this.write(this.list().filter((c) => c.id !== id));
  }

  async password(id: string): Promise<string> {
    const pw = await this.secrets.get(id);
    if (pw === null) throw new SourceError("The password for this database isn't in the Keychain any more. Connect to it again on Admin › Directory.");
    return pw;
  }
}

export function validateConnection(input: unknown): Omit<DbConnectionInfo, "id" | "created_at"> & { id?: string } {
  const o = (input ?? {}) as Record<string, unknown>;
  const engine = o.engine === "postgres" || o.engine === "mysql" ? o.engine : null;
  if (!engine) throw new SourceError("Choose Postgres or MySQL.");
  const host = String(o.host ?? "").trim();
  if (!/^[A-Za-z0-9._:[\]-]{1,255}$/.test(host)) throw new SourceError("Enter the database's host name or IP address.");
  const port = o.port === undefined || o.port === null || o.port === "" ? (engine === "postgres" ? 5432 : 3306) : Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SourceError("The port is a number from 1 to 65535.");
  const database = String(o.database ?? "").trim();
  if (!database || database.length > 128) throw new SourceError("Enter the database name.");
  const user = String(o.user ?? "").trim();
  if (!user || user.length > 128) throw new SourceError("Enter the user name.");
  const ssl = o.ssl === "off" || o.ssl === "require" || o.ssl === "verify" ? o.ssl : "verify";
  const id = typeof o.id === "string" && /^[0-9a-f-]{36}$/i.test(o.id) ? o.id : undefined;
  return { id, engine, host, port, database, user, ssl };
}

// ---------------------------------------------------------------- clients

export type DbRows = { columns: string[]; rows: (string | null)[][] };

export interface DbClient {
  readonly engine: DbEngine;
  /** One query in its own read-only transaction. */
  read(sql: string, params?: unknown[]): Promise<DbRows>;
  /** A query's rows a page at a time in one read-only transaction, after skipping `skip` rows. */
  stream(sql: string, opts: { skip: number; page: number }): AsyncGenerator<DbRows>;
  close(): Promise<void>;
}

/** A value as text (drivers set to return text already; this covers dates, JSON and numbers from other clients). */
export function dbText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return null;
  return JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x));
}

const textRows = (rows: unknown[][]) => rows.map((r) => r.map(dbText));

/** A Postgres query function: rows as arrays (node-postgres `rowMode: "array"`, or PGlite in tests). */
export type PgQuery = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[][]; fields: { name: string }[] }>;

export function pgClient(q: PgQuery, close: () => Promise<void>): DbClient {
  const run = async (sql: string, params?: unknown[]): Promise<DbRows> => {
    const r = await q(sql, params);
    return { columns: r.fields.map((f) => f.name), rows: textRows(r.rows) };
  };
  return {
    engine: "postgres",
    async read(sql, params) {
      await q("begin transaction isolation level repeatable read read only");
      try {
        const r = await run(sql, params);
        await q("commit");
        return r;
      } catch (e) {
        await q("rollback").catch(() => {});
        throw e;
      }
    },
    async *stream(sql, { skip, page }) {
      await q("begin transaction isolation level repeatable read read only");
      let open = true;
      try {
        // A table scan then starts at the table's beginning every time, so skipping rows on resume skips the same rows.
        await q("set local synchronize_seqscans = off");
        await q(`declare climbos_rows no scroll cursor for ${sql}`);
        if (skip > 0) await q(`move forward ${Math.floor(skip)} in climbos_rows`);
        for (;;) {
          const r = await run(`fetch forward ${page} from climbos_rows`);
          if (r.rows.length) yield r;
          if (r.rows.length < page) break;
        }
        await q("close climbos_rows");
        await q("commit");
        open = false;
      } finally {
        if (open) await q("rollback").catch(() => {});
      }
    },
    close,
  };
}

export async function connectPostgres(c: DbConnectionInfo, password: string): Promise<DbClient> {
  const pg = (await import("pg")).default;
  const client = new pg.Client({
    host: c.host,
    port: c.port,
    database: c.database,
    user: c.user,
    password,
    ssl: c.ssl === "off" ? false : { rejectUnauthorized: c.ssl === "verify" },
    connectionTimeoutMillis: 15_000,
    application_name: "climbOS directory import (read only)",
    // Read only for the whole session, and times in UTC so every import reads them the same way.
    options: "-c default_transaction_read_only=on -c TimeZone=UTC",
    // Every value as the server's text, exactly as stored.
    types: { getTypeParser: () => (v: string) => v } as never,
  });
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (e) {
    await client.end().catch(() => {});
    throw new SourceError(connectError(e, c), false);
  }
  return pgClient(
    (sql, params) => client.query({ text: sql, values: params, rowMode: "array" }) as unknown as ReturnType<PgQuery>,
    () => client.end(),
  );
}

/** What a MySQL client needs: a query and a streamed query, rows as arrays. */
export type MyLike = {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[][]; fields: string[] }>;
  stream(sql: string): { rows: AsyncIterable<unknown[]>; fields: Promise<string[]>; cancel(): void };
  close(): Promise<void>;
};

export function mysqlClient(m: MyLike): DbClient {
  return {
    engine: "mysql",
    async read(sql, params) {
      await m.query("start transaction read only");
      try {
        const r = await m.query(sql, params);
        await m.query("commit");
        return { columns: r.fields, rows: textRows(r.rows) };
      } catch (e) {
        await m.query("rollback").catch(() => {});
        throw e;
      }
    },
    async *stream(sql, { skip, page }) {
      await m.query("start transaction read only");
      const s = m.stream(sql);
      let done = false;
      try {
        let left = skip;
        let batch: unknown[][] = [];
        for await (const row of s.rows) {
          if (left > 0) {
            left--;
            continue;
          }
          batch.push(row);
          if (batch.length >= page) {
            yield { columns: await s.fields, rows: textRows(batch) };
            batch = [];
          }
        }
        if (batch.length) yield { columns: await s.fields, rows: textRows(batch) };
        done = true;
      } finally {
        if (!done) s.cancel();
        await m.query(done ? "commit" : "rollback").catch(() => {});
      }
    },
    close: () => m.close(),
  };
}

export async function connectMysql(c: DbConnectionInfo, password: string): Promise<DbClient> {
  const mysql = (await import("mysql2/promise")).default;
  let conn: Awaited<ReturnType<typeof mysql.createConnection>>;
  try {
    conn = await mysql.createConnection({
      host: c.host,
      port: c.port,
      user: c.user,
      password,
      database: c.database,
      ssl: c.ssl === "off" ? undefined : { rejectUnauthorized: c.ssl === "verify" },
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false,
      connectTimeout: 15_000,
      charset: "utf8mb4",
    });
  } catch (e) {
    throw new SourceError(connectError(e, c), false);
  }
  conn.on("error", () => {});
  await conn.query("set session transaction read only");
  const raw = (conn as unknown as { connection: { query(o: object): { on(ev: string, fn: (x: unknown) => void): void; stream(o?: object): AsyncIterable<unknown[]> & { destroy(): void } } } }).connection;
  return mysqlClient({
    async query(sql, params) {
      const [rows, fields] = await conn.query({ sql, rowsAsArray: true, values: params });
      return { rows: Array.isArray(rows) ? (rows as unknown[][]) : [], fields: ((fields ?? []) as { name: string }[]).map((f) => f.name) };
    },
    stream(sql) {
      const q = raw.query({ sql, rowsAsArray: true });
      let got: (f: string[]) => void = () => {};
      const fields = new Promise<string[]>((r) => (got = r));
      q.on("fields", (f) => got(((f ?? []) as { name: string }[]).map((x) => x.name)));
      const rows = q.stream({ highWaterMark: 2000 });
      return { rows, fields, cancel: () => rows.destroy() };
    },
    close: () => conn.end(),
  });
}

/** A connection error, said plainly. */
export function connectError(e: unknown, c: Pick<DbConnectionInfo, "host" | "port" | "user" | "database" | "engine">): string {
  const err = e as { code?: string; message?: string };
  const msg = err?.message ?? String(e);
  if (err?.code === "ECONNREFUSED") return `Nothing answered at ${c.host}:${c.port}. Check the host and port, and that ${ENGINE_LABEL[c.engine]} is running.`;
  if (err?.code === "ENOTFOUND" || err?.code === "EAI_AGAIN") return `The host ${c.host} wasn't found.`;
  if (err?.code === "ETIMEDOUT" || /timeout/i.test(msg)) return `${c.host}:${c.port} didn't answer in time. Check the host, port and any firewall.`;
  if (/password authentication failed|Access denied|28P01|ER_ACCESS_DENIED/i.test(msg + (err?.code ?? ""))) return `${ENGINE_LABEL[c.engine]} refused the user ${c.user} with that password.`;
  if (/does not exist|Unknown database|ER_BAD_DB_ERROR/i.test(msg + (err?.code ?? ""))) return `The database ${c.database} isn't on that server.`;
  if (/self[- ]signed|certificate|SSL|TLS/i.test(msg)) return `The secure connection failed (${msg}). If the server uses its own certificate, choose "Encrypted, don't check the certificate".`;
  return `Couldn't connect: ${msg}`;
}

export async function connectDb(c: DbConnectionInfo, password: string): Promise<DbClient> {
  return c.engine === "postgres" ? connectPostgres(c, password) : connectMysql(c, password);
}

// ---------------------------------------------------------------- tables and queries

export type DbTable = { schema: string | null; name: string; rows: number | null; label: string };

const qpg = (s: string) => `"${s.replace(/"/g, '""')}"`;
const qmy = (s: string) => `\`${s.replace(/`/g, "``")}\``;
export const quoteName = (engine: DbEngine, s: string) => (engine === "postgres" ? qpg(s) : qmy(s));

export function relation(engine: DbEngine, t: Pick<DbTable, "schema" | "name">): string {
  return t.schema ? `${quoteName(engine, t.schema)}.${quoteName(engine, t.name)}` : quoteName(engine, t.name);
}

export async function listTables(c: DbClient): Promise<DbTable[]> {
  if (c.engine === "postgres") {
    const r = await c.read(
      `select n.nspname, c.relname, case when c.reltuples < 0 then null else c.reltuples::bigint end
         from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%'
          and pg_catalog.has_table_privilege(c.oid, 'SELECT')
        order by n.nspname = 'public' desc, 1, 2 limit 5000`,
    );
    return r.rows.map(([schema, name, rows]) => ({
      schema: schema!,
      name: name!,
      rows: rows === null ? null : Number(rows),
      label: schema === "public" ? name! : `${schema}.${name}`,
    }));
  }
  const r = await c.read(`select TABLE_NAME, TABLE_ROWS from information_schema.TABLES where TABLE_SCHEMA = database() order by TABLE_NAME limit 5000`);
  return r.rows.map(([name, rows]) => ({ schema: null, name: name!, rows: rows === null ? null : Number(rows), label: name! }));
}

export async function primaryKey(c: DbClient, t: Pick<DbTable, "schema" | "name">): Promise<string[]> {
  if (c.engine === "postgres") {
    const r = await c.read(
      `select a.attname from pg_catalog.pg_index i
         join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
        where i.indrelid = $1::regclass and i.indisprimary order by array_position(i.indkey::int2[], a.attnum)`,
      [relation("postgres", t)],
    );
    return r.rows.map((x) => x[0]!);
  }
  const r = await c.read(
    `select COLUMN_NAME from information_schema.KEY_COLUMN_USAGE where TABLE_SCHEMA = database() and TABLE_NAME = ? and CONSTRAINT_NAME = 'PRIMARY' order by ORDINAL_POSITION`,
    [t.name],
  );
  return r.rows.map((x) => x[0]!);
}

const FORBIDDEN =
  /\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|into|outfile|dumpfile|for\s+(?:update|share|no\s+key\s+update|key\s+share)|lock\s+in\s+share\s+mode|pg_sleep\w*|sleep|benchmark|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|set_config|lo_import|lo_export|lo_\w+|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|dblink\w*|nextval|setval|pg_advisory\w*|load_file|get_lock|release_lock|sys_exec|sys_eval)\b/i;

/** A custom query, checked: one SELECT (or WITH … SELECT) that only reads. Returns it without a trailing semicolon. */
export function checkReadQuery(sql: unknown): string {
  const q = String(sql ?? "")
    .trim()
    .replace(/;\s*$/, "")
    .trim();
  if (!q) throw new SourceError("Write a SELECT query.");
  if (q.length > 10_000) throw new SourceError("The query can be at most 10,000 characters.");
  // Comments, strings and quoted names are blanked first, so words inside them don't count.
  const bare = q
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/`(?:[^`]|``)*`/g, "``");
  if (bare.includes(";")) throw new SourceError("Use one query only.");
  if (!/^[\s(]*(select|with|values|table)\b/i.test(bare)) throw new SourceError("Only SELECT queries can be used.");
  const bad = FORBIDDEN.exec(bare);
  if (bad) throw new SourceError(`Only queries that read can be used ("${bad[0].replace(/\s+/g, " ")}" isn't allowed).`);
  return q;
}

export type DbSource = { table?: Pick<DbTable, "schema" | "name"> | null; query?: string | null };

export function sourceSql(engine: DbEngine, src: DbSource): string {
  if (src.table) return `select * from ${relation(engine, src.table)}`;
  return `select * from (${checkReadQuery(src.query)}) as climbos_query`;
}

export async function dbPreview(c: DbClient, src: DbSource): Promise<{ columns: string[]; sample: (string | null)[][] }> {
  const r = await c.read(`${sourceSql(c.engine, src)} limit 5`);
  return { columns: r.columns, sample: r.rows };
}

/**
 * The rows of a table or query as CSV chunks without a header. Uses the
 * primary key when the table has one (the cursor saves the last key), else
 * a cursor/stream that skips `cursor.rows` rows already taken.
 */
export async function* dbChunks(
  c: DbClient,
  dir: string,
  opts: { source: DbSource; width: number; cursor: SourceCursor; chunkBytes: number; firstIndex: number; signal?: AbortSignal; page?: number },
): AsyncGenerator<Chunk> {
  // Pages of up to 5,000 rows (smaller when chunks are small, so a chunk never waits on a page much bigger than itself).
  const page = opts.page ?? Math.max(50, Math.min(5000, Math.floor(opts.chunkBytes / 200)));
  const out = new ChunkWriter(dir, opts.firstIndex);
  let taken = opts.cursor.rows ?? 0;
  let key = opts.cursor.key ?? null;
  const pk = opts.source.table ? await primaryKey(c, opts.source.table) : [];
  const emit = async (): Promise<Chunk | null> => {
    const ch = await out.closeChunk();
    return ch ? { file: ch.file, format: "csv", header: false, parallel: ch.parallel, bytesDone: taken, next: key ? { key, rows: taken } : { rows: taken } } : null;
  };
  try {
    if (pk.length && opts.source.table) {
      const rel = relation(c.engine, opts.source.table);
      const cols = pk.map((k) => quoteName(c.engine, k)).join(", ");
      const ph = (i: number) => (c.engine === "postgres" ? `$${i + 1}` : "?");
      for (;;) {
        if (opts.signal?.aborted) return;
        const where = key ? `where (${cols}) > (${pk.map((_, i) => ph(i)).join(", ")})` : "";
        const r = await c.read(`select * from ${rel} ${where} order by ${cols} limit ${page}`, key ?? undefined);
        const at = pk.map((k) => r.columns.indexOf(k));
        if (at.some((i) => i < 0)) throw new SourceError("The table's primary key columns weren't in its rows.");
        for (const row of r.rows) out.row(row, opts.width);
        if (r.rows.length) {
          const last = r.rows[r.rows.length - 1]!;
          key = at.map((i) => last[i] ?? null);
          taken += r.rows.length;
        }
        await out.drainIfLarge();
        if (out.size >= opts.chunkBytes) {
          const ch = await emit();
          if (ch) yield ch;
        }
        if (r.rows.length < page) break;
      }
    } else {
      for await (const r of c.stream(sourceSql(c.engine, opts.source), { skip: taken, page })) {
        if (opts.signal?.aborted) return;
        for (const row of r.rows) out.row(row, opts.width);
        taken += r.rows.length;
        await out.drainIfLarge();
        if (out.size >= opts.chunkBytes) {
          const ch = await emit();
          if (ch) yield ch;
        }
      }
    }
    const ch = await emit();
    if (ch) yield ch;
  } finally {
    await out.close().catch(() => {});
  }
}
