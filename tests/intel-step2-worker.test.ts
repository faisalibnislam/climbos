// Intelligence step 2 on the worker, end to end on PGlite: the daily tender and mention
// watches, and the weekly intent watch's financials, team_page and compliance detectors and
// DNS history. Source answers are the recordings in packages/leads/src/fixtures/intel (no
// network); Serper answers are constructed below (paid per query, so not recorded).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { fixture } from "../packages/leads/src/test-helpers";
import { createWebSearch, memorySearchCache, type SiteInfo } from "../packages/leads/src";
import { samSearchUrl, secConceptUrl, teamExecs } from "../packages/leads/src/intel-sources";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { ALL_INTEL_ON, cappedSearchMeter, mentionSearchesLeft, recordDnsHistory } from "../apps/worker/src/intel-sources";
import { makeTenderWatch, tenderFrom } from "../apps/worker/src/tasks/tender-watch";
import { makeMentionWatch } from "../apps/worker/src/tasks/mention-watch";
import { makeIntentWatch } from "../apps/worker/src/tasks/intent-watch";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const NOW = Date.parse("2026-11-26T08:00:00Z");
const res = (body: string, status = 200, type = "application/json") => new Response(body, { status, headers: { "content-type": type } });
const urlOf = (input: string | URL | Request) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const addCompany = async (name: string, extra: Record<string, unknown> = {}) => {
  const cols = ["workspace_id", "name", ...Object.keys(extra)];
  const vals = [ws, name, ...Object.values(extra).map((v) => (typeof v === "object" && v !== null ? JSON.stringify(v) : v))];
  const id = (await svc<{ id: string }>(`insert into public.companies (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals))[0]!.id;
  await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
  return id;
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await as(db, { userId: owner }, (tx) => tx.query("select public.save_intent_settings($1, '{}', '{}', $2, true)", [ws, ["information systems", "bookkeeping"]]));
}, 120_000);

describe("tender watch", () => {
  it("reads every source once, keeps matching notices only, signals a tracked buyer, and is safe to rerun", async () => {
    const council = await addCompany("Shetland Islands Council");
    const from = tenderFrom({}, NOW);
    const fts = `https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages?stages=tender&limit=100&updatedFrom=${encodeURIComponent(from.slice(0, 19))}`;
    const sam = samSearchUrl("sam-test-key", from, new Date(NOW).toISOString(), 0);
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = urlOf(input);
      calls.push(url);
      if (url === "https://api.ted.europa.eu/v3/notices/search") {
        expect(JSON.parse(String(init?.body)).query).toContain('FT~"information systems"');
        return res(fixture("intel/ted-search-software-2026-11-24.json"));
      }
      if (url === fts) return res(fixture("intel/find-a-tender-tender-2026-11-25-contacts-redacted.json"));
      if (url === "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json") return res(fixture("intel/contracts-finder-open-software.json"));
      if (url === sam) return res(fixture("intel/sam-gov-docs-example-1-contacts-redacted.json"));
      return res("not found", 404, "text/plain");
    }) as typeof globalThis.fetch;
    const task = makeTenderWatch({ db: workerDb(), fetch, sleep: async () => {}, now: () => NOW, flags: async () => ALL_INTEL_ON, samGovKey: async () => "sam-test-key" });
    await task({}, ctx);
    expect(calls.filter((c) => c.startsWith("https://api.sam.gov/"))).toHaveLength(1);
    const tenders = await svc<{ source: string; notice_id: string; reason: string; company_id: string | null; score: number }>(
      "select t.source, t.notice_id, m.reason, m.company_id, m.score from public.tenders t join public.tender_matches m on m.tender_id = t.id order by t.source, t.notice_id",
    );
    // TED's Finnish notice says "information systems" in its English title, Contracts Finder's ICT notice in its
    // description; the Shetland tender's buyer is tracked. Nothing else matched, so nothing else was stored
    // (the SAM.gov example is an award notice).
    expect(tenders.map((t) => [t.source, t.notice_id, t.company_id === council])).toEqual([
      ["contracts_finder", "4a7d783d-4cb2-48fc-9742-b0aab88bf78b", false],
      ["find_a_tender", "111450-2026", true],
      ["ted", "814260-2026", false],
    ]);
    expect((await svc("select 1 from public.tenders")).length).toBe(3);
    const signals = await svc<{ kind: string; source: string; dedupe_key: string }>("select kind, source, dedupe_key from public.company_signals where company_id = $1", [council]);
    expect(signals).toEqual([{ kind: "tender", source: "find_a_tender", dedupe_key: "tender:find_a_tender:111450-2026" }]);
    const status = await svc<{ source: string; last_error: string | null; usage: { requests: number; kept: number }; cursor: { since: string } }>("select source, last_error, usage, cursor from public.intel_source_status order by source");
    expect(status.map((s) => [s.source, s.last_error, s.usage.requests, s.cursor.since])).toEqual([
      ["contracts_finder", null, 1, new Date(NOW).toISOString()],
      ["find_a_tender", null, 1, new Date(NOW).toISOString()],
      ["sam_gov", null, 1, new Date(NOW).toISOString()],
      ["ted", null, 1, new Date(NOW).toISOString()],
    ]);
    // The team saves one; a rerun (later, from the cursor) keeps that status and adds nothing twice.
    const ted = (await svc<{ id: string }>("select id from public.tenders where source = 'ted'"))[0]!.id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_tender_status($1, $2, 'saved')", [ws, ted]));
    const later = NOW + 86_400_000;
    const fts2 = `https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages?stages=tender&limit=100&updatedFrom=${encodeURIComponent(new Date(NOW - 2 * 3_600_000).toISOString().slice(0, 19))}`;
    const again = (async (input: string | URL | Request, init?: RequestInit) => (urlOf(input) === fts2 ? res(fixture("intel/find-a-tender-tender-2026-11-25-contacts-redacted.json")) : fetch(input, init))) as typeof globalThis.fetch;
    await makeTenderWatch({ db: workerDb(), fetch: again, sleep: async () => {}, now: () => later, flags: async () => ({ ...ALL_INTEL_ON, sam_gov: false }), samGovKey: async () => null })({}, ctx);
    expect((await svc("select 1 from public.tender_matches")).length).toBe(3);
    expect((await svc<{ status: string }>("select status from public.tender_matches where tender_id = $1", [ted]))[0]!.status).toBe("saved");
    expect(await svc("select 1 from public.company_signals where kind = 'tender'")).toHaveLength(1);
  });

  it("a failing source keeps its cursor and the others carry on", async () => {
    const before = (await svc<{ cursor: { since: string } }>("select cursor from public.intel_source_status where source = 'ted'"))[0]!.cursor;
    const down = (async (input: string | URL | Request) => (urlOf(input).includes("ted.europa.eu") ? res("busy", 503, "text/plain") : res('{"releases":[],"noticeList":[]}'))) as typeof globalThis.fetch;
    await makeTenderWatch({ db: workerDb(), fetch: down, sleep: async () => {}, now: () => NOW + 2 * 86_400_000, flags: async () => ({ ...ALL_INTEL_ON, sam_gov: false }) })({}, ctx);
    const ted = (await svc<{ cursor: { since: string }; last_error: string; usage: { retries: number } }>("select cursor, last_error, usage from public.intel_source_status where source = 'ted'"))[0]!;
    expect(ted.cursor).toEqual(before);
    expect(ted.last_error).toMatch(/TED answered 503|TED/);
    expect(ted.usage.retries).toBe(2);
    expect((await svc<{ last_error: string | null }>("select last_error from public.intel_source_status where source = 'find_a_tender'"))[0]!.last_error).toBeNull();
  });
});

describe("mention watch: Serper queries capped per workspace per day, cached", () => {
  it("stops at the daily cap without marking the company checked, then finishes it from the cache", async () => {
    const company = await addCompany("Acme Robotics");
    await svc("insert into public.seo_competitors (workspace_id, domain) values ($1, 'xero.com')", [ws]);
    await svc("insert into public.lead_settings (workspace_id, mention_searches_daily_cap) values ($1, 6) on conflict (workspace_id) do update set mention_searches_daily_cap = 6", [ws]);
    // Only this company is due (the others were looked at today).
    await svc("insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at) select id, workspace_id, 'social', now() from public.companies where id <> $1", [company]);
    const asked: string[] = [];
    // Constructed Serper answers (Google results), by query.
    const serper = (async (input: string | URL | Request, init?: RequestInit) => {
      const q = JSON.parse(String(init?.body)).q as string;
      asked.push(q);
      if (urlOf(input) === "https://google.serper.dev/news") return res(JSON.stringify({ news: [{ title: "Acme Robotics names new CEO", link: "https://news.example.com/acme-ceo", snippet: "", date: "3 days ago", source: "Example News" }] }));
      if (q.includes("alternative to xero")) return res(JSON.stringify({ organic: [{ title: "Moving away from Xero", link: "https://www.reddit.com/r/smallbusiness/comments/x1/", snippet: "switching from Xero, what do you use?", date: "5 days ago" }] }));
      if (q.startsWith('site:reddit.com "Acme Robotics"')) return res(JSON.stringify({ organic: [{ title: "Acme Robotics support is terrible", link: "https://www.reddit.com/r/robotics/comments/abc/", snippet: "Acme Robotics arm broke", date: "2 days ago" }] }));
      return res(JSON.stringify({ organic: [] }));
    }) as typeof globalThis.fetch;
    const cache = memorySearchCache();
    const task = () =>
      makeMentionWatch({
        db: workerDb(),
        socialOn: async () => true,
        searchKeys: async () => ({ serper: "serper-test-key" }),
        searchService: (keys, w) => createWebSearch({ keys, cache, meter: cappedSearchMeter(workerDb(), w), fetch: serper }),
        now: () => Date.now(),
      })({}, ctx);
    await task();
    const used = async () => (await svc<{ n: number }>("select count(*)::int n from public.web_search_usage where workspace_id = $1 and purpose = 'mentions'", [ws]))[0]!.n;
    // 5 topic searches (switching from xero; asking for bookkeeping or information systems, on Reddit and LinkedIn), then one of the company's four: 6 in all.
    expect(await used()).toBe(6);
    expect(await asService((q) => mentionSearchesLeft(q, ws))).toBe(0);
    expect((await svc<{ kind: string; topic: string }>("select kind, topic from public.market_mentions where workspace_id = $1", [ws])).map((m) => [m.kind, m.topic])).toEqual([["switching", "xero"]]);
    expect(await svc("select 1 from public.company_intent_checks where company_id = $1 and detector = 'social'", [company])).toEqual([]);
    // More room tomorrow (here: a higher cap): the topics come from the cache, the company finishes.
    await svc("update public.lead_settings set mention_searches_daily_cap = 20 where workspace_id = $1", [ws]);
    const before = asked.length;
    await task();
    expect(asked.length - before).toBe(4 - (6 - 5));
    expect(await used()).toBe(6 + 3);
    const signals = await svc<{ kind: string; source: string }>("select kind, source from public.company_signals where company_id = $1 order by kind", [company]);
    expect(signals).toEqual([{ kind: "leadership", source: "serper_news" }, { kind: "mention", source: "serper_reddit" }]);
    expect(await svc("select 1 from public.company_intent_checks where company_id = $1 and detector = 'social'", [company])).toHaveLength(1);
    // Once more: everything is checked or cached, nothing is paid for, nothing is added twice.
    await task();
    expect(await used()).toBe(9);
    expect(await svc("select 1 from public.market_mentions")).toHaveLength(1);
  });
});

describe("weekly intent watch: step 2 detectors", () => {
  const run = (extra: Parameters<typeof makeIntentWatch>[0]) => makeIntentWatch(extra)({}, ctx);
  const noop = async () => ({ signals: [] });
  const others = { sec: noop, companies_house: noop, npi: noop, news: noop, dns: noop, feeds: noop, wayback: noop, crtsh: noop, gov_contracts: noop, github: noop, hackernews: noop };

  it("financials: reported figures saved once per period, growth signalled once", async () => {
    const company = await addCompany("Palantir Technologies", { facts: { registry_ids: { value: { sec_edgar: "0001321655" }, source: "sec_edgar", at: "2026-11-01" } } });
    const routes: Record<string, () => Response> = {};
    for (const c of ["RevenueFromContractWithCustomerExcludingAssessedTax", "NetIncomeLoss", "Assets"]) routes[secConceptUrl("0001321655", c)] = () => res(fixture(`intel/sec-companyconcept-palantir-${c}.json`));
    const fetch = (async (input: string | URL | Request) => (routes[urlOf(input)] ?? (() => res("<Error/>", 404, "application/xml")))()) as typeof globalThis.fetch;
    const deps = { db: workerDb(), secUserAgent: "climbOS test admin@example.com", companiesHouseKey: async () => null, detect: { ...others, team_page: noop, compliance: noop }, intel: { fetch, flags: async () => ALL_INTEL_ON }, sleep: async () => {}, now: () => Date.parse("2026-12-01T00:00:00Z") };
    await run(deps);
    const figs = await svc<{ metric: string; n: number }>("select metric, count(*)::int n from public.company_financials where company_id = $1 group by metric order by metric", [company]);
    expect(figs.map((f) => f.metric)).toEqual(["net_income", "revenue", "total_assets"]);
    const sig = await svc<{ kind: string; title: string; source: string }>("select kind, title, source from public.company_signals where company_id = $1 and kind = 'financials'", [company]);
    expect(sig).toEqual([{ kind: "financials", title: "Revenue up 56% to $4.5B (FY ending 2025-12-31, SEC 10-K)", source: "sec_edgar" }]);
    // Next week: the same figures are updated in place, the signal isn't repeated.
    await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = $1", [company]);
    await run(deps);
    expect((await svc<{ n: number }>("select count(*)::int n from public.company_financials where company_id = $1", [company]))[0]!.n).toBe(figs.reduce((s, f) => s + f.n, 0));
    expect(await svc("select 1 from public.company_signals where company_id = $1 and kind = 'financials'", [company])).toHaveLength(1);
  });

  it("team_page and compliance: executives over time (no names stored), certifications and competitors", async () => {
    const company = await addCompany("Lattice Robotics", { website: "https://lattice.test", domain: "lattice.test" });
    let people = [{ name: "Ada Lovelace", role: "CEO" }, { name: "Grace Hopper", role: "CTO" }, { name: "Alan Turing", role: "Engineer" }];
    const site = async (): Promise<SiteInfo> => ({ domain: "lattice.test", homeUrl: "https://lattice.test/", pages: { team: "https://lattice.test/team" }, teamPeopleNow: people.length, teamExecs: teamExecs(people, "lattice.test") });
    const pages: Record<string, () => Response> = {
      "https://lattice.test/robots.txt": () => res("User-agent: *\nAllow: /\n", 200, "text/plain"),
      "https://lattice.test/": () => res('<html><body><p>ISO 27001 certified.</p><a href="https://xero.com/app">Xero</a></body></html>', 200, "text/html"),
      "https://lattice.test/.well-known/security.txt": () => res("Contact: mailto:security@lattice.test\n", 200, "text/plain"),
    };
    const fetch = (async (input: string | URL | Request) => (pages[urlOf(input)] ?? (() => res("not found", 404, "text/html")))()) as typeof globalThis.fetch;
    const deps = { db: workerDb(), companiesHouseKey: async () => null, detect: { ...others, financials: noop }, sources: { fetch, site, flags: async () => ({ dns: true, phones: true, feeds: true, wayback: true, crtsh: true, gov_contracts: true, github: true, hackernews: true }) }, intel: { flags: async () => ALL_INTEL_ON }, sleep: async () => {} };
    await run(deps);
    const kinds = async () => (await svc<{ kind: string; title: string }>("select kind, title from public.company_signals where company_id = $1 order by kind, title", [company])).map((s) => `${s.kind}: ${s.title}`);
    expect(await kinds()).toEqual(["competitor: Links to your competitor xero.com on their site", "compliance: States ISO 27001 on their site"]);
    const state = (await svc<{ state: unknown }>("select state from public.company_intent_checks where company_id = $1 and detector = 'team_page'", [company]))[0]!.state;
    expect(JSON.stringify(state)).not.toMatch(/Ada|Grace/);
    // A week later: a CFO joined, the CTO is gone (missing once, then twice).
    people = [{ name: "Ada Lovelace", role: "CEO" }, { name: "Katherine Johnson", role: "CFO" }];
    for (let i = 0; i < 2; i++) {
      await svc("update public.company_intent_checks set checked_at = now() - interval '7 days' where company_id = $1", [company]);
      await run(deps);
    }
    expect((await kinds()).filter((k) => k.startsWith("leadership"))).toEqual(["leadership: Chief Technology Officer no longer on their team page", "leadership: New Chief Financial Officer on their team page"]);
    expect((await kinds()).filter((k) => !k.startsWith("leadership"))).toHaveLength(2);
  });

  it("DNS tools keep their own history: removed after two readings without them", async () => {
    const company = await addCompany("Dns History Co");
    const tool = (name: string) => ({ name, category: "Email marketing", group: "email" as const, evidence: `SPF include for ${name}` });
    await asService((q) => recordDnsHistory(q, ws, company, [tool("Mailchimp"), tool("Klaviyo")], { records: 2 }));
    await asService((q) => recordDnsHistory(q, ws, company, [tool("Klaviyo")], { records: 2 }));
    // A lookup that found nothing at all changes nothing.
    await asService((q) => recordDnsHistory(q, ws, company, [], { records: 0 }));
    const mid = await svc<{ name: string; status: string; detected_by: string }>("select name, status, detected_by from public.company_tools where company_id = $1 order by name", [company]);
    expect(mid).toEqual([{ name: "Klaviyo", status: "active", detected_by: "dns" }, { name: "Mailchimp", status: "unconfirmed", detected_by: "dns" }]);
    await asService((q) => recordDnsHistory(q, ws, company, [tool("Klaviyo")], { records: 2 }));
    expect((await svc<{ status: string; evidence: string }>("select status, evidence from public.company_tools where company_id = $1 and name = 'Mailchimp'", [company]))[0]).toEqual({ status: "removed", evidence: "DNS SPF include for Mailchimp" });
  });
});
