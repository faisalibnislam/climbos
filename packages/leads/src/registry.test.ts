// Company facts from open registries (Wikidata, Companies House, SEC EDGAR),
// how they merge, how they feed the score, and how enrichment plans the
// writes (facts, hiring, directors, signals). No network: injected fetch.
import { describe, expect, it } from "vitest";
import {
  companiesHouseLookup,
  isUkCompany,
  officerDisplayName,
  parseCompaniesHouseProfile,
  parseDirectors,
  pickCompaniesHouseMatch,
  sicDescription,
} from "./companies-house";
import { domainMatchesName, nameSimilarity, normaliseCompanyName } from "./company-names";
import { edgarLookup, matchTicker, mayBeUsCompany, parseSubmissions, parseTickers } from "./edgar";
import { employeeRange, mergeFacts, type CompanyFacts } from "./facts";
import type { HiringSummary } from "./hiring";
import type { CompanyEnrichment } from "./people";
import { enrichCompanyPeople } from "./people";
import { planEnrichmentWrite } from "./persist";
import { lookupCompanyFacts } from "./registry";
import { scoreLead, scoreStoredCompany, type ScoreInput } from "./score";
import { parseWikidata, websiteVariants, wikidataLookup, wikidataQuery } from "./wikidata";

const AT = "2026-11-29T10:00:00.000Z";
const now = () => new Date(AT);

type Handler = (url: URL, init: RequestInit | undefined) => { status?: number; body: unknown } | undefined;
/** A fetch that answers JSON from a handler (by URL) and records each request. */
function apiFetch(handler: Handler) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ url: url.href, headers });
    const r = handler(url, init);
    if (!r) return new Response("not found", { status: 404 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const lit = (value: string, datatype?: string) => ({ type: datatype ? "literal" : "literal", value, ...(datatype ? { datatype } : {}) });
const wikidataBody = (rows: Record<string, string>[]) => ({
  head: { vars: [] },
  results: { bindings: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "item" ? { type: "uri", value: v } : lit(v)]))) },
});

describe("company names", () => {
  it("normalises legal suffixes and compares names and domains", () => {
    expect(normaliseCompanyName("The Smile Dental Co. Ltd")).toBe("smile dental");
    expect(normaliseCompanyName("APPLE INC /CA/")).toBe("apple");
    expect(nameSimilarity("Smile Dental", "SMILE DENTAL LIMITED")).toBe(1);
    expect(nameSimilarity("Smile Dental", "Smile Dentistry")).toBeGreaterThan(0.6);
    expect(nameSimilarity("Smile Dental", "Acme Widgets")).toBeLessThan(0.3);
    expect(domainMatchesName("www.smile-dental.co.uk", "Smile Dental Ltd")).toBe(1);
    expect(domainMatchesName("smiledentalleeds.co.uk", "Smile Dental Ltd")).toBe(0.5);
    expect(domainMatchesName("acme.com", "Smile Dental")).toBe(0);
  });
});

describe("Wikidata", () => {
  it("looks up the official website in every spelling", () => {
    expect(websiteVariants("www.Acme.com")).toEqual([
      "https://acme.com", "https://acme.com/", "https://www.acme.com", "https://www.acme.com/",
      "http://acme.com", "http://acme.com/", "http://www.acme.com", "http://www.acme.com/",
    ]);
    expect(websiteVariants("not a domain>")).toEqual([]);
    expect(wikidataQuery("acme.com")).toContain("?item wdt:P856 ?website");
    expect(wikidataQuery("bad>")).toBeNull();
  });

  it("reads the latest employee count, earliest inception, industries, HQ and country", () => {
    const body = wikidataBody([
      { item: "http://www.wikidata.org/entity/Q312", itemLabel: "Apple Inc.", employees: "132000", asOf: "2018-01-01T00:00:00Z", inception: "1976-04-01T00:00:00Z", industryLabel: "consumer electronics", hqLabel: "Cupertino", countryLabel: "United States" },
      { item: "http://www.wikidata.org/entity/Q312", itemLabel: "Apple Inc.", employees: "164000", asOf: "2022-01-01T00:00:00Z", inception: "1977-01-03T00:00:00Z", industryLabel: "Q11661", hqLabel: "Cupertino", countryLabel: "United States" },
    ]);
    const r = parseWikidata(body, "Apple", AT)!;
    expect(r.id).toBe("Q312");
    expect(r.facts.employees).toMatchObject({ value: "10,001+", count: 164000, min: 10001, max: null, as_of: "2022-01-01", source: "wikidata", url: "https://www.wikidata.org/wiki/Q312" });
    expect(r.facts.founded).toMatchObject({ value: "1976-04-01", year: 1976 });
    expect(r.facts.industry?.value).toBe("consumer electronics"); // the unlabelled Q-id is dropped
    expect(r.facts.hq?.value).toBe("Cupertino, United States");
    expect(r.facts.registry_ids).toEqual({ value: { wikidata: "Q312" }, at: AT });
    expect(parseWikidata({ results: { bindings: [] } }, "x", AT)).toBeNull();
  });

  it("asks the SPARQL endpoint with JSON results and the bot's user agent", async () => {
    const { fetch, calls } = apiFetch((u) =>
      u.hostname === "query.wikidata.org" ? { body: wikidataBody([{ item: "http://www.wikidata.org/entity/Q1", itemLabel: "Acme", employees: "40" }]) } : undefined,
    );
    const r = await wikidataLookup({ name: "Acme", domain: "acme.com" }, { fetch, at: AT, gapMs: 0 });
    expect(r?.facts.employees).toMatchObject({ value: "11-50", count: 40 });
    expect(calls[0]!.url).toMatch(/^https:\/\/query\.wikidata\.org\/sparql\?format=json&query=/);
    expect(calls[0]!.headers.accept).toBe("application/sparql-results+json");
    expect(calls[0]!.headers["user-agent"]).toMatch(/^ClimbosBot\/1\.0 \(\+https:\/\/climbos\.app\/bot\)$/);
  });
});

describe("Companies House", () => {
  const items = [
    { company_number: "11111111", title: "SMILE DENTAL LIMITED", company_status: "active", address: { postal_code: "LS1 4AP" } },
    { company_number: "22222222", title: "SMILE DENTAL (LEEDS) LTD", company_status: "dissolved", address: { postal_code: "LS2 7EW" } },
    { company_number: "33333333", title: "ACME WIDGETS LTD", company_status: "active" },
  ];

  it("only runs for British companies", () => {
    expect(isUkCompany({ country: "GB" })).toBe(true);
    expect(isUkCompany({ country: "United Kingdom" })).toBe(true);
    expect(isUkCompany({ postcode: "ls1 4ap" })).toBe(true);
    expect(isUkCompany({ domain: "smile.co.uk" })).toBe(true);
    expect(isUkCompany({ country: "US", domain: "acme.com" })).toBe(false);
  });

  it("picks the record by name, postcode and domain, and won't guess between equals", () => {
    expect(pickCompaniesHouseMatch({ name: "Smile Dental", postcode: "LS1 4AP" }, items)).toMatchObject({ item: { company_number: "11111111" }, confidence: 0.9 });
    expect(pickCompaniesHouseMatch({ name: "Smile Dental", domain: "smiledental.co.uk" }, items)?.item.company_number).toBe("11111111");
    expect(pickCompaniesHouseMatch({ name: "Totally Different" }, items)).toBeNull();
    const twins = [
      { company_number: "1", title: "BRIGHT SMILES LTD", company_status: "active" },
      { company_number: "2", title: "BRIGHT SMILES LIMITED", company_status: "active" },
    ];
    expect(pickCompaniesHouseMatch({ name: "Bright Smiles" }, twins)).toBeNull();
  });

  it("reads the profile, SIC codes and current directors", () => {
    const facts = parseCompaniesHouseProfile(
      { company_number: "11111111", company_status: "active", date_of_creation: "2012-03-04", sic_codes: ["86230", "47110"], registered_office_address: { locality: "Leeds", postal_code: "LS1 4AP", country: "England" } },
      AT,
      0.9,
    );
    expect(facts).toMatchObject({
      founded: { value: "2012-03-04", year: 2012, source: "companies_house", url: "https://find-and-update.company-information.service.gov.uk/company/11111111" },
      industry: { value: "Dental practice activities; Wholesale and retail trade" },
      status: { value: "active" },
      registered_office: { value: "Leeds, LS1 4AP, England" },
      registry_ids: { value: { companies_house: "11111111" } },
    });
    expect(sicDescription("62012")).toBe("Business and domestic software development");
    expect(sicDescription("43210")).toBe("Construction");
    expect(sicDescription("xx")).toBeNull();
    expect(officerDisplayName("O'NEILL, Sarah Jane")).toBe("Sarah Jane O'Neill");
    const directors = parseDirectors(
      {
        items: [
          { name: "LEE, Ana", officer_role: "director", appointed_on: "2015-01-01" },
          { name: "GONE, Old", officer_role: "director", appointed_on: "2010-01-01", resigned_on: "2020-01-01" },
          { name: "SECRETARY, Sam", officer_role: "secretary", appointed_on: "2016-01-01" },
          { name: "NEW, Nia", officer_role: "director", appointed_on: "2026-10-01" },
        ],
      },
      "11111111",
    );
    expect(directors).toEqual([
      { name: "Nia New", firstName: "Nia", lastName: "New", role: "Director", appointedOn: "2026-10-01", url: "https://find-and-update.company-information.service.gov.uk/company/11111111/officers" },
      { name: "Ana Lee", firstName: "Ana", lastName: "Lee", role: "Director", appointedOn: "2015-01-01", url: "https://find-and-update.company-information.service.gov.uk/company/11111111/officers" },
    ]);
  });

  it("searches, reads the profile and officers with the key as Basic auth", async () => {
    const { fetch, calls } = apiFetch((u) => {
      if (u.pathname === "/search/companies") return { body: { items } };
      if (u.pathname === "/company/11111111") return { body: { company_number: "11111111", company_status: "active", date_of_creation: "2012-03-04", sic_codes: ["86230"] } };
      if (u.pathname === "/company/11111111/officers") return { body: { items: [{ name: "LEE, Ana", officer_role: "director", appointed_on: "2015-01-01" }] } };
      return undefined;
    });
    const r = await companiesHouseLookup({ name: "Smile Dental", domain: "smile.co.uk", postcode: "LS1 4AP" }, { apiKey: "test-key", fetch, at: AT });
    expect(r).toMatchObject({ id: "11111111", confidence: 0.98, directors: [{ name: "Ana Lee" }] });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/search/companies", "/company/11111111", "/company/11111111/officers"]);
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("test-key:").toString("base64")}`);
    const refused = apiFetch(() => ({ status: 401, body: {} }));
    await expect(companiesHouseLookup({ name: "Smile Dental", domain: null }, { apiKey: "bad", fetch: refused.fetch, at: AT })).rejects.toThrow(/refused the API key/);
  });
});

describe("SEC EDGAR", () => {
  const tickers = parseTickers({ "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." }, "1": { cik_str: 1, ticker: "ACME", title: "ACME CORP" }, "2": { cik_str: 2, ticker: "ACMX", title: "Acme Corporation" } });

  it("matches only one exact filer name", () => {
    expect(matchTicker("Apple", tickers)?.cik).toBe(320193);
    expect(matchTicker("Acme", tickers)).toBeNull(); // two different filers
    expect(matchTicker("Pear", tickers)).toBeNull();
    expect(mayBeUsCompany({ country: "US" })).toBe(true);
    expect(mayBeUsCompany({ country: "GB" })).toBe(false);
    expect(mayBeUsCompany({ domain: "smile.co.uk" })).toBe(false);
    expect(mayBeUsCompany({ domain: "acme.com" })).toBe(true);
  });

  it("reads industry and HQ, and rejects a filer whose website is another domain", () => {
    const sub = { cik: "0000320193", name: "Apple Inc.", sicDescription: "Electronic Computers", website: "", addresses: { business: { city: "CUPERTINO", stateOrCountry: "CA" } } };
    expect(parseSubmissions(sub, "apple.com", AT)).toMatchObject({ id: "0000320193", confidence: 0.7, facts: { industry: { value: "Electronic Computers", source: "sec_edgar" }, hq: { value: "Cupertino, CA" }, registry_ids: { value: { sec_edgar: "0000320193" } } } });
    expect(parseSubmissions({ ...sub, website: "https://www.apple.com" }, "apple.com", AT)?.confidence).toBe(0.9);
    expect(parseSubmissions({ ...sub, website: "https://other.com" }, "apple.com", AT)).toBeNull();
  });

  it("sends the configured User-Agent", async () => {
    const { fetch, calls } = apiFetch((u) => (u.hostname === "data.sec.gov" ? { body: { cik: "0000320193", sicDescription: "Electronic Computers" } } : undefined));
    const r = await edgarLookup({ name: "Apple Inc", domain: "apple.com" }, { userAgent: "climbOS test ops@example.test", fetch, at: AT, tickers: async () => tickers });
    expect(r?.facts.industry?.value).toBe("Electronic Computers");
    expect(calls[0]).toMatchObject({ url: "https://data.sec.gov/submissions/CIK0000320193.json", headers: { "user-agent": "climbOS test ops@example.test" } });
  });
});

describe("merging facts and the registry lookup", () => {
  it("bands employee counts", () => {
    expect(employeeRange(7).label).toBe("1-10");
    expect(employeeRange(120)).toEqual({ label: "51-200", min: 51, max: 200 });
    expect(employeeRange(20000).label).toBe("10,001+");
  });

  it("lets registers beat Wikidata, keeps old fields and combines ids", () => {
    const old: CompanyFacts = { industry: { value: "Dentistry", source: "wikidata", at: "x" }, status: { value: "active", source: "companies_house", at: "x" }, registry_ids: { value: { wikidata: "Q1" }, at: "x" } };
    const next: CompanyFacts = { industry: { value: "Dental practice activities", source: "companies_house", at: AT }, registry_ids: { value: { companies_house: "1" }, at: AT } };
    const wiki: CompanyFacts = { industry: { value: "Teeth", source: "wikidata", at: AT } };
    expect(mergeFacts(old, next, wiki)).toEqual({
      industry: { value: "Dental practice activities", source: "companies_house", at: AT },
      status: { value: "active", source: "companies_house", at: "x" },
      registry_ids: { value: { wikidata: "Q1", companies_house: "1" }, at: AT },
    });
  });

  it("skips Companies House without a key and EDGAR without a user agent, and logs what it asked", async () => {
    const { fetch, calls } = apiFetch((u) =>
      u.hostname === "query.wikidata.org" ? { body: { results: { bindings: [] } } } : u.hostname === "api.gleif.org" ? { body: { data: [] } } : undefined,
    );
    const r = await lookupCompanyFacts({ name: "Smile Dental", domain: "smile.co.uk", country: "GB" }, { fetch, wikidataGapMs: 0, gleifGapMs: 0, now });
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["query.wikidata.org", "api.gleif.org"]); // GLEIF needs no key
    expect(r).toMatchObject({
      facts: {},
      directors: [],
      log: [
        { source: "wikidata", ok: false, note: "No matching Wikidata item." },
        { source: "gleif", ok: false, note: "No matching GLEIF record." },
      ],
    });
  });

  it("merges every source it may ask and never throws", async () => {
    const { fetch } = apiFetch((u) => {
      if (u.hostname === "query.wikidata.org") return { body: wikidataBody([{ item: "http://www.wikidata.org/entity/Q9", itemLabel: "Smile Dental", employees: "25", industryLabel: "dentistry" }]) };
      if (u.pathname === "/search/companies") return { status: 500, body: {} };
      return undefined;
    });
    const r = await lookupCompanyFacts({ name: "Smile Dental", domain: "smile.co.uk", postcode: "LS1 4AP" }, { fetch, wikidataGapMs: 0, gleifGapMs: 0, companiesHouseKey: "k", secUserAgent: "ua", now });
    expect(r.facts).toMatchObject({ employees: { value: "11-50" }, industry: { value: "dentistry" } });
    // EDGAR skipped: a .co.uk company. GLEIF asked in GB (from the domain); its 404 means no match.
    expect(r.log.map((l) => [l.source, l.ok])).toEqual([["wikidata", true], ["companies_house", false], ["gleif", false]]);
    expect(r.log[1]!.error).toMatch(/answered 500/);
  });
});

describe("score: employees and hiring", () => {
  const base: ScoreInput = { category: "dentist", city: "Leeds", country: "GB", address: null, website: "https://x.co", email: "hello@x.co", phone: "+44", tech: [], peopleCount: 0, bestEmailStatus: "valid" };
  const profile = { categories: ["dentist"], locations: ["Leeds"], tech: [], minPeople: 10, maxPeople: 50 };

  it("uses the registry's employee count for size", () => {
    expect(scoreLead(base, profile).reasons.find((r) => r.factor === "size")?.text).toBe("Size unknown (no team listed).");
    const sized = scoreLead({ ...base, employees: 25, employeesSource: "wikidata" }, profile).reasons.find((r) => r.factor === "size");
    expect(sized).toMatchObject({ points: 15, text: "About 25 employees (Wikidata), in the wanted range." });
    const big = scoreLead({ ...base, employees: 2500, employeesSource: "wikidata" }, profile).reasons.find((r) => r.factor === "size");
    expect(big).toMatchObject({ points: 3, text: "About 2,500 employees (Wikidata), outside the wanted range." });
  });

  it("adds a small hiring bonus, explained, only once a board was checked", () => {
    const without = scoreLead(base, profile);
    expect(without.reasons.some((r) => r.factor === "hiring")).toBe(false);
    const hiring = scoreLead({ ...base, hiring: { open_roles: 3, provider: "greenhouse" } }, profile);
    expect(hiring.reasons.find((r) => r.factor === "hiring")).toEqual({ factor: "hiring", points: 5, max: 5, text: "Hiring: 3 open roles on Greenhouse." });
    expect(hiring.score).toBe(Math.min(100, without.score + 5));
    expect(scoreLead({ ...base, hiring: { open_roles: 0, provider: "lever" } }, profile).reasons.find((r) => r.factor === "hiring")).toMatchObject({ points: 0, text: "No open roles on their Lever job board." });
    const stored = scoreStoredCompany({ category: "dentist", city: "Leeds", country: "GB", address: null, website: "x", email: null, phone: null, tech: [], contacts: [], facts: { employees: { count: 30, source: "wikidata" } }, hiring: { open_roles: 2, provider: "ashby" } }, profile);
    expect(stored.reasons.find((r) => r.factor === "size")?.points).toBe(15);
    expect(stored.reasons.find((r) => r.factor === "hiring")?.points).toBe(5);
  });
});

describe("enrichment: hiring, facts and directors", () => {
  const site = {
    url: "https://smile.co.uk/",
    title: "Smile",
    description: null,
    emails: [],
    phones: [],
    socials: [],
    people: [{ name: "Ana Lee", role: "Owner", foundOn: "https://smile.co.uk/team", email: null, linkedin: null }],
    tech: [],
    contactPage: null,
    address: null,
    atsBoards: [{ provider: "greenhouse" as const, token: "smile", url: "https://job-boards.greenhouse.io/smile" }],
  };
  const hiring: HiringSummary = { provider: "greenhouse", board_url: "https://job-boards.greenhouse.io/smile", open_roles: 4, more: false, departments: [{ name: "Clinical", count: 4 }], titles: ["Dental nurse"], locations: [], checked_at: AT };
  const director = (name: string, appointedOn: string) => {
    const [first, last] = name.split(" ");
    return { name, firstName: first!, lastName: last!, role: "Director" as const, appointedOn, url: "https://find-and-update.company-information.service.gov.uk/company/1/officers" };
  };

  it("runs the job board and registry steps, logs them and adds directors the site doesn't list", async () => {
    const seen: unknown[] = [];
    const out = await enrichCompanyPeople(
      { name: "Smile Dental", website: "https://smile.co.uk", domain: "smile.co.uk", country: "GB", postcode: "LS1 4AP" },
      {
        crawl: async () => structuredClone(site),
        resolveMx: async () => [{ exchange: "mx.smile.co.uk", priority: 10 }],
        findHiring: async (boards) => (seen.push(boards), hiring),
        findFacts: async (c) => (
          seen.push(c),
          {
            facts: { employees: { value: "11-50", count: 20, min: 11, max: 50, source: "wikidata", at: AT } },
            directors: [director("Ana Lee", "2015-01-01"), director("Nia New", "2026-10-01")],
            log: [{ source: "wikidata", ok: true, fields: ["employees"], confidence: 0.85, costCredits: 0, ms: 1 }],
          }
        ),
      },
    );
    expect(seen[0]).toEqual(site.atsBoards);
    expect(seen[1]).toEqual({ name: "Smile Dental", domain: "smile.co.uk", website: "https://smile.co.uk/", country: "GB", postcode: "LS1 4AP", city: null });
    expect(out.hiring).toEqual(hiring);
    expect(out.log.map((l) => l.source)).toEqual(["website", "pattern", "hiring", "wikidata"]);
    expect(out.log.find((l) => l.source === "hiring")?.note).toBe("4 open roles on Greenhouse (Clinical).");
    expect(out.people.map((p) => [p.name, p.role, p.source ?? "website"])).toEqual([
      ["Ana Lee", "Owner", "website"],
      ["Nia New", "Director", "companies_house"],
    ]);
  });

  it("logs a missing board as a free step and leaves hiring unknown when the board fails", async () => {
    const none = await enrichCompanyPeople({ name: "x", website: "https://smile.co.uk" }, { crawl: async () => ({ ...structuredClone(site), atsBoards: [] }), resolveMx: async () => [], findHiring: async () => hiring });
    expect(none.hiring).toBeNull();
    expect(none.log.find((l) => l.source === "hiring")).toMatchObject({ ok: false, note: "No public job board linked from their website." });
    const failed = await enrichCompanyPeople({ name: "x", website: "https://smile.co.uk" }, { crawl: async () => structuredClone(site), resolveMx: async () => [], findHiring: async () => { throw new Error("boom"); } });
    expect(failed.hiring).toBeUndefined();
    expect(failed.log.find((l) => l.source === "hiring")).toMatchObject({ ok: false, error: "boom" });
  });

  it("plans facts, hiring, directors and signals", () => {
    const outcome: CompanyEnrichment = {
      facts: site,
      pattern: null,
      companyEmail: null,
      people: [
        { name: "Nia New", firstName: "Nia", lastName: "New", role: "Director", seniority: "director", linkedin: null, foundOn: "https://find-and-update.company-information.service.gov.uk/company/1/officers", source: "companies_house", appointedOn: "2026-10-01", email: null, phone: null, log: [], costCredits: 0 },
        { name: "Old Hand", firstName: "Old", lastName: "Hand", role: "Director", seniority: "director", linkedin: null, foundOn: "https://find-and-update.company-information.service.gov.uk/company/1/officers", source: "companies_house", appointedOn: "2010-10-01", email: null, phone: null, log: [], costCredits: 0 },
      ],
      log: [],
      costCredits: 0,
      hiring,
      registry: {
        facts: { status: { value: "liquidation", source: "companies_house", at: AT }, employees: { value: "11-50", count: 20, min: 11, max: 50, source: "wikidata", at: AT } },
        directors: [],
        log: [],
      },
    };
    const plan = planEnrichmentWrite({
      company: {
        name: "Smile", website: "https://smile.co.uk", domain: "smile.co.uk", email: null, phone: null, address: null, city: "Leeds", country: "GB", category: "dentist", enrichment: {},
        hiring: null,
        facts: { status: { value: "active", source: "companies_house", at: "2026-01-01" }, registry_ids: { value: { companies_house: "1" }, at: "2026-01-01" } },
      },
      outcome,
      existingContacts: [],
      profile: { categories: ["dentist"], locations: ["Leeds"], tech: [], minPeople: 5, maxPeople: 50 },
      at: AT,
    });
    expect(plan.companyPatch.hiring).toEqual(hiring);
    expect(plan.companyPatch.facts).toMatchObject({ status: { value: "liquidation" }, employees: { count: 20 }, registry_ids: { value: { companies_house: "1" } } });
    expect(plan.inserts.map((c) => [c.full_name, c.source.kind, c.enrichment.role?.source])).toEqual([
      ["Nia New", "companies_house", "companies_house"],
      ["Old Hand", "companies_house", "companies_house"],
    ]);
    expect(plan.signals.map((s) => [s.kind, s.title])).toEqual([
      ["hiring", "Hiring: 4 open roles on Greenhouse (Clinical)"],
      ["registry", "Company status changed: active to liquidation"],
      ["registry", "New director: Nia New (appointed 2026-10-01)"],
    ]);
    expect(plan.score.reasons.find((r) => r.factor === "size")?.text).toMatch(/About 20 employees \(Wikidata\), in the wanted range/);
    expect(plan.score.reasons.find((r) => r.factor === "hiring")?.points).toBe(5);
    expect(plan.summary).toMatchObject({ open_roles: 4, signals: 3 });
  });

  it("keeps the last hiring summary when the board wasn't checked, and raises no repeat signal", () => {
    const plan = planEnrichmentWrite({
      company: { name: "Smile", website: "https://smile.co.uk", domain: "smile.co.uk", email: null, phone: null, address: null, city: null, country: null, category: null, enrichment: {}, hiring },
      outcome: { facts: site, pattern: null, companyEmail: null, people: [], log: [], costCredits: 0 },
      existingContacts: [],
      profile: { categories: [], locations: [], tech: [] },
      at: AT,
    });
    expect("hiring" in plan.companyPatch).toBe(false);
    expect("facts" in plan.companyPatch).toBe(false);
    expect(plan.signals).toEqual([]);
    expect(plan.score.reasons.find((r) => r.factor === "hiring")?.points).toBe(5);
  });
});
