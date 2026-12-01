import type { PGlite, Results, Transaction } from "@electric-sql/pglite";
import { wrapLocalPg, type LocalPg } from "./local-supabase/pg-core";
import type { ShellClient } from "./shell";
import { decodeWire, encodeWire } from "./wire";

// The background window's database, seen from the Node engine
// (CLIMBOS_RUNTIME=window, docs/mac-architecture-plan.md stage 3): the parts
// of PGlite's interface the engine uses (query, exec, sql, transaction),
// each call a `window.db.*` request to the window (src/window/bridge.ts).
// It lets the engine's modules that still run in Node (the Directory, Admin ›
// Data, the worker's tasks) keep working unchanged while the window owns the
// database. A transaction holds the window's database until it ends; the
// window rolls back one left open for a minute.

const DB_TIMEOUT_MS = 10 * 60_000;

type Raw = { rows: Record<string, unknown>[]; fields: { name: string; dataTypeID: number }[]; affectedRows: number };

function sqlFromTemplate(strings: TemplateStringsArray, values: unknown[]): { text: string; params: unknown[] } {
  let text = strings[0] ?? "";
  values.forEach((_, i) => (text += `$${i + 1}${strings[i + 1] ?? ""}`));
  return { text, params: values };
}

export function remoteDb(shell: Pick<ShellClient, "request">): PGlite {
  const call = async <T>(command: string, params: Record<string, unknown>) => decodeWire(await shell.request(command, params, DB_TIMEOUT_MS)) as T;
  const ops = (tx?: string) => {
    const query = async <T>(sql: string, params: unknown[] = []): Promise<Results<T>> => (await call<Raw>("window.db.query", { sql, params: encodeWire(params), ...(tx ? { tx } : {}) })) as unknown as Results<T>;
    const exec = async (sql: string): Promise<Results[]> => (await call<Raw[]>("window.db.exec", { sql, ...(tx ? { tx } : {}) })) as unknown as Results[];
    const sql = <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = sqlFromTemplate(strings, values);
      return query<T>(q.text, q.params);
    };
    return { query, exec, sql };
  };
  const top = ops();
  const db = {
    ...top,
    closed: false,
    ready: true,
    waitReady: Promise.resolve(),
    async transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      const { tx } = await call<{ tx: string }>("window.db.begin", {});
      let ended = false;
      const end = async (commit: boolean) => {
        if (ended) return;
        ended = true;
        await call(commit ? "window.db.commit" : "window.db.rollback", { tx });
      };
      const handle = {
        ...ops(tx),
        get closed() {
          return ended;
        },
        rollback: () => end(false),
        listen: async () => async () => {},
      } as unknown as Transaction;
      try {
        const out = await fn(handle);
        await end(true);
        return out;
      } catch (e) {
        await end(false).catch(() => {});
        throw e;
      }
    },
    /** Notifications don't cross the bridge; listeners fall back to polling. */
    async listen() {
      return async () => {};
    },
    async close() {},
  };
  return db as unknown as PGlite;
}

export function remotePg(shell: Pick<ShellClient, "request">): LocalPg {
  return wrapLocalPg(remoteDb(shell));
}
