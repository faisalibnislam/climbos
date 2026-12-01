// The free public sources on the worker, end to end on PGlite
// (supabase/migrations/20261201100000_free_sources.sql and
// 20261201110000_more_free_sources.sql): enrichment saves the sources' signals
// once each with their state, the weekly intent watch runs dns, feeds,
// wayback, crtsh, gov_contracts, github and hackernews as detectors against
// the same state, keeps the DNS tools and GitHub languages on companies.tech,
// backs crt.sh off per company, and the platform switches turn sources off.
// Answers for the batch 2 sources are the recordings in
// packages/leads/src/fixtures/sources (no network).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { CompanyEnrichment, DnsResolver, SiteInfo, SourceFlags } from "../packages/leads/src";
import { fakeFetch, fixture } from "../packages/leads/src/test-helpers";
import { cdxUrl } from "../packages/leads/src/wayback";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { loadSourceFlags, loadSourceStates, workerSourceCache } from "../apps/worker/src/sources";
import { makeEnrichCompany, type EnrichOptions } from "../apps/worker/src/tasks/enrich-company";
import { CRTSH_DOWN_AFTER, makeIntentWatch, backoffWeeks } from "../apps/worker/src/tasks/intent-watch";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const noop = async () => ({ signals: [] });
const others = { sec: noop, companies_house: noop, npi: noop, news: noop };
const gaps = { sec: 0, companies_house: 0, npi: 0, news: 0, dns: 0, feeds: 0, wayback: 0, crtsh: 0, gov_contracts: 0, github: 0, hackernews: 0 };
const allOn = async (): Promise<SourceFlags> => ({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true, gov_contracts: true, github: true, hackernews: true });
const only = (...on: (keyof SourceFlags)[]) => async (): Promise<SourceFlags> => Object.fromEntries(Object.keys(await allOn()).map((k) => [k, on.includes(k as keyof SourceFlags)])) as SourceFlags;

/** Recorded answers for the batch 2 sources, routed on URL and body; anything else answers empty, never the network. */
function recordedFetch(opts: { crt?: (domain: string) => { status?: number; body?: string } } = {}) {
  const calls: string[] = [];
  const keywords: string[] = [];
  const res = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(href);
    const body = typeof init?.body === "string" ? init.body : "{}";
    calls.push(href);
    if (u.hostname === "crt.sh") {
      const r = opts.crt?.((u.searchParams.get("q") ?? "").replace(/^%\./, "")) ?? { body: "[]" };
      return res(r.body ?? "", r.status ?? 200);
    }
    if (href === "https://api.usaspending.gov/api/v2/recipient/") keywords.push(JSON.parse(body).keyword);
    if (href === "https://api.usaspending.gov/api/v2/recipient/") return res(JSON.parse(body).keyword === "Palantir Technologies" ? fixture("sources/usaspending-recipients-palantir-technologies.json") : '{"results":[]}');
    if (href === "https://api.usaspending.gov/api/v2/search/spending_by_award/")
      return res(fixture(JSON.parse(body).filters.award_type_codes.includes("A") ? "sources/usaspending-awards-palantir-contracts.json" : "sources/usaspending-awards-palantir-grants.json"));
    if (u.hostname === "www.contractsfinder.service.gov.uk") return res('{"hitCount":0,"noticeList":[]}');
    if (u.hostname === "api.github.com") {
      if (u.pathname === "/users/plausible") return res(fixture("sources/github-user-plausible.json"));
      if (u.pathname === "/users/plausible/repos") return res(fixture("sources/github-repos-plausible.json"));
      const links = JSON.parse(fixture("sources/github-contributors-plausible.json")) as Record<string, string>;
      const m = /^\/repos\/plausible\/([^/]+)\/contributors$/.exec(u.pathname);
      return m && links[m[1]!] ? res("[{}]", 200, { link: links[m[1]!]! }) : res("", 404);
    }
    if (u.hostname === "hn.algolia.com") {
      const tags = u.searchParams.get("tags") ?? "";
      if (tags === "story,author_whoishiring") return res(fixture("sources/hn-whoishiring.json"));
      if (tags === "comment,story_50338728" && u.searchParams.get("query") === "livekit") return res(fixture("sources/hn-hiring-livekit.json"));
      if (tags === "story" && u.searchParams.get("query") === "livekit.io") return res(fixture("sources/hn-stories-livekit.io.json"));
      return res('{"hits":[]}');
    }
    return res("not found", 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls, keywords };
}
const signalsOf = (company: string) => svc<{ kind: string; reason: string; source: string; dedupe_key: string }>("select kind, reason, source, dedupe_key from public.company_signals where company_id = $1 order by source, reason", [company]);

const records = (spf: string): DnsResolver => ({
  resolveTxt: async () => [[spf], ["google-site-verification=abc"]],
  resolveMx: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }],
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
});

describe("switches and cache", () => {
  it("every source is on by default; a false platform setting turns one off", async () => {
    expect(await asService(loadSourceFlags)).toEqual({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true, gov_contracts: true, github: true, hackernews: true });
    await svc("update public.platform_settings set value = 'false' where key = 'source_wayback_machine'");
    expect((await asService(loadSourceFlags)).wayback).toBe(false);
    await svc("update public.platform_settings set value = 'true' where key = 'source_wayback_machine'");
  });

  it("keeps answers in worker_cache", async () => {
    const cache = workerSourceCache(workerDb());
    await cache.set("dns:v1:x.test", { txt: ["a"], mx: [] }, 60_000);
    expect(await cache.get("dns:v1:x.test")).toEqual({ txt: ["a"], mx: [] });
  });
});

describe("enrichment", () => {
  it("passes the switches and last state, saves each source's signals once and its state for the weekly watch", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Dns Co', 'https://dns.test', 'dns.test') returning id", [ws]))[0]!.id;
    const seen: EnrichOptions[] = [];
    const outcome = (): CompanyEnrichment => ({
      facts: { url: "https://dns.test/", title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [{ name: "HubSpot", category: "CRM", source: "dns" }], contactPage: null, address: null },
      pattern: null,
      companyEmail: null,
      people: [],
      // enrichCompanyPeople puts the sources' log after its own steps.
      log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 1 }, { source: "dns", ok: true, fields: ["tech"], confidence: null, costCredits: 0, ms: 2, note: "Their DNS records show HubSpot." }],
      costCredits: 0,
      sources: {
        log: [{ source: "dns", ok: true, fields: ["tech"], confidence: null, costCredits: 0, ms: 2, note: "Their DNS records show HubSpot." }],
        signals: [{ kind: "tool_change", title: "Started using HubSpot (found in their DNS records)", reason: "Started using HubSpot (CRM)", detail: {}, source: "dns", dedupeKey: "dns:start:hubspot:2026-12-01" }],
        states: { dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } },
        dnsTools: [{ name: "HubSpot", category: "CRM", group: "crm", evidence: "SPF include:x.hubspotemail.net" }],
      },
    });
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 0, enrich: async (_c, o) => (seen.push(o), outcome()) });
    const enqueue = async () => (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'enrich_company', $2::jsonb) as id", [ws, JSON.stringify({ company_id: company })])).rows[0]!.id));
    await task({ request_id: await enqueue(), workspace_id: ws }, ctx);
    expect(seen[0]!.sources).toMatchObject({ enabled: { dns: true, phones: true, feeds: true, wayback: true, crtsh: true, gov_contracts: true, github: true, hackernews: true }, prev: {} });
    expect(await signalsOf(company)).toEqual([{ kind: "tool_change", reason: "Started using HubSpot (CRM)", source: "dns", dedupe_key: "dns:start:hubspot:2026-12-01" }]);
    expect(await asService((q) => loadSourceStates(q, ws, company))).toEqual({ dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } });
    expect((await svc<{ tech: unknown }>("select tech from public.companies where id = $1", [company]))[0]!.tech).toEqual([{ name: "HubSpot", category: "CRM", source: "dns" }]);
    const log = await svc<{ source: string; note: string }>("select source, note from public.enrichment_log where company_id = $1 order by id", [company]);
    expect(log.map((l) => l.source)).toEqual(["website", "dns"]);
    // Enriched again: the same event isn't saved twice, and the last state is handed in.
    await task({ request_id: await enqueue(), workspace_id: ws }, ctx);
    expect(await signalsOf(company)).toHaveLength(1);
    expect(seen[1]!.sources!.prev).toEqual({ dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } });
  });
});

describe("weekly intent watch", () => {
  it("runs the four sources as detectors, keeps DNS tools on companies.tech, and signals what changed", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Watch Co', 'https://watch.test', 'watch.test') returning id", [ws]))[0]!.id;
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Watch deal', $2)", [ws, company]);
    const now = Date.now();
    const crt = "https://crt.sh/?q=%25.watch.test&output=json&exclude=expired&deduplicate=Y";
    const recent = new Date(now - 5 * 86_400_000).toISOString().slice(0, 19);
    // The company enriched above is watched too (its signal made it warm): crt.sh knows nothing about it.
    const empty = { body: "[]", headers: { "content-type": "application/json" } };
    const { fetch, calls } = fakeFetch({
      "https://crt.sh/?q=%25.dns.test&output=json&exclude=expired&deduplicate=Y": empty,
      [crt]: { body: JSON.stringify([{ common_name: "app.watch.test", name_value: "app.watch.test\nwww.watch.test", not_before: "2025-01-01T00:00:00" }]), headers: { "content-type": "application/json" } },
      "https://watch.test/blog/feed/": { body: fixture("sources/feed-rss.xml"), headers: { "content-type": "application/rss+xml" } },
      [cdxUrl("https://watch.test/pricing", now)]: () => ({ body: '[["timestamp","digest","statuscode"]]', headers: { "content-type": "application/json" } }),
    });
    let spf = "v=spf1 include:servers.mcsv.net ~all";
    const flags = async (): Promise<SourceFlags> => ({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true });
    const task = () =>
      makeIntentWatch({
        db: workerDb(),
        detect: others,
        gaps,
        companiesHouseKey: async () => null,
        sources: {
          fetch,
          resolver: { resolveTxt: (d) => records(spf).resolveTxt(d), resolveMx: (d) => records(spf).resolveMx(d) },
          flags,
          site: async () => ({ domain: "watch.test", homeUrl: "https://watch.test/", feeds: ["https://watch.test/blog/feed/"], pages: { pricing: "https://watch.test/pricing" }, teamPeopleNow: null }),
          crtshRetries: 0,
        },
      })({}, ctx);
    await task();
    const checks = await svc<{ detector: string; error: string | null }>("select detector, error from public.company_intent_checks where company_id = $1 order by detector", [company]);
    expect(checks.map((c) => [c.detector, c.error])).toEqual(expect.arrayContaining([["crtsh", null], ["dns", null], ["feeds", null], ["wayback", null]]));
    // DNS: a baseline (no signal), and its tools listed on the company.
    const tech = (await svc<{ tech: { name: string; source?: string }[] }>("select tech from public.companies where id = $1", [company]))[0]!.tech;
    expect(tech.filter((t) => t.source === "dns").map((t) => t.name)).toEqual(["Google Search Console", "Google Workspace", "Mailchimp"]);
    expect((await signalsOf(company)).filter((s) => s.source === "dns")).toEqual([]);
    // crt.sh's first look: app. was first certified long ago, so it's known, not new.
    expect((await signalsOf(company)).filter((s) => s.source === "crtsh")).toEqual([]);
    expect(calls.filter((c) => c.url === crt)).toHaveLength(1);

    // A week later: Salesforce in the SPF, Mailchimp gone, a new shop subdomain.
    spf = "v=spf1 include:_spf.salesforce.com ~all";
    await svc("delete from public.worker_cache");
    const crtRoute = { body: JSON.stringify([{ common_name: "app.watch.test", name_value: "app.watch.test", not_before: "2025-01-01T00:00:00" }, { common_name: "shop.watch.test", name_value: "shop.watch.test", not_before: recent }]), headers: { "content-type": "application/json" } };
    const again = fakeFetch({ [crt]: crtRoute, "https://crt.sh/?q=%25.dns.test&output=json&exclude=expired&deduplicate=Y": empty });
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = $1", [company]);
    await makeIntentWatch({
      db: workerDb(),
      detect: others,
      gaps,
      companiesHouseKey: async () => null,
      sources: { fetch: again.fetch, resolver: { resolveTxt: (d) => records(spf).resolveTxt(d), resolveMx: (d) => records(spf).resolveMx(d) }, flags: async () => ({ dns: true, phones: true, feeds: false, wayback: false, crtsh: true }), crtshRetries: 0 },
    })({}, ctx);
    const after = await signalsOf(company);
    expect(after.filter((s) => s.source !== "rss").map((s) => [s.source, s.reason])).toEqual([
      ["crtsh", "New subdomain: shop.watch.test"],
      ["dns", "Started using Salesforce (CRM)"],
      ["dns", "Stopped using Mailchimp"],
    ]);
    const tech2 = (await svc<{ tech: { name: string; source?: string }[] }>("select tech from public.companies where id = $1", [company]))[0]!.tech;
    expect(tech2.filter((t) => t.source === "dns").map((t) => t.name)).toEqual(["Google Search Console", "Google Workspace", "Salesforce"]);
  });

  it("without the sources set up (tests, older callers) the four detectors don't run", async () => {
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days'");
    const before = await svc<{ n: number }>("select count(*)::int as n from public.company_intent_checks where detector = 'dns' and checked_at > now() - interval '1 day'");
    await makeIntentWatch({ db: workerDb(), detect: others, gaps, companiesHouseKey: async () => null })({}, ctx);
    const after = await svc<{ n: number }>("select count(*)::int as n from public.company_intent_checks where detector = 'dns' and checked_at > now() - interval '1 day'");
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("runs government awards, GitHub and Hacker News: budget and hiring signals once, GitHub languages on companies.tech", async () => {
    // Every company watched so far is left out of this run.
    await svc("update public.company_intent_checks set checked_at = now()");
    const add = async (name: string, website: string, country: string | null) => {
      const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain, country) values ($1, $2, $3, $4, $5) returning id", [ws, name, `https://${website}`, website, country]))[0]!.id;
      await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
      return id;
    };
    const palantir = await add("Palantir Technologies", "palantir.test", "US");
    const plausible = await add("Plausible Analytics", "plausible.io", "EE");
    const livekit = await add("LiveKit", "livekit.io", "US");
    const sites: Record<string, Partial<SiteInfo>> = { "https://plausible.io": { githubLinks: ["https://github.com/plausible/analytics", "https://github.com/plausible"] } };
    const { fetch, keywords } = recordedFetch();
    const watch = () =>
      makeIntentWatch({
        db: workerDb(),
        detect: others,
        gaps,
        now: () => Date.parse("2026-12-01T12:00:00Z"),
        companiesHouseKey: async () => null,
        sources: { fetch, flags: only("gov_contracts", "github", "hackernews"), site: async (w) => ({ domain: new URL(w).hostname, homeUrl: `${w}/`, pages: {}, ...sites[w] }) },
      })({}, ctx);
    await watch();
    const checks = await svc<{ company_id: string; detector: string; error: string | null }>(
      "select company_id, detector, error from public.company_intent_checks where company_id = any($1::uuid[]) order by detector",
      [[palantir, plausible, livekit]],
    );
    expect(checks.filter((c) => c.error)).toEqual([]);
    expect(checks.filter((c) => c.company_id === livekit && ["github", "gov_contracts", "hackernews"].includes(c.detector))).toHaveLength(3);
    // Government awards: the newest three of the last 90 days, as budget signals naming the amount and agency.
    const budget = (await signalsOf(palantir)).filter((s) => s.kind === "budget");
    expect(budget.map((s) => s.source)).toEqual(["usaspending", "usaspending", "usaspending"]);
    expect(budget.map((s) => s.reason).sort()).toEqual(["Won a $32.1M government contract", "Won a $4.9M government contract", "Won a $7.3M government contract"]);
    // Plausible is in Estonia: no government awards are looked up for it.
    expect(keywords).toEqual(expect.arrayContaining(["Palantir Technologies", "LiveKit"]));
    expect(keywords).not.toContain("Plausible Analytics");
    // GitHub: the languages join tech with the source github; the account's state is kept.
    const tech = (await svc<{ tech: { name: string; source?: string }[] | null }>("select tech from public.companies where id = $1", [plausible]))[0]!.tech ?? [];
    expect(tech.filter((t) => t.source === "github").map((t) => t.name)[0]).toBe("Elixir");
    const ghState = (await svc<{ state: { login: string; active_30d: number } }>("select state from public.company_intent_checks where company_id = $1 and detector = 'github'", [plausible]))[0]!.state;
    expect(ghState).toMatchObject({ login: "plausible", active_30d: 7 });
    // Hacker News: LiveKit's November "Who is hiring?" post.
    expect((await signalsOf(livekit)).map((s) => [s.kind, s.source, s.dedupe_key])).toEqual([["hiring", "hackernews", "hackernews:50433727"]]);

    // A week later nothing new: no signal twice.
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = any($1::uuid[])", [[palantir, plausible, livekit]]);
    await watch();
    expect((await signalsOf(palantir)).filter((s) => s.kind === "budget")).toHaveLength(3);
    expect(await signalsOf(livekit)).toHaveLength(1);
  });

  it("crt.sh failing for one company backs that company off and carries on; failing for every company stops", async () => {
    await svc("update public.company_intent_checks set checked_at = now()");
    const add = async (name: string) => {
      const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, $2, $3, $4) returning id", [ws, name, `https://${name}.test`, `${name}.test`]))[0]!.id;
      await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
      return id;
    };
    const slow = await add("slowcrt");
    const fine = await add("finecrt");
    const state = async (id: string) => (await svc<{ state: Record<string, unknown>; error: string | null }>("select state, error from public.company_intent_checks where company_id = $1 and detector = 'crtsh'", [id]))[0]!;
    const run = (crt: (d: string) => { status?: number; body?: string }) => {
      const f = recordedFetch({ crt });
      return {
        calls: f.calls,
        go: () => makeIntentWatch({ db: workerDb(), detect: others, gaps, companiesHouseKey: async () => null, sources: { fetch: f.fetch, flags: only("crtsh"), crtshRetries: 0 } })({}, ctx),
      };
    };
    const okBody = JSON.stringify([{ common_name: "app.finecrt.test", name_value: "app.finecrt.test", not_before: "2025-01-01T00:00:00" }]);
    const crt502 = (d: string) => (d === "slowcrt.test" ? { status: 502, body: "Bad Gateway" } : { body: okBody });
    const r1 = run(crt502);
    await r1.go();
    // The 502 for one company didn't stop the detector: the next company was checked.
    expect(await state(fine)).toMatchObject({ error: null, state: { names: ["app.finecrt.test"] } });
    expect(await state(slow)).toMatchObject({ error: "crt.sh is busy (502).", state: { failures: 1 } });
    // Failing again (a week on): skipped for two weeks, then for four.
    const again = async () => {
      await svc("delete from public.worker_cache");
      await svc("update public.company_intent_checks set checked_at = now() - interval '7 days', state = state - 'retry_after' where company_id = $1 and detector = 'crtsh'", [slow]);
      await run(crt502).go();
    };
    await again();
    const second = (await state(slow)).state;
    expect(second.failures).toBe(2);
    expect(Date.parse(String(second.retry_after)) - Date.now()).toBeGreaterThan(13 * 86_400_000);
    expect(backoffWeeks(1)).toBe(0);
    expect(backoffWeeks(3)).toBe(4);
    expect(backoffWeeks(9)).toBe(8);
    // While backed off it isn't asked at all.
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = $1 and detector = 'crtsh'", [slow]);
    const r3 = run(crt502);
    await r3.go();
    expect(r3.calls.filter((c) => c.includes("slowcrt"))).toEqual([]);
    expect((await state(slow)).state.failures).toBe(2);

    // crt.sh down for everyone: it stops after CRTSH_DOWN_AFTER companies in a row.
    for (let i = 0; i < CRTSH_DOWN_AFTER + 2; i++) await add(`down${i}`);
    await svc("delete from public.worker_cache");
    const down = run(() => ({ status: 503, body: "" }));
    await down.go();
    expect(down.calls.filter((c) => c.includes("crt.sh"))).toHaveLength(CRTSH_DOWN_AFTER);
  });
});
