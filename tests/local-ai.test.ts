// supabase/migrations/20261214100000_local_ai.sql: local runs are free and outside the caps, the Gemini own
// key, the AI route log, and the cloud spending default.
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async <T>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asOwner = async <T>(sql: string, params: unknown[] = []) => as(db, { userId: owner, role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const balance = async () => Number((await q<{ b: string }>(owner, "select public.credit_balance($1) as b", [ws]))[0]!.b);
const used = async () => (await q<{ u: number }>(owner, "select public.ai_used_today($1) as u", [ws]))[0]!.u;
const start = (provider: string, feature = "plan_explain") =>
  svc<{ id: string }>("select public.start_ai_run($1, $2, $3, 't', $4, 'qwen3.5-4b', false) as id", [ws, owner, feature, provider]).then((r) => r[0]!.id);
const finish = (run: string, ok: boolean, tokens: number, failure: string | null) =>
  svc<{ r: number }>("select public.finish_ai_run($1, $2, $3, $3, $4, $5, $6) as r", [run, ok, tokens, ok ? JSON.stringify({ x: 1 }) : null, ok ? null : "nope", failure]).then((r) => r[0]!.r);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = (await q<{ id: string }>(owner, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  await svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 10, 'grant', 'g1')", [ws]);
  await svc("insert into public.workspace_ai_settings (workspace_id, daily_credit_cap) values ($1, 4)", [ws]);
});

describe("local runs", () => {
  it("are recorded free: no credits, nothing toward today's cap", async () => {
    const before = await balance();
    for (let i = 0; i < 5; i++) await finish(await start("local"), true, 500, null);
    expect(await balance()).toBe(before);
    expect(await used()).toBe(0);
    const rows = await q<{ provider: string; credits: number }>(owner, "select provider, credits from public.ai_runs where provider = 'local'");
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.credits === 0)).toBe(true);
  });

  it("still run when the cloud's daily cap is used up, and failed ones don't count toward the failed-run cap", async () => {
    // Two cloud runs of plan_explain (2 credits each) use the cap of 4.
    await finish(await start("anthropic"), true, 10, null);
    await finish(await start("anthropic"), true, 10, null);
    await expect(start("anthropic")).rejects.toThrow(/daily AI limit/);
    const local = await start("local");
    expect(await finish(local, false, 0, "rejected")).toBe(0);
    for (let i = 0; i < 25; i++) await finish(await start("local"), false, 20, "rejected");
    const [f] = await svc<{ n: number }>("select public.ai_failed_today_internal($1) as n", [ws]);
    expect(f!.n).toBe(0);
    expect(await start("local")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("Gemini as a workspace's own key", () => {
  it("is accepted and replaces another provider's key", async () => {
    await asOwner("select public.save_ai_key($1, 'ai_anthropic', 'Claude', 'sealed-secret-1', 'abcd')", [ws]);
    await asOwner("select public.save_ai_key($1, 'ai_google', 'Gemini', 'sealed-secret-2', 'wxyz')", [ws]);
    const rows = await svc<{ provider: string; last4: string }>("select provider, settings->>'last4' as last4 from public.connections where workspace_id = $1 and provider like 'ai_%'", [ws]);
    expect(rows).toEqual([{ provider: "ai_google", last4: "wxyz" }]);
    // An own Gemini key makes start_ai_run accept own_key runs (they still count toward the daily cap, as before).
    await svc("update public.workspace_ai_settings set daily_credit_cap = 100 where workspace_id = $1", [ws]);
    const [r] = await svc<{ id: string }>("select public.start_ai_run($1, $2, 'plan_explain', 't', 'google', 'gemini-3.5-flash-lite', true) as id", [ws, owner]);
    expect(r!.id).toBeTruthy();
    await expect(asOwner("select public.save_ai_key($1, 'ai_mistral', 'x', 'sealed-secret-3', 'abcd')", [ws])).rejects.toThrow(/Unsupported AI provider/);
  });
});

describe("the AI route log", () => {
  it("is written by the service role only and keeps what the router sends", async () => {
    const e = { kind: "cloud_attempt", feature: "plan_explain", workspaceId: ws, provider: "openai", model: "gpt-5.4-mini", outcome: "failed", reason: "rate_limit", ms: 812, inputTokens: 1200, outputTokens: 0, costUsd: 0 };
    await svc("select public.record_ai_route_event($1::jsonb)", [JSON.stringify(e)]);
    await svc("select public.record_ai_route_event($1::jsonb)", [JSON.stringify({ kind: "fallback", feature: "advisor_ask", reason: "no_capable_model", tier: "16gb", detail: "Needs a Mac with 32 GB" })]);
    const rows = await svc<{ kind: string; reason: string; ms: number; tier: string | null }>("select kind, reason, ms, tier from public.ai_route_events order by id");
    expect(rows).toEqual([
      { kind: "cloud_attempt", reason: "rate_limit", ms: 812, tier: null },
      { kind: "fallback", reason: "no_capable_model", ms: null, tier: "16gb" },
    ]);
    await expect(q(owner, "select public.record_ai_route_event('{}'::jsonb)")).rejects.toThrow(/permission denied/);
    await expect(q(owner, "select * from public.ai_route_events")).rejects.toThrow(/permission denied/);
  });

  it("starts the team's cloud AI limit at $10 a month", async () => {
    const [s] = await svc<{ v: number }>("select (value #>> '{}')::numeric as v from public.platform_settings where key = 'ai_cloud_monthly_cap_usd'");
    expect(Number(s!.v)).toBe(10);
  });
});
