import type { PGlite, Transaction } from "@electric-sql/pglite";
import { decodeWire, encodeWire } from "./wire";

// The database side of the bridge between the Node engine and the background
// window (CLIMBOS_RUNTIME=window): answers remote-pg.ts's `window.db.*`
// requests against the window's PGlite. No Node or Tauri APIs, so the pair is
// tested together in Node (remote-pg.test.ts).

type OpenTx = { tx: Transaction; finish: (commit: boolean) => void; idle: ReturnType<typeof setTimeout> };

export const DB_COMMANDS = ["window.db.query", "window.db.exec", "window.db.begin", "window.db.commit", "window.db.rollback"] as const;

/** `idleMs`: a transaction the engine leaves open this long is rolled back, so it can't block the database. */
export function createDbBridge(db: PGlite, opts: { idleMs?: number; log?: (m: string) => void } = {}) {
  const idleMs = opts.idleMs ?? 60_000;
  const txs = new Map<string, OpenTx>();
  let next = 1;

  const touch = (id: string) => {
    const t = txs.get(id);
    if (!t) throw new Error("That transaction has ended.");
    clearTimeout(t.idle);
    t.idle = setTimeout(() => {
      opts.log?.(`rolled back transaction ${id}: the engine left it open for ${Math.round(idleMs / 1000)} s`);
      t.finish(false);
    }, idleMs);
    return t.tx;
  };

  async function handle(command: string, params: Record<string, unknown>): Promise<unknown> {
    switch (command) {
      case "window.db.query": {
        const p = params as { sql: string; params?: unknown[]; tx?: string };
        const target = p.tx ? touch(p.tx) : db;
        const r = await target.query(p.sql, (decodeWire(p.params ?? []) as unknown[]) ?? []);
        return encodeWire({ rows: r.rows, fields: r.fields, affectedRows: r.affectedRows ?? 0 });
      }
      case "window.db.exec": {
        const p = params as { sql: string; tx?: string };
        const target = p.tx ? touch(p.tx) : db;
        const r = await target.exec(p.sql);
        return encodeWire(r.map((x) => ({ rows: x.rows, fields: x.fields, affectedRows: x.affectedRows ?? 0 })));
      }
      case "window.db.begin": {
        const id = `tx${next++}`;
        await new Promise<void>((opened, failed) => {
          db.transaction(
            (tx) =>
              new Promise<void>((done, abort) => {
                const finish = (commit: boolean) => {
                  const t = txs.get(id);
                  if (t) clearTimeout(t.idle);
                  txs.delete(id);
                  if (commit) done();
                  else abort(new Error("rolled back"));
                };
                txs.set(id, { tx, finish, idle: setTimeout(() => finish(false), idleMs) });
                opened();
              }),
          ).catch((e: unknown) => {
            if (!(e instanceof Error && e.message === "rolled back")) opts.log?.(`transaction ${id}: ${String(e)}`);
            failed(e);
          });
        });
        return { tx: id };
      }
      case "window.db.commit":
      case "window.db.rollback": {
        const id = String((params as { tx?: string }).tx ?? "");
        const t = txs.get(id);
        if (!t) throw new Error("That transaction has ended.");
        t.finish(command === "window.db.commit");
        // Waits for PGlite to finish the commit (its queue is in order) before the engine's next query.
        await db.query("select 1");
        return null;
      }
      default:
        throw new Error(`Not a database command: ${command}`);
    }
  }

  return { handle, open: () => txs.size };
}
