// The background window's job runner with the worker's own tasks (stage 5, steps 2 and 3):
// every kind it runs is cancellable within a second, even when the task is stuck in a
// network call, and runners claim only kinds they can run (docs/local-compute-plan.md).
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JobRunnerCore, type Task } from "../apps/mac/src/engine/jobs-core";
import { canRun, TASK_NEEDS, WINDOW_RUNTIME_KINDS, WINDOW_TASK_KINDS } from "../apps/mac/src/engine/task-needs";
import { windowTasks } from "../apps/mac/src/window/tasks";
import { as, createUser, freshDatabase } from "./db";

/** What the engine sends with its task list (window-main.ts serveJobs), with test values. */
const ENGINE_ENV = {
  CONNECTIONS_KEY: Buffer.alloc(32, 1).toString("base64"),
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_SECRET_KEY: "sb_secret_test_only",
  UNSUBSCRIBE_SECRET: "u".repeat(40),
  APP_URL: "http://127.0.0.1:9",
  RESEND_API_KEY: "re_test_only",
  NOTIFICATIONS_FROM_EMAIL: "alerts@shop.test",
};

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const until = async (check: () => Promise<boolean> | boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

let db: PGlite;
let ws: string;
const realFetch = globalThis.fetch;
/** Outside requests the tasks made while the test held them. */
const calls: string[] = [];

beforeAll(async () => {
  db = await freshDatabase();
  const owner = await createUser(db, "owner@shop.test", "Owner");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Shop', 'shop') as id")).rows[0]!.id);
  await db.query("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Acme Ltd', 'https://acme.example', 'acme.example')", [ws]).catch(() => {});
  // Every outside request hangs until its signal (if any) aborts: the worst case for a cancel.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
  }) as typeof fetch;
}, 120_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await db?.close();
});

async function jobRow(id: string) {
  return (await db.query<{ locked_at: string | null; attempts: number }>("select locked_at, attempts from graphile_worker.local_jobs where id = $1::bigint", [id])).rows[0] ?? null;
}

describe("the window's runner", () => {
  it("lets a run go a second after it's cancelled, even if it ignores its signal, and hands its job back", async () => {
    let lateFinish = false;
    const ran: string[] = [];
    const tasks: Record<string, Task> = {
      stubborn: async () => {
        await new Promise((r) => setTimeout(r, 4000));
        lateFinish = true;
      },
      next_in_queue: async () => void ran.push("next"),
    };
    const runner = new JobRunnerCore(db, tasks, quiet, { concurrency: 1 });
    await runner.start();
    await runner.add("stubborn", {}, { queue: "q" });
    await runner.add("next_in_queue", {}, { queue: "q" });
    await until(() => runner.list().some((j) => j.task === "stubborn"));
    const id = runner.list()[0]!.id;
    const t0 = Date.now();
    await runner.cancel((j) => j.task === "stubborn");
    const took = Date.now() - t0;
    expect(took).toBeLessThan(1200);
    expect(runner.list().some((j) => j.task === "stubborn")).toBe(false);
    const row = await jobRow(id);
    // Handed back unchanged: no attempt used. Something else in the queue can now run.
    expect(row?.attempts).toBe(0);
    await until(() => ran.includes("next"));
    await runner.stop(200);
    expect(lateFinish).toBe(false);
    await db.query("delete from graphile_worker.local_jobs");
  });

  it("claims only the kinds it can run", async () => {
    const ran: string[] = [];
    const runner = new JobRunnerCore(db, { mine: async () => void ran.push("mine") }, quiet, { claimable: () => ["mine"] });
    await runner.start();
    await runner.add("someone_elses", {});
    await runner.add("mine", {});
    await until(() => ran.includes("mine"));
    const left = await db.query<{ task_identifier: string; attempts: number }>("select task_identifier, attempts from graphile_worker.local_jobs");
    expect(left.rows).toEqual([{ task_identifier: "someone_elses", attempts: 0 }]);
    await runner.stop(200);
    await db.query("delete from graphile_worker.local_jobs");
  });

  it("knows each kind's needs, and a Mac without them doesn't take them", () => {
    const mac = { network: true, mail: false, models: [] as ("e5" | "qwen")[], directory: false, pageReader: true, holdsLease: false };
    expect(canRun("tender_watch", mac)).toBe(true);
    expect(canRun("topic_rebuild", mac)).toBe(false);
    expect(canRun("deliver_webhooks", mac)).toBe(false);
    expect(canRun("deliver_webhooks", { ...mac, holdsLease: true })).toBe(true);
    for (const [kind, n] of Object.entries(TASK_NEEDS)) {
      expect(n.expectedMs, kind).toBeGreaterThan(0);
      if (n.runsIn === "engine") expect(n.why.length, kind).toBeGreaterThan(10);
    }
  });
});

describe("every task kind the window runs", () => {
  // Cron kinds get the cron payload; request kinds a request that isn't there (they stop at once).
  const payload = () => ({ _cron: { ts: new Date().toISOString() }, request_id: "00000000-0000-4000-8000-000000000000", workspace_id: ws });

  it("builds every kind task-needs.ts places in the window", async () => {
    const tasks = await windowTasks(db, () => {}, { env: { CONNECTIONS_KEY: Buffer.alloc(32, 1).toString("base64") } });
    // The relay pulls are built by the window's runtime (window/runtime.ts) with its team and lease.
    expect(Object.keys(tasks).sort()).toEqual([...new Set([...WINDOW_TASK_KINDS.filter((k) => !WINDOW_RUNTIME_KINDS.includes(k)), "sweep_job_requests", "worker_cleanup"])].sort());
  });

  it("stops within a second of a cancel, whatever it is doing", async () => {
    const lines: string[] = [];
    const tasks = await windowTasks(db, (l) => lines.push(l), { env: ENGINE_ENV });
    const report: { kind: string; reachedNetwork: boolean; stoppedMs: number; outcome: string }[] = [];
    for (const kind of WINDOW_TASK_KINDS) {
      calls.length = 0;
      const runner = new JobRunnerCore(db, tasks, quiet, { concurrency: 1, claimable: () => [kind] });
      await runner.start();
      await runner.add(kind, payload());
      // Started, and given a moment to get into its work (or its first network call).
      await until(async () => {
        if (runner.list().length > 0) return true;
        const row = (await db.query<{ attempts: number }>("select attempts from graphile_worker.local_jobs where task_identifier = $1", [kind])).rows[0];
        return !row || row.attempts > 0;
      }, 10_000);
      await new Promise((r) => setTimeout(r, 100));
      // As a Mac does when its person comes back: take nothing new, stop what's running.
      runner.pause();
      const t0 = Date.now();
      await runner.cancel();
      const stoppedMs = Date.now() - t0;
      const row = (await db.query<{ attempts: number; last_error: string | null; locked_at: string | null }>("select attempts, last_error, locked_at from graphile_worker.local_jobs where task_identifier = $1", [kind])).rows[0];
      report.push({ kind, reachedNetwork: calls.length > 0, stoppedMs, outcome: !row ? "done" : row.locked_at ? "still locked" : row.attempts === 0 ? "handed back" : `failed: ${row.last_error?.slice(0, 60)}` });
      await runner.stop(200);
      await db.query("delete from graphile_worker.local_jobs");
    }
    console.log(report.map((r) => `${r.kind.padEnd(28)} ${String(r.stoppedMs).padStart(4)} ms  ${r.reachedNetwork ? "network" : "       "}  ${r.outcome}`).join("\n"));
    for (const r of report) {
      expect(r.stoppedMs, r.kind).toBeLessThan(1200);
      expect(r.outcome, r.kind).not.toBe("still locked");
      // A run cancelled mid-request is handed back, never counted as a failed attempt.
      if (r.reachedNetwork) expect(r.outcome, r.kind).toMatch(/done|handed back/);
    }
  }, 180_000);
});
