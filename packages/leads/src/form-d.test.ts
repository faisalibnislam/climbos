// SEC Form D: the full-text search, the filing XML, filters, one row per
// company, and the search end to end. Real filings saved from sec.gov are the
// fixtures (fixtures/form-d). No network: injected fetch.
import { describe, expect, it } from "vitest";
import {
  filterFunded,
  findRecentlyFunded,
  formDFilingUrl,
  formDSearchUrl,
  formDTextQuery,
  formDXmlUrl,
  industryGroupOf,
  latestPerIssuer,
  parseFormDSearch,
  parseFormDXml,
  SecRefusedError,
  validSecUserAgent,
  windowDates,
  FORM_D_NOT_SET_UP,
  type FundedCompany,
} from "./form-d";
import { fakeFetch, fixture } from "./test-helpers";
import { findCompanyWebsite } from "./web-discovery";

const NOW = new Date("2026-11-30T15:00:00Z");
const UA = "climbOS research hello@climbos.app";
const DELOS = ["0002159786-26-000001", "0002159786-26-000002", "0002159786-26-000004"];
const xml = (accession: string) => fixture(`form-d/${accession}.xml`);
const search = () => fixture("form-d/search-tx.json");

describe("Form D search URL", () => {
  it("asks for Form D (and its amendments) in one state over the window, with the industry's words", () => {
    const u = new URL(formDSearchUrl({ state: "TX", industry: "technology", days: 30 }, NOW));
    expect(u.origin + u.pathname).toBe("https://efts.sec.gov/LATEST/search-index");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      q: '"Computers" OR "Telecommunications" OR "Other Technology" -"Pooled Investment Fund"',
      forms: "D",
      dateRange: "custom",
      startdt: "2026-10-31",
      enddt: "2026-11-30",
      locationCodes: "TX",
    });
    expect(new URL(formDSearchUrl({ state: "TX", industry: "technology", days: 30 }, NOW, 200)).searchParams.get("from")).toBe("200");
  });

  it("lists every state and DC for all states, and lets the XML decide for other and any", () => {
    const u = new URL(formDSearchUrl({ state: "all", industry: "any", days: 180 }, NOW));
    const codes = u.searchParams.get("locationCodes")!.split(",");
    expect(codes).toHaveLength(51);
    expect(codes).toContain("DC");
    expect(u.searchParams.get("startdt")).toBe("2026-06-03");
    expect(formDTextQuery("any")).toBe('-"Pooled Investment Fund"');
    expect(formDTextQuery("other")).toBe('-"Pooled Investment Fund"');
    expect(windowDates(90, NOW)).toEqual({ start: "2026-09-01", end: "2026-11-30" });
  });

  it("parses a page of hits and refuses EDGAR's error answers", () => {
    const page = parseFormDSearch(JSON.parse(search()));
    expect(page.total).toBe(5);
    expect(page.hits[0]).toEqual({ accession: "0002159786-26-000001", cik: "0002159786", form: "D", filedOn: "2026-11-02", name: "Delos Meridian Corp." });
    expect(page.hits.map((h) => h.form)).toEqual(["D", "D/A", "D/A", "D", "D"]);
    // Hits without an accession number, a CIK or a date are skipped.
    expect(parseFormDSearch({ hits: { total: { value: 1 }, hits: [{ _id: "x", _source: { ciks: [], form: "D" } }] } }).hits).toEqual([]);
    expect(() => parseFormDSearch({ errorType: "ResponseError", errorMessage: "Result window is too large" })).toThrow(/Result window is too large/);
    expect(() => parseFormDSearch("<html>")).toThrow(/error/);
  });

  it("builds the filing's links on sec.gov", () => {
    expect(formDXmlUrl("0002159786", DELOS[2]!)).toBe("https://www.sec.gov/Archives/edgar/data/2159786/000215978626000004/primary_doc.xml");
    expect(formDFilingUrl("0002159786", DELOS[2]!)).toBe("https://www.sec.gov/Archives/edgar/data/2159786/000215978626000004/0002159786-26-000004-index.htm");
  });
});

describe("Form D XML", () => {
  it("reads the issuer, the industry, the amounts and the related people from a real filing", () => {
    const f = parseFormDXml(xml(DELOS[2]!))!;
    expect(f).toMatchObject({
      name: "Delos Meridian Corp.",
      city: "San Antonio",
      state: "TX",
      entityType: "Corporation",
      industryType: "Computers",
      industry: "technology",
      amendment: true,
      firstSaleOn: "2026-10-16",
      amountSold: 55000,
      offeringAmount: 1500000,
      offeringIndefinite: false,
    });
    expect(f.relatedPersons).toEqual([
      { name: "Russell Owen Owen", roles: ["Executive Officer", "Director"], clarification: "President and CEO" },
      { name: "Stevi Danae Sharp", roles: ["Director"], clarification: "Secretary" },
      { name: "Travis Wayne Willmann", roles: ["Director"], clarification: "Treasurer" },
    ]);
    // Related people's addresses are never read.
    expect(JSON.stringify(f)).not.toMatch(/North Las Vegas|REDACTED|\b00000\b/);
    expect(parseFormDXml(xml(DELOS[0]!))).toMatchObject({ amendment: false, amountSold: 30000, offeringAmount: 500000 });
  });

  it("marks pooled investment funds and skips related 'people' that are companies", () => {
    const f = parseFormDXml(xml("0002164506-26-000001"))!;
    expect(f).toMatchObject({ name: "Buildz Fund TX, LLC", industryType: "Pooled Investment Fund", industry: null });
    expect(f.relatedPersons.map((p) => p.name)).toEqual(["Randall R. Kendrick", "Jay Soni", "Adeel Khan"]);
  });

  it("copes with namespaces, entities, an open-ended offering, and refuses a cut-off file", () => {
    const doc = `<?xml version="1.0"?><d:edgarSubmission xmlns:d="x"><d:primaryIssuer><d:entityName>Fish &amp; Chips &#x26; Co</d:entityName>
      <d:issuerAddress><d:city>AUSTIN</d:city><d:stateOrCountry>tx</d:stateOrCountry></d:issuerAddress></d:primaryIssuer>
      <d:offeringData><d:industryGroup><d:industryGroupType>Restaurants</d:industryGroupType></d:industryGroup>
      <d:offeringSalesAmounts><d:totalOfferingAmount>Indefinite</d:totalOfferingAmount><d:totalAmountSold>1,200</d:totalAmountSold></d:offeringSalesAmounts>
      </d:offeringData></d:edgarSubmission>`;
    expect(parseFormDXml(doc)).toMatchObject({ name: "Fish & Chips & Co", city: "Austin", state: "TX", industry: "other", amountSold: 1200, offeringAmount: null, offeringIndefinite: true, amendment: false });
    expect(parseFormDXml(xml(DELOS[2]!).slice(0, 3000))).toBeNull();
    expect(parseFormDXml("<html>not a filing</html>")).toBeNull();
  });

  it("maps Form D's industry types to their groups", () => {
    expect(industryGroupOf("Biotechnology")).toBe("health_care");
    expect(industryGroupOf("REITS and Finance")).toBe("real_estate");
    expect(industryGroupOf("Oil and Gas")).toBe("energy");
    expect(industryGroupOf("Investing")).toBe("financial");
    expect(industryGroupOf("Business Services")).toBe("other");
    expect(industryGroupOf("Something New")).toBe("other");
    expect(industryGroupOf("pooled investment fund")).toBeNull();
  });
});

describe("one row per company, and filters", () => {
  it("keeps each issuer's latest filing and counts its filings in the window", () => {
    const page = parseFormDSearch(JSON.parse(search()));
    const rows = latestPerIssuer([...page.hits].reverse());
    expect(rows.map((r) => [r.accession, r.filings])).toEqual([
      ["0002164506-26-000001", 1],
      ["0002159786-26-000004", 3],
      ["0002159921-26-000001", 1],
    ]);
  });

  const funded = (name: string, d: Partial<FundedCompany["formD"]>): FundedCompany =>
    ({ name, formD: { state: "TX", industry: "technology", amountSold: 0, ...d } }) as FundedCompany;

  it("filters by state, industry and the amount raised", () => {
    const all = [
      funded("A", { amountSold: 5_000_000 }),
      funded("B", { amountSold: 50_000 }),
      funded("C", { state: "CA", amountSold: 9_000_000 }),
      funded("D", { industry: "energy", amountSold: 2_000_000 }),
      funded("E", { amountSold: null }),
    ];
    const names = (f: Parameters<typeof filterFunded>[1]) => filterFunded(all, f).map((c) => c.name);
    expect(names({ state: "TX", industry: "technology" })).toEqual(["A", "B", "E"]);
    expect(names({ state: "TX", industry: "technology", minAmount: 1_000_000 })).toEqual(["A"]);
    expect(names({ state: "all", industry: "any", minAmount: 1_000_000 })).toEqual(["A", "C", "D"]);
    expect(names({ state: "CA", industry: "any" })).toEqual(["C"]);
  });
});

describe("findRecentlyFunded", () => {
  const routes = () => ({
    [formDSearchUrl({ state: "TX", industry: "technology", days: 30 }, NOW)]: { body: search(), headers: { "content-type": "application/json" } },
    ...Object.fromEntries([...DELOS, "0002164506-26-000001"].map((a) => [formDXmlUrl(a.slice(0, 10), a), { body: xml(a), headers: { "content-type": "text/xml" } }])),
  });

  it("lists, reads each company's latest filing politely, and returns one row per company", async () => {
    const { fetch, calls } = fakeFetch(routes());
    const waits: number[] = [];
    const stages: string[] = [];
    const r = await findRecentlyFunded(
      { state: "TX", industry: "technology", days: 30 },
      { userAgent: UA, fetch, now: () => NOW, sleep: async (ms) => void waits.push(ms), onProgress: (u) => stages.push(u.stage) },
    );
    // Delos once (its latest amendment), the pooled fund dropped, the unreadable filing (404) skipped.
    expect(r.companies).toHaveLength(1);
    expect(r).toMatchObject({ total: 5, read: 3, capped: false });
    const [c] = r.companies;
    expect(c).toMatchObject({
      name: "Delos Meridian Corp.",
      website: null,
      domain: null,
      city: "San Antonio",
      country: "US",
      category: "Computers",
      source: { kind: "sec_form_d", id: "0002159786-26-000004", cik: "0002159786", filed: "2026-11-10", url: formDFilingUrl("0002159786", "0002159786-26-000004") },
      formD: { form: "D/A", amendment: true, filings: 3, amountSold: 55000, offeringAmount: 1500000, industry: "technology", state: "TX" },
    });
    expect(c!.address).toMatch(/San Antonio, TX \d{5}$/);
    // Only the latest Delos filing is read; every request names climbOS and a contact address.
    expect(calls.map((x) => x.url).filter((u) => u.includes("2159786"))).toEqual([formDXmlUrl("0002159786", DELOS[2]!)]);
    expect(new Set(calls.map((x) => x.headers["user-agent"]))).toEqual(new Set([UA]));
    expect(calls).toHaveLength(4);
    expect(waits.length).toBeGreaterThan(0);
    expect(stages).toEqual(expect.arrayContaining(["Reading recent Form D filings", "Reading each filing", "Tidying the results"]));
  });

  it("never asks the SEC without a contact address, and stops on a 403", async () => {
    const { fetch, calls } = fakeFetch(routes());
    for (const ua of ["", "climbOS", "hello@climbos.app"]) {
      expect(validSecUserAgent(ua)).toBe(false);
      await expect(findRecentlyFunded({ state: "TX", industry: "technology", days: 30 }, { userAgent: ua, fetch, now: () => NOW })).rejects.toThrow(FORM_D_NOT_SET_UP);
    }
    expect(calls).toHaveLength(0);
    expect(validSecUserAgent(UA)).toBe(true);

    const refused = fakeFetch({ [formDSearchUrl({ state: "TX", industry: "technology", days: 30 }, NOW)]: { status: 403, body: "Your request has been identified as part of a network of automated tools" } });
    await expect(findRecentlyFunded({ state: "TX", industry: "technology", days: 30 }, { userAgent: UA, fetch: refused.fetch, now: () => NOW, sleep: async () => {} })).rejects.toBeInstanceOf(SecRefusedError);
    await expect(findRecentlyFunded({ state: "ZZ", industry: "technology", days: 30 }, { userAgent: UA, fetch, now: () => NOW })).rejects.toThrow(/US state/);
  });

  it("reads at most maxFilings companies and says the search was capped", async () => {
    const { fetch } = fakeFetch(routes());
    const r = await findRecentlyFunded({ state: "TX", industry: "technology", days: 30 }, { userAgent: UA, fetch, now: () => NOW, sleep: async () => {}, maxFilings: 1 });
    expect(r).toMatchObject({ read: 1, capped: true });
  });
});

describe("findCompanyWebsite", () => {
  const results = (rows: { title: string; url: string }[]) => async (q: string) => (seen.push(q), rows.map((r) => ({ ...r, snippet: "" })));
  let seen: string[] = [];

  it("keeps the first result whose domain or title is the company, never a directory", async () => {
    seen = [];
    const found = await findCompanyWebsite(
      { name: "Delos Meridian Corp.", city: "San Antonio", region: "TX" },
      results([
        { title: "Delos Meridian Corp - Crunchbase", url: "https://www.crunchbase.com/organization/delos-meridian" },
        { title: "Top 10 software companies in San Antonio", url: "https://example-list.com/top" },
        { title: "Delos Meridian | Secure computing", url: "https://www.delosmeridian.com/about" },
      ]),
    );
    expect(seen).toEqual(['"Delos Meridian" San Antonio TX']);
    expect(found).toEqual({ website: "https://www.delosmeridian.com/", domain: "delosmeridian.com", url: "https://www.delosmeridian.com/about", confidence: 0.85 });
  });

  it("gives null when nothing looks like the company's own site", async () => {
    expect(await findCompanyWebsite({ name: "Contoro Inc." }, results([{ title: "Robots news", url: "https://robots.example/contoro-raises" }]))).toBeNull();
    expect(await findCompanyWebsite({ name: "Inc." }, results([]))).toBeNull();
  });
});
