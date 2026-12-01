// The buying-intent detectors, on fixtures (no network): job boards
// (SmartRecruiters, Recruitee, Personio, Teamtailor; roles that mention the
// offer; surges; new cities), SEC filings, Companies House appointments, NPI
// registrations, GDELT news, and tools over time.
import { describe, expect, it } from "vitest";
import {
  detectAtsBoards,
  fetchJobs,
  hiringSignal,
  newCitySignals,
  parsePersonioXml,
  parseRecruitee,
  parseSmartRecruiters,
  parseTeamtailorRss,
  problemMatchSignals,
  summariseJobs,
  type HiringSummary,
} from "./hiring";
import { intentTerms, matchJobs, offeringsFrom, stem, termMatches } from "./intent/terms";
import type { FetchLike } from "./http";
import { articleMatch, classifyHeadline, detectNews, gdeltDate, GDELT_RETRY_MS, newsDate, newsQueryName, newsSignals, newsworthy, parseGdelt, type GdeltArticle } from "./signals-news";
import { detectSecSignals, directorAppointments, filerKey, money, npiExpansion, parseSecSearch, pickFiler, usStateOf, type SecHit } from "./signals-registers";
import { buildRules, compilePattern, detectTools, diffTools, toolSignals, type StoredTool } from "./tools";

const NOW = new Date("2026-11-30T12:00:00Z");
const AT = NOW.toISOString();

describe("more job boards", () => {
  it("spots SmartRecruiters, Recruitee, Personio and Teamtailor boards in a page", () => {
    const html = `
      <a href="https://jobs.smartrecruiters.com/AcmeCorp/744000">Jobs</a>
      <a href="https://acme.recruitee.com/o/engineer">Apply</a>
      <iframe src="https://acme-gmbh.jobs.personio.de/?language=en"></iframe>
      <a href="https://acme.teamtailor.com/jobs">Careers</a>
      <a href="https://www.teamtailor.com/">Powered by Teamtailor</a>
      <a href="https://app.recruitee.com/">login</a>`;
    expect(detectAtsBoards(html).map((b) => [b.provider, b.token, b.url])).toEqual([
      ["smartrecruiters", "AcmeCorp", "https://jobs.smartrecruiters.com/AcmeCorp"],
      ["recruitee", "acme", "https://acme.recruitee.com/"],
      ["personio", "acme-gmbh", "https://acme-gmbh.jobs.personio.de/"],
      ["teamtailor", "acme", "https://acme.teamtailor.com/jobs"],
    ]);
  });

  it("reads each provider's public feed", () => {
    expect(
      parseSmartRecruiters({ totalFound: 120, content: [{ name: "Sales Rep", department: { label: "Sales" }, location: { city: "Austin", region: "TX", country: "us" } }, { name: "" }] }),
    ).toEqual({ jobs: [{ title: "Sales Rep", department: "Sales", location: "Austin, TX, US" }], total: 120 });
    expect(parseRecruitee({ offers: [{ title: "Payroll Specialist", department: "Finance", location: "Amsterdam, Netherlands", description: "<p>Run our &amp; payroll</p>", status: "published" }, { title: "Draft", status: "draft" }] })).toEqual([
      { title: "Payroll Specialist", department: "Finance", location: "Amsterdam, Netherlands", text: "Run our & payroll" },
    ]);
    const xml = `<?xml version="1.0"?><workzag-jobs><position><id>1</id><office>Munich</office><department>Finance</department><name>Accountant (m/w/d)</name>
      <jobDescriptions><jobDescription><name>Tasks</name><value><![CDATA[<p>Bookkeeping and month-end close</p>]]></value></jobDescription></jobDescriptions></position></workzag-jobs>`;
    expect(parsePersonioXml(xml)).toEqual([{ title: "Accountant (m/w/d)", department: "Finance", location: "Munich", text: "Bookkeeping and month-end close" }]);
    const rss = `<rss version="2.0"><channel><item><title>Head of Sales</title><description>&lt;p&gt;Lead the team&lt;/p&gt;</description>
      <tt:locations><tt:location><tt:name>HQ</tt:name><tt:city>Stockholm</tt:city></tt:location></tt:locations><tt:department>Sales</tt:department></item></channel></rss>`;
    expect(parseTeamtailorRss(rss)).toEqual([{ title: "Head of Sales", department: "Sales", location: "Stockholm", text: "Lead the team" }]);
  });

  it("obeys robots.txt for the newer feeds and treats an empty SmartRecruiters answer as no board", async () => {
    const calls: string[] = [];
    const fetch = (async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ totalFound: 0, content: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;
    const board = { provider: "smartrecruiters" as const, token: "Acme", url: "x" };
    expect(await fetchJobs(board, { fetch, allowed: async () => false })).toBeNull();
    expect(calls).toEqual([]);
    expect(await fetchJobs(board, { fetch, allowed: async () => true })).toBeNull();
    expect(calls).toEqual(["https://api.smartrecruiters.com/v1/companies/Acme/postings?limit=100"]);
  });
});

const summary = (n: number, cities: string[] = ["London"], at = AT): HiringSummary => ({
  ...summariseJobs(
    Array.from({ length: n }, (_, i) => ({ title: `Role ${i}`, department: i % 3 === 0 ? "Engineering" : "Sales", location: cities[i % cities.length]! })),
    { provider: "greenhouse", token: "acme", url: "https://job-boards.greenhouse.io/acme" },
    at,
  ),
});

describe("hiring signals", () => {
  it("records reason, strength, date, source and a dedupe key; a surge is stronger", () => {
    const start = hiringSignal(null, summary(5));
    expect(start).toMatchObject({ kind: "hiring", reason: "Hiring 3 sales roles", strength: 0.7, eventAt: AT, source: "greenhouse", sourceUrl: "https://job-boards.greenhouse.io/acme" });
    expect(start!.dedupeKey).toBe("hiring:greenhouse:2026-11-30:5");
    expect(hiringSignal(summary(10), summary(13))).toMatchObject({ title: "Hiring more: 13 open roles, up from 10", strength: 0.7 });
    expect(hiringSignal(summary(10), summary(15))).toMatchObject({ title: "Hiring surge: 15 open roles, up from 10", strength: 0.8 });
    expect(hiringSignal(summary(10), summary(11))).toBeNull();
  });

  it("job posts in new cities are expansion; remote and known cities aren't", () => {
    const s = newCitySignals(summary(6, ["London"]), summary(6, ["London", "Austin", "Remote"]));
    expect(s.map((x) => [x.kind, x.reason, x.dedupeKey])).toEqual([["expansion", "Hiring in a new city: Austin", "jobs_city:austin"]]);
    expect(newCitySignals(null, summary(3, ["Austin"]))).toEqual([]);
  });

  it("roles that mention the workspace's offer", () => {
    const terms = intentTerms({ offerings: "Payroll and HR software for small businesses\nBookkeeping", keywords: ["sales training"] });
    expect(terms.map((t) => t.phrase)).toEqual(["sales training", "Payroll", "HR software", "Bookkeeping"]);
    const jobs = [
      { title: "Payroll Specialist", department: "Finance", text: null },
      { title: "Account Executive", department: "Sales", text: "You'll get great sales training from day one." },
      { title: "SDR", department: "Sales", text: "Sales training included." },
      { title: "Office Manager", department: "Ops", text: "Some bookkeeping." },
    ];
    const m = matchJobs(jobs, terms);
    expect(m.map((x) => [x.term, x.titles, x.inTitle])).toEqual([
      ["sales training", ["Account Executive", "SDR"], 0],
      ["Payroll", ["Payroll Specialist"], 1],
    ]);
    const signals = problemMatchSignals(m, summary(4));
    expect(signals.map((s) => [s.reason, s.strength])).toEqual([
      ["Hiring for Payroll: 1 role", 0.85],
      ["Hiring for sales training: 2 roles", 0.7],
    ]);
    expect(new Set(signals.map((s) => s.dedupeKey)).size).toBe(2);
  });

  it("terms: stems, offerings and whole words", () => {
    expect(stem("returns")).toBe("return");
    expect(stem("companies")).toBe("company");
    expect(offeringsFrom("We offer: tax returns, bookkeeping & payroll for restaurants")).toEqual(["tax returns", "bookkeeping", "payroll"]);
    const [t] = intentTerms({ keywords: ["tax returns"] });
    expect(termMatches(t!, "Tax Return Preparer")).toBe(true);
    expect(termMatches(t!, "Taxonomy returner")).toBe(false);
    expect(intentTerms({ keywords: ["it", "IT"] }).map((x) => x.phrase)).toEqual(["IT"]);
  });
});

// ---------------------------------------------------------------------------
// SEC
// ---------------------------------------------------------------------------

const hit = (over: Partial<{ adsh: string; ciks: string[]; form: string; file_date: string; display_names: string[]; biz_locations: string[]; biz_states: string[]; items: string[] }>) => ({
  _id: `${over.adsh ?? "0001628280-26-067168"}:doc.htm`,
  _source: { adsh: "0001628280-26-067168", ciks: ["0002130357"], form: "D", file_date: "2026-11-10", display_names: ["Acme Robotics, Inc.  (CIK 0002130357)"], biz_locations: ["Austin, TX"], biz_states: ["TX"], items: ["06B"], ...over },
});

describe("SEC filings", () => {
  it("parses search hits of any form", () => {
    const hits = parseSecSearch({ hits: { hits: [hit({}), hit({ form: "8-K", items: ["5.02", "9.01"] }), { _source: { adsh: "bad" } }] } });
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ cik: "0002130357", form: "D", name: "Acme Robotics, Inc.", ticker: null, cities: ["austin"], states: ["TX"] });
    expect(parseSecSearch({ hits: { hits: [hit({ display_names: ["Ocean Power Technologies, Inc.  (OPTT)  (CIK 0001378140)"] })] } })[0]!.ticker).toBe("OPTT");
    expect(() => parseSecSearch({ errorType: "x" })).toThrow(/error/);
  });

  it("matches a filer carefully: name and state, never a fund, no match beats a wrong one", () => {
    const tx = parseSecSearch({ hits: { hits: [hit({})] } });
    const two = parseSecSearch({ hits: { hits: [hit({}), hit({ ciks: ["0000000002"], adsh: "0000000002-26-000001", biz_states: ["CA"], biz_locations: ["San Jose, CA"] })] } });
    const company = { name: "Acme Robotics", address: "1 Main St, Austin, TX 78701" };
    expect(usStateOf(company)).toBe("TX");
    expect(pickFiler(company, tx)).toEqual({ cik: "0002130357", confidence: 0.8 });
    expect(pickFiler(company, two)).toEqual({ cik: "0002130357", confidence: 0.8 });
    expect(pickFiler({ name: "Acme Robotics", address: "Portland, OR 97201" }, two)).toBeNull();
    expect(pickFiler({ name: "Acme Robotics" }, two)).toBeNull(); // two filers, nothing to tell them apart
    expect(pickFiler({ name: "Acme Robotics" }, tx)).toEqual({ cik: "0002130357", confidence: 0.65 });
    expect(pickFiler({ name: "Acme" }, parseSecSearch({ hits: { hits: [hit({ display_names: ["Acme Inc (CIK 1)"] })] } }))).toBeNull(); // too short to trust alone
    expect(pickFiler({ name: "Acme Robotics", country: "United Kingdom" }, tx)).toBeNull();
    const fund = parseSecSearch({ hits: { hits: [hit({ items: ["06B", "3C", "3C.1"] })] } });
    expect(pickFiler(company, fund)).toBeNull();
    expect(pickFiler({ name: "Whatever", cik: "2130357" }, tx)).toEqual({ cik: "0002130357", confidence: 1 });
    expect(filerKey("Anthropic, PBC  (ANT)  (CIK 0002130357)")).toBe("anthropic");
  });

  it("turns filings into funding and leadership signals", async () => {
    const search = { hits: { hits: [hit({}), hit({ adsh: "0001628280-26-000009", form: "S-1", file_date: "2026-10-26", items: [] }), hit({ adsh: "0001628280-26-000010", form: "8-K", file_date: "2026-11-20", items: ["5.02", "9.01"] }), hit({ adsh: "0001628280-26-000011", form: "8-K", file_date: "2026-11-21", items: ["8.01"] })] } };
    const xml = `<edgarSubmission><primaryIssuer><entityName>Acme Robotics, Inc.</entityName><issuerAddress><city>AUSTIN</city><stateOrCountry>TX</stateOrCountry></issuerAddress><entityType>Corporation</entityType></primaryIssuer>
      <offeringData><industryGroup><industryGroupType>Other Technology</industryGroupType></industryGroup><typeOfFiling><newOrAmendment><isAmendment>false</isAmendment></newOrAmendment><dateOfFirstSale><value>2026-11-01</value></dateOfFirstSale></typeOfFiling>
      <offeringSalesAmounts><totalOfferingAmount>10000000</totalOfferingAmount><totalAmountSold>5000000</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;
    const urls: string[] = [];
    const fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
      urls.push(String(url));
      expect(new Headers(init?.headers).get("user-agent")).toBe("climbOS test admin@example.com");
      const body = String(url).includes("efts.sec.gov") ? JSON.stringify(search) : xml;
      return new Response(body, { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const r = await detectSecSignals({ name: "Acme Robotics", address: "Austin, TX 78701" }, { userAgent: "climbOS test admin@example.com", fetch, now: () => NOW });
    expect(r.cik).toBe("0002130357");
    expect(r.signals.map((s) => [s.kind, s.reason, s.eventAt?.slice(0, 10), s.dedupeKey])).toEqual([
      ["funding", "Raised $5M", "2026-11-10", "form_d:0001628280-26-067168"],
      ["funding", "Filed to go public (S-1)", "2026-10-26", "s1:0002130357"],
      ["leadership", "Leadership change (SEC 8-K)", "2026-11-20", "8k_502:0001628280-26-000010"],
    ]);
    expect(r.signals[0]!.sourceUrl).toBe("https://www.sec.gov/Archives/edgar/data/2130357/000162828026067168/0001628280-26-067168-index.htm");
    expect(urls[0]).toContain("q=%22Acme+Robotics%22");
    expect(urls[0]).toContain("forms=D%2CS-1%2C8-K");
  });

  it("formats money briefly", () => {
    expect([money(5_000_000), money(1_250_000), money(750_000), money(2_500_000_000), money(12_400_000)]).toEqual(["$5M", "$1.3M", "$750K", "$2.5B", "$12M"]);
  });
});

describe("Companies House appointments", () => {
  it("keeps only the date and how many: no names", () => {
    const body = {
      items: [
        { name: "SMITH, Jane", officer_role: "director", appointed_on: "2026-11-02" },
        { name: "DOE, John", officer_role: "director", appointed_on: "2026-11-02" },
        { name: "OLD, Person", officer_role: "director", appointed_on: "2020-01-01" },
        { name: "GONE, Person", officer_role: "director", appointed_on: "2026-10-01", resigned_on: "2026-11-01" },
        { name: "SEC, Person", officer_role: "secretary", appointed_on: "2026-11-05" },
      ],
    };
    const s = directorAppointments(body, "01234567", NOW);
    expect(s.map((x) => [x.reason, x.eventAt, x.dedupeKey])).toEqual([["2 new directors appointed", "2026-11-02T00:00:00Z", "ch_director:2026-11-02"]]);
    expect(JSON.stringify(s)).not.toMatch(/SMITH|Jane|DOE|John/i);
    expect(s[0]!.sourceUrl).toBe("https://find-and-update.company-information.service.gov.uk/company/01234567/officers");
  });
});

describe("NPI registrations", () => {
  it("new locations under the same name, in cities the company isn't known in", () => {
    const body = JSON.stringify({
      results: [
        { number: "1234567890", enumeration_type: "NPI-2", basic: { organization_name: "BRIGHT SMILE DENTAL PLLC", status: "A", enumeration_date: "2026-10-15" }, addresses: [{ address_purpose: "LOCATION", city: "ROUND ROCK", state: "TX", postal_code: "78664", country_code: "US" }], taxonomies: [{ desc: "Dentist", primary: true }] },
        { number: "1234567891", enumeration_type: "NPI-2", basic: { organization_name: "BRIGHT SMILE DENTAL PLLC", status: "A", enumeration_date: "2026-10-15" }, addresses: [{ address_purpose: "LOCATION", city: "AUSTIN", state: "TX", postal_code: "78701", country_code: "US" }] },
        { number: "1234567892", enumeration_type: "NPI-2", basic: { organization_name: "BRIGHT SMILE DENTAL PLLC", status: "A", enumeration_date: "2019-01-01" }, addresses: [{ address_purpose: "LOCATION", city: "WACO", state: "TX", postal_code: "76701", country_code: "US" }] },
        { number: "1234567893", enumeration_type: "NPI-2", basic: { organization_name: "BRIGHT SMILES DENTAL OF DALLAS", status: "A", enumeration_date: "2026-11-01" }, addresses: [{ address_purpose: "LOCATION", city: "DALLAS", state: "TX", postal_code: "75201", country_code: "US" }] },
      ],
    });
    const s = npiExpansion(body, { name: "Bright Smile Dental", city: "Austin" }, [], NOW);
    expect(s.map((x) => [x.reason, x.dedupeKey, x.sourceUrl])).toEqual([["New location in Round Rock", "npi_city:tx:round rock", "https://npiregistry.cms.hhs.gov/provider-view/1234567890"]]);
  });
});

// ---------------------------------------------------------------------------
// News
// ---------------------------------------------------------------------------

describe("GDELT news", () => {
  const art = (title: string, domain = "techcrunch.com", url = `https://${domain}/${encodeURIComponent(title)}`): GdeltArticle => ({ url, title, seendate: "20261125T103000Z", domain });

  it("parses the answer and its dates", () => {
    expect(parseGdelt('{"articles":[{"url":"https://x.test/a","title":"Acme raises $5M ","seendate":"20261125T103000Z","domain":"x.test"},{"url":"javascript:x","title":"t","seendate":"1"}]}')).toEqual([
      { url: "https://x.test/a", title: "Acme raises $5M", seendate: "20261125T103000Z", domain: "x.test", language: undefined },
    ]);
    expect(parseGdelt("Your query was too short")).toEqual([]);
    expect(gdeltDate("20261125T103000Z")).toBe("2026-11-25T10:30:00Z");
  });

  it("classifies headlines with rules", () => {
    expect(classifyHeadline("Acme Robotics raises $20M Series B")).toEqual(["funding"]);
    expect(classifyHeadline("Acme Robotics opens new office in Austin")).toEqual(["expansion"]);
    expect(classifyHeadline("Acme Robotics appoints Jane Doe as CEO")).toEqual(["leadership"]);
    expect(classifyHeadline("Acme Robotics partners with Siemens")).toEqual(["partnership"]);
    expect(classifyHeadline("Acme Robotics unveils new arm")).toEqual(["launch"]);
    expect(classifyHeadline("Acme Robotics launches in Europe after raising $20M")).toEqual(["funding", "launch"]);
    expect(classifyHeadline("Why robots are everywhere")).toEqual([]);
  });

  it("matches carefully: own domain, or a distinctive name with context", () => {
    const acme = { name: "Acme Robotics", domain: "acmerobotics.com", city: "Austin" };
    expect(articleMatch(art("Our news", "acmerobotics.com"), acme)).toBe(2);
    expect(articleMatch(art("Acme Robotics raises $20M in Austin"), acme)).toBe(2);
    expect(articleMatch(art("Acme Robotics raises $20M"), acme)).toBe(1);
    expect(articleMatch(art("Robotics firms raise money"), acme)).toBe(0);
    const notion = { name: "Notion", domain: "notion.so", city: "San Francisco" };
    expect(articleMatch(art("A notion of justice"), notion)).toBe(0);
    expect(articleMatch(art("Notion launches AI agents"), notion)).toBe(1);
    expect(articleMatch(art("Notion opens office in San Francisco"), notion)).toBe(2);
  });

  it("accepts a coined name written the company's way, and a plain name many publishers cover", () => {
    const foreflight = { name: "ForeFlight, LLC", domain: "foreflight.com", city: "Houston" };
    expect(articleMatch(art("Archer and Jeppesen ForeFlight Partner on AI ATC Transcription", "avweb.com"), foreflight)).toBe(2);
    expect(articleMatch(art("Why foreflight matters", "avweb.com"), foreflight)).toBe(0);
    const notion = { name: "Notion", domain: "notion.so", city: "San Francisco" };
    expect(articleMatch(art("Notion launches AI agents"), notion, { corroborated: true })).toBe(2);
    expect(articleMatch(art("A notion of justice"), notion, { corroborated: true })).toBe(0);
    // A capital proves nothing in a Title Case headline.
    expect(articleMatch(art("Shopify's Post-Earnings Drop Is Rippling Through Popular ETFs"), { name: "Rippling", domain: "rippling.com" }, { corroborated: true })).toBe(0);
    expect(articleMatch(art("Major banks hit by a rippling effect of a software bug"), { name: "Rippling", domain: "rippling.com", category: "software" }, { corroborated: true })).toBe(0);
    expect(articleMatch(art("How Rippling's edge architecture evolved"), { name: "Rippling", domain: "rippling.com" }, { corroborated: true })).toBe(2);
    expect(articleMatch(art("Rippling's compound AI moat: one data model"), { name: "Rippling", domain: "rippling.com" }, { corroborated: true })).toBe(2);
    expect(articleMatch(art("Rippling kindness: Eagle scout project aims to comfort patients"), { name: "Rippling", domain: "rippling.com" }, { corroborated: true })).toBe(0);
    // Corroboration needs headlines from three publishers.
    const two = newsSignals([art("Notion launches AI agents", "a.com"), art("Notion adds offline mode", "b.com")], notion, { now: Date.parse("2026-11-30T00:00:00Z") });
    expect(two).toEqual([]);
    const three = newsSignals([art("Notion launches AI agents", "a.com"), art("Notion adds offline mode", "b.com"), art("Notion hires CFO", "c.com"), art("A notion of justice", "d.com")], notion, { now: Date.parse("2026-11-30T00:00:00Z") });
    expect(three.map((x) => x.title)).toEqual(["Notion launches AI agents (a.com)", "Notion adds offline mode (b.com)", "Notion hires CFO (c.com)"]);
  });

  it("searches news through the search key when there is one, and retries GDELT once when it is busy", async () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const fore = { name: "ForeFlight, LLC", domain: "foreflight.com", city: "Houston" };
    const queries: string[] = [];
    const search = async (q: string) => {
      queries.push(q);
      return [{ url: "https://avweb.com/foreflight-ai", title: "ForeFlight to Add AI-Powered ATC Transcriptions", seendate: "", domain: "avweb.com", publisher: "AVweb", at: "2026-11-16T12:00:00Z" }];
    };
    const viaSearch = await detectNews(fore, { news: { search, source: "serper_news" }, now });
    expect(queries).toEqual(['"ForeFlight"']);
    expect(viaSearch).toMatchObject([{ kind: "news", source: "serper_news", title: "ForeFlight to Add AI-Powered ATC Transcriptions (AVweb)", eventAt: "2026-11-16T12:00:00Z" }]);

    const body = JSON.stringify({ articles: [{ url: "https://avweb.com/x", title: "ForeFlight unveils new app", seendate: "20261125T103000Z", domain: "avweb.com" }] });
    const statuses = [429, 200];
    const waits: number[] = [];
    const fetch = (async () => {
      const status = statuses.shift()!;
      return new Response(status === 200 ? body : "Please limit requests to one every 5 seconds", { status, headers: { "content-type": status === 200 ? "application/json" : "text/plain" } });
    }) as unknown as FetchLike;
    const viaGdelt = await detectNews(fore, { fetch, sleep: async (ms) => void waits.push(ms), now });
    expect(waits).toEqual([GDELT_RETRY_MS]);
    expect(viaGdelt).toMatchObject([{ kind: "news", source: "gdelt", reason: "In the news: launched something new" }]);
    const busy = (async () => new Response("Please limit requests", { status: 429 })) as unknown as FetchLike;
    await expect(detectNews(fore, { fetch: busy, sleep: async () => {}, now })).rejects.toThrow("slow down");
  });

  it("leaves out job ads, reviews and directories, searches the plain name, and keeps the company's own pages only for announcements", () => {
    expect(newsworthy({ title: "Sr. Platform Engineer - Crane Worldwide Logistics - Houston, TX", domain: "dice.com" })).toBe(false);
    expect(newsworthy({ title: "Training & Performance Specialist @ Crane Worldwide Logistics", domain: "simplify.jobs" })).toBe(false);
    expect(newsworthy({ title: "ForeFlight Customer Service Phone Number, Email, Help Center", domain: "pissedconsumer.com" })).toBe(false);
    expect(newsworthy({ title: "Rippling Payroll Review and Plan Costs in 2026", domain: "business.com" })).toBe(false);
    expect(newsworthy({ title: "Logistics Plus Opens New UAE Location", domain: "detroitnews.com" })).toBe(true);
    expect(newsworthy({ title: "Sr. Platform Engineer at Crane Worldwide Logistics", domain: "example-jobs.com" })).toBe(false);
    expect(newsworthy({ title: "Crane Worldwide Logistics names new managing director", domain: "joc.com" })).toBe(true);
    expect(newsQueryName("ForeFlight, LLC")).toBe("ForeFlight");
    expect(newsQueryName("Acme Holdings Co.")).toBe("Acme Holdings");
    expect(newsQueryName("Co")).toBe("Co");
    const averitt = { name: "Averitt Express", domain: "averitt.com", city: "Cookeville" };
    const now = Date.parse("2026-11-30T00:00:00Z");
    expect(newsSignals([{ ...art("Beauty & Personal Care Logistics with Averitt", "averitt.com") }], averitt, { now })).toEqual([]);
    expect(newsSignals([{ ...art("Averitt opens new service center in Nashville", "averitt.com") }], averitt, { now })).toMatchObject([{ kind: "expansion" }]);
  });

  it("counts one story once, however many outlets cover it", () => {
    const lp = { name: "Logistics Plus", domain: "logisticsplus.com", city: "Erie" };
    const now = Date.parse("2026-11-30T00:00:00Z");
    const s = newsSignals(
      [
        art("Logistics Plus Opens New UAE Location to Support Growing Middle East Demand", "detroitnews.com"),
        art("Logistics Plus Opens New Location in United Arab Emirates", "erienewsnow.com"),
        art("Logistics Plus opens offices in Panama, Guatemala", "heavyliftpfi.com"),
        art("Logistics Plus Opens New UAE Location to Support Middle East Demand", "ajot.com"),
      ],
      lp,
      { now },
    );
    expect(s.map((x) => x.title)).toEqual([
      "Logistics Plus Opens New UAE Location to Support Growing Middle East Demand (detroitnews.com)",
      "Logistics Plus opens offices in Panama, Guatemala (heavyliftpfi.com)",
    ]);
  });

  it("drops old articles and reads search engines' dates", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(newsDate("3 days ago", now)).toBe("2026-11-27T12:00:00.000Z");
    expect(newsDate("1 week ago", now)).toBe("2026-11-23T12:00:00.000Z");
    expect(newsDate("an hour ago", now)).toBe("2026-11-30T11:00:00.000Z");
    expect(newsDate("Nov 20, 2024", now)?.slice(0, 10)).toMatch(/^2024-11-(19|20)$/);
    expect(newsDate("sometime", now)).toBeNull();
    const acme = { name: "Acme Robotics", domain: "acmerobotics.com", city: "Austin" };
    const old = { ...art("Acme Robotics raises $20M in Austin"), at: "2026-01-01T00:00:00Z" };
    expect(newsSignals([old], acme, { now })).toEqual([]);
  });

  it("makes signals from matched headlines only, ambiguous ones as plain news", () => {
    const acme = { name: "Acme Robotics", domain: "acmerobotics.com", city: "Austin" };
    const s = newsSignals(
      [
        art("Acme Robotics raises $20M Series B in Austin"),
        art("Acme Robotics raises $20M Series B in Austin", "other.com"),
        art("Acme Robotics launches in Austin after raising $20M", "x.com"),
        art("Acme Robotics raises money"),
      ],
      acme,
      { now: Date.parse("2026-11-30T00:00:00Z") },
    );
    // Three publishers name it, so "Acme Robotics raises money" (no city) counts too.
    expect(s.map((x) => [x.kind, x.reason, x.strength, (x.detail as { ambiguous: boolean }).ambiguous])).toEqual([
      ["funding", "In the news: raised money", 0.75, false],
      ["funding", "In the news: raised money", 0.75, false],
      ["news", "In the news", 0.45, true],
    ]);
    expect(s[0]).toMatchObject({ source: "gdelt", eventAt: "2026-11-25T10:30:00Z" });
    expect(s[0]!.dedupeKey).toMatch(/^news:[0-9a-f]{24}$/);
    const fewer = newsSignals([art("Acme Robotics raises $20M Series B in Austin"), art("Acme Robotics raises money", "y.com")], acme, { now: Date.parse("2026-11-30T00:00:00Z") });
    expect(fewer.map((x) => x.title)).toEqual(["Acme Robotics raises $20M Series B in Austin (techcrunch.com)"]);
  });
});

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

describe("tools", () => {
  const rules = buildRules({
    technologies: {
      HubSpot: { groups: ["email"], scriptSrc: ["\\.hs-scripts\\.com/"] },
      "Facebook Pixel": { groups: ["analytics"], scriptSrc: ["connect\\.facebook\\.\\w+/.+/fbevents\\.js"] },
      Shopify: { groups: ["ecommerce"], headers: { "x-shopid": "\\;confidence:50" }, cookies: { _shopify_y: "" } },
      Calendly: { groups: ["booking"], html: ["calendly\\.com/[a-z]"] },
      Wix: { groups: ["cms"], html: ["wix"] },
      LinkedinCsp: { groups: ["ads"], headers: { "content-security-policy": "licdn" } },
    },
  });

  it("compiles Wappalyzer patterns without their tags", () => {
    expect(compilePattern("cdn\\.shopify\\.com\\;version:\\1")!.source).toBe("cdn\\.shopify\\.com");
    expect(compilePattern("(unclosed")).toBeNull();
  });

  it("detects tools in the signal groups from both rule sets; ad tags under one name", () => {
    const html = `<html><head><script src="https://js.hs-scripts.com/123.js"></script>
      <script src="https://connect.facebook.net/en_US/fbevents.js"></script></head>
      <body><a href="https://calendly.com/acme">Book</a> wix <script src="https://static.klaviyo.com/onsite/js/klaviyo.js"></script></body></html>`;
    const tools = detectTools(html, { "x-shopid": "1", "set-cookie": "_shopify_y=abc; Path=/", "content-security-policy": "script-src licdn.com" }, rules);
    expect(tools.map((t) => [t.name, t.group])).toEqual([
      ["Meta Pixel", "ads"],
      ["Calendly", "booking"],
      // Every group now (the full rule set): a website platform too.
      ["Wix", "cms"],
      ["Shopify", "ecommerce"],
      ["HubSpot", "email"],
      ["Klaviyo", "email"],
    ]);
  });

  it("the first check is a baseline; then started, and stopped after two misses", () => {
    const now = [{ name: "HubSpot", group: "crm" as const, source: "climbos" as const }];
    const first = diffTools([], now, { at: "2026-11-01T00:00:00Z", firstCheck: true });
    expect(first.started).toEqual([]);
    const stored: StoredTool[] = first.rows;
    const next = diffTools(stored, [...now, { name: "Meta Pixel", group: "ads", source: "webappanalyzer" }], { at: "2026-11-08T00:00:00Z", firstCheck: false });
    expect(next.started.map((t) => t.name)).toEqual(["Meta Pixel"]);
    const miss1 = diffTools(next.rows, [{ name: "Meta Pixel", group: "ads", source: "webappanalyzer" }], { at: "2026-11-15T00:00:00Z", firstCheck: false });
    expect(miss1.stopped).toEqual([]);
    expect(miss1.rows.find((r) => r.name === "HubSpot")).toMatchObject({ missing: 1, removed_at: null });
    const miss2 = diffTools(miss1.rows, [{ name: "Meta Pixel", group: "ads", source: "webappanalyzer" }], { at: "2026-11-22T00:00:00Z", firstCheck: false });
    expect(miss2.stopped.map((t) => t.name)).toEqual(["HubSpot"]);
    const signals = toolSignals({ started: next.started, stopped: miss2.stopped }, { at: "2026-11-22T00:00:00Z", url: "https://acme.test/" });
    expect(signals.map((s) => [s.kind, s.reason, s.dedupeKey])).toEqual([
      ["advertising", "Started advertising (Meta Pixel)", "ads:meta pixel:2026-11-22"],
      ["tool_change", "Stopped using HubSpot (CRM)", "tool:stop:hubspot:2026-11-22"],
    ]);
    // Back again after being removed: started again.
    const back = diffTools(miss2.rows, now, { at: "2026-11-29T00:00:00Z", firstCheck: false });
    expect(back.started.map((t) => t.name)).toEqual(["HubSpot"]);
  });

  it("loads the bundled webappanalyzer rules", () => {
    const tools = detectTools(`<script src="https://cdn.shopify.com/s/files/x.js"></script><!-- Start of Async HubSpot -->`, {});
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["Shopify", "HubSpot"]));
  });
});

// Keep the helper types honest.
export type _Hits = SecHit;
