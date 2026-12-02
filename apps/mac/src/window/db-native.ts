import { invoke } from "@tauri-apps/api/core";
import type { PGlite, Results, Transaction } from "@electric-sql/pglite";
import { wrapLocalPg, type Claims, type LocalPg, type Role } from "../engine/local-supabase/pg-core";
import { decodeWire, encodeWire } from "../engine/wire";
import { shell } from "./shell";

// The background window's database on native PostgreSQL: PGlite's interface (query, exec, sql, transaction, listen),
// each call a command to the Rust database service (src-tauri/src/db/), so the window's modules run unchanged.
//
//   db_query_as   one statement, optionally as a role with claims, or in an open transaction, or opening one (`begin`)
//   db_exec       a script of statements (no parameters)
//   db_tx_begin / db_tx_query / db_tx_exec / db_tx_commit / db_tx_rollback   an interactive transaction
//   db_listen + the climbos://db-notify event   LISTEN (climbos_jobs and climbos_sync are always on)
//   db_status     where the database stands (wait: true answers once it's ready, on PGlite, or failed)
//
// Values cross as JSON with wire.ts's tags and come back by PGlite's rules (src-tauri/src/db/values.rs).

export type DbStatus = { state: "starting" | "ready" | "fallback" | "failed"; detail: string; socket: string | null; database: string; user: string };

export const dbStatus = (wait = false) => invoke<DbStatus>("db_status", { wait });

type Raw = { rows: unknown[]; fields: { name: string; dataTypeID: number }[]; affectedRows: number; tx?: string };
type QueryReq = { sql: string; params?: unknown[]; role?: Role | null; claims?: Claims | null; rowMode?: "array" | null; tx?: string | null; begin?: boolean };

/** A database error as PGlite throws it: an Error with Postgres's code, detail, hint, constraint… */
export class NativeDbError extends Error {
  code?: string;
  detail?: string;
  hint?: string;
  constraint?: string;
  table?: string;
  column?: string;
  schema?: string;
  position?: string;
  severity = "ERROR";
  constructor(fields: Record<string, unknown>, sql: string) {
    super(String(fields.message ?? fields ?? "Database error"));
    Object.assign(this, fields);
    this.name = "error";
    Object.defineProperty(this, "query", { value: sql, enumerable: false });
  }
}

const failed = (sql: string) => (e: unknown): never => {
  throw new NativeDbError(typeof e === "object" && e !== null ? (e as Record<string, unknown>) : { message: String(e) }, sql);
};

const results = <T>(r: Raw): Results<T> & { tx?: string } => ({ rows: decodeWire(r.rows) as T[], fields: r.fields, affectedRows: r.affectedRows, ...(r.tx ? { tx: r.tx } : {}) });

async function query<T>(req: QueryReq): Promise<Results<T> & { tx?: string }> {
  const raw = await invoke<Raw>("db_query_as", { req: { ...req, params: encodeWire(req.params ?? []) } }).catch(failed(req.sql));
  return results<T>(raw);
}

async function exec(sql: string, tx?: string): Promise<Results[]> {
  const raw = await invoke<Raw[]>("db_exec", { sql, tx: tx ?? null }).catch(failed(sql));
  return raw.map((r) => results(r));
}

function sqlFromTemplate(strings: TemplateStringsArray, values: unknown[]): { text: string; params: unknown[] } {
  let text = strings[0] ?? "";
  values.forEach((_, i) => (text += `$${i + 1}${strings[i + 1] ?? ""}`));
  return { text, params: values };
}

type Listener = { channel: string; fn: (payload: string) => void };
const listeners = new Set<Listener>();
let notifyHooked: Promise<unknown> | null = null;

async function listen(channel: string, fn: (payload: string) => void): Promise<() => Promise<void>> {
  notifyHooked ??= shell.on<{ channel: string; payload: string }>("climbos://db-notify", (n) => {
    for (const l of listeners) if (l.channel === n.channel) l.fn(n.payload);
  });
  await notifyHooked;
  await invoke("db_listen", { channel }).catch(failed(`listen ${channel}`));
  const l = { channel, fn };
  listeners.add(l);
  return async () => {
    listeners.delete(l);
  };
}

/**
 * A transaction handle. With `role`, the first statement opens the transaction as that role in the same call
 * (`begin`), so a request with one statement costs two calls (the statement, the commit); a request with none costs
 * nothing.
 */
function openTx(role: Role | null, claims: Claims | null) {
  let id: string | null = null;
  let ended = false;
  let opening: Promise<string> | null = null;
  const ensure = async (first?: QueryReq): Promise<{ id: string; first?: Results<unknown> }> => {
    if (id) return { id };
    if (first && !opening) {
      const p = query<unknown>({ ...first, role, claims, begin: true });
      opening = p.then((r) => r.tx!);
      const r = await p;
      id = r.tx!;
      return { id, first: r };
    }
    opening ??= invoke<string>("db_tx_begin", { role, claims }).catch(failed("begin"));
    id = await opening;
    return { id };
  };
  const tx = {
    async query<T>(sql: string, params?: unknown[], opts?: { rowMode?: "array" | "object" }) {
      if (ended) throw new Error("That transaction has ended.");
      const req: QueryReq = { sql, params: params ?? [], rowMode: opts?.rowMode === "array" ? "array" : null };
      const { id: t, first } = await ensure(req);
      if (first) return first as Results<T>;
      return query<T>({ ...req, tx: t });
    },
    async exec(sql: string) {
      if (ended) throw new Error("That transaction has ended.");
      const { id: t } = await ensure();
      return exec(sql, t);
    },
    sql<T>(strings: TemplateStringsArray, ...values: unknown[]) {
      const q = sqlFromTemplate(strings, values);
      return tx.query<T>(q.text, q.params);
    },
    async rollback() {
      if (ended) return;
      ended = true;
      if (id || opening) await invoke("db_tx_rollback", { tx: id ?? (await opening) }).catch(failed("rollback"));
    },
    get closed() {
      return ended;
    },
    listen,
  };
  const finish = async (commit: boolean) => {
    if (ended) return;
    ended = true;
    const t = id ?? (opening ? await opening.catch(() => null) : null);
    if (!t) return;
    await invoke(commit ? "db_tx_commit" : "db_tx_rollback", { tx: t }).catch(failed(commit ? "commit" : "rollback"));
  };
  return { tx: tx as unknown as Transaction, finish };
}

async function transactionAs<T>(role: Role | null, claims: Claims | null, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  const { tx, finish } = openTx(role, claims);
  try {
    const out = await fn(tx);
    await finish(true);
    return out;
  } catch (e) {
    await finish(false).catch(() => {});
    throw e;
  }
}

/** PGlite's interface over the Rust database service. */
export function nativeDb(): PGlite {
  let closed = false;
  const db = {
    query: <T>(sql: string, params?: unknown[], opts?: { rowMode?: "array" | "object" }) => query<T>({ sql, params: params ?? [], rowMode: opts?.rowMode === "array" ? "array" : null }),
    exec: (sql: string) => exec(sql),
    sql: <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = sqlFromTemplate(strings, values);
      return query<T>({ sql: q.text, params: q.params });
    },
    transaction: <T>(fn: (tx: Transaction) => Promise<T>) => transactionAs(null, null, fn),
    listen,
    get closed() {
      return closed;
    },
    ready: true,
    waitReady: Promise.resolve(),
    // The server belongs to the shell (postgres.rs), which stops it at quit; nothing to close here.
    async close() {
      closed = true;
    },
  };
  return db as unknown as PGlite;
}

/** The workspace database for the window's modules: `as` opens its transaction with the request's first statement. */
export function nativeLocalPg(): LocalPg {
  const db = nativeDb();
  const base = wrapLocalPg(db);
  return {
    ...base,
    as: (role, claims, fn) => transactionAs(role, claims, fn as (tx: Transaction) => Promise<never>),
    queryAs: async (role, claims, sql, params) => query({ sql, params: params ?? [], role, claims }),
  };
}
