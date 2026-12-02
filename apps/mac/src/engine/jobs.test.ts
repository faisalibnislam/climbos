import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { nativeDatabase, TEST_PG } from "../../../../tests/db";
import { cronMatches, JobRunner, parseCrontab } from "./jobs";
import { JobRunnerCore } from "./jobs-core";

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

/** An empty database: native PostgreSQL by default (tests/pg-cluster.ts), PGlite with CLIMBOS_TEST_PG=pglite. */
const testDb = (mode: "single" | "pool" = "single"): Promise<PGlite> => (TEST_PG === "native" ? nativeDatabase({ from: "empty", mode }) : PGlite.create());
let runner: JobRunner | null = null;
afterEach(async () => {
  await runner?.stop(500);
  runner = null;
});

const until = async (check: () => Promise<boolean> | boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("crontab", () => {
  it("reads Graphile Worker lines and matches minutes", () => {
    const [every5, nightly] = parseCrontab(["*/5 * * * * sweep_job_requests ?max=1&queue=maintenance&jobKey=cron_sweep&jobKeyMode=preserve_run_at", "17 3 * * * worker_cleanup ?queue=maintenance"]);
    expect(every5).toMatchObject({ task: "sweep_job_requests", queue: "maintenance", jobKey: "cron_sweep", max: 1, preserve: true });
    expect(cronMatches(every5!, new Date(2026, 10, 30, 14, 35))).toBe(true);
    expect(cronMatches(every5!, new Date(2026, 10, 30, 14, 36))).toBe(false);
    expect(cronMatches(nightly!, new Date(2026, 10, 30, 3, 17))).toBe(true);
    expect(cronMatches(nightly!, new Date(2026, 10, 30, 4, 17))).toBe(false);
  });
});

describe("job runner", () => {
  it("leaves the Rust runner's kinds alone: never claimed, their locks kept at start", async () => {
    const db = await testDb();
    const ran: string[] = [];
    const core = new JobRunnerCore(db, { mine: async () => void ran.push("mine"), rusty: async () => void ran.push("rusty") }, quiet, { foreign: ["rusty"] });
    await db.exec("create schema if not exists graphile_worker");
    await core.start();
    await db.query("insert into graphile_worker.local_jobs (task_identifier, locked_at) values ('rusty', now())");
    await core.add("rusty", {});
    await core.add("mine", {});
    await until(() => ran.includes("mine"));
    await new Promise((r) => setTimeout(r, 200));
    expect(ran).toEqual(["mine"]);
    await core.stop(200);
    // A restart hands back only its own kinds' locks.
    const again = new JobRunnerCore(db, {}, quiet, { foreign: ["rusty"] });
    await again.start();
    const locked = await db.query<{ n: number }>("select count(*)::int as n from graphile_worker.local_jobs where task_identifier = 'rusty' and locked_at is not null");
    expect(locked.rows[0]!.n).toBe(1);
    await again.stop(200);
  });

  it("spreads the launch backlog out: one at a time, spaced, then back to full concurrency", async () => {
    const db = await testDb();
    const starts: number[] = [];
    let running = 0;
    let most = 0;
    const work = async () => {
      starts.push(Date.now());
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 30));
      running--;
    };
    const core = new JobRunnerCore(db, { work }, quiet, { concurrency: 4, launch: { forMs: 700, gapMs: 200 } });
    await core.start();
    for (let i = 0; i < 6; i++) await core.add("work", { i });
    await until(() => starts.length === 6, 8000);
    await core.stop(500);
    // The first ones during the launch window: one at a time and at least 200 ms apart.
    const early = starts.filter((t) => t - starts[0]! < 600);
    for (let i = 1; i < early.length; i++) expect(early[i]! - early[i - 1]!).toBeGreaterThanOrEqual(190);
    expect(early.length).toBeLessThan(6);
  });

  it("runs jobs queued through graphile_worker.add_job, retries failures, and runs a queue one at a time", async () => {
    const db = await testDb();
    const seen: string[] = [];
    let concurrentInQueue = 0;
    let maxConcurrent = 0;
    let flakyTries = 0;
    runner = new JobRunner(
      db,
      {
        hello: (p) => {
          seen.push(`hello:${(p as { n: number }).n}`);
        },
        slow: async () => {
          concurrentInQueue++;
          maxConcurrent = Math.max(maxConcurrent, concurrentInQueue);
          await new Promise((r) => setTimeout(r, 50));
          concurrentInQueue--;
          seen.push("slow");
        },
        flaky: () => {
          flakyTries++;
          if (flakyTries === 1) throw new Error("first try fails");
          seen.push("flaky ok");
        },
      },
      quiet,
    );
    await runner.start();
    await db.query("select graphile_worker.add_job(identifier => 'hello', payload => '{\"n\": 1}'::json)");
    for (let i = 0; i < 3; i++) await db.query("select graphile_worker.add_job(identifier => 'slow', queue_name => 'one_at_a_time')");
    await db.query("select graphile_worker.add_job(identifier => 'flaky', max_attempts => 3)");
    await until(() => seen.includes("hello:1") && seen.filter((s) => s === "slow").length === 3);
    expect(maxConcurrent).toBe(1);

    // The failed job waits e^1 ≈ 3 s; make it due now instead of waiting.
    await until(async () => (await db.query<{ n: number }>("select count(*)::int as n from graphile_worker.local_jobs where last_error = 'first try fails'")).rows[0]!.n === 1);
    await db.query("update graphile_worker.local_jobs set run_at = now() where task_identifier = 'flaky'");
    await runner.add("hello", { n: 2 });
    await until(() => seen.includes("flaky ok") && seen.includes("hello:2"));
    expect(flakyTries).toBe(2);
    const left = await db.query<{ n: number }>("select count(*)::int as n from graphile_worker.local_jobs");
    expect(left.rows[0]!.n).toBe(0);
  });

  it("doesn't count a job stopped by quitting as a failed attempt", async () => {
    const db = await testDb();
    let started = false;
    runner = new JobRunner(
      db,
      {
        long: async (_p, h) => {
          started = true;
          const signal = (h as { abortSignal: AbortSignal }).abortSignal;
          await new Promise((resolve) => signal.addEventListener("abort", resolve));
          throw new Error("paused");
        },
      },
      quiet,
    );
    await runner.start();
    await db.query("select graphile_worker.add_job(identifier => 'long', max_attempts => 3)");
    await until(() => started);
    await runner.stop(1000);
    runner = null;
    const r = await db.query<{ attempts: number; locked: boolean; due: boolean }>(
      "select attempts, locked_at is not null as locked, run_at <= now() as due from graphile_worker.local_jobs",
    );
    expect(r.rows).toEqual([{ attempts: 0, locked: false, due: true }]);
  });

  it("keeps one job per job key and preserves its time when asked", async () => {
    const db = await testDb();
    runner = new JobRunner(db, {}, quiet);
    await runner.start();
    await runner.stop(100);
    await db.query("select graphile_worker.add_job(identifier => 'x', job_key => 'k', run_at => now() + interval '1 hour')");
    await db.query("select graphile_worker.add_job(identifier => 'x', job_key => 'k', run_at => now() + interval '2 hours', job_key_mode => 'preserve_run_at')");
    const r = await db.query<{ n: number; later: boolean }>("select count(*)::int as n, bool_and(run_at < now() + interval '90 minutes') as later from graphile_worker.local_jobs");
    expect(r.rows[0]).toEqual({ n: 1, later: true });
  });

  it.skipIf(TEST_PG !== "native")("shares the queue between runners on separate connections: each job once, a queue one at a time", async () => {
    const db = await testDb("pool");
    const ran = new Map<number, number>();
    const inQueue = new Map<string, number>();
    let overlap = false;
    const work = async (payload: unknown) => {
      const { i, q } = payload as { i: number; q: string };
      ran.set(i, (ran.get(i) ?? 0) + 1);
      inQueue.set(q, (inQueue.get(q) ?? 0) + 1);
      if (inQueue.get(q)! > 1) overlap = true;
      await new Promise((r) => setTimeout(r, 5 + (i % 4) * 5));
      inQueue.set(q, inQueue.get(q)! - 1);
    };
    const a = new JobRunnerCore(db, { work }, quiet, { concurrency: 4 });
    const b = new JobRunnerCore(db, { work }, quiet, { concurrency: 4 });
    await a.start();
    await b.start();
    for (let i = 0; i < 40; i++) await a.add("work", { i, q: `q${i % 3}` }, { queue: `q${i % 3}` });
    await until(() => ran.size === 40, 15000);
    await a.stop(500);
    await b.stop(500);
    expect([...ran.values()].every((n) => n === 1)).toBe(true);
    expect(overlap).toBe(false);
    await db.close();
  });
});
