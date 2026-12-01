// The business profile on the worker: profileTargets() read by each path
// (fit, signal relevance and triggers, opportunities, intent terms for
// tenders/mentions/news/job boards, competitors), exclusions enforced, the
// debounced and incremental profile_rerank job with its progress and the
// per-Mac pause, and profile_suggest reading a fixture site politely with a
// source for every suggestion. Fixtures are named as fixtures.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { loadTargets } from "../apps/worker/src/business-profile";
import { loadIntentContext } from "../apps/worker/src/intent";
import { workspaceCompetitors } from "../apps/worker/src/intel-sources";
import { refreshWorkspace } from "../apps/worker/src/tasks/intel";
import { makeProfileRerank } from "../apps/worker/src/tasks/business-profile-rerank";
import { makeProfileSuggest, readOwnSite } from "../apps/worker/src/tasks/business-profile-suggest";
import { matchTender } from "../packages/leads/src/intel-sources/tenders";

let db: PGlite;
let owner: string;
let ws: string;
const ids: Record<string, string> = {};
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const save = (fields: Record<string, unknown>, decisions: unknown[] = []) =>
  as(db, { userId: owner }, async (tx) => (await tx.query("select public.save_business_profile($1, $2::jsonb, true, $3::jsonb)", [ws, JSON.stringify(fields), JSON.stringify(decisions)])).rows);
const queued = async (kind: string) => (await svc<{ id: string }>("select id from public.job_requests where workspace_id = $1 and kind = $2 and status = 'queued' order by created_at desc limit 1", [ws, kind]))[0]?.id;

const PROFILE = {
  "icp.industries": ["Logistics"],
  "icp.countries": ["Canada"],
  "icp.sizes": ["51-200", "201-500"],
  "icp.roles": [{ title: "Operations Director", seniority: "director", department: "operations" }],
  pains: ["spreadsheets for routes"],
  triggers: [{ kind: "hiring", words: ["operations", "dispatcher"] }],
  competitors: ["Fixture Routely"],
  "exclusions.industries": ["Casinos"],
};

async function company(name: string, category: string, address: string, employees: number) {
  const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, category, address, country, website, email, facts) values ($1, $2, $3, $4, 'Canada', $5, $6, $7::jsonb) returning id", [ws, name, category, address, `https://${name.toLowerCase().replace(/\W+/g, "-")}.example.test`, `hello@${name.toLowerCase().replace(/\W+/g, "-")}.example.test`, JSON.stringify({ employees: { count: employees, source: "fixture" } })]))[0]!.id;
  ids[name] = id;
  return id;
}
async function signal(companyId: string, kind: string, title: string) {
  await svc("insert into public.company_signals (workspace_id, company_id, kind, title, source, source_url, event_at) values ($1, $2, $3, $4, 'fixture', $5, now() - interval '2 days')", [ws, companyId, kind, title, `https://news.example.test/${encodeURIComponent(title)}`]);
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-profile-worker@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Routes', 'fixture-routes') as id")).rows[0]!.id);
  await save(PROFILE);
  await svc("update public.job_requests set status = 'done' where workspace_id = $1", [ws]);
  const good = await company("Fixture Haulage", "Logistics", "Toronto, ON, Canada", 120);
  const bakery = await company("Fixture Bakery", "Bakery", "Toronto, ON, Canada", 120);
  const casino = await company("Fixture Casino", "Casino", "Toronto, ON, Canada", 120);
  await signal(good, "hiring", "Fixture Haulage is hiring an operations manager");
  await signal(good, "news", "Fixture Haulage drivers still plan on spreadsheets for routes");
  await signal(bakery, "hiring", "Fixture Bakery is hiring a pastry chef");
  await signal(casino, "hiring", "Fixture Casino is hiring a dispatcher for spreadsheets for routes");
  await refreshWorkspace({ db: workerDb() }, ws, ctx);
}, 180_000);

describe("profileTargets on every worker path", () => {
  it("fit: who buys ranks the logistics firm first, and the excluded casino scores 0 with its reason", async () => {
    // The hourly refresh scored them with the profile; the fit itself comes from enrichment or the re-rank.
    const id = await queued("profile_rerank");
    expect(id).toBeUndefined();
    await save({ keywords: ["route planning"] });
    const rid = (await queued("profile_rerank"))!;
    let t = Date.now() + 60_000;
    await makeProfileRerank({ db: workerDb(), intel: {}, now: () => t, sleep: async (ms) => void (t += ms) })({ request_id: rid, workspace_id: ws }, ctx);
    const rows = await svc<{ name: string; fit_score: number; profile_excluded: string | null }>("select name, fit_score, profile_excluded from public.companies where workspace_id = $1 order by fit_score desc", [ws]);
    expect(rows[0]!.name).toBe("Fixture Haulage");
    expect(rows.find((r) => r.name === "Fixture Casino")).toEqual({ name: "Fixture Casino", fit_score: 0, profile_excluded: "Excluded industry: Casinos" });
    expect(rows.find((r) => r.name === "Fixture Haulage")!.fit_score).toBeGreaterThan(rows.find((r) => r.name === "Fixture Bakery")!.fit_score);
  });

  it("signal relevance: triggers and pains, nothing for the excluded company", async () => {
    const rel = await svc<{ title: string; relevance: number }>("select title, relevance from public.company_signals where workspace_id = $1 order by title", [ws]);
    const of = (t: string) => rel.find((r) => r.title.includes(t))!.relevance;
    expect(of("operations manager")).toBeCloseTo(0.8, 3);
    expect(of("drivers still plan")).toBeCloseTo(0.75, 3);
    expect(of("pastry chef")).toBe(0);
    expect(of("Casino")).toBe(0);
  });

  it("opportunities: the pains make candidates without offers, never for the excluded company", async () => {
    await refreshWorkspace({ db: workerDb() }, ws, ctx, { companyIds: Object.values(ids) });
    const opps = await svc<{ company_id: string; problem: string; offer_id: string | null }>("select company_id, problem, offer_id from public.opportunities where workspace_id = $1", [ws]);
    expect(opps.some((o) => o.company_id === ids["Fixture Haulage"] && o.problem === "spreadsheets for routes" && o.offer_id === null)).toBe(true);
    expect(opps.some((o) => o.company_id === ids["Fixture Casino"])).toBe(false);
    const scores = await svc<{ opportunity: number }>("select opportunity from public.company_scores where company_id = $1", [ids["Fixture Casino"]]);
    expect(scores[0]?.opportunity ?? 0).toBe(0);
  });

  it("opportunities need the buyers' industry, place and size by default; turning the switch off allows industry only", async () => {
    const uk = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, category, address, country) values ($1, 'Fixture UK Haulage', 'Logistics', 'Leeds, England', 'United Kingdom') returning id", [ws]))[0]!.id;
    await signal(uk, "news", "Fixture UK Haulage drivers still plan on spreadsheets for routes");
    const opps = async () => (await svc<{ n: number }>("select count(*)::int as n from public.opportunities where company_id = $1", [uk]))[0]!.n;
    // Never set: on. The UK firm is outside the profile's places, so it gets none; the Canadian buyer keeps its own.
    await refreshWorkspace({ db: workerDb() }, ws, ctx, { companyIds: [uk, ids["Fixture Haulage"]!] });
    expect(await opps()).toBe(0);
    expect((await svc<{ n: number }>("select count(*)::int as n from public.opportunities where company_id = $1", [ids["Fixture Haulage"]]))[0]!.n).toBeGreaterThan(0);
    await save({ requireBuyerFit: false });
    await refreshWorkspace({ db: workerDb() }, ws, ctx, { companyIds: [uk] });
    expect(await opps()).toBeGreaterThan(0);
    await save({ requireBuyerFit: true });
    await svc("delete from public.companies where id = $1", [uk]);
    await svc("update public.job_requests set status = 'done' where workspace_id = $1 and kind = 'profile_rerank' and status = 'queued'", [ws]);
  });

  it("intent terms (tenders, mentions, news, job boards) and competitors come from the profile", async () => {
    const intent = await workerDb().asService((q) => loadIntentContext(q, ws));
    expect(intent.terms.map((t) => t.phrase)).toEqual(expect.arrayContaining(["route planning", "spreadsheets for routes"]));
    const tender = { source: "ted", noticeId: "t1", title: "Replacing spreadsheets for routes in the council fleet", description: null, buyer: "Fixture Council", buyerId: null, country: "GB", location: null, cpv: [], naics: [], categories: [], procedure: null, noticeType: null, requirements: null, budget: { amount: null, max: null, currency: null }, publishedAt: null, deadlineAt: null, status: "open", url: "https://tenders.example.test/t1" } as Parameters<typeof matchTender>[0];
    expect(matchTender(tender, intent.terms)).not.toBeNull();
    const comps = await workerDb().asService((q) => workspaceCompetitors(q, ws));
    expect(comps).toEqual(expect.arrayContaining([{ domain: "", name: "Fixture Routely" }]));
    const targets = await workerDb().asService((q) => loadTargets(q, ws));
    expect(targets.find.titles).toEqual(["Operations Director"]);
  });
});

describe("profile_rerank", () => {
  it("is incremental: a pains-only edit skips fit; no change runs nothing; progress ends at 100", async () => {
    await save({ pains: ["spreadsheets for routes", "missed deliveries"] });
    const rid = (await queued("profile_rerank"))!;
    let t = Date.now() + 60_000;
    await makeProfileRerank({ db: workerDb(), intel: {}, now: () => t, sleep: async (ms) => void (t += ms) })({ request_id: rid, workspace_id: ws }, ctx);
    const r = (await svc<{ result: { stages: { stage: string }[] }; progress: { percent: number; stage: string } }>("select result, progress from public.job_requests where id = $1", [rid]))[0]!;
    expect(r.result.stages.map((s) => s.stage)).toEqual(["relevance", "scores", "opportunities"]);
    expect(r.progress.percent).toBe(100);
    // Nothing changed since: an empty plan.
    const again = (await svc<{ id: string }>("insert into public.job_requests (workspace_id, kind, requested_by) values ($1, 'profile_rerank', $2) returning id", [ws, owner]))[0]!.id;
    await makeProfileRerank({ db: workerDb(), intel: {}, now: () => t, sleep: async (ms) => void (t += ms) })({ request_id: again, workspace_id: ws }, ctx);
    expect((await svc<{ result: { stages: unknown[]; note: string } }>("select result from public.job_requests where id = $1", [again]))[0]!.result).toEqual({ stages: [], note: "unchanged" });
  });

  it("waits for edits to settle (debounce) and while this Mac is paused, saying so", async () => {
    await save({ "icp.countries": ["Canada", "UK"] });
    const rid = (await queued("profile_rerank"))!;
    const changed = Date.parse((await svc<{ at: string }>("select profile_changed_at::text as at from public.business_profiles where workspace_id = $1", [ws]))[0]!.at);
    let t = changed + 1_000;
    const stages: string[] = [];
    let pausedChecks = 0;
    const slept: number[] = [];
    const deps = {
      db: workerDb(),
      intel: {},
      now: () => t,
      sleep: async (ms: number) => {
        slept.push(ms);
        t += ms;
        const p = (await svc<{ progress: { stage: string } | null }>("select progress from public.job_requests where id = $1", [rid]))[0]?.progress;
        if (p?.stage && !stages.includes(p.stage)) stages.push(p.stage);
      },
      paused: async () => ++pausedChecks <= 2,
    };
    await makeProfileRerank(deps)({ request_id: rid, workspace_id: ws }, ctx);
    expect(t - changed).toBeGreaterThanOrEqual(8_000);
    expect(slept.length).toBeGreaterThan(2);
    const final = (await svc<{ status: string; result: { stages: { stage: string }[] } }>("select status, result from public.job_requests where id = $1", [rid]))[0]!;
    expect(final.status).toBe("done");
    expect(final.result.stages.map((s) => s.stage)).toEqual(["fit", "scores", "opportunities"]);
    expect(pausedChecks).toBeGreaterThanOrEqual(3);
  });
});

const SITE: Record<string, string> = {
  "https://fixture-routes.example.test/robots.txt": "User-agent: *\nDisallow: /private\nCrawl-delay: 2",
  "https://fixture-routes.example.test/": `<html lang="en"><head><title>Fixture Routes</title><meta name="description" content="Route planning software for small and mid-sized logistics firms across Canada."></head><body>
    <a href="/about">About</a><a href="/services">Services</a><a href="/private/services-secret">x</a><a href="https://other.example.test/services">x</a><a href="/blog">Blog</a>
    <p>No more spreadsheets for routes.</p><p>The simple alternative to Fixture Routely.</p></body></html>`,
  "https://fixture-routes.example.test/about": `<html><body><p>Fixture Routes was founded to help regional logistics firms plan deliveries without spreadsheets, so dispatchers spend their time on drivers.</p></body></html>`,
  "https://fixture-routes.example.test/services": `<html><body><h2>Route Optimiser</h2><p>From $49 per month.</p></body></html>`,
};
const fetched: string[] = [];
const fakeFetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  fetched.push(url);
  const body = SITE[url];
  return new Response(body ?? "not found", { status: body ? 200 : 404, headers: { "content-type": url.endsWith("robots.txt") ? "text/plain" : "text/html" } });
}) as typeof fetch;

describe("profile_suggest", () => {
  it("reads the site politely: robots.txt, its crawl delay, same site, wanted pages only", async () => {
    fetched.length = 0;
    const gaps: number[] = [];
    const r = await readOwnSite("fixture-routes.example.test", { fetch: fakeFetch, sleep: async (ms) => void gaps.push(ms) });
    expect(r.pages.map((p) => p.url)).toEqual(["https://fixture-routes.example.test/", "https://fixture-routes.example.test/about", "https://fixture-routes.example.test/services"]);
    expect(fetched.some((u) => u.includes("/private"))).toBe(false);
    expect(fetched.some((u) => u.includes("other.example.test"))).toBe(false);
    expect(fetched.some((u) => u.includes("/blog"))).toBe(false);
    expect(gaps.every((g) => g >= 2_000)).toBe(true);
  });

  it("saves suggestions with sources, never changes the profile, and Suggest again replaces only pending ones", async () => {
    await svc("update public.business_profiles set website_url = 'https://fixture-routes.example.test/' where workspace_id = $1", [ws]);
    const before = (await svc<{ profile: unknown }>("select profile from public.business_profiles where workspace_id = $1", [ws]))[0]!.profile;
    const run = async () => {
      const id = (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'profile_suggest', $2::jsonb) as id", [ws, JSON.stringify({ pasted: "We help couriers who struggle with missed deliveries every week." })])).rows[0]!.id));
      await makeProfileSuggest({ db: workerDb(), fetch: fakeFetch, sleep: async () => undefined })({ request_id: id, workspace_id: ws }, ctx);
      return id;
    };
    const first = await run();
    const rows = await svc<{ id: string; field: string; value: unknown; source_url: string; source_snippet: string; method: string; status: string }>("select id, field, value, source_url, source_snippet, method, status from public.business_profile_suggestions where workspace_id = $1 and request_id = $2", [ws, first]);
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) {
      expect(r.source_snippet.length).toBeGreaterThan(0);
      expect(["pasted", "https://fixture-routes.example.test/", "https://fixture-routes.example.test/about", "https://fixture-routes.example.test/services"]).toContain(r.source_url);
    }
    // Already in the profile: not suggested again.
    expect(rows.some((r) => r.field === "competitors" && JSON.stringify(r.value) === '["Fixture Routely"]')).toBe(false);
    expect(rows.some((r) => r.field === "offers")).toBe(true);
    expect(rows.some((r) => r.source_url === "pasted")).toBe(true);
    expect((await svc<{ profile: unknown }>("select profile from public.business_profiles where workspace_id = $1", [ws]))[0]!.profile).toEqual(before);
    // Accept one, then Suggest again.
    const keep = rows.find((r) => r.field !== "offers")!;
    await save({}, [{ id: keep.id, status: "dismissed" }]);
    const second = await run();
    const statuses = await svc<{ request_id: string; status: string; n: number }>("select request_id, status, count(*)::int as n from public.business_profile_suggestions where workspace_id = $1 group by 1, 2", [ws]);
    expect(statuses.filter((s) => s.request_id === first).map((s) => s.status).sort()).toEqual(["dismissed", "superseded"]);
    expect(statuses.find((s) => s.request_id === second)!.status).toBe("pending");
  });
});
