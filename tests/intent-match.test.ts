// The weekly "Likely need" step on the worker (apps/worker/src/tasks/intent-match.ts)
// with the mock model: hot companies only, one intent_match run (1 credit,
// counted against the daily cap, not the credit ledger) each, the answer stored with its cited signals, nothing asked again until a
// new signal, the weekly cap, and the owner's switch.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { makeIntentMatchStep } from "../apps/worker/src/tasks/intent-match";

let db: PGlite;
let ws: string;
let hot: string;
let cold: string;
const KEY = randomBytes(32);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

let prompts: string[] = [];
let answer: (prompt: string) => unknown = () => ({ fits: false, offering: "", because: "", signal_ids: [] });
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-intent",
  doGenerate: async (opts) => {
    const prompt = JSON.stringify(opts.prompt);
    prompts.push(prompt);
    return {
      content: [{ type: "text", text: JSON.stringify(answer(prompt)) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 40, text: 40, reasoning: 0 } },
      warnings: [],
    };
  },
});
const step = () => makeIntentMatchStep({ db: workerDb(), env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model });
const signal = (company: string, reason: string, strength: number, key: string) =>
  one<{ id: string }>("insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key) values ($1, $2, 'hiring', $3, $3, $4, now(), $5) returning id", [ws, company, reason, strength, key]);
const balance = async () => Number((await one<{ b: string }>("select coalesce(sum(delta), 0) as b from public.credit_ledger where workspace_id = $1", [ws])).b);

beforeAll(async () => {
  db = await freshDatabase();
  const owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await svc("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
  await svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 50, 'test', 'start')", [ws]);
  await svc("insert into public.business_profiles (workspace_id, offerings) values ($1, 'Payroll software, bookkeeping') on conflict (workspace_id) do update set offerings = excluded.offerings", [ws]);
  hot = (await one<{ id: string }>("insert into public.companies (workspace_id, name, city) values ($1, 'Hot Co', 'Austin') returning id", [ws])).id;
  cold = (await one<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Cold Co') returning id", [ws])).id;
});

describe("likely need", () => {
  it("asks about hot companies only, stores a checked answer and records a one-credit run without touching the ledger", async () => {
    const s = await signal(hot, "Hiring for Payroll: 3 roles", 0.85, "a");
    await signal(cold, "Changed their home page", 0.2, "b");
    answer = () => ({ fits: true, offering: "Payroll software", because: "They are hiring three payroll roles, so their payroll work is growing fast.", signal_ids: [s.id] });
    const before = await balance();
    expect(await step()(ws, ctx)).toEqual({ matched: 1, none: 0, failed: 0 });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Hiring for Payroll: 3 roles");
    expect(prompts[0]).not.toContain("Cold Co");
    const need = (await one<{ intent_need: Record<string, unknown> }>("select intent_need from public.companies where id = $1", [hot])).intent_need;
    expect(need).toMatchObject({ offering: "Payroll software", signal_ids: [s.id], because: expect.stringContaining("payroll") });
    expect(await balance()).toBe(before);
    expect(await svc("select feature, target, status, credits from public.ai_runs where feature = 'intent_match'")).toEqual([{ feature: "intent_match", target: hot, status: "succeeded", credits: 1 }]);
  });

  it("isn't asked again until there's a new signal; a bad answer is rejected and nothing is stored", async () => {
    prompts = [];
    expect(await step()(ws, ctx)).toEqual({ matched: 0, none: 0, failed: 0 });
    expect(prompts).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));
    await signal(hot, "Started using HubSpot (CRM)", 0.65, "c");
    answer = () => ({ fits: true, offering: "Yacht charters", because: "They are hiring payroll roles and need a yacht.", signal_ids: [] });
    expect(await step()(ws, ctx)).toEqual({ matched: 0, none: 0, failed: 1 });
    expect((await one<{ intent_need: { offering: string } }>("select intent_need from public.companies where id = $1", [hot])).intent_need.offering).toBe("Payroll software");
  });

  it("classifies the ambiguous headlines it reads, in the same run", async () => {
    await new Promise((r) => setTimeout(r, 5));
    const n = await one<{ id: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key, source, detail) values ($1, $2, 'news', 'Hot Co heads to Denver', 'In the news', 0.45, now(), 'gdelt:1', 'gdelt', '{\"ambiguous\": true}') returning id",
      [ws, hot],
    );
    const pay = (await one<{ id: string }>("select id from public.company_signals where company_id = $1 and dedupe_key = 'a'", [hot])).id;
    answer = () => ({ fits: true, offering: "Payroll software", because: "They are hiring three payroll roles and heading to Denver.", signal_ids: [pay, n.id], headline_kinds: [{ id: n.id, kind: "expansion" }] });
    expect(await step()(ws, ctx)).toEqual({ matched: 1, none: 0, failed: 0 });
    expect(await one("select kind, reason, strength, detail ->> 'classified_by' as by from public.company_signals where id = $1", [n.id])).toEqual({ kind: "expansion", reason: "In the news: expanding", strength: 0.7, by: "ai" });
  });

  it("keeps to the weekly cap and the owner's switch", async () => {
    await svc("update public.platform_settings set value = '2'::jsonb where key = 'intent_match_weekly_cap'");
    prompts = [];
    expect(await step()(ws, ctx)).toEqual({ matched: 0, none: 0, failed: 0 });
    expect(prompts).toEqual([]);
    await svc("update public.platform_settings set value = '10'::jsonb where key = 'intent_match_weekly_cap'");
    await svc("insert into public.intent_settings (workspace_id, ai_match) values ($1, false) on conflict (workspace_id) do update set ai_match = false", [ws]);
    expect(await step()(ws, ctx)).toEqual({ matched: 0, none: 0, failed: 0 });
    expect(prompts).toEqual([]);
  });
});
