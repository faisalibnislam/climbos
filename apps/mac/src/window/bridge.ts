import type { Transaction } from "@electric-sql/pglite";
import { LOCAL_SUPABASE_URL } from "../engine/local-supabase/client";
import type { Caller } from "../engine/local-supabase/gateway";
import { fromBase64, toBase64 } from "../engine/sync/team-core";
import { decodeWire, encodeWire } from "../engine/wire";
import type { Runtime } from "./runtime";
import { shell, type BridgeEvent } from "./shell";

// The Node engine's requests to this window (CLIMBOS_RUNTIME=window), while
// the engine still serves the Next.js interface: it forwards each Supabase
// call (window.fetch), runs its own queries here (window.db.*, for the
// Directory, Admin › Data and the worker's tasks that still run in Node), and
// asks for sign-in, sync and status. Requests travel as `window.*` shell
// requests (src/engine/shell.ts → lib.rs → `climbos://bridge` events) and are
// answered with bridge_reply. Jobs the window wants the engine to run go the
// other way as `job.run` events.

type OpenTx = { tx: Transaction; finish: (commit: boolean) => void; idle: ReturnType<typeof setTimeout> };

/** A transaction the engine left open this long is rolled back, so it can't block the database. */
const TX_IDLE_MS = 60_000;

export function serveBridge(ready: Promise<Runtime>, early: { status: () => Record<string, unknown> }) {
  const txs = new Map<string, OpenTx>();
  const jobRuns = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  let nextTx = 1;

  const touch = (id: string) => {
    const t = txs.get(id);
    if (!t) throw new Error("That transaction has ended.");
    clearTimeout(t.idle);
    t.idle = setTimeout(() => {
      console.error(`[bridge] rolled back transaction ${id}: the engine left it open for a minute`);
      t.finish(false);
    }, TX_IDLE_MS);
    return t.tx;
  };

  async function handle(command: string, params: Record<string, unknown>): Promise<unknown> {
    if (command === "window.status") {
      const rt = await Promise.race([ready, new Promise<null>((r) => setTimeout(() => r(null), 0))]);
      return rt ? rt.status() : early.status();
    }
    const rt = await ready;
    const db = rt.pg.db;
    switch (command) {
      case "window.fetch": {
        const p = params as { method: string; url: string; headers: Record<string, string>; body: string | null };
        const body = p.body ? fromBase64(p.body) : undefined;
        const res = await rt.gateway.handle(new Request(`${LOCAL_SUPABASE_URL}${p.url}`, { method: p.method, headers: p.headers, ...(body?.length ? { body: body as Uint8Array<ArrayBuffer> } : {}) }));
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => (headers[k] = v));
        const out = new Uint8Array(await res.arrayBuffer());
        return { status: res.status, headers, body: out.length ? toBase64(out) : null };
      }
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
        const id = `tx${nextTx++}`;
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
                txs.set(id, { tx, finish, idle: setTimeout(() => finish(false), TX_IDLE_MS) });
                opened();
              }),
          ).catch((e: unknown) => {
            if (!(e instanceof Error && e.message === "rolled back")) console.error(`[bridge] transaction ${id}: ${String(e)}`);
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
        // Let PGlite finish the commit before the engine's next query.
        await db.query("select 1");
        return null;
      }
      case "window.local-api": {
        const p = params as { method: string; path: string; body: unknown; caller: Caller };
        return rt.localApi(p.method, p.path, p.body, p.caller);
      }
      case "window.auth.google":
        rt.startSignIn();
        return rt.launch();
      case "window.auth.cancel":
        rt.cancelSignIn();
        return null;
      case "window.sync.retry":
        rt.retrySync();
        return rt.syncState();
      case "window.jobs.register": {
        const p = params as { tasks: string[]; crontab: string[] };
        await rt.registerEngineJobs(p.tasks, p.crontab, (task, payload, job, signal) => runInEngine(task, payload, job, signal));
        return null;
      }
      case "window.job.done": {
        const p = params as { runId: string; error?: string | null };
        const run = jobRuns.get(p.runId);
        jobRuns.delete(p.runId);
        if (p.error) run?.reject(new Error(p.error));
        else run?.resolve();
        return null;
      }
      default:
        throw new Error(`The background window doesn't know ${command}.`);
    }
  }

  let nextRun = 1;
  function runInEngine(task: string, payload: unknown, job: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const runId = `run${nextRun++}`;
    return new Promise<void>((resolve, reject) => {
      jobRuns.set(runId, { resolve, reject });
      signal.addEventListener("abort", () => void shell.bridgeEvent({ topic: "job.abort", runId }), { once: true });
      shell.bridgeEvent({ topic: "job.run", runId, task, payload: encodeWire(payload), job: encodeWire(job) as Record<string, unknown> }).catch((e: unknown) => {
        jobRuns.delete(runId);
        reject(new Error(`Couldn't reach the engine: ${String(e)}`));
      });
    });
  }

  return shell.on<BridgeEvent>("climbos://bridge", (e) => {
    void handle(e.command, (e.params ?? {}) as Record<string, unknown>).then(
      (result) => shell.bridgeReply(e.requestId, { result }),
      (err: unknown) => shell.bridgeReply(e.requestId, { error: err instanceof Error ? err.message : String(err) }),
    );
  });
}
