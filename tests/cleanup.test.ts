// Cleanup functions (supabase/migrations/20261129240000_cleanup.sql) and the
// worker tasks that call them.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createDatabase, type Queryable } from "../apps/worker/src/db";
import type { Log } from "../apps/worker/src/log";
import { makeExpireStuckAiRuns, makePruneOldRows } from "../apps/worker/src/tasks/cleanup";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;
let endpoint: string;

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);
// Keys and webhook endpoints are made from the admin console now; run the old owner functions server-side as the user.
const legacy = async <T>(user: string, sql: string, params: unknown[] = []) =>
  as(db, { userId: user, role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const balance = async () => Number((await q<{ b: string }>(owner, "select public.credit_balance($1) as b", [ws]))[0]!.b);
// Runs are started by the server (service role) on behalf of a member.
const start = (feature: string, own = false) =>
  svc<{ id: string }>("select public.start_ai_run($1, $2, $3, 't', 'anthropic', 'claude-haiku-5-5', $4) as id", [ws, owner, feature, own]).then((r) => r[0]!.id);
const age = (table: string, id: string, column: string, ago: string) =>
  svc(`update public.${table} set ${column} = now() - $2::interval where id = $1`, [id, ago]);
const exists = async (table: string, id: string) => (await svc(`select 1 from public.${table} where id = $1`, [id])).length === 1;

const lines: { msg: string; data?: unknown }[] = [];
const log: Log = {
  debug: () => {},
  info: (msg: string, data?: unknown) => void lines.push({ msg, data }),
  warn: (msg: string, data?: unknown) => void lines.push({ msg, data }),
  error: (msg: string, data?: unknown) => void lines.push({ msg, data }),
  child: () => log,
} as unknown as Log;
const ctx = { log, attempts: 1, maxAttempts: 1 };
const workerDb = () => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = (await q<{ id: string }>(owner, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  await svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'grant', 'grant-1')", [ws]);
  endpoint = (await legacy<{ id: string }>(owner, "select id from public.create_webhook_endpoint($1, 'https://example.com/hook')", [ws]))[0]!.id;
});

describe("expire_stuck_ai_runs", () => {
  it("fails runs stuck for over 15 minutes once, records the refund on the run and leaves the credit ledger alone", async () => {
    const before = await balance();
    const stuck = await start("strategist_brief"); // 3 credits
    const ownKeyStuck = await (async () => {
      await svc(
        "insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, status) values ($1, 'ai_anthropic', 'own_key', 'Own', '{}', 'sealed-secret-x', 'connected')",
        [ws],
      );
      return start("plan_howto", true);
    })();
    const fresh = await start("plan_explain"); // 2 credits, only 5 minutes old
    const done = await start("plan_howto");
    await svc("select public.finish_ai_run($1, true, 1, 1, '{}'::jsonb)", [done]);
    // AI runs no longer charge the credit ledger (20261222100000_ai_no_credits.sql).
    expect(await balance()).toBe(before);

    await age("ai_runs", stuck, "created_at", "16 minutes");
    await age("ai_runs", ownKeyStuck, "created_at", "1 hour");
    await age("ai_runs", fresh, "created_at", "5 minutes");
    // Old enough to be "stuck" if it hadn't finished, but still today (UTC) so it counts towards today's cap.
    await svc("update public.ai_runs set created_at = greatest(date_trunc('day', now()), now() - interval '2 hours') where id = $1", [done]);

    expect((await svc<{ n: number }>("select public.expire_stuck_ai_runs() as n"))[0]!.n).toBe(2);
    const rows = await svc<{ id: string; status: string; error: string | null; finished_at: string | null; refunded_credits: number }>(
      "select id, status, error, finished_at, refunded_credits from public.ai_runs where id = any($1)",
      [[stuck, ownKeyStuck, fresh, done]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[stuck]).toMatchObject({ status: "failed", error: "Timed out: the AI run did not finish.", refunded_credits: 3 });
    expect(byId[stuck]!.finished_at).not.toBeNull();
    expect(byId[ownKeyStuck]!.status).toBe("failed");
    expect(byId[fresh]!.status).toBe("running");
    expect(byId[done]!.status).toBe("succeeded");
    // Nothing goes back into the ledger: nothing was taken from it.
    expect(await balance()).toBe(before);
    expect(await svc("select id from public.credit_ledger where reference like 'ai_refund:%' or reference like 'ai_run:%'")).toHaveLength(0);
    expect((await svc<{ n: number }>("select public.expire_stuck_ai_runs() as n"))[0]!.n).toBe(0);
    // The app finishing it late is refused instead of refunding twice.
    await expect(svc("select public.finish_ai_run($1, false, 0, 0, null, 'late')", [stuck])).rejects.toThrow(/already finished/);
    expect((await svc<{ r: number }>("select refunded_credits as r from public.ai_runs where id = $1", [stuck]))[0]!.r).toBe(3);
    expect(await balance()).toBe(before);
    // A failed run no longer counts towards today's cap.
    const used = Number((await q<{ u: number }>(owner, "select public.ai_used_today($1) as u", [ws]))[0]!.u);
    expect(used).toBe(2 + 2);
  });

  it("refuses a too-short timeout and isn't callable by users", async () => {
    await expect(svc("select public.expire_stuck_ai_runs(interval '1 minute')")).rejects.toThrow(/at least 5 minutes/);
    await expect(q(owner, "select public.expire_stuck_ai_runs()")).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.expire_stuck_ai_runs()"))).rejects.toThrow(/permission denied/);
  });
});

describe("prune_old_rows", () => {
  it("deletes old webhook history, rate counters and read notifications, and keeps the rest", async () => {
    const delivery = async (status: string, ago: string) => {
      const [d] = await svc<{ id: string }>(
        "insert into public.webhook_deliveries (workspace_id, endpoint_id, event_type, payload, status, created_at) values ($1, $2, 'contact.created', '{}', $3, now() - $4::interval) returning id",
        [ws, endpoint, status, ago],
      );
      await svc("insert into public.webhook_attempts (delivery_id, workspace_id, attempt, ok) values ($1, $2, 1, $3)", [d!.id, ws, status === "succeeded"]);
      return d!.id;
    };
    const oldOk = await delivery("succeeded", "31 days");
    const recentOk = await delivery("succeeded", "29 days");
    const failed60 = await delivery("failed", "60 days");
    const failed91 = await delivery("failed", "91 days");
    const pending91 = await delivery("pending", "91 days");
    const pending40 = await delivery("pending", "40 days");

    const [key] = await legacy<{ id: string }>(owner, "select id from public.create_api_key($1, 'k', array['read'])", [ws]);
    await svc(
      "insert into public.api_rate_counters (key_id, window_start, hits) values ($1, date_trunc('minute', now()) - interval '2 hours', 5), ($1, date_trunc('minute', now()), 1)",
      [key!.id],
    );

    const note = async (read: boolean, ago: string) =>
      (await svc<{ id: string }>(
        "insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at) values ($1, $2, 'test', 'Hi', case when $3 then now() else null end, now() - $4::interval) returning id",
        [ws, owner, read, ago],
      ))[0]!.id;
    const oldRead = await note(true, "181 days");
    const oldUnread = await note(false, "400 days");
    const recentRead = await note(true, "179 days");

    const [counts] = await svc("select * from public.prune_old_rows()");
    expect(counts).toEqual({ webhook_deliveries: 3, webhook_attempts: 3, api_rate_counters: 1, notifications: 1 });
    for (const id of [oldOk, failed91, pending91]) expect(await exists("webhook_deliveries", id), id).toBe(false);
    for (const id of [recentOk, failed60, pending40]) expect(await exists("webhook_deliveries", id), id).toBe(true);
    expect((await svc("select 1 from public.webhook_attempts where delivery_id = any($1)", [[oldOk, failed91, pending91]])).length).toBe(0);
    expect((await svc("select hits from public.api_rate_counters where key_id = $1", [key!.id]))).toEqual([{ hits: 1 }]);
    expect(await exists("notifications", oldRead)).toBe(false);
    expect(await exists("notifications", oldUnread)).toBe(true);
    expect(await exists("notifications", recentRead)).toBe(true);

    expect((await svc("select * from public.prune_old_rows()"))[0]).toEqual({ webhook_deliveries: 0, webhook_attempts: 0, api_rate_counters: 0, notifications: 0 });
  });

  it("works in batches and isn't callable by users", async () => {
    for (let i = 0; i < 3; i++) await svc("insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at) values ($1, $2, 'test', 'Old', now(), now() - interval '200 days')", [ws, owner]);
    expect((await svc<{ notifications: number }>("select * from public.prune_old_rows(2)"))[0]!.notifications).toBe(2);
    expect((await svc<{ notifications: number }>("select * from public.prune_old_rows(2)"))[0]!.notifications).toBe(1);
    await expect(q(owner, "select * from public.prune_old_rows()")).rejects.toThrow(/permission denied/);
  });
});

describe("worker tasks", () => {
  it("expire_stuck_ai_runs logs only when it failed runs", async () => {
    lines.length = 0;
    const run = await start("plan_howto");
    await age("ai_runs", run, "created_at", "20 minutes");
    const task = makeExpireStuckAiRuns({ db: workerDb() });
    await task({}, ctx);
    expect(lines).toEqual([{ msg: "expired stuck AI runs", data: { count: 1 } }]);
    await task({}, ctx);
    expect(lines).toHaveLength(1);
  });

  it("prune_old_rows repeats until a batch comes back short", async () => {
    for (let i = 0; i < 5; i++) await svc("insert into public.notifications (workspace_id, user_id, kind, title, read_at, created_at) values ($1, $2, 'test', 'Old', now(), now() - interval '200 days')", [ws, owner]);
    lines.length = 0;
    await makePruneOldRows({ db: workerDb(), batchSize: 2 })({}, ctx);
    expect(lines).toEqual([{ msg: "pruned old rows", data: { webhook_deliveries: 0, webhook_attempts: 0, api_rate_counters: 0, notifications: 5, rounds: 3 } }]);
    expect((await svc("select 1 from public.notifications where created_at < now() - interval '180 days' and read_at is not null")).length).toBe(0);
  });
});
