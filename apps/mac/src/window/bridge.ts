import { LOCAL_SUPABASE_URL } from "../engine/local-supabase/client";
import type { Caller } from "../engine/local-supabase/gateway";
import { fromBase64, toBase64 } from "../engine/sync/team-core";
import { createDbBridge, DB_COMMANDS } from "../engine/db-bridge";
import { encodeWire } from "../engine/wire";
import type { Runtime } from "./runtime";
import { shell, type BridgeEvent } from "./shell";
import { engineAnswered } from "./engine-ask";
import { count, jsonBytes, tracing } from "./mem-trace";
import { modelsGate, modelsGated, type GateAsk } from "./models-gate";

// The Node engine's requests to this window (CLIMBOS_RUNTIME=window), while
// the engine still serves the Next.js interface: it forwards each Supabase
// call (window.fetch), runs its own queries here (window.db.*, for the
// Directory, Admin › Data and the worker's tasks that still run in Node), and
// asks for sign-in, sync and status. Requests travel as `window.*` shell
// requests (src/engine/shell.ts → lib.rs → `climbos://bridge` events) and are
// answered with bridge_reply. Jobs the window wants the engine to run go the
// other way as `job.run` events.

export function serveBridge(ready: Promise<Runtime>, early: { status: () => Record<string, unknown> }) {
  const jobRuns = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  let dbBridge: ReturnType<typeof createDbBridge> | null = null;

  async function handle(command: string, params: Record<string, unknown>): Promise<unknown> {
    if (command === "window.status") {
      const rt = await Promise.race([ready, new Promise<null>((r) => setTimeout(() => r(null), 0))]);
      return rt ? rt.status() : early.status();
    }
    const rt = await ready;
    if ((DB_COMMANDS as readonly string[]).includes(command)) {
      dbBridge ??= createDbBridge(rt.pg.db, { log: (m) => console.error(`[bridge] ${m}`) });
      if (!tracing) return dbBridge.handle(command, params);
      const out = await dbBridge.handle(command, params);
      count(`engine ${command} ${String((params as { sql?: string }).sql ?? "").replace(/\s+/g, " ").slice(0, 90)}`, jsonBytes(out));
      return out;
    }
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
        const p = params as { tasks: string[]; crontab: string[]; env?: Record<string, string> };
        await rt.registerEngineJobs(p.tasks, p.crontab, (task, payload, job, signal) => runInEngine(task, payload, job, signal), p.env);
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
      // The Rust models manager's quality gate (models-gate.ts): the features' own code runs here.
      case "window.models.gated":
        return modelsGated();
      case "window.models.gate":
        return modelsGate(params as GateAsk);
      // The engine's answer to one of this window's questions (engine-ask.ts).
      case "window.answer":
        engineAnswered(params as { id: string; result?: unknown; error?: string | null });
        return null;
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
