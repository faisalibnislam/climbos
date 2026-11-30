// The website and Search Console playbooks on the worker, end to end against
// the real migrations (PGlite): a fresh audit through the real site_audit
// task (crawling a fake site), a climbOS landing page fixed as a draft with a
// publish approval and put back by "Undo this run", AI titles paid from the
// reservation (playbook_titles), and Search Console read page by page through
// the sealed Google connection, paging past 25,000 rows. Nothing here reaches
// the network.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { makePlaybookRun } from "../apps/worker/src/tasks/playbook-run";
import { makeSiteAudit } from "../apps/worker/src/tasks/site-audit";
import { pickSearchSite } from "../apps/worker/src/playbook-site";
import { estimateRun, RECIPES, storedEstimate } from "../packages/runs/src";
import { planFacts } from "../packages/runs/src/testing";
import { windows } from "../packages/runs/src/site/search";
import { auditSite } from "../packages/seo/src";
import { fakeFetch, html, words, type FakeSite } from "../packages/seo/src/__fixtures__/fake-fetch";

const quiet = createLog({ level: "error", write: () => {} });
const KEY = randomBytes(32);
const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };
const ORIGIN = "https://brightsmile.test";
const CURRENT = windows(new Date()).current.start;

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let worker: Database;
let landing: string;

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;

const SITE: FakeSite = {
  [`${ORIGIN}/robots.txt`]: { headers: { "content-type": "text/plain" }, body: "User-agent: *\nAllow: /" },
  [`${ORIGIN}/`]: html({
    title: "Home",
    body: `<header><a href="tel:+15125550100">Call +1 512-555-0100</a></header><h1>Dental care in Austin</h1><p>${words(150, "home")}</p>
      <a href="/services/teeth-whitening">Teeth whitening</a> <a href="/whitening">Whitening offer</a> <a href="/contact">Contact</a>`,
  }),
  [`${ORIGIN}/services/teeth-whitening`]: html({ title: "Teeth whitening | Bright Smile", body: `<h1>Teeth whitening</h1><p>${words(200, "whitening")}</p><a href="/">Home</a> <a href="tel:+15125550100">Call</a>` }),
  [`${ORIGIN}/contact`]: html({ title: "Contact us", body: `<h1>Contact</h1><p>${words(120, "contact")}</p><p>Call (512) 555-0199</p><a href="/">Home</a>` }),
};

/** A valid title and description for any page. */
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-titles",
  doGenerate: async () => ({
    content: [{ type: "text", text: JSON.stringify({ title: "Teeth whitening in Austin, TX | Bright Smile Dental", description: "Bright Smile Dental offers teeth whitening and check-ups for families in Austin. See how a visit works and book a time online." }) }],
    finishReason: { unified: "stop", raw: undefined },
    usage: { inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 60, text: 60, reasoning: 0 } },
    warnings: [],
  }),
});

// Search Console: 30,000 pages in the last 28 days (more than one 25,000-row page), three that matter.
const scCalls: { startDate: string; startRow: number; dimensions: string[]; page?: string }[] = [];
const filler = Array.from({ length: 29_997 }, (_, i) => ({ keys: [`${ORIGIN}/tag/${i}`], clicks: 0, impressions: 1, ctr: 0, position: 50 }));
const googleFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === "https://oauth2.googleapis.com/token") {
    expect(String(init?.body)).toContain("refresh_token=google-refresh-token");
    return Response.json({ access_token: "access-1", expires_in: 3600 });
  }
  expect(url).toBe(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent("sc-domain:brightsmile.test")}/searchAnalytics/query`);
  expect((init?.headers as Record<string, string>).authorization).toBe("Bearer access-1");
  const b = JSON.parse(String(init?.body)) as { startDate: string; startRow: number; rowLimit: number; dimensions: string[]; dimensionFilterGroups?: { filters: { expression: string }[] }[] };
  const page = b.dimensionFilterGroups?.[0]?.filters[0]?.expression;
  scCalls.push({ startDate: b.startDate, startRow: b.startRow, dimensions: b.dimensions, ...(page ? { page } : {}) });
  const current = b.startDate === CURRENT;
  const row = (k: string, clicks: number, impressions: number, position: number) => ({ keys: [k], clicks, impressions, ctr: clicks / impressions, position });
  let rows;
  if (b.dimensions[0] === "page") {
    rows = current
      ? [row(`${ORIGIN}/services/teeth-whitening`, 30, 3000, 3.2), row(`${ORIGIN}/contact`, 20, 800, 9), row(`${ORIGIN}/`, 300, 6000, 2), ...filler]
      : [row(`${ORIGIN}/services/teeth-whitening`, 120, 3000, 3), row(`${ORIGIN}/contact`, 60, 1000, 4), row(`${ORIGIN}/`, 280, 5800, 2)];
  } else {
    rows = current ? [row("teeth whitening austin", 20, 2000, 3)] : [row("teeth whitening austin", 100, 2000, 3)];
  }
  return Response.json({ rows: rows.slice(b.startRow, b.startRow + b.rowLimit) });
}) as typeof fetch;

const siteAudit = () =>
  makeSiteAudit({ db: worker, audit: (url, onPage) => auditSite(url, { fetch: fakeFetch(SITE), maxPages: 20, onPage }), speed: async () => null });

const task = () =>
  makePlaybookRun({
    db: worker,
    serviceDeps: {
      leads: { find: async () => ({ companies: [], place: { name: "x", bbox: [0, 0, 1, 1] } }), attribution: "" },
      enrich: { paidCostCredits: 0, enrich: async () => { throw new Error("no enrichment here"); } },
      appUrl: "https://climbos.app",
      site: {
        runAuditJob: (requestId) => siteAudit()({ request_id: requestId, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 }),
        pollMs: 1,
        checkLink: async (u) => (u.includes("partner.test") ? 404 : 200),
        google: { connectionsKey: KEY.toString("base64"), clientId: "client", clientSecret: "secret" },
        fetch: googleFetch,
      },
    },
    ai: { env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model },
  });

async function plan(key: string, params: unknown) {
  const recipe = RECIPES.get(key)!;
  const p = recipe.params.parse(params);
  const estimate = storedEstimate(estimateRun(recipe, p, planFacts()));
  return (await one<{ id: string }>({ userId: editor }, "select public.create_playbook_run($1, null, $2, $3, $4::jsonb, '[]', $5::jsonb) as id", [ws, key, recipe.title, JSON.stringify(p), JSON.stringify(estimate)])).id;
}

type RunRow = { status: string; error: string | null; state: { steps: { summary?: string; error?: string }[]; briefs: { title: string; kind?: string; items: { what: string; where: string; snippet?: string }[] }[] } };

async function start(run: string) {
  const job = (await one<{ j: string }>({ userId: editor }, "select public.start_playbook_run($1) as j", [run])).j;
  await task()({ request_id: job, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
  return one<RunRow>(svc, "select status, error, state from public.playbook_runs where id = $1", [run]);
}

const doc = (href: string) => ({ root: { props: {} }, content: [{ type: "Hero", props: { heading: "Whiter teeth for spring", primaryHref: href, secondaryHref: "https://partner.test/gone" } }] });

beforeAll(async () => {
  db = await freshDatabase();
  worker = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  owner = await createUser(db, "owner@brightsmile.test");
  editor = await createUser(db, "editor@brightsmile.test");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Bright Smile', 'bright') as id")).id;
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
  await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'test', 'start')", [ws]);
  await q(svc, "update public.business_profiles set sender_name = 'Bright Smile Dental', postal_address = '1 Congress Ave, Austin, TX 78701', website_url = $2, offerings = 'teeth whitening, check-ups', locations = '{Austin}' where workspace_id = $1", [ws, ORIGIN]);
  await q(svc, "insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
  // A live landing page whose button points at a page that's gone.
  landing = (await one<{ id: string }>({ userId: editor }, "insert into public.landing_pages (workspace_id, slug, title, data, created_by) values ($1, 'spring', 'Spring offer', $2, $3) returning id", [ws, JSON.stringify(doc(`${ORIGIN}/whitening`)), editor])).id;
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [landing])).id;
  await q({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
});

describe("website playbooks on the worker", () => {
  it("fix-broken-links-and-contact-details: audits through the site_audit job, fixes the landing page as a draft for approval, writes one brief; undo puts the page back", async () => {
    const run = await plan("fix-broken-links-and-contact-details", { name: "Bright Smile Dental", phone: "+1 512-555-0100", address: "1 Congress Ave, Austin, TX 78701" });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Audited brightsmile.test: read 4 pages.");
    expect(r.state.steps[1]!.summary).toBe("Found 1 broken link on 1 page; 1 with a suggested replacement.");
    expect(r.state.steps[3]!.summary).toBe("Fixed 1 broken link on your climbOS landing pages; 1 live page waits for your approval to publish. 1 link needs you to pick a new address.");
    expect(await one(svc, "select status::text from public.site_audits where workspace_id = $1", [ws])).toEqual({ status: "done" });

    const brief = r.state.briefs[0]!;
    expect(brief.items[0]).toMatchObject({ what: "Point the link “Whitening offer” to /services/teeth-whitening", where: "/" });
    expect(brief.items.map((i) => i.what)).toContain("Replace (512) 555-0199 with +1 512-555-0100");

    const page = await one<{ href: string; live: string; approval: string }>(svc, "select data -> 'content' -> 0 -> 'props' ->> 'primaryHref' as href, published_data -> 'content' -> 0 -> 'props' ->> 'primaryHref' as live, publish_approval_id as approval from public.landing_pages where id = $1", [landing]);
    expect(page.href).toBe(`${ORIGIN}/services/teeth-whitening`);
    expect(page.live).toBe(`${ORIGIN}/whitening`);
    expect(await one(svc, "select status::text, kind from public.approvals where id = $1", [page.approval])).toEqual({ status: "pending", kind: "page.publish" });
    expect((await q<{ kind: string }>(svc, "select kind from public.playbook_run_items where run_id = $1 order by id", [run])).map((i) => i.kind)).toEqual(["page_edit", "fix_brief"]);

    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    expect(undone.r).toEqual({ undone: 2, kept: 0 });
    expect((await one<{ href: string }>(svc, "select data -> 'content' -> 0 -> 'props' ->> 'primaryHref' as href from public.landing_pages where id = $1", [landing])).href).toBe(`${ORIGIN}/whitening`);
    expect(await one(svc, "select status::text from public.approvals where id = $1", [page.approval])).toEqual({ status: "expired" });
    expect(await q(svc, "select 1 from public.playbook_page_backups where run_id = $1", [run])).toHaveLength(0);
  });

  it("undo keeps a page change that was already approved and published", async () => {
    const run = await plan("fix-broken-links-and-contact-details", { name: "Bright Smile Dental", phone: "+1 512-555-0100", maxAgeDays: 7 });
    const r = await start(run);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toMatch(/^Used your website audit from /);
    const appr = (await one<{ id: string }>(svc, "select publish_approval_id as id from public.landing_pages where id = $1", [landing])).id;
    await q({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    const undone = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    // The page_edit trigger keeps it; the totals count it as kept.
    expect(undone.r).toEqual({ undone: 1, kept: 1 });
    expect(await one(svc, "select state, note from public.playbook_run_items where run_id = $1 and kind = 'page_edit'", [run])).toEqual({ state: "kept", note: "Already published. Change it back in the page editor if you need to." });
    expect((await one<{ live: string }>(svc, "select published_data -> 'content' -> 0 -> 'props' ->> 'primaryHref' as live from public.landing_pages where id = $1", [landing])).live).toBe(`${ORIGIN}/services/teeth-whitening`);
  });

  it("rewrite-titles-for-searchers: without Search Console, AI titles from the crawl, one playbook_titles credit each from the reservation", async () => {
    const run = await plan("rewrite-titles-for-searchers", { pages: 2, fixLanding: "no" });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null]);
    expect(r.state.steps[2]!.summary).toBe("Wrote new titles and descriptions for 2 pages with AI.");
    expect(r.state.briefs[0]!.items[0]!.snippet).toContain("Title after (51 characters): Teeth whitening in Austin, TX | Bright Smile Dental");
    expect(await q(svc, "select feature, credits, status from public.ai_runs where playbook_run_id = $1", [run])).toEqual([1, 2].map(() => ({ feature: "playbook_titles", credits: 1, status: "succeeded" })));
    expect(await one(svc, "select reserved_credits, used_credits, refunded_credits from public.playbook_runs where id = $1", [run])).toEqual({ reserved_credits: 2, used_credits: 2, refunded_credits: 0 });
  });

  it("find-pages-losing-search-clicks: fails plainly without Search Console", async () => {
    const run = await plan("find-pages-losing-search-clicks", {});
    const r = await start(run);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("Connect Google Search Console first: it's the only place Google shares search clicks per page.");
  });

  it("find-pages-losing-search-clicks: reads every row page by page through the sealed connection, and reports why each page lost clicks", async () => {
    await q({ userId: owner }, "select public.save_connection($1, 'google', 'owner@gmail.test', 'owner@gmail.test', '{}', $2, $3::jsonb)", [ws, seal("google-refresh-token", KEY), JSON.stringify({ searchConsoleSites: ["sc-domain:brightsmile.test", "https://other.test/"] })]);
    scCalls.length = 0;
    const run = await plan("find-pages-losing-search-clicks", { minClicks: 5 });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null]);
    expect(r.state.steps[0]!.summary).toBe("Search clicks: 350 in the last 28 days, down 23.9% from 460. 2 pages lost clicks; the biggest drop is /services/teeth-whitening (-90).");
    // The current window needed two pages of 25,000 rows; nothing was cut off.
    expect(scCalls.filter((c) => c.dimensions[0] === "page" && c.startDate === CURRENT).map((c) => c.startRow)).toEqual([0, 25_000]);
    const [report, fixes] = r.state.briefs;
    expect(report!.kind).toBe("report");
    expect(report!.items.map((i) => i.what)).toEqual(["/services/teeth-whitening: 120 to 30 clicks (-75%)", "/contact: 60 to 20 clicks (-66.7%)"]);
    expect(fixes!.items[0]!.what).toBe("Rewrite the title and description so searchers see what they get for “teeth whitening austin”");
    expect(fixes!.items[1]!.what).toBe("Refresh the page so it answers “teeth whitening austin” more fully than before");
  });

  it("adds page_edit and playbook_titles while keeping every kind and feature other migrations added", async () => {
    const def = (name: string) => one<{ d: string }>(svc, "select pg_get_constraintdef(oid) as d from pg_constraint where conname = $1", [name]);
    const kinds = (await def("playbook_run_items_kind_check")).d;
    for (const k of ["list", "company", "outreach_batch", "fix_brief", "note", "journey", "journey_enrollments", "page_edit"]) expect(kinds).toContain(k);
    const features = (await def("ai_runs_feature_check")).d;
    for (const f of ["plan_explain", "playbook_plan", "playbook_draft", "playbook_titles"]) expect(features).toContain(f);
    expect(await one(svc, "select public.ai_feature_cost('playbook_titles') as t, public.ai_feature_cost('playbook_draft') as d")).toEqual({ t: 1, d: 1 });
  });

  it("picks the Search Console site chosen in Measure, else the one for the website, else the only one", () => {
    expect(pickSearchSite({ searchConsoleSite: "https://x.test/", searchConsoleSites: ["sc-domain:y.test"] }, "https://y.test")).toBe("https://x.test/");
    expect(pickSearchSite({ searchConsoleSites: ["https://other.test/", "https://www.y.test/"] }, "https://y.test")).toBe("https://www.y.test/");
    expect(pickSearchSite({ searchConsoleSites: ["https://other.test/"] }, "https://y.test")).toBe("https://other.test/");
    expect(pickSearchSite({ searchConsoleSites: ["https://a.test/", "https://b.test/"] }, "https://y.test")).toBeNull();
  });
});
