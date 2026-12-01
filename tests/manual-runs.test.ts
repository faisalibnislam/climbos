// Manual runs (apps/worker/src/tasks/manual-run.ts, migration
// 20261213100000_manual_runs.sql): "Enrich / Re-enrich" and "Check buying
// intent" on chosen records. Fresh parts skipped (and Force), paid lookups
// only with the tick, only for Owners and Admins, within the budget and never
// beyond the estimate, "all matching", cancel, the per-Mac pause, and the AI
// explanation rewritten only on new evidence and within the weekly cap.
// Fixtures are named as fixtures; every network call is a stub.
import { randomBytes } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import type { CompanyEnrichment } from "../packages/leads/src/people";
import type { SignalDraft } from "../packages/leads/src/hiring";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { setRunGate } from "../apps/worker/src/run-gate";
import { setTeamBudget } from "../apps/worker/src/team-budget";
import { generateOpportunities, refreshScores } from "../apps/worker/src/tasks/intel";
import { makeEnrichNow, makeIntentCheckNow, type Finder, type ManualRunDeps } from "../apps/worker/src/tasks/manual-run";

let db: PGlite;
let ws: string;
let owner: string;
let admin: string;
let member: string;
let other: string;
let smile: string;
let factory: string;
const KEY = randomBytes(32);

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 3 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const start = (userId: string, kind: "enrich_now" | "intent_check_now", payload: Record<string, unknown>) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.start_manual_run($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify(payload)])).rows[0]!.id);
const row = (id: string) => one<{ status: string; result: any; error: string | null }>("select status, result, error from public.job_requests where id = $1", [id]);
const texts = (r: any, ref: string) => (r.result.items as { ref: string; outcomes: { text: string; status: string }[] }[]).find((i) => i.ref === ref)!.outcomes.map((o) => o.text);

const site = (): CompanyEnrichment => ({
  facts: { url: "https://fixture-smile.example.test/", title: "Fixture Smile", description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null },
  pattern: null,
  companyEmail: null,
  people: [],
  log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 5 }],
  costCredits: 0,
});

// Calls the stubs saw.
let enrichCalls = 0;
let verified: string[] = [];
let finderCalls: Record<string, number> = {};
let hits: Record<string, string> = {};
let profileCalls = 0;

const finder = (provider: "hunter" | "tomba"): Finder => ({
  provider,
  find: async (input) => {
    finderCalls[provider] = (finderCalls[provider] ?? 0) + 1;
    const want = hits[`${provider}:${input.first}`];
    return want ? { address: want, status: "valid", source: provider, confidence: 0.9 } : null;
  },
});

const enrichDeps = (extra: Partial<ManualRunDeps> = {}): ManualRunDeps => ({
  db: workerDb(),
  enrich: { paidCostCredits: 0, enrich: async () => (enrichCalls++, site()) },
  verifyEmail: async () => async (email) => (verified.push(email), { status: "valid", source: "reacher", check: { source: "reacher" } }),
  finders: async () => [finder("hunter"), finder("tomba")],
  firmographics: async () => async () => (profileCalls++, { industry: { value: "Dentistry", source: "pdl", confidence: 0.6, at: new Date().toISOString() } } as never),
  searchService: async () => null,
  gapMs: 0,
  cancelEveryMs: 0,
  ...extra,
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test");
  admin = await createUser(db, "fixture-admin@example.test");
  member = await createUser(db, "fixture-member@example.test");
  other = await createUser(db, "fixture-other@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Manual', 'fixture-manual') as id")).rows[0]!.id);
  await joinTeam(db, admin, "admin");
  await joinTeam(db, member, "member");
  await joinTeam(db, other, "member");
  smile = (await one<{ id: string }>("insert into public.companies (workspace_id, name, domain, website, enriched_at) values ($1, 'Fixture Smile', 'fixture-smile.example.test', 'https://fixture-smile.example.test', now() - interval '2 days') returning id", [ws])).id;
  await svc(
    `insert into public.contacts (workspace_id, company_id, full_name, first_name, last_name, email, email_status, email_checked_at) values
       ($1, $2, 'Fixture Ana Lee', 'Ana', 'Lee', 'ana@fixture-smile.example.test', 'valid', now() - interval '4 days'),
       ($1, $2, 'Fixture Bob Stone', 'Bob', 'Stone', null, null, null),
       ($1, $2, 'Fixture Cy Ray', 'Cy', 'Ray', null, null, null)`,
    [ws, smile],
  );
}, 120_000);

afterEach(() => {
  enrichCalls = 0;
  verified = [];
  finderCalls = {};
  hits = {};
  profileCalls = 0;
  setTeamBudget(null);
  setRunGate(null);
});

describe("enrich_now", () => {
  it("estimates without reading anything: fresh parts, and the paid calls the tick would add", async () => {
    const id = await start(member, "enrich_now", { company_ids: [smile], dry_run: true });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.status).toBe("done");
    expect(r.result).toMatchObject({ dry_run: true, include_paid_allowed: false, estimate: { targets: 1, fits: true } });
    // Bob and Cy have no email: up to 2 Hunter and 2 Tomba lookups; the company profile is due (1 PDL).
    expect(r.result.estimate.rows.map((x: any) => [x.provider, x.calls])).toEqual([["hunter", 2], ["tomba", 2], ["pdl", 1]]);
    expect(r.result.preview).toEqual(expect.arrayContaining(["Website read 2 days ago, skipped", "Email verified 4 days ago, skipped"]));
    expect(enrichCalls + verified.length + profileCalls).toBe(0);
  });

  it("skips fresh parts and says so; paid parts are left out without the tick", async () => {
    const id = await start(member, "enrich_now", { company_ids: [smile] });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(texts(r, `company:${smile}`)).toEqual([
      "Website read 2 days ago, skipped",
      "Email verified 4 days ago, skipped",
      "Look up missing emails (Hunter, Tomba, Snov.io and People Data Labs) is paid, not included",
      "Company profile (People Data Labs) is paid, not included",
    ]);
    expect(enrichCalls + verified.length + profileCalls).toBe(0);
    expect(finderCalls).toEqual({});
    expect(r.result.include_paid).toBe(false);
    // The people were stamped as enriched.
    expect((await one<{ n: number }>("select count(*)::int n from public.contacts where company_id = $1 and enriched_at is not null", [smile])).n).toBe(3);
  });

  it("Force everything runs every free part again", async () => {
    const id = await start(member, "enrich_now", { company_ids: [smile], force: true });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(enrichCalls).toBe(1);
    expect(verified).toEqual(["ana@fixture-smile.example.test"]);
    expect(texts(r, `company:${smile}`)).toEqual(expect.arrayContaining(["Email verified: 1 valid"]));
    expect(r.result.message).toMatch(/^Enrichment done: 1 updated\./);
  });

  it("only an Owner or Admin may include paid lookups", async () => {
    await expect(start(member, "enrich_now", { company_ids: [smile], include_paid: true })).rejects.toThrow(/Only an Owner or Admin can include paid lookups/);
    // Queued around the check (enqueue_job directly): the worker still leaves paid lookups out.
    const id = await as(db, { userId: member }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'enrich_now', $2::jsonb) as id", [ws, JSON.stringify({ company_ids: [smile], include_paid: true })])).rows[0]!.id);
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.result).toMatchObject({ include_paid: false, paid_note: expect.stringMatching(/only an Owner or Admin/) });
    expect(finderCalls).toEqual({});
  });

  it("with the tick: paid calls within the estimate, exactly as estimated when nothing is found earlier in the waterfall", async () => {
    hits = { "tomba:Bob": "bob@fixture-smile.example.test" };
    const dry = await start(admin, "enrich_now", { company_ids: [smile], include_paid: true, dry_run: true });
    await makeEnrichNow(enrichDeps())({ request_id: dry, workspace_id: ws }, ctx);
    const estimate = (await row(dry)).result.estimate.rows as { provider: string; calls: number }[];
    const id = await start(admin, "enrich_now", { company_ids: [smile], include_paid: true });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    // Hunter found nobody, so both people went on to Tomba: the estimate, call for call.
    expect(finderCalls).toEqual({ hunter: 2, tomba: 2 });
    expect(r.result.paid_used).toEqual(Object.fromEntries(estimate.map((e) => [e.provider, e.calls])));
    expect(profileCalls).toBe(1);
    expect(texts(r, `company:${smile}`)).toEqual(expect.arrayContaining(["Found 1 of 2 missing emails", "Company profile updated (People Data Labs)"]));
    expect((await one<{ email: string }>("select email from public.contacts where first_name = 'Bob'")).email).toBe("bob@fixture-smile.example.test");
    // The profile is a public fact: no workspace id, reused next time.
    expect((await one<{ n: number }>("select count(*)::int n from public.public_facts where kind = 'firmographics' and subject = 'fixture-smile.example.test'")).n).toBe(1);
    expect(r.result.message).toMatch(/Paid: 2 Hunter credits, 2 Tomba credits, 1 People Data Labs credit\./);
  });

  it("never buys a fresh fact or repeats a recent lookup", async () => {
    const id = await start(admin, "enrich_now", { company_ids: [smile], include_paid: true });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(finderCalls).toEqual({});
    expect(profileCalls).toBe(0);
    expect(texts(r, `company:${smile}`)).toEqual(expect.arrayContaining(["Email looked up today, skipped"]));
    expect(r.result.estimate).toEqual([]);
  });

  it("refuses before anything runs when the estimate doesn't fit the team budget", async () => {
    setTeamBudget({
      reserve: async () => {
        throw new Error("not used");
      },
      settle: async () => undefined,
      release: async () => undefined,
      status: async () => [{ provider: "hunter", cap: 50, remaining: 0 }],
    });
    const id = await start(admin, "enrich_now", { company_ids: [smile], include_paid: true, force: true });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/up to \d+ Hunter credits with 0 left this month/);
    expect(enrichCalls + verified.length + profileCalls).toBe(0);
  });

  it("people: enriches only them, and 'all matching' takes the Companies filters", async () => {
    const cy = (await one<{ id: string }>("select id from public.contacts where first_name = 'Cy'")).id;
    const id = await start(member, "enrich_now", { contact_ids: [cy] });
    await makeEnrichNow(enrichDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.result.items).toHaveLength(1);
    expect(r.result.items[0].label).toBe("Fixture Cy Ray (Fixture Smile)");
    // Every company in the workspace (no filters).
    for (const n of [1, 2, 3]) await svc("insert into public.companies (workspace_id, name, domain, website, enriched_at) values ($1, $2, $3, $4, now())", [ws, `Fixture Extra ${n}`, `fixture-extra-${n}.example.test`, `https://fixture-extra-${n}.example.test`]);
    const all = await start(member, "enrich_now", { filter: {}, dry_run: true });
    await makeEnrichNow(enrichDeps())({ request_id: all, workspace_id: ws }, ctx);
    expect((await row(all)).result.estimate.targets).toBe(4);
  });

  it("cancels between records and keeps what it finished; only the starter or an Owner or Admin may cancel", async () => {
    let first = true;
    let id = "";
    const deps = enrichDeps({
      chunk: 1,
      enrich: {
        paidCostCredits: 0,
        enrich: async () => {
          if (first) {
            first = false;
            await expect(as(db, { userId: other }, (tx) => tx.query("select public.cancel_job_request($1)", [id]))).rejects.toThrow(/Only the person who started it/);
            await as(db, { userId: member }, (tx) => tx.query("select public.cancel_job_request($1)", [id]));
          }
          return site();
        },
      },
    });
    id = await start(member, "enrich_now", { filter: {}, force: true });
    await makeEnrichNow(deps)({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.result.cancelled).toBe(true);
    expect(r.result.items).toHaveLength(1);
    expect(r.result.message).toMatch(/^Enrichment cancelled after 1 record/);
    // A queued run is cancelled at once, by an Admin too.
    const queued = await start(member, "enrich_now", { company_ids: [smile] });
    expect(await as(db, { userId: admin }, async (tx) => (await tx.query<{ s: string }>("select public.cancel_job_request($1) as s", [queued])).rows[0]!.s)).toBe("done");
    expect((await row(queued)).result).toMatchObject({ cancelled: true });
  });

  it("waits while this Mac's background work is paused", async () => {
    let polls = 0;
    setRunGate({ paused: async () => (polls++ < 2 ? "Background work is paused on this Mac in Admin › Devices." : null) });
    const id = await start(member, "enrich_now", { company_ids: [smile] });
    await makeEnrichNow(enrichDeps({ pausePollMs: 5, sleep: async () => undefined }))({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.status).toBe("done");
    expect(r.result.paused_ms).toBe(10);
  });
});

describe("intent_check_now", () => {
  let answer: (prompt: string) => Promise<unknown> = async () => ({});
  let aiCalls = 0;
  let news: SignalDraft[] = [];
  const model = new MockLanguageModelV4({
    provider: "mock",
    modelId: "mock-explain",
    doGenerate: async (opts) => {
      aiCalls += 1;
      return {
        content: [{ type: "text", text: JSON.stringify(await answer(JSON.stringify(opts.prompt))) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 80, text: 80, reasoning: 0 } },
        warnings: [],
      };
    },
  });
  const intentDeps = (): ManualRunDeps => ({
    ...enrichDeps(),
    intentWatch: {
      secUserAgent: null,
      companiesHouseKey: async () => null,
      searchKeys: async () => ({}),
      detect: { news: async () => ({ signals: news.splice(0) }), npi: async () => ({ signals: [] }) },
      gaps: {},
    },
    intel: { env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model },
  });
  const explainedAt = () => one<{ t: string | null }>("select explained_at::text as t from public.opportunities where company_id = $1", [factory]).then((r) => r.t);

  beforeAll(async () => {
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
    await svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 50, 'test', 'start')", [ws]);
    await svc(
      `insert into public.workspace_offers (workspace_id, name, problems, industries, signals, buyer_titles)
       values ($1, 'Fixture ERP rollout', array['Replacing a legacy system'], array['manufacturing'], array['tool_change', 'replacing-legacy-system'], array['Operations Director'])`,
      [ws],
    );
    factory = (await one<{ id: string }>("insert into public.companies (workspace_id, name, category, city) values ($1, 'Fixture Factory Ltd', 'Manufacturing', 'Leeds') returning id", [ws])).id;
    await svc("insert into public.contacts (workspace_id, company_id, full_name, role, seniority, email) values ($1, $2, 'Fixture Person Ops', 'Operations Director', 'director', 'ops@fixture-factory.example.test')", [ws, factory]);
    await svc(
      `insert into public.company_signals (workspace_id, company_id, kind, title, reason, event_at, dedupe_key, source)
       values ($1, $2, 'tool_change', 'Replacing their legacy ERP system with a new platform', 'Replacing their legacy ERP system', now() - interval '2 days', 'fixture:erp', 'website')`,
      [ws, factory],
    );
    const intel = { db: workerDb(), env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model };
    await generateOpportunities(intel, ws, await refreshScores(intel, ws, { companyIds: [factory] }));
    await svc("update public.opportunities set explained_at = now() - interval '3 days', generated_by = 'rules' where company_id = $1", [factory]);
    answer = async (prompt) => {
      // Cite only the evidence the prompt carries (the signals of this company).
      const signals = new Set((await svc<{ id: string }>("select id::text from public.company_signals where company_id = $1", [factory])).map((r) => r.id));
      const id = [...new Set(prompt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [])].filter((x) => signals.has(x));
      return {
        problem: { text: "Fixture Factory is replacing its legacy ERP system.", evidence_ids: id },
        supporting: [{ text: "They announced a new platform.", evidence_ids: id }],
        solution: { text: "The ERP rollout covers the move.", evidence_ids: id },
        why: { text: "The replacement is under way now.", evidence_ids: id },
        approach: { text: "Ask how the replacement is going.", evidence_ids: id },
        next_action: { text: "Create an outreach task.", evidence_ids: id },
      };
    };
  }, 120_000);

  it("rescores, and keeps the explanation when nothing new turned up (no AI call)", async () => {
    const before = await explainedAt();
    const id = await start(member, "intent_check_now", { company_ids: [factory] });
    await makeIntentCheckNow(intentDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(r.status).toBe("done");
    expect(texts(r, `company:${factory}`)).toEqual(expect.arrayContaining(["Rescored", "No new evidence, so the explanation stays as it was"]));
    expect(aiCalls).toBe(0);
    expect(await explainedAt()).toBe(before);
    expect((await one<{ t: string | null }>("select intent_checked_at::text t from public.companies where id = $1", [factory])).t).not.toBeNull();
  });

  it("skips news read today unless forced; new evidence gets the explanation rewritten", async () => {
    const id = await start(member, "intent_check_now", { company_ids: [factory] });
    await makeIntentCheckNow(intentDeps())({ request_id: id, workspace_id: ws }, ctx);
    expect(texts(await row(id), `company:${factory}`)).toEqual(expect.arrayContaining(["News read today, skipped"]));

    news = [{ kind: "tool_change", title: "Fixture Factory moves to a new ERP platform", detail: {}, reason: "Moving off an old ERP", dedupeKey: "fixture:erp-2", source: "news" }];
    const forced = await start(member, "intent_check_now", { company_ids: [factory], force: true });
    await makeIntentCheckNow(intentDeps())({ request_id: forced, workspace_id: ws }, ctx);
    const r = await row(forced);
    expect(r.result.items[0].newSignals).toBe(1);
    expect(texts(r, `company:${factory}`)).toEqual(expect.arrayContaining(["News read: 1 new signal", "Explanation rewritten with the new evidence"]));
    expect(aiCalls).toBe(1);
    expect(r.result.message).toMatch(/1 new signal\./);
  });

  it("says when the weekly AI cap is reached instead of writing", async () => {
    await svc("update public.platform_settings set value = '0'::jsonb where key = 'opportunity_weekly_cap'");
    news = [{ kind: "tool_change", title: "Fixture Factory signs an ERP contract", detail: {}, reason: "Moving off an old ERP", dedupeKey: "fixture:erp-3", source: "news" }];
    aiCalls = 0;
    const id = await start(member, "intent_check_now", { company_ids: [factory], force: true });
    await makeIntentCheckNow(intentDeps())({ request_id: id, workspace_id: ws }, ctx);
    const r = await row(id);
    expect(aiCalls).toBe(0);
    expect(texts(r, `company:${factory}`)).toEqual(expect.arrayContaining(["Weekly AI limit reached: the explanation will be rewritten next week"]));
    expect(r.result.message).toMatch(/weekly AI limit for opportunity explanations is reached/);
    await svc("update public.platform_settings set value = '10'::jsonb where key = 'opportunity_weekly_cap'");
  });

  it("mentions are paid: left out without the tick, and the estimate counts their searches", async () => {
    const service = { available: true } as never;
    const deps = { ...intentDeps(), searchService: async () => service };
    const dry = await start(admin, "intent_check_now", { company_ids: [factory], dry_run: true, force: true });
    await makeIntentCheckNow(deps)({ request_id: dry, workspace_id: ws }, ctx);
    expect((await row(dry)).result.estimate.rows).toEqual([expect.objectContaining({ provider: "web_search", calls: 5, source: "workspace" })]);
    const id = await start(member, "intent_check_now", { company_ids: [factory], force: true });
    await makeIntentCheckNow(deps)({ request_id: id, workspace_id: ws }, ctx);
    expect(texts(await row(id), `company:${factory}`)).toEqual(expect.arrayContaining(["Reddit and LinkedIn mentions (Web search (Serper or DataForSEO)) is paid, not included"]));
  });
});
