// The team budget in the paid adapters (apps/worker/src/team-budget.ts,
// docs/local-compute-plan.md "3. Budget ledger"): on the Mac app Hunter and
// DataForSEO reserve from the team's cap in the relay before each call and
// settle after; with the relay out of reach they don't call at all and say
// why; the per-Mac monthly caps still apply as a second guard.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { hunterClient } from "../packages/leads/src/intel-sources";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { providerSpend } from "../apps/worker/src/intel-sources";
import { hunterSteps } from "../apps/worker/src/tasks/enrich-company";
import { makeDigitalEstimates } from "../apps/worker/src/tasks/digital-estimates";
import { setTeamBudget, teamCap } from "../apps/worker/src/team-budget";
import { BudgetCore, type BudgetAction } from "../apps/relay/src/budget";
import type { SqlLike } from "../apps/relay/src/site";
import { RelayBudget } from "../apps/mac/src/engine/compute/budget";

let db: PGlite;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const spend = (p: "hunter" | "dataforseo") => as(db, { role: "service_role" }, (tx) => providerSpend(tx as unknown as Queryable, p));

function sqlite(): SqlLike {
  const d = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = d.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

/** The engine's client on a relay ledger in memory; `down` takes the relay away. */
function teamBudget() {
  const core = new BudgetCore(sqlite());
  const state = { down: false };
  const budget = new RelayBudget({
    team: () => ({ teamId: "t", teamKey: Buffer.alloc(32, 1).toString("base64"), deviceId: "aaaaaaaa00000001", connectionsKey: "c", unsubscribeSecret: "u" }),
    relayUrl: () => "https://relay.test",
    capOf: (p) => as(db, { role: "service_role" }, (tx) => teamCap(tx as unknown as Queryable, p)),
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      if (state.down) throw new TypeError("fetch failed");
      return core.manage(String(url).split("/").pop() as BudgetAction, JSON.parse(String(init?.body ?? "{}")));
    }) as typeof fetch,
  });
  return { budget, state };
}

beforeAll(async () => {
  db = await freshDatabase();
  const owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Budget Co', 'budget-co') as id")).rows[0]!.id);
}, 120_000);

afterEach(() => setTeamBudget(null));

describe("Hunter through the team budget", () => {
  const found = () => {
    const state = { calls: 0 };
    const client = hunterClient({
      sleep: async () => {},
      fetch: (async () => {
        state.calls++;
        return new Response(JSON.stringify({ data: { email: "jane@acme.test", score: 91, verification: { status: "valid" } } }), { status: 200, headers: { "content-type": "application/json" } });
      }) as never,
    });
    return { client, state };
  };

  it("reserves from the team's cap, settles Hunter's credits and keeps the local record", async () => {
    const { budget } = teamBudget();
    setTeamBudget(budget);
    const { client, state } = found();
    const before = (await spend("hunter")).credits;
    const steps = hunterSteps(workerDb(), "hunter-fixture-key", 50, client);
    const f = await steps.find({ domain: "acme.test", first: "Jane", last: "Roe", fullName: "Jane Roe" });
    expect(f?.address).toBe("jane@acme.test");
    expect(state.calls).toBe(1);
    expect(await budget.status()).toEqual([expect.objectContaining({ provider: "hunter", spent: 1, held: 0, cap: 50, unit: "credits" })]);
    expect((await spend("hunter")).credits).toBe(before + 1);
  });

  it("offline: Hunter isn't called, nothing is spent, and the run is told why", async () => {
    const { budget, state: relay } = teamBudget();
    relay.down = true;
    setTeamBudget(budget);
    const { client, state } = found();
    const before = (await spend("hunter")).credits;
    const notes: string[] = [];
    const steps = hunterSteps(workerDb(), "hunter-fixture-key", 50, client, { onRefused: (m) => notes.push(m) });
    expect(await steps.find({ domain: "acme.test", first: "Jane", last: "Roe", fullName: "Jane Roe" })).toBeNull();
    // Hunter stops for the run after a refusal.
    expect(await steps.verify("jane@acme.test")).toBeNull();
    expect(state.calls).toBe(0);
    expect(notes).toEqual([expect.stringMatching(/couldn't reach the team's budget.*didn't call Hunter/)]);
    expect((await spend("hunter")).credits).toBe(before);
  });

  it("the team cap comes from the synced setting, with when it was set", async () => {
    await svc("update public.platform_settings set value = '20'::jsonb, updated_at = '2026-12-01T10:00:00Z' where key = 'hunter_monthly_cap_credits'");
    const cap = await as(db, { role: "service_role" }, (tx) => teamCap(tx as unknown as Queryable, "hunter"));
    expect(cap).toEqual({ cap: 20, unit: "credits", setAt: Date.parse("2026-12-01T10:00:00Z") });
  });
});

describe("DataForSEO through the team budget", () => {
  it("stops with a clear message offline, and reserves per company online", async () => {
    const quietLines: string[] = [];
    const reports: { stage: string; detail?: string }[] = [];
    const ctx = { log: createLog({ level: "error", write: (l) => quietLines.push(l) }), attempts: 1, maxAttempts: 1, report: (p: { stage: string; detail?: string }) => void reports.push(p) };
    const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Seoco', 'seoco.example', 'https://seoco.example') returning id", [ws]))[0]!.id;
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Seoco deal', $2)", [ws, id]);
    const { seal, parseKey } = await import("../apps/worker/src/secrets");
    const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('dataforseo', 'Fixture', $1, 'ture')", [seal("fixture-login:fixture-password", parseKey(key))]);
    let calls = 0;
    const lookup = (async () => (calls++, { domain: "seoco.example", costUsd: 0.05, estimates: [{ metric: "organic_traffic" as const, value: 1200, detail: {} }] })) as never;

    const { budget, state } = teamBudget();
    setTeamBudget(budget);
    state.down = true;
    await makeDigitalEstimates({ db: workerDb(), lookup, env: { CONNECTIONS_KEY: key } })(null, ctx as never);
    expect(calls).toBe(0);
    expect(reports.at(-1)).toEqual({ stage: "Stopped", detail: expect.stringMatching(/didn't call DataForSEO/) });
    expect((await spend("dataforseo")).costUsd).toBe(0);

    state.down = false;
    await makeDigitalEstimates({ db: workerDb(), lookup, env: { CONNECTIONS_KEY: key } })(null, ctx as never);
    expect(calls).toBe(1);
    expect(await budget.status()).toEqual([expect.objectContaining({ provider: "dataforseo", spent: 0.05, held: 0, cap: 10, unit: "usd" })]);
    expect((await spend("dataforseo")).costUsd).toBeCloseTo(0.05, 4);
  });
});
