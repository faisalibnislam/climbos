import { describe, expect, it } from "vitest";
import { findCompanyWebsite, discoverCompaniesOnWeb } from "./web-discovery";
import { findLinkedInCompany, findLinkedInProfile } from "./profile-search";
import { detectNews } from "./signals-news";
import { fakeFetch } from "./test-helpers";
import {
  createWebSearch,
  memorySearchCache,
  parseDataForSeoKey,
  parseDataForSeoNews,
  parseDataForSeoOrganic,
  searchCacheKey,
  SearchBudgetError,
  type SearchMeter,
  type SearchPurpose,
} from "./web-search";

const DFS = "https://api.dataforseo.com/v3";
const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

// Shapes from https://docs.dataforseo.com/v3/serp/google/organic/live/regular/ and .../news/live/advanced/ (2026-11-30).
const organicTask = (items: unknown[]) => ({
  id: "11291707-1535-0139-0000-0b6f9a9b3c1d",
  status_code: 20000,
  status_message: "Ok.",
  cost: 0.002,
  result: [{ keyword: "q", type: "organic", se_domain: "google.com", location_code: 2840, language_code: "en", items_count: items.length, items }],
});
const organicItem = (title: string, url: string, description = "") => ({ type: "organic", rank_group: 1, rank_absolute: 1, domain: new URL(url).hostname, title, url, description, breadcrumb: url });
const envelope = (tasks: unknown[]) => ({ version: "0.1.20261130", status_code: 20000, status_message: "Ok.", time: "0.5 sec.", cost: 0.002, tasks_count: tasks.length, tasks_error: 0, tasks });

function meter(cap = 100) {
  const uses: { purpose: SearchPurpose; provider: string; mode: string }[] = [];
  const m: SearchMeter = {
    left: async () => cap - uses.length,
    record: async (u) => void uses.push({ purpose: u.purpose, provider: u.provider, mode: u.mode }),
  };
  return { m, uses };
}

describe("DataForSEO", () => {
  it("sends Google Organic live requests the documented way and reads organic items", async () => {
    const f = fakeFetch({
      [`${DFS}/serp/google/organic/live/regular`]: json(
        envelope([organicTask([organicItem("Acme Freight | Dallas", "https://acmefreight.com/", "Freight"), { type: "paid", title: "Ad", url: "https://ad.example/" }])]),
      ),
    });
    const s = createWebSearch({ keys: { dataforseo: { login: "me@x.com", password: "pw" } }, fetch: f.fetch });
    const r = await s.web("acme freight dallas", { purpose: "website" });
    expect(r).toEqual([{ title: "Acme Freight | Dallas", url: "https://acmefreight.com/", snippet: "Freight" }]);
    const call = f.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe(`Basic ${Buffer.from("me@x.com:pw").toString("base64")}`);
    expect(JSON.parse(call.body!)).toEqual([{ keyword: "acme freight dallas", location_code: 2840, language_code: "en", depth: 10 }]);
  });

  it("reads Google News items (news_search and top stories)", () => {
    const task = {
      status_code: 20000,
      result: [
        {
          items: [
            { type: "news_search", domain: "www.reuters.com", title: "Acme raises $20M", url: "https://www.reuters.com/a", snippet: "Acme raised", timestamp: "2026-11-28 10:00:00 +00:00" },
            { type: "top_stories", items: [{ type: "top_stories_element", source: "TechCrunch", domain: "techcrunch.com", title: "Acme opens Austin office", url: "https://techcrunch.com/b", date: "1 day ago", timestamp: "2026-11-29 09:00:00 +00:00" }] },
          ],
        },
      ],
    };
    expect(parseDataForSeoNews(task)).toEqual([
      { url: "https://www.reuters.com/a", title: "Acme raises $20M", seendate: "", domain: "www.reuters.com", snippet: "Acme raised", publisher: "www.reuters.com", at: "2026-11-28T10:00:00.000Z" },
      { url: "https://techcrunch.com/b", title: "Acme opens Austin office", seendate: "", domain: "techcrunch.com", snippet: "", publisher: "TechCrunch", at: "2026-11-29T09:00:00.000Z" },
    ]);
    expect(parseDataForSeoOrganic({ result: [{ items: [{ type: "organic", title: "x", url: "ftp://nope" }] }] })).toEqual([]);
  });

  it("reads the login as login:password or JSON", () => {
    expect(parseDataForSeoKey("me@x.com:p:w")).toEqual({ login: "me@x.com", password: "p:w" });
    expect(parseDataForSeoKey('{"login":"a","password":"b"}')).toEqual({ login: "a", password: "b" });
    expect(parseDataForSeoKey("nocolon")).toBeNull();
  });

  it("refuses with the admin console's wording when the login is wrong", async () => {
    const f = fakeFetch({ [`${DFS}/serp/google/organic/live/regular`]: json({ status_code: 40100, status_message: "You are not authorized" }) });
    const s = createWebSearch({ keys: { dataforseo: { login: "a", password: "b" } }, fetch: f.fetch });
    await expect(s.web("x", { purpose: "profile" })).rejects.toThrow(/DataForSEO login was refused/);
  });

  it("queues searches in the Standard queue when a job can wait, and later reads them from the cache", async () => {
    let polls = 0;
    const f = fakeFetch({
      [`${DFS}/serp/google/news/task_post`]: json(envelope([
        { id: "t-1", status_code: 20100, status_message: "Task Created.", data: { keyword: '"Acme"', tag: "0" } },
        { id: "t-2", status_code: 20100, status_message: "Task Created.", data: { keyword: '"Beta Ltd"', tag: "1" } },
      ])),
      [`${DFS}/serp/google/news/task_get/advanced/t-1`]: () => json(envelope([{ id: "t-1", status_code: 20000, result: [{ items: [{ type: "news_search", title: "Acme opens in Leeds", url: "https://news.example/a", domain: "news.example" }] }] }])),
      [`${DFS}/serp/google/news/task_get/advanced/t-2`]: () =>
        ++polls < 2 ? json(envelope([{ id: "t-2", status_code: 40602, status_message: "Task In Queue." }])) : json(envelope([{ id: "t-2", status_code: 20000, result: [{ items: [] }] }])),
    });
    const { m, uses } = meter();
    const cache = memorySearchCache();
    const s = createWebSearch({ keys: { dataforseo: { login: "a", password: "b" } }, fetch: f.fetch, cache, meter: m, sleep: async () => {} });
    const r = await s.prefetch("news", ['"Acme"', '"Beta Ltd"', '"Acme"'], { purpose: "news", pollMs: 0 });
    expect(r).toEqual({ queued: 2, ready: 2 });
    expect(uses).toEqual([
      { purpose: "news", provider: "dataforseo", mode: "queued" },
      { purpose: "news", provider: "dataforseo", mode: "queued" },
    ]);
    const before = f.calls.length;
    expect((await s.news('"Acme"')).map((a) => a.title)).toEqual(["Acme opens in Leeds"]);
    expect(f.calls.length).toBe(before); // from the cache: no live call, not metered again
    expect(uses).toHaveLength(2);
  });

  it("only queues when DataForSEO is the provider that would answer", async () => {
    const s = createWebSearch({ keys: { serper: "k", dataforseo: { login: "a", password: "b" } }, fetch: fakeFetch({}).fetch });
    expect(await s.prefetch("news", ["x"], { purpose: "news" })).toEqual({ queued: 0, ready: 0 });
  });
});

describe("the one search service", () => {
  const serperOk = (organic: unknown[]) => json({ organic });

  it("tries Serper, then Brave, then DataForSEO", async () => {
    const f = fakeFetch({
      "https://google.serper.dev/search": json({ message: "bad key" }, 403),
      "https://api.search.brave.com/res/v1/web/search?q=acme&count=10": json({}, 429),
      [`${DFS}/serp/google/organic/live/regular`]: json(envelope([organicTask([organicItem("Acme", "https://acme.com/")])])),
    });
    const { m, uses } = meter();
    const s = createWebSearch({ keys: { serper: "s", brave: "b", dataforseo: { login: "a", password: "b" } }, fetch: f.fetch, meter: m });
    expect(s.providers).toEqual(["serper", "brave", "dataforseo"]);
    expect(await s.web("acme", { purpose: "website" })).toEqual([{ title: "Acme", url: "https://acme.com/", snippet: "" }]);
    // Only the search that answered is metered (refused calls aren't charged).
    expect(uses).toEqual([{ purpose: "website", provider: "dataforseo", mode: "live" }]);
  });

  it("never pays twice: the cache answers the same query (any case or spacing) without a paid call", async () => {
    const f = fakeFetch({ "https://google.serper.dev/search": serperOk([{ title: "Acme", link: "https://acme.com/", snippet: "" }]) });
    const { m, uses } = meter();
    const cache = memorySearchCache();
    const s = createWebSearch({ keys: { serper: "k" }, fetch: f.fetch, cache, meter: m });
    await s.web('"Acme Ltd"  Leeds', { purpose: "website" });
    // Another workspace's service, same shared cache.
    const other = createWebSearch({ keys: { serper: "k" }, fetch: f.fetch, cache, meter: meter().m });
    expect(await other.web('"acme ltd" leeds', { purpose: "website" })).toEqual([{ title: "Acme", url: "https://acme.com/", snippet: "" }]);
    expect(f.calls).toHaveLength(1);
    expect(uses).toHaveLength(1);
    expect(searchCacheKey("web", "A  b")).toBe(searchCacheKey("web", "a b"));
    expect(searchCacheKey("web", "a b")).not.toBe(searchCacheKey("news", "a b"));
  });

  it("keeps news for a day and websites for 90 days", async () => {
    let now = Date.parse("2026-11-30T00:00:00Z");
    const f = fakeFetch({ "https://google.serper.dev/news": json({ news: [] }), "https://google.serper.dev/search": serperOk([]) });
    const cache = memorySearchCache(() => now);
    const s = createWebSearch({ keys: { serper: "k" }, fetch: f.fetch, cache, now: () => now });
    await s.news("acme");
    await s.web("acme", { purpose: "website" });
    now += 2 * 86_400_000;
    await s.news("acme");
    await s.web("acme", { purpose: "website" });
    expect(f.calls.map((c) => c.url)).toEqual(["https://google.serper.dev/news", "https://google.serper.dev/search", "https://google.serper.dev/news"]);
  });

  it("stops before paying when the month's searches are used up", async () => {
    const f = fakeFetch({});
    const s = createWebSearch({ keys: { serper: "k" }, fetch: f.fetch, meter: meter(0).m });
    await expect(s.web("x", { purpose: "profile" })).rejects.toBeInstanceOf(SearchBudgetError);
    expect(f.calls).toHaveLength(0);
  });

  it("meters every caller under its purpose: websites, LinkedIn, company pages, Find and news", async () => {
    const f = fakeFetch({
      "https://google.serper.dev/search": serperOk([
        { title: "Jane Doe - Owner - Acme | LinkedIn", link: "https://www.linkedin.com/in/jane-doe", snippet: "Acme" },
        { title: "Acme | LinkedIn", link: "https://www.linkedin.com/company/acme", snippet: "Acme" },
        { title: "Acme Dental", link: "https://acmedental.com/", snippet: "" },
      ]),
      "https://google.serper.dev/news": json({ news: [{ title: "Acme Dental opens second clinic", link: "https://news.example/x", source: "News", date: "2 days ago" }] }),
    });
    const { m, uses } = meter();
    const s = createWebSearch({ keys: { serper: "k" }, fetch: f.fetch, meter: m, cache: memorySearchCache() });
    await findCompanyWebsite({ name: "Acme Dental" }, s.forPurpose("website"));
    await findLinkedInProfile({ fullName: "Jane Doe", first: "Jane", last: "Doe" }, { name: "Acme", domain: "acme.com" }, s.forPurpose("profile"));
    await findLinkedInCompany({ name: "Acme", domain: "acme.com" }, s.forPurpose("company_page"));
    await discoverCompaniesOnWeb("dentist", "Leeds", s.forPurpose("discovery"));
    const news = s.newsSearch();
    await detectNews({ name: "Acme Dental", domain: "acmedental.com", city: null, address: null, postcode: null, country: null, cik: null }, { news });
    expect(news.source).toBe("serper_news");
    expect(uses.map((u) => u.purpose)).toEqual(["website", "profile", "company_page", "discovery", "news"]);
  });

  it("says so when no provider is set up", async () => {
    const s = createWebSearch({ keys: {} });
    expect(s.available).toBe(false);
    await expect(s.web("x", { purpose: "website" })).rejects.toThrow(/isn't set up/);
  });
});
