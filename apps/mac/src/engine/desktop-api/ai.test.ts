// POST /__climbos/ai/run and /__climbos/ai/status against a real local database
// (all migrations), with a mock model: the run is checked, recorded and charged
// like the web app's runAi, and only owners and editors may run it.
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPlan } from "../../../../../packages/plan/src/index";
import { NOW, localAudit, localProfile, localSpeed } from "../../../../../packages/plan/src/test/fixtures";
import { MockLanguageModelV4 } from "../../../../../packages/runs/src/testing-model";
import { createDatabase, type Queryable } from "../../../../worker/src/db";
import { seal } from "../../../../worker/src/secrets";
import { LocalAuth } from "../local-supabase/auth";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { admitToTeam } from "../team-roles";
import { aiApi, type AiApiDeps } from "./ai";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const KEY = randomBytes(32);
const plan = buildPlan({ audit: localAudit, profile: localProfile, pageSpeed: localSpeed, now: NOW });

let pg: LocalPg;
let owner: string;
let outsider: string;
let ws: string;
let answer = "";

const model = new MockLanguageModelV4({
  doGenerate: async () => ({
    content: [{ type: "text", text: answer }],
    finishReason: { unified: "stop", raw: undefined },
    usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } },
    warnings: [],
  }),
});

const deps = (): AiApiDeps => ({
  pg,
  db: createDatabase((fn) => pg.db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable))),
  env: () => ({ CONNECTIONS_KEY: KEY.toString("base64") }),
  createModel: () => model,
});
const call = (path: string, body: unknown, sub = owner) => aiApi("POST", path, body, { role: "authenticated", claims: { sub, role: "authenticated" } }, deps());
const explain = (sub = owner) => call("/__climbos/ai/run", { workspaceId: ws, task: "plan_explain", input: { target: "audit-1", plan, profile: localProfile } }, sub);
const balance = async () => Number((await pg.db.query<{ b: number }>("select coalesce(sum(delta), 0)::int as b from public.credit_ledger where workspace_id = $1", [ws])).rows[0]!.b);

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  const auth = await LocalAuth.open(pg, join(mkdtempSync(join(tmpdir(), "desktop-ai-")), "auth-key.json"), "climbos-local");
  owner = (await auth.ensureUser("owner@example.com", "Owner")).id;
  outsider = (await auth.ensureUser("outsider@example.com", "Outsider")).id;
  await admitToTeam(pg.db, owner);
  // Not admitted to the team: no workspace of it is theirs (team members can edit every workspace).
  ws = (await pg.as("authenticated", { sub: owner }, (tx) => tx.query<{ id: string }>("select public.create_workspace('AI Test', 'ai-test') as id"))).rows[0]!.id;
  await pg.db.query("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 50, 'test', 'start')", [ws]);
}, 60_000);

afterAll(async () => {
  await pg.close();
});

describe("POST /__climbos/ai/run", () => {
  it("says AI is off when the workspace has no key and there's no platform key", async () => {
    const r = await explain();
    expect(r).toEqual({ status: 200, body: { error: "AI features are coming soon for your workspace." } });
  });

  it("answers status with the platform key's provider, today's use and the balance", async () => {
    await pg.db.query("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
    const r = await call("/__climbos/ai/status", { workspaceId: ws });
    expect(r).toEqual({ status: 200, body: { available: true, access: { kind: "included", provider: "anthropic" }, usedToday: 0, cap: 100, balance: 50, localFeatures: [] } });
    expect(await aiApi("GET", "/__climbos/ai/status", undefined, { role: "authenticated", claims: { sub: owner } }, deps())).toEqual({
      status: 200,
      body: { available: true, access: { kind: "included", provider: "anthropic" } },
    });
  });

  it("runs a feature with the platform key, records the run and charges its credits", async () => {
    answer = JSON.stringify({
      intro: `We looked at 12 pages on brightplumbing.example and picked ${plan.items.length} things to do. The first is your Google Business Profile.`,
      items: plan.items.map((i) => ({ key: i.key, why: i.why.replace("we checked", "we looked at"), evidenceRefs: i.evidence.map((e) => e.ref) })),
    });
    const r = await explain();
    expect(r?.status).toBe(200);
    const body = r!.body as { output: { summary: string | null; items: Record<string, string> }; runId: string };
    expect(body.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.output.summary).toContain("We looked at 12 pages");
    expect(Object.keys(body.output.items).length).toBeGreaterThan(0);
    const run = (await pg.db.query<{ status: string; feature: string; target: string; credits: number; own_key: boolean }>("select status, feature, target, credits, own_key from public.ai_runs where id = $1", [body.runId])).rows[0];
    expect(run).toEqual({ status: "succeeded", feature: "plan_explain", target: "audit-1", credits: 2, own_key: false });
    expect(await balance()).toBe(48);
  });

  it("keeps part of the cost when the answer fails the checks, and says so", async () => {
    // Parses, but every rewrite invents figures, so nothing passes.
    answer = JSON.stringify({
      intro: "We looked at 999 pages and found 77 problems.",
      items: plan.items.map((i) => ({ key: i.key, why: "Fix this now: 4,321 visitors a day leave and 88% never return.", evidenceRefs: i.evidence.map((e) => e.ref) })),
    });
    const r = await explain();
    expect(r?.status).toBe(200);
    expect((r!.body as { error: string }).error).toMatch(/didn't pass our checks/);
    expect(await balance()).toBe(47);
  });

  it("refuses someone who can't edit the workspace before anything is charged", async () => {
    const before = await balance();
    expect(await explain(outsider)).toEqual({ status: 403, body: { error: "Only owners and editors can use AI.", message: "Only owners and editors can use AI." } });
    expect(await balance()).toBe(before);
  });

  it("refuses unknown features and bad requests", async () => {
    expect((await call("/__climbos/ai/run", { workspaceId: ws, task: "nope", input: {} }))?.status).toBe(400);
    expect((await call("/__climbos/ai/run", { workspaceId: "x", task: "plan_explain", input: {} }))?.status).toBe(400);
    expect((await call("/__climbos/ai/run", { workspaceId: ws, task: "plan_explain" }))?.status).toBe(400);
    expect((await call("/__climbos/ai/run", { workspaceId: ws, task: "plan_explain", input: { target: 5 } }))?.status).toBe(400);
    expect(await aiApi("GET", "/__climbos/ai/run", undefined, { role: "authenticated", claims: { sub: owner } }, deps())).toEqual({ status: 405, body: { error: "Use POST.", message: "Use POST." } });
    expect(await aiApi("POST", "/__climbos/other", {}, { role: "authenticated", claims: { sub: owner } }, deps())).toBeNull();
  });
});
