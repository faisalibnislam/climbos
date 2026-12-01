// The intelligence engine on the worker (apps/worker/src/tasks/intel.ts) with
// a throwaway database and the mock model: topics and relevance, the four
// scores with explanations, opportunity candidates linked to evidence, offers
// and decision-makers, the cloud explanation with uncited claims dropped, the
// weekly cap, missing data, and dedupe. Fixtures are named as fixtures.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { explainTop, generateOpportunities, makeIntelRefresh, mapTopics, refreshScores, refreshWorkspace } from "../apps/worker/src/tasks/intel";

let db: PGlite;
let ws: string;
let owner: string;
let member: string;
let mfg: string;
let clinic: string;
let opsDirector: string;
const KEY = randomBytes(32);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

let answer: (prompt: string) => unknown = () => ({});
let calls = 0;
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-explain",
  doGenerate: async (opts) => {
    calls += 1;
    const prompt = JSON.stringify(opts.prompt);
    return {
      content: [{ type: "text", text: JSON.stringify(answer(prompt)) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 80, text: 80, reasoning: 0 } },
      warnings: [],
    };
  },
});
const deps = () => ({ db: workerDb(), env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model });
const signal = (company: string, kind: string, title: string, o: { strength?: number; days?: number; key?: string; source?: string; url?: string } = {}) =>
  one<{ id: string }>(
    `insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key, source, source_url)
     values ($1, $2, $3, $4, $4, $5, now() - make_interval(days => $6), $7, $8, $9) returning id`,
    [ws, company, kind, title, o.strength ?? null, o.days ?? 2, o.key ?? `${kind}:${title}`, o.source ?? "website", o.url ?? null],
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test");
  member = await createUser(db, "fixture-member@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Intel', 'fixture-intel') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  await svc("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
  await svc("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 50, 'test', 'start')", [ws]);
  await svc(
    `insert into public.workspace_offers (workspace_id, name, problems, industries, signals, buyer_titles)
     values ($1, 'Fixture ERP rollout', array['Replacing a legacy system', 'manual processes'], array['manufacturing'], array['tool_change', 'replacing-legacy-system'], array['Operations Director'])`,
    [ws],
  );
  mfg = (await one<{ id: string }>("insert into public.companies (workspace_id, name, category, city, website) values ($1, 'Fixture Factory Ltd', 'Manufacturing', 'Leeds', 'https://fixture-factory.example.test') returning id", [ws])).id;
  clinic = (await one<{ id: string }>("insert into public.companies (workspace_id, name, category) values ($1, 'Fixture Dental', 'Dental clinic') returning id", [ws])).id;
  opsDirector = (await one<{ id: string }>("insert into public.contacts (workspace_id, company_id, full_name, role, seniority, email) values ($1, $2, 'Fixture Person Ops', 'Operations Director', 'director', 'ops@fixture-factory.example.test') returning id", [ws, mfg])).id;
  await svc("insert into public.contacts (workspace_id, company_id, full_name, role, seniority) values ($1, $2, 'Fixture Person Intern', 'Intern', 'staff')", [ws, mfg]);
}, 120_000);

describe("topics and relevance", () => {
  it("maps new signals to topics and rates them against the offers", async () => {
    const legacy = await signal(mfg, "tool_change", "Replacing their legacy ERP system with a new platform", { url: "https://fixture-factory.example.test/news" });
    const hiring = await signal(mfg, "hiring", "Hiring 2 roles in Leeds");
    const r = await mapTopics(deps(), ws);
    expect(r.mapped).toBeGreaterThanOrEqual(2);
    const rows = await svc<{ id: string; slug: string | null; relevance: number }>(
      "select s.id, t.slug, s.relevance from public.company_signals s left join public.intent_topics t on t.id = s.topic_id where s.id = any($1)",
      [[legacy.id, hiring.id]],
    );
    const by = new Map(rows.map((x) => [x.id, x]));
    expect(by.get(legacy.id)).toMatchObject({ slug: "replacing-legacy-system", relevance: 1 });
    // Two roles is hiring, not recruiting at volume (1.1.02: "hiring" alone no longer places the problem).
    expect(by.get(hiring.id)).toMatchObject({ slug: "hiring", relevance: 0 });
    // Mapped signals aren't looked at again.
    expect((await mapTopics(deps(), ws)).mapped).toBe(0);
  });

  it("lets e5 refine a signal the rules filed only under a category by its keywords (1.1.02)", async () => {
    // "brand" is a keyword of the Marketing category only; a stub e5 puts the text next to "Rebrand or new website".
    const s = await signal(clinic, "news", "Our brand work continues this spring");
    const embed = async (texts: string[]) => texts.map((t) => (t.startsWith("passage: ") ? (t.startsWith("passage: Rebrand or new website") ? [1, 0] : [0, 1]) : [0.99, 0.05]));
    const r = await mapTopics({ ...deps(), embed }, ws);
    expect(r.byE5).toBeGreaterThanOrEqual(1);
    expect(
      await svc<{ slug: string; by: string }>("select t.slug, s.detail ->> 'topic_by' as by from public.company_signals s join public.intent_topics t on t.id = s.topic_id where s.id = $1", [s.id]),
    ).toEqual([{ slug: "rebrand-website", by: "e5" }]);
    // Out of the way of the scoring tests below.
    await svc("delete from public.company_signals where id = $1", [s.id]);
  });
});

describe("scores", () => {
  it("scores only due companies, stores four scores with explanations, and history", async () => {
    const ids = await refreshScores(deps(), ws);
    expect(ids).toContain(mfg);
    const s = await one<{ fit: number; intent: number; signal: number; timing: number; opportunity: number; band: string; trend: string; explanation: Record<string, { calculation: string; missing: string[] }> }>(
      "select * from public.company_scores where company_id = $1",
      [mfg],
    );
    expect(s.intent).toBeGreaterThan(0);
    expect(s.signal).toBeGreaterThan(0);
    expect(s.opportunity).toBeGreaterThan(0);
    expect(s.trend).toBe("new");
    expect(s.explanation.opportunity.calculation).toMatch(/30% × /);
    const clinicRow = await one<{ intent: number | null; opportunity: number | null; explanation: { opportunity: { missing: string[] } } }>("select * from public.company_scores where company_id = $1", [clinic]);
    // No evidence: not available, never zero.
    expect(clinicRow).toMatchObject({ intent: null, opportunity: null });
    expect(clinicRow.explanation.opportunity.missing[0]).toMatch(/needs evidence/);
    expect((await one<{ n: number }>("select count(*)::int n from public.company_score_history where company_id = $1", [mfg])).n).toBe(1);
    // Nothing new: nothing due.
    expect(await refreshScores(deps(), ws)).toEqual([]);
    // New evidence makes it due again.
    await signal(mfg, "funding", "Fixture Factory raised £2M", { source: "sec_form_d" });
    expect(await refreshScores(deps(), ws)).toEqual([mfg]);
  });

  it("members can read scores but not write them", async () => {
    const rows = await as(db, { userId: member }, async (tx) => (await tx.query("select fit, intent from public.company_scores where company_id = $1", [mfg])).rows);
    expect(rows).toHaveLength(1);
    await expect(as(db, { userId: member }, (tx) => tx.query("update public.company_scores set intent = 99"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.apply_company_scores($1, '[]')", [ws]))).rejects.toThrow(/permission denied/);
  });
});

describe("opportunities", () => {
  it("creates one per company and problem, linked to evidence, offer and decision-maker", async () => {
    const r = await generateOpportunities(deps(), ws, [mfg, clinic]);
    expect(r.created).toBe(1);
    const o = await one<{ id: string; problem: string; offer_id: string; contact_id: string; evidence_ids: string[]; status: string; details: { problem: { label: string; evidence_ids: string[] }; approach: { label: string } } }>(
      "select * from public.opportunities where company_id = $1",
      [mfg],
    );
    expect(o.problem).toBe("Replacing a legacy system");
    expect(o.contact_id).toBe(opsDirector);
    expect(o.status).toBe("new");
    expect(o.evidence_ids.length).toBeGreaterThan(0);
    expect(o.details.problem.evidence_ids).toEqual(o.evidence_ids);
    expect(o.details.approach.label).toBe("Recommended action");
    const known = new Set((await svc<{ id: string }>("select id from public.company_signals where company_id = $1", [mfg])).map((x) => x.id));
    for (const id of o.evidence_ids) expect(known.has(id)).toBe(true);
    // Running again updates in place; the team's status stays.
    await as(db, { userId: member }, (tx) => tx.query("select public.update_opportunity($1, 'saved', null, 'Fixture note')", [o.id]));
    const again = await generateOpportunities(deps(), ws, [mfg]);
    expect(again).toMatchObject({ created: 0, updated: 1 });
    expect(await one("select status, notes from public.opportunities where id = $1", [o.id])).toEqual({ status: "saved", notes: "Fixture note" });
    const history = await svc<{ action: string; actor: string | null }>("select action, actor from public.opportunity_history where opportunity_id = $1 order by id", [o.id]);
    expect(history.map((h) => h.action)).toEqual(expect.arrayContaining(["created", "status", "notes"]));
    expect(history.find((h) => h.action === "status")!.actor).toBe(member);
  });

  it("'Create outreach task' only creates a task", async () => {
    const o = await one<{ id: string }>("select id from public.opportunities where company_id = $1", [mfg]);
    const before = await one<{ n: number }>("select (select count(*) from public.outreach_messages)::int + (select count(*) from public.approvals)::int as n");
    const [{ id }] = await as(db, { userId: member }, async (tx) => (await tx.query<{ id: string }>("select public.create_opportunity_task($1, 'Call about the ERP') as id", [o.id])).rows);
    const task = await one<{ status: string; contact_id: string; assignee: string }>("select * from public.opportunity_tasks where id = $1", [id]);
    expect(task).toMatchObject({ status: "open", contact_id: opsDirector, assignee: member });
    const after = await one<{ n: number }>("select (select count(*) from public.outreach_messages)::int + (select count(*) from public.approvals)::int as n");
    expect(after.n).toBe(before.n);
  });

  it("refuses outsiders and unknown assignees", async () => {
    const o = await one<{ id: string }>("select id from public.opportunities where company_id = $1", [mfg]);
    const outsider = await createUser(db, "fixture-outsider@example.test");
    await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.update_opportunity($1, 'won')", [o.id]))).rejects.toThrow(/not found/);
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.update_opportunity($1, null, $2)", [o.id, outsider]))).rejects.toThrow(/on the team/);
  });
});

describe("the cloud explanation", () => {
  it("keeps cited statements with code-set labels and drops uncited ones", async () => {
    const o = await one<{ id: string; evidence_ids: string[] }>("select id, evidence_ids from public.opportunities where company_id = $1", [mfg]);
    const id = o.evidence_ids[0]!;
    answer = () => ({
      problem: { text: "Fixture Factory is replacing its legacy ERP system.", evidence_ids: [id] },
      supporting: [
        { text: "They announced a new platform.", evidence_ids: [id] },
        { text: "They are definitely unhappy with costs.", evidence_ids: [] },
        { text: "Revenue fell 40% last year.", evidence_ids: [id] },
      ],
      solution: { text: "The ERP rollout covers the move off the old system.", evidence_ids: ["not-an-id"] },
      why: { text: "The replacement is under way now.", evidence_ids: [id] },
      approach: { text: "Ask the Operations Director how the replacement is going.", evidence_ids: [id] },
      next_action: { text: "Create an outreach task for the Operations Director.", evidence_ids: [id] },
    });
    calls = 0;
    const r = await explainTop(deps(), ws, ctx);
    expect(r.explained).toBe(1);
    const row = await one<{ generated_by: string; explained_at: string; details: { problem: { label: string }; evidence: { text: string; label: string }[]; solution: unknown; dropped: number } }>(
      "select generated_by, explained_at, details from public.opportunities where id = $1",
      [o.id],
    );
    expect(row.generated_by).toBe("ai");
    expect(row.details.problem.label).toBe("AI-inferred problem");
    // The uncited claim, the invented figure and the solution citing an unknown id are gone.
    expect(row.details.evidence.map((e) => e.text)).toEqual(["They announced a new platform."]);
    expect(row.details.evidence[0]!.label).toBe("Verified fact");
    expect(row.details.solution).toBeNull();
    expect(row.details.dropped).toBe(3);
    expect((await one<{ n: number }>("select count(*)::int n from public.ai_runs where feature = 'opportunity_explain' and workspace_id = $1", [ws])).n).toBe(1);
    // Explained once: not asked again.
    expect((await explainTop(deps(), ws, ctx)).explained).toBe(0);
  });

  it("respects the weekly cap and the workspace's switch", async () => {
    await svc("update public.platform_settings set value = '1'::jsonb where key = 'opportunity_weekly_cap'");
    await svc("update public.opportunities set explained_at = null where workspace_id = $1", [ws]);
    calls = 0;
    expect((await explainTop(deps(), ws, ctx)).explained).toBe(0);
    expect(calls).toBe(0);
    await svc("update public.platform_settings set value = '10'::jsonb where key = 'opportunity_weekly_cap'");
    await svc("insert into public.intent_settings (workspace_id, opportunity_ai) values ($1, false) on conflict (workspace_id) do update set opportunity_ai = false", [ws]);
    expect((await explainTop(deps(), ws, ctx)).explained).toBe(0);
    expect(calls).toBe(0);
    await svc("update public.intent_settings set opportunity_ai = true where workspace_id = $1", [ws]);
  });
});

describe("the whole pass", () => {
  it("runs hourly on new evidence only, and dedupes repeated events", async () => {
    const run = makeIntelRefresh(deps());
    await run({}, ctx);
    const scoredAt = (await one<{ t: string }>("select computed_at::text as t from public.company_scores where company_id = $1", [mfg])).t;
    await run({}, ctx);
    expect((await one<{ t: string }>("select computed_at::text as t from public.company_scores where company_id = $1", [mfg])).t).toBe(scoredAt);
    // A repeat of the same news (no dedupe key, same link) is one signal.
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title, source, source_url) values ($1, $2, 'news', 'Fixture Factory wins award', 'gdelt', 'https://news.example.test/a')", [ws, mfg]);
    await svc("insert into public.company_signals (workspace_id, company_id, kind, title, source, source_url) values ($1, $2, 'news', 'Fixture Factory award', 'gdelt', 'https://www.news.example.test/a/')", [ws, mfg]);
    expect((await one<{ n: number }>("select count(*)::int n from public.company_signals where company_id = $1 and kind = 'news'", [mfg])).n).toBe(1);
    const r = await refreshWorkspace(deps(), ws, ctx);
    expect(r.scored).toBe(1);
  });
});

describe("the screens' reads", () => {
  it("return the workspace's rows to its team and nothing to outsiders", async () => {
    const asMember = async <T,>(sql: string, params: unknown[]) => as(db, { userId: member }, async (tx) => (await tx.query<T>(sql, params)).rows);
    const opps = await asMember<{ company_name: string; total: string }>("select * from public.opportunity_search($1, '{}', 'score', 50, 0)", [ws]);
    expect(opps[0]).toMatchObject({ company_name: "Fixture Factory Ltd" });
    expect(Number(opps[0]!.total)).toBe(opps.length);
    const sigs = await asMember<{ category: string }>("select * from public.signal_search($1, '{\"category\":\"technology\"}', 'newest', 50, 0)", [ws]);
    expect(sigs.length).toBeGreaterThan(0);
    expect(sigs.every((s) => s.category === "technology")).toBe(true);
    const intent = await asMember<{ name: string; open_opportunities: string }>("select * from public.intent_search($1, '{}', 'intent', 50, 0)", [ws]);
    expect(intent.map((r) => r.name)).toContain("Fixture Factory Ltd");
    const overview = (await asMember<{ o: { open_opportunities: number; weeks: unknown[]; top: unknown[] } }>("select public.intel_overview($1) as o", [ws]))[0]!.o;
    expect(overview.top.length).toBeGreaterThan(0);
    expect(overview.weeks.length).toBeGreaterThan(0);
    const outsider = await createUser(db, "fixture-outsider-2@example.test");
    const none = await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.opportunity_search($1, '{\"status\":\"all\"}', 'score', 50, 0)", [ws])).rows);
    expect(none).toEqual([]);
  });
});
