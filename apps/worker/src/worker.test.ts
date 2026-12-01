import { describe, expect, it } from "vitest";
import { parseCrontab } from "graphile-worker";
import { ConfigError, readConfig } from "./config";
import { CRONTAB, QUEUES } from "./crontab";
import { createHealthServer, makeHealthCheck } from "./health";
import { createLog, redact } from "./log";
import { buildHandlers, buildTaskList } from "./tasks/index";
import { makeJourneyTick } from "./tasks/journey-tick";
import { runRequest, type JobContext } from "./tasks/context";
import type { Database } from "./db";

const lines: string[] = [];
const log = createLog({ level: "debug", write: (l) => lines.push(l), now: () => new Date("2026-11-29T00:00:00Z") });
const ctx: JobContext = { log, attempts: 1, maxAttempts: 3 };

describe("logs", () => {
  it("writes one JSON object per line and hides secrets", () => {
    lines.length = 0;
    log.child({ job_id: "7" }).error("failed postgres://worker:hunter2@db.example:5432/postgres", {
      apiKey: "AIza-secret",
      nested: { password: "x", url: "https://api.example/v1?key=abc&q=1" },
      error: new Error("connect to postgresql://u:p@h/db failed"),
    });
    const entry = JSON.parse(lines[0]!);
    expect(entry).toMatchObject({ level: "error", service: "climbos-worker", job_id: "7", apiKey: "[redacted]" });
    expect(entry.msg).toBe("failed postgres://[redacted]@db.example:5432/postgres");
    expect(entry.nested).toEqual({ password: "[redacted]", url: "https://api.example/v1?key=[redacted]&q=1" });
    expect(lines[0]).not.toMatch(/hunter2|AIza|u:p@/);
  });

  it("drops messages below the level", () => {
    const out: string[] = [];
    createLog({ level: "warn", write: (l) => out.push(l) }).info("hi");
    expect(out).toEqual([]);
    expect(redact({ DATABASE_URL: "postgres://a:b@c/d" })).toEqual({ DATABASE_URL: "[redacted]" });
  });
});

describe("config", () => {
  it("needs DATABASE_URL and never repeats values in errors", () => {
    expect(() => readConfig({})).toThrow(ConfigError);
    try {
      readConfig({ DATABASE_URL: "mysql://secret@x", PORT: "nope" });
    } catch (e) {
      expect((e as Error).message).toMatch(/DATABASE_URL must start/);
      expect((e as Error).message).toMatch(/PORT must be/);
      expect((e as Error).message).not.toMatch(/secret|nope/);
    }
  });

  it("has sensible defaults", () => {
    expect(readConfig({ DATABASE_URL: "postgres://x/y" })).toMatchObject({ port: 8080, concurrency: 4, logLevel: "info" });
    expect(readConfig({ DATABASE_URL: "postgres://x/y" }).journeys).toBeUndefined();
  });

  it("turns the journey runner on only with all of its settings", () => {
    const base = { DATABASE_URL: "postgres://x/y" };
    const full = {
      ...base,
      SUPABASE_URL: "https://p.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_hidden",
      UNSUBSCRIBE_SECRET: "u".repeat(40),
      APP_URL: "https://climbos.app",
    };
    expect(readConfig(full).journeys).toEqual({
      supabaseUrl: "https://p.supabase.co",
      supabaseSecretKey: "sb_secret_hidden",
      unsubscribeSecret: "u".repeat(40),
      appUrl: "https://climbos.app",
      fromEmail: "",
    });
    let message = "";
    try {
      readConfig({ ...base, SUPABASE_SECRET_KEY: "sb_secret_hidden", UNSUBSCRIBE_SECRET: "short" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/SUPABASE_URL must be/);
    expect(message).toMatch(/UNSUBSCRIBE_SECRET must be at least 32/);
    expect(message).toMatch(/APP_URL must be/);
    expect(message).not.toMatch(/hidden|short/);
  });

  it("restores Bluesky OAuth sessions only with the private key and a public https APP_URL", () => {
    const base = { DATABASE_URL: "postgres://x/y" };
    expect(readConfig(base).social.bluesky).toBeUndefined();
    // APP_URL is shared with the journey runner, so its settings come along.
    const journeys = { SUPABASE_URL: "https://p.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x", UNSUBSCRIBE_SECRET: "u".repeat(40) };
    expect(readConfig({ ...base, ...journeys, BLUESKY_OAUTH_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----", APP_URL: "https://climbos.app/" }).social.bluesky).toEqual({
      appUrl: "https://climbos.app",
      privateKey: "-----BEGIN PRIVATE KEY-----",
    });
    let message = "";
    try {
      readConfig({ ...base, BLUESKY_OAUTH_PRIVATE_KEY: "-----BEGIN PRIVATE KEY----- hidden" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/BLUESKY_OAUTH_PRIVATE_KEY needs APP_URL/);
    expect(message).not.toMatch(/hidden/);
  });
});

describe("crontab", () => {
  it("parses and only names tasks that exist", () => {
    const items = parseCrontab(CRONTAB);
    const handlers = buildHandlers({ db: {} as Database, log, leads: {} as any, audits: {} as any });
    expect(items.map((i) => i.task).sort()).toEqual(["ads_guard", "ads_launch", "ads_sync", "deliver_notification_emails", "deliver_webhooks", "expire_stuck_ai_runs", "journey_tick", "openoutreach_sync", "outreach_dmarc", "outreach_domains_daily", "outreach_health", "outreach_seeds", "outreach_tick", "outreach_warmup_tick", "playbook_schedules", "prune_old_rows", "publish_due_posts", "refresh_plan_credits", "sweep_job_requests", "watch_signals", "intent_watch", "intent_engagement", "intent_daily", "intel_refresh", "worker_cleanup", "tender_watch", "mention_watch", "intel_alerts", "alert_digest", "digital_estimates", "topic_refresh", "news_watch", "job_board_watch"].sort());
    for (const i of items) expect(handlers[i.task]).toBeTypeOf("function");
  });

  // ?max=1 is maxAttempts in graphile-worker 0.18, not a lock: overlap is stopped by queues.
  it("puts every task on a named queue, never retried, with at most one run waiting", () => {
    const items = parseCrontab(CRONTAB);
    const byTask = Object.fromEntries(items.map((i) => [i.task, i.options]));
    for (const i of items) {
      expect(i.options.queueName, i.task).toBeTruthy();
      expect(i.options.maxAttempts, i.task).toBe(1);
      expect(i.options.jobKey, i.task).toBe(`cron_${i.task}`);
      expect(i.options.jobKeyMode, i.task).toBe("preserve_run_at");
    }
    expect(byTask.ads_launch?.queueName).toBe(QUEUES.ads);
    expect(byTask.ads_sync?.queueName).toBe(QUEUES.ads);
    expect(byTask.ads_guard?.queueName).toBe(QUEUES.adsGuard);
    expect(byTask.watch_signals?.queueName).toBe(QUEUES.signals);
    expect(byTask.publish_due_posts?.queueName).toBe(QUEUES.publish);
    expect(byTask.openoutreach_sync?.queueName).toBe(QUEUES.outreach);
    expect(byTask.deliver_webhooks?.queueName).toBe(QUEUES.webhooks);
    expect(byTask.journey_tick?.queueName).toBe(QUEUES.journeys);
    // The outreach engine's scheduler never waits behind its slower checks.
    expect(byTask.outreach_tick?.queueName).toBe(QUEUES.outreachTick);
    expect(byTask.outreach_health?.queueName).toBe(QUEUES.outreachChecks);
    expect(QUEUES.enrich("w1")).toBe("enrich:w1");
  });
});

describe("task context", () => {
  it("passes Graphile's abort signal to tasks, which stop before their next side effect", async () => {
    let queries = 0;
    const db = { asService: async () => (queries++, undefined), asUser: async () => undefined } as unknown as Database;
    const list = buildTaskList({ db, log, leads: {} as any, audits: {} as any });
    const publish = list.publish_due_posts as (p: unknown, h: unknown) => Promise<void>;
    const stopped = new AbortController();
    stopped.abort();
    await publish({}, { job: { id: "1", attempts: 1, max_attempts: 1 }, abortSignal: stopped.signal });
    expect(queries).toBe(0);
    await publish({}, { job: { id: "2", attempts: 1, max_attempts: 1 }, abortSignal: new AbortController().signal });
    expect(queries).toBe(1); // claimed nothing, stopped
  });
});

describe("journey_tick", () => {
  it("does nothing until the runner is wired, then calls it", async () => {
    await makeJourneyTick()({}, ctx);
    let at: Date | null = null;
    await makeJourneyTick({ runDue: async (now) => void (at = now), now: () => new Date(5) })({}, ctx);
    expect(at).toEqual(new Date(5));
  });
});

describe("runRequest", () => {
  it("skips a job without a request id instead of retrying forever", async () => {
    let touched = false;
    const db = { asService: async () => ((touched = true), null), asUser: async () => null } as unknown as Database;
    await expect(runRequest(db, "lead_search", { nope: 1 }, ctx, async () => 1)).resolves.toBeUndefined();
    expect(touched).toBe(false);
  });
});

describe("health", () => {
  it("is healthy only when running and the database answers, and caches the ping", async () => {
    let state: "starting" | "running" | "stopping" = "starting";
    let pings = 0;
    let t = 0;
    const check = makeHealthCheck({ state: () => state, ping: async () => void pings++, now: () => t, cacheMs: 1000 });
    expect(await check()).toEqual({ ok: false, state: "starting", database: "ok" });
    state = "running";
    expect((await check()).ok).toBe(true);
    expect(pings).toBe(1);
    t = 2000;
    const down = makeHealthCheck({ state: () => "running", ping: () => Promise.reject(new Error("x")) });
    expect(await down()).toMatchObject({ ok: false, database: "down" });
  });

  it("serves /healthz over HTTP", async () => {
    const server = createHealthServer(async () => ({ ok: true, state: "running", database: "ok" }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { port } = server.address() as { port: number };
    const ok = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });
    expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    await new Promise<void>((r) => server.close(() => r()));
  });
});
