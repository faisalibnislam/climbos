import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { AI_FEATURES, DEFAULT_DAILY_CAP, last4, OWN_KEY_PROVIDERS, pickOwnKey, verifyAiKey } from "../apps/web/src/lib/ai-features";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);
// Own AI keys and the daily cap are set from the admin console now (migration 20261129320000):
// signed-in members can't call the old owner functions, so these run them server-side as the user.
const legacy = async <T>(user: string, sql: string, params: unknown[] = []) =>
  as(db, { userId: user, role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async (sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query(sql, params)).rows);
const grant = (w: string, n: number, ref: string) => svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, $2, 'grant', $3)", [w, n, ref]);
const balance = async (w: string) => Number((await q<{ b: string }>(owner, "select public.credit_balance($1) as b", [w]))[0]!.b);
// Runs are started and finished by the server (service role) on behalf of a member.
const start = (user: string, feature: string, own = false, target = "t", w = ws) =>
  svc("select public.start_ai_run($1, $2, $3, $4, 'anthropic', 'claude-haiku-5-5', $5) as id", [w, user, feature, target, own]).then((r) => (r[0] as { id: string }).id);
/** A provider error with no tokens used (refunded in full), or a success. */
const finish = (_user: string, run: string, ok: boolean) =>
  svc("select public.finish_ai_run($1, $2, $3, $4, $5, $6, $7)", [run, ok, ok ? 100 : 0, ok ? 20 : 0, ok ? JSON.stringify({ text: "hi" }) : null, ok ? null : "offline", ok ? null : "provider_error"]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = (await q<{ id: string }>(owner, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  // One team: the rival is an Admin with its own workspace, the editor a
  // Member; "viewer" now stands for someone who isn't on the team.
  await joinTeam(db, rival, "admin");
  await joinTeam(db, editor, "member");
  rivalWs = (await q<{ id: string }>(rival, "select public.create_workspace('Rival','rival') as id"))[0]!.id;
});

describe("feature costs", () => {
  it("match the app's constants", async () => {
    for (const [feature, f] of Object.entries(AI_FEATURES)) {
      const [row] = await q<{ c: number }>(owner, "select public.ai_feature_cost($1) as c", [feature]);
      expect(row!.c, feature).toBe(f.credits);
    }
    expect((await q<{ c: number }>(owner, "select public.ai_daily_cap($1) as c", [ws]))[0]!.c).toBe(DEFAULT_DAILY_CAP);
  });
});

describe("charge_credits", () => {
  it("spends credits for editors, refuses when too low and is idempotent by reference", async () => {
    await grant(ws, 10, "grant-1");
    expect(Number((await q<{ b: string }>(editor, "select public.charge_credits($1, 4, 'Test', 'ref-1') as b", [ws]))[0]!.b)).toBe(6);
    // Same reference again: no second charge.
    expect(Number((await q<{ b: string }>(editor, "select public.charge_credits($1, 4, 'Test', 'ref-1') as b", [ws]))[0]!.b)).toBe(6);
    await expect(q(owner, "select public.charge_credits($1, 7, 'Test', 'ref-2')", [ws])).rejects.toThrow(/Not enough credits: this needs 7, and 6 are left/);
    await expect(q(viewer, "select public.charge_credits($1, 1, 'Test', 'ref-3')", [ws])).rejects.toThrow(/Only people on the team/);
    await expect(q(owner, "select public.charge_credits($1, 0, 'Test', 'ref-3')", [ws])).rejects.toThrow(/between 1 and 100000/);
    await expect(q(owner, "select public.charge_credits($1, 1, '', 'ref-3')", [ws])).rejects.toThrow(/reason/);
    await expect(q(owner, "select public.charge_credits($1, 1, 'Test', ' ')", [ws])).rejects.toThrow(/reference/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.charge_credits($1, 1, 'x', 'y')", [ws]))).rejects.toThrow(/permission denied/);
    expect(await balance(ws)).toBe(6);
    // The server (service role) may charge too.
    await svc("select public.charge_credits($1, 1, 'Server', 'ref-svc')", [ws]);
    expect(await balance(ws)).toBe(5);
    // Members can't write the ledger directly.
    await expect(q(owner, "insert into public.credit_ledger (workspace_id, delta, reason) values ($1, 100, 'free')", [ws])).rejects.toThrow(/permission denied/);
  });
});

describe("AI runs", () => {
  it("records the feature cost and tokens, refunds failed runs on the run, and leaves the credit ledger alone", async () => {
    // climbOS for Mac has no plans or top-ups: AI runs no longer charge or refund public.credit_ledger.
    const before = await balance(ws);
    const run = await start(editor, "plan_explain", false, "audit-1");
    expect(await balance(ws)).toBe(before);
    await finish(editor, run, true);
    const [row] = await q<{ status: string; credits: number; input_tokens: number; output_tokens: number; own_key: boolean; created_by: string; output: unknown }>(
      rival,
      "select status, credits, input_tokens, output_tokens, own_key, created_by, output from public.ai_runs where id = $1",
      [run],
    );
    expect(row).toEqual({ status: "succeeded", credits: 2, input_tokens: 100, output_tokens: 20, own_key: false, created_by: editor, output: { text: "hi" } });
    await expect(finish(editor, run, true)).rejects.toThrow(/already finished/);

    const failed = await start(owner, "plan_howto");
    expect(await balance(ws)).toBe(before);
    await finish(owner, failed, false);
    expect(await balance(ws)).toBe(before);
    const [f] = await q<{ status: string; error: string; output: unknown; credits: number; refunded_credits: number }>(
      owner,
      "select status, error, output, credits, refunded_credits from public.ai_runs where id = $1",
      [failed],
    );
    expect(f).toEqual({ status: "failed", error: "offline", output: null, credits: 2, refunded_credits: 2 });
    // No charge or refund rows for either run.
    expect(
      await q(owner, "select id from public.credit_ledger where reference in ($1, $2, $3, $4)", [`ai_run:${run}`, `ai_run:${failed}`, `ai_refund:${run}`, `ai_refund:${failed}`]),
    ).toHaveLength(0);
  });

  it("refuses people off the team and unknown features, and runs with an empty credit balance", async () => {
    await expect(start(viewer, "plan_explain")).rejects.toThrow(/Only people on the team can use AI/);
    await expect(start(owner, "write_novel")).rejects.toThrow(/Unknown AI feature/);
    // A refused start leaves no run behind.
    expect(await q(owner, "select id from public.ai_runs where feature = 'write_novel'")).toHaveLength(0);
    // The rival workspace never had credits: its run starts anyway and the ledger stays empty.
    expect(await balance(rivalWs)).toBe(0);
    const rivalRun = await start(rival, "strategist_brief", false, "t", rivalWs);
    expect(await q(rival, "select id from public.ai_runs where workspace_id = $1", [rivalWs])).toHaveLength(1);
    await finish(rival, rivalRun, true);
    expect(await balance(rivalWs)).toBe(0);
    // Runs are only visible to the team, and can't be written directly.
    expect(await q(viewer, "select id from public.ai_runs where workspace_id = $1", [ws])).toHaveLength(0);
    await expect(q(owner, "insert into public.ai_runs (workspace_id, feature, provider, model, credits) values ($1, 'plan_explain', 'x', 'y', 0)", [ws])).rejects.toThrow(/permission denied/);
    await expect(q(owner, "update public.ai_runs set credits = 0")).rejects.toThrow(/permission denied/);
    const run = await start(owner, "insights_themes");
    // Members can't finish runs themselves: only the server can.
    await expect(q(owner, "select public.finish_ai_run($1, true, 1, 1, null)", [run])).rejects.toThrow(/permission denied/);
    await expect(q(rival, "select public.finish_ai_run($1, true, 1, 1, null)", [run])).rejects.toThrow(/permission denied/);
    await finish(owner, run, true);
  });

  it("needs a connected own key to skip credits, and own-key runs are free", async () => {
    await expect(start(owner, "strategist_brief", true)).rejects.toThrow(/no AI key of its own/);
    await expect(q(editor, "select public.save_ai_key($1, 'ai_anthropic', 'Mine', 'v1.sealed.secret.value', 'abcd')", [ws])).rejects.toThrow(/permission denied/);
    await expect(legacy(editor, "select public.save_ai_key($1, 'ai_anthropic', 'Mine', 'v1.sealed.secret.value', 'abcd')", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await expect(legacy(owner, "select public.save_ai_key($1, 'ai_gemini', 'Mine', 'v1.sealed.secret.value', 'abcd')", [ws])).rejects.toThrow(/Unsupported/);
    await legacy(owner, "select public.save_ai_key($1, 'ai_openai', 'Mine', 'v1.sealed.secret.value', 'wxyz')", [ws]);
    await legacy(owner, "select public.save_ai_key($1, 'ai_anthropic', 'Mine', 'v1.sealed.secret.value', 'abcd')", [ws]);
    // One key per workspace: the OpenAI key was replaced.
    const keys = await q<{ provider: string; settings: { last4: string } }>(editor, "select provider, settings from public.connections where workspace_id = $1 and provider like 'ai_%'", [ws]);
    expect(keys).toEqual([{ provider: "ai_anthropic", settings: { last4: "abcd" } }]);
    // The sealed key isn't readable through the table.
    await expect(q(owner, "select secret_ciphertext from public.connections where workspace_id = $1", [ws])).rejects.toThrow(/permission denied/);

    const before = await balance(ws);
    const run = await start(editor, "strategist_brief", true);
    await finish(editor, run, true);
    expect(await balance(ws)).toBe(before);
    const [row] = await q<{ own_key: boolean; credits: number }>(owner, "select own_key, credits from public.ai_runs where id = $1", [run]);
    expect(row).toEqual({ own_key: true, credits: 3 });
    expect(await q(owner, "select id from public.credit_ledger where reference = $1", [`ai_run:${run}`])).toHaveLength(0);

    await expect(q(editor, "select public.remove_ai_key($1)", [ws])).rejects.toThrow(/permission denied/);
    await expect(legacy(editor, "select public.remove_ai_key($1)", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await legacy(owner, "select public.remove_ai_key($1)", [ws]);
    await expect(start(owner, "strategist_brief", true)).rejects.toThrow(/no AI key of its own/);
  });

  it("enforces the daily cap, own-key runs included, and only owners change it", async () => {
    await expect(q(editor, "select public.set_ai_daily_cap($1, 5)", [ws])).rejects.toThrow(/permission denied/);
    await expect(legacy(editor, "select public.set_ai_daily_cap($1, 5)", [ws])).rejects.toThrow(/Only an Owner or Admin/);
    await expect(legacy(owner, "select public.set_ai_daily_cap($1, -1)", [ws])).rejects.toThrow(/between 0 and 100000/);
    const used = (await q<{ u: number }>(owner, "select public.ai_used_today($1) as u", [ws]))[0]!.u;
    // Succeeded runs so far: plan_explain 2 + insights_themes 1 + own-key brief 3. The failed run doesn't count.
    expect(used).toBe(6);
    await legacy(owner, "select public.set_ai_daily_cap($1, $2)", [ws, used + 1]);
    expect((await q<{ c: number }>(editor, "select public.ai_daily_cap($1) as c", [ws]))[0]!.c).toBe(used + 1);
    await grant(ws, 50, "grant-2");
    await expect(start(owner, "plan_explain")).rejects.toThrow(/daily AI limit/);
    const run = await start(owner, "insights_themes");
    await finish(owner, run, true);
    await expect(start(owner, "insights_themes")).rejects.toThrow(/daily AI limit/);
    await legacy(owner, "select public.set_ai_daily_cap($1, null)", [ws]);
    expect((await q<{ c: number }>(owner, "select public.ai_daily_cap($1) as c", [ws]))[0]!.c).toBe(DEFAULT_DAILY_CAP);
    expect(await q(viewer, "select * from public.workspace_ai_settings where workspace_id = $1", [ws])).toHaveLength(0);
    expect((await q<{ c: number | null }>(viewer, "select public.ai_daily_cap($1) as c", [ws]))[0]!.c).toBeNull();
  });
});

describe("verifyAiKey", () => {
  const key = "sk-ant-test-0000000000000000000000";
  const fake = (status: number) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const impl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      return new Response("{}", { status });
    }) as unknown as typeof fetch;
    return { impl, calls };
  };

  it("lists models with the key and reports what went wrong", async () => {
    const ok = fake(200);
    expect(await verifyAiKey("ai_anthropic", key, ok.impl)).toBeNull();
    expect(ok.calls[0]).toMatchObject({ url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": key } });
    const oa = fake(200);
    expect(await verifyAiKey("ai_openai", "sk-test-000000000000000000000", oa.impl)).toBeNull();
    expect(oa.calls[0]!.headers.authorization).toBe("Bearer sk-test-000000000000000000000");
    expect(await verifyAiKey("ai_anthropic", key, fake(401).impl)).toMatch(/didn't accept/);
    expect(await verifyAiKey("ai_anthropic", key, fake(429).impl)).toMatch(/rate limit/);
    const none = fake(200);
    expect(await verifyAiKey("ai_anthropic", "short", none.impl)).toMatch(/doesn't look like/);
    expect(none.calls).toHaveLength(0);
    const offline = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await verifyAiKey("ai_openai", key, offline)).toMatch(/couldn't reach/);
  });

  it("checks a Gemini key in a header, never in the address, and seals it like the others", async () => {
    const g = fake(200);
    const gkey = "AIzaSyTest000000000000000000000000000";
    expect(await verifyAiKey("ai_google", gkey, g.impl)).toBeNull();
    expect(g.calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1");
    expect(g.calls[0]!.url).not.toContain(gkey);
    expect(g.calls[0]!.headers["x-goog-api-key"]).toBe(gkey);
    expect(await verifyAiKey("ai_google", gkey, fake(403).impl)).toMatch(/Google Gemini didn.t accept/);
    expect(OWN_KEY_PROVIDERS.ai_google).toMatchObject({ provider: "google", label: "Google Gemini" });
    expect(last4(gkey)).toBe("0000");
    // A workspace with several own keys uses Anthropic's, then OpenAI's, then Gemini's.
    expect(pickOwnKey([{ provider: "ai_google" }, { provider: "ai_openai" }])!.provider).toBe("ai_openai");
    expect(pickOwnKey([{ provider: "ai_google" }])!.provider).toBe("ai_google");
  });
});
