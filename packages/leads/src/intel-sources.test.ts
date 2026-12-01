// Step 2 intelligence sources (packages/leads/src/intel), against recorded answers in
// fixtures/intel (no network):
//   - real recordings, 2026-12-01: TED, Find a Tender (contact people redacted), Contracts
//     Finder, SEC EDGAR company concepts (Palantir, CIK 1321655, including a real 404), and a
//     Companies House inline XBRL accounts document (officer names redacted);
//   - GSA's published SAM.gov example (no SAM.gov key was available), contacts redacted;
//   - Companies House filing history and document metadata built from the API reference
//     (no key was available), named "constructed-from-docs";
//   - search results for Reddit and LinkedIn are written inline below and are labelled as
//     constructed: Serper answers cost money per query and weren't recorded.
import { describe, expect, it } from "vitest";
import { fakeFetch, fixture, type FakeRoute } from "./test-helpers";
import { intentTerms } from "./intent/terms";
import { directorResignations, directorAppointments } from "./signals-registers";
import { diffTools, toolSignals, type StoredTool } from "./tools";
import { detectTechEvidence } from "./tech";
import {
  buyerMatches,
  companyMentionQueries,
  companyMentionSignals,
  competitorMentions,
  competitorToolSignals,
  complianceSignals,
  detectCertifications,
  execRole,
  financialSignals,
  isSecurityTxt,
  ixNumber,
  marketMentions,
  matchTender,
  parseContractsFinderOpen,
  parseFindATender,
  parseIxbrlAccounts,
  parseSamGov,
  parseSecConcept,
  parseTed,
  readChFinancials,
  readCompliance,
  readFindATender,
  readSecFinancials,
  readTed,
  retryAfterMs,
  samSearchUrl,
  secConceptUrl,
  sourceClient,
  SourceError,
  teamChanges,
  teamExecs,
  tedQuery,
  tenderClient,
  tenderSignal,
  topicQueries,
  financialClient,
  type SourceAdapterInfo,

} from "./intel-sources";

const json = (name: string) => JSON.parse(fixture(`intel/${name}`));
const NOW = Date.parse("2026-12-01T12:00:00Z");

/** A clock that only moves when the code sleeps, so waits can be measured exactly. */
function fakeClock(start = NOW) {
  let t = start;
  const sleeps: number[] = [];
  return { now: () => t, sleep: async (ms: number) => void (sleeps.push(ms), (t += ms)), sleeps };
}

const INFO: SourceAdapterInfo = {
  id: "test",
  name: "Test source",
  homepage: "https://example.test",
  auth: { kind: "none" },
  rateLimit: { requests: 2, perMs: 1_000, published: "2 a second" },
  retry: { attempts: 3, baseMs: 1_000, maxWaitMs: 10_000 },
  cost: "Free",
  terms: "Test",
  attribution: "Test",
  checked: "2026-12-01",
};

describe("source adapter: rate limit, retry, usage", () => {
  it("spaces requests to the published limit", async () => {
    const clock = fakeClock();
    const f = fakeFetch({ "https://api.example.test/a": { body: "{}" } });
    const c = sourceClient(INFO, { fetch: f.fetch, ...clock });
    await Promise.all([c.json({ url: "https://api.example.test/a" }), c.json({ url: "https://api.example.test/a" }), c.json({ url: "https://api.example.test/a" })]);
    // Two a second: 500 ms apart.
    expect(clock.sleeps).toEqual([500, 500]);
    expect(c.usage()).toEqual({ requests: 3, retries: 0, failures: 0, rateLimited: 0 });
  });

  it("retries 429 after Retry-After and 503 with growing waits, then answers", async () => {
    const clock = fakeClock();
    let n = 0;
    const f = fakeFetch({ "https://api.example.test/b": (): FakeRoute => (++n === 1 ? { status: 429, headers: { "retry-after": "3" } } : n === 2 ? { status: 503 } : { body: '{"ok":1}', headers: { "content-type": "application/json" } }) });
    const c = sourceClient(INFO, { fetch: f.fetch, ...clock });
    const r = await c.json<{ ok: number }>({ url: "https://api.example.test/b" });
    expect(r.body).toEqual({ ok: 1 });
    expect(clock.sleeps.filter((ms) => ms >= 1_000)).toEqual([3_000, 2_000]);
    expect(c.usage()).toMatchObject({ requests: 3, retries: 2, rateLimited: 1, failures: 0 });
  });

  it("gives up after its attempts, and stops at once when asked to wait longer than it will", async () => {
    const clock = fakeClock();
    const down = fakeFetch({ "https://api.example.test/c": { status: 502 } });
    const c = sourceClient(INFO, { fetch: down.fetch, ...clock });
    await expect(c.json({ url: "https://api.example.test/c" })).rejects.toMatchObject({ name: "SourceError", status: 502 });
    expect(down.calls).toHaveLength(3);
    const slow = fakeFetch({ "https://api.example.test/d": { status: 429, headers: { "retry-after": "600" } } });
    const c2 = sourceClient(INFO, { fetch: slow.fetch, ...fakeClock() });
    const e = await c2.json({ url: "https://api.example.test/d" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SourceError);
    expect((e as SourceError).refused).toBe(true);
    expect(slow.calls).toHaveLength(1);
    expect(retryAfterMs("Wed, 02 Dec 2026 12:00:00 GMT", NOW)).toBe(86_400_000);
  });

  it("treats an expected 404 as an answer, and a refused key as a refusal", async () => {
    const f = fakeFetch({ "https://api.example.test/e": { status: 404 }, "https://api.example.test/f": { status: 403 } });
    const c = sourceClient(INFO, { fetch: f.fetch, ...fakeClock() });
    expect((await c.json({ url: "https://api.example.test/e", okStatuses: [404] })).status).toBe(404);
    await expect(c.json({ url: "https://api.example.test/f" })).rejects.toMatchObject({ refused: true, status: 403 });
  });
});

describe("open tenders", () => {
  it("reads TED notices: English title, buyer, country, CPV, budget, deadline, link", () => {
    const t = parseTed(json("ted-search-software-2026-11-24.json"));
    expect(t).toHaveLength(5);
    expect(t[0]).toMatchObject({
      source: "ted",
      noticeId: "814260-2026",
      title: expect.stringContaining("Software package and information systems"),
      buyer: "Kymenlaakson hyvinvointialue",
      country: "FI",
      cpv: ["48000000"],
      budget: { amount: 240000, currency: "EUR" },
      deadlineAt: "2026-12-09T12:00:00.000Z",
      procedure: "open",
      status: "open",
      url: "https://ted.europa.eu/en/notice/-/detail/814260-2026",
    });
    expect(t[0]!.publishedAt).toBe("2026-11-24T12:00:00.000Z");
    expect(tedQuery("2026-11-24T00:00:00Z", ['cloud "hosting"', "software"])).toBe(
      'PD>=20261124 AND notice-type IN (cn-standard cn-social cn-desg pin-cfc-standard pin-cfc-social) AND (FT~"cloud hosting" OR FT~"software")',
    );
  });

  it("reads Find a Tender OCDS releases and never keeps contact people", () => {
    const t = parseFindATender(json("find-a-tender-tender-2026-11-25-contacts-redacted.json"));
    expect(t.map((x) => x.noticeId)).toEqual(["111530-2026", "111450-2026"]);
    expect(t[1]).toMatchObject({ buyer: "Shetland Islands Council", country: "GB", budget: { amount: 6000000, currency: "GBP" }, cpv: ["50246100"], categories: ["Dry-docking services"], procedure: "Open procedure", status: "open", deadlineAt: "2027-01-11T12:00:00.000Z" });
    expect(JSON.stringify(t)).not.toContain("[redacted]");
  });

  it("reads Contracts Finder open notices with their value range", () => {
    const t = parseContractsFinderOpen(json("contracts-finder-open-software.json"));
    expect(t).toHaveLength(4);
    expect(t[0]).toMatchObject({ source: "contracts_finder", buyer: "YPO", cpv: ["35710000"], budget: { amount: 50000000, max: 500000000, currency: "GBP" }, status: "open", country: "GB" });
    expect(t.find((x) => x.title.startsWith("Digital Signage"))).toMatchObject({ status: "planned", deadlineAt: null, budget: { amount: 16368, max: null } });
  });

  it("reads GSA's SAM.gov example (an award notice is not an open tender) and builds the search URL", () => {
    const t = parseSamGov(json("sam-gov-docs-example-1-contacts-redacted.json"));
    expect(t[0]).toMatchObject({ noticeId: "5b345bbb7127b91a3ad577b203fc6f68", status: "awarded", naics: ["236220"], location: "Milwaukee, WI", country: "US", url: "https://sam.gov/opp/5b345bbb7127b91a3ad577b203fc6f68/view" });
    expect(matchTender(t[0]!, intentTerms({ keywords: ["office renovation"] }))).toBeNull();
    const url = new URL(samSearchUrl("KEY", "2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", 2));
    expect(url.searchParams.get("postedFrom")).toBe("11/30/2026");
    expect(url.searchParams.getAll("ptype")).toEqual(["o", "k", "p", "r"]);
    expect(url.searchParams.get("offset")).toBe("2");
  });

  it("matches tenders to the offer: title counts most; no terms, no match", () => {
    const [fin, spain] = parseTed(json("ted-search-software-2026-11-24.json"));
    const terms = intentTerms({ keywords: ["learning management system", "software maintenance"], offerings: "Information systems" });
    expect(matchTender(fin!, terms)).toMatchObject({ terms: ["Information systems"], score: 0.45 });
    expect(matchTender(spain!, intentTerms({ keywords: ["toponymy"] }))).toBeNull();
    expect(matchTender(fin!, [])).toBeNull();
  });

  it("knows when a tracked company is the buyer, and writes it as a tender signal", () => {
    const t = parseFindATender(json("find-a-tender-tender-2026-11-25-contacts-redacted.json"))[1]!;
    expect(buyerMatches(t, [{ id: "c1", names: ["Shetland Islands Council"] }, { id: "c2", names: ["Shetland Islands Council Holdings"] }])).toEqual(["c1"]);
    const s = tenderSignal(t, null);
    expect(s).toMatchObject({ kind: "tender", source: "find_a_tender", dedupeKey: "tender:find_a_tender:111450-2026", strength: 0.75, sourceUrl: "https://www.find-tender.service.gov.uk/Notice/111450-2026" });
    expect(s.title).toContain("£6M");
  });

  it("follows TED's iteration token and Find a Tender's cursor, page by page", async () => {
    const body = json("ted-search-software-2026-11-24.json");
    let tedCalls = 0;
    const page = (token: string | null) => ({ body: JSON.stringify({ ...body, notices: Array.from({ length: 100 }, (_, i) => ({ ...body.notices[i % 5], "publication-number": `${tedCalls}-${i}` })), iterationNextToken: token }), headers: { "content-type": "application/json" } });
    const fts = json("find-a-tender-tender-2026-11-25-contacts-redacted.json");
    const next = "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages?stages=tender&limit=100&cursor=abc";
    const f = fakeFetch({
      "https://api.ted.europa.eu/v3/notices/search": () => (++tedCalls === 1 ? page("t2") : page(null)),
      "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages?stages=tender&limit=100&updatedFrom=2026-11-30T00%3A00%3A00": { body: JSON.stringify({ ...fts, links: { next } }) },
      [next]: { body: JSON.stringify(fts) },
    });
    const ted = await readTed(tenderClient("ted", { fetch: f.fetch, ...fakeClock() }), { fromIso: "2026-11-30T00:00:00Z", phrases: ["software"] });
    expect(ted.pages).toBe(2);
    expect(ted.tenders).toHaveLength(200);
    expect(JSON.parse(f.calls[1]!.body!).iterationNextToken).toBe("t2");
    const uk = await readFindATender(tenderClient("find_a_tender", { fetch: f.fetch, ...fakeClock() }), { fromIso: "2026-11-30T00:00:00Z" });
    expect(uk.pages).toBe(2);
    expect(uk.tenders).toHaveLength(4);
  });
});

describe("reported financials", () => {
  it("keeps annual 10-K figures, one per year (latest filing), from SEC company concepts", () => {
    const rev = parseSecConcept(json("sec-companyconcept-palantir-RevenueFromContractWithCustomerExcludingAssessedTax.json"), "revenue", "1321655");
    const fy = rev.filter((f) => f.periodEnd >= "2023-01-01");
    expect(fy.map((f) => [f.periodEnd, f.value, f.filed])).toEqual([
      ["2023-12-31", 2225012000, "2026-02-17"],
      ["2024-12-31", 2865507000, "2026-02-17"],
      ["2025-12-31", 4475446000, "2026-02-17"],
    ]);
    expect(fy[2]).toMatchObject({ currency: "USD", form: "10-K", concept: "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", sourceUrl: expect.stringMatching(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1321655\/\d+\/$/) });
    const assets = parseSecConcept(json("sec-companyconcept-palantir-Assets.json"), "total_assets", "1321655");
    expect(assets.at(-1)).toMatchObject({ periodStart: null, periodEnd: "2025-12-31", value: 8900392000 });
  });

  it("reads a filer's concepts (a 404 concept skipped) and finds growth and turning profitable", async () => {
    const ua = "climbOS test admin@example.com";
    const routes: Record<string, { status?: number; body: string; headers?: Record<string, string> }> = {};
    for (const c of ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "NetIncomeLoss", "Assets"])
      routes[secConceptUrl("1321655", c)] = c === "Revenues" ? { status: 404, body: fixture("intel/sec-companyconcept-palantir-Revenues.json"), headers: { "content-type": "application/xml" } } : { body: fixture(`intel/sec-companyconcept-palantir-${c}.json`), headers: { "content-type": "application/json" } };
    const f = fakeFetch(routes);
    const figures = await readSecFinancials(financialClient("sec_edgar", { fetch: f.fetch, ...fakeClock() }), "1321655", { userAgent: ua, now: NOW });
    expect(f.calls.every((c) => c.headers["user-agent"] === ua)).toBe(true);
    expect(new Set(figures.map((x) => x.metric))).toEqual(new Set(["revenue", "net_income", "total_assets"]));
    const signals = financialSignals(figures, { now: NOW });
    expect(signals.map((s) => s.title)).toEqual(["Revenue up 56% to $4.5B (FY ending 2025-12-31, SEC 10-K)"]);
    expect(signals[0]).toMatchObject({ kind: "financials", strength: 0.7, dedupeKey: "fin:sec_edgar:revenue:2025-12-31:up", detail: { basis: "reported", previous_value: 2865507000 } });
    // An old filing isn't news; a loss turning to profit is.
    expect(financialSignals(figures, { now: Date.parse("2028-01-01") })).toEqual([]);
    const turned = financialSignals(figures.filter((x) => x.metric === "net_income" && x.periodEnd <= "2023-12-31"), { now: Date.parse("2024-03-01") });
    expect(turned[0]!.title).toMatch(/^Turned profitable: \$209\.8M profit after a -\$373\.7M loss/);
  });

  it("parses inline XBRL accounts: both periods, signs, ISO units only, and no figure from disagreeing tags", () => {
    const html = fixture("intel/companies-house-ixbrl-micro-11624419-names-redacted.xhtml");
    const figs = parseIxbrlAccounts(html, { companyNumber: "11624419", filingId: "MzQ4ODk4NzExMGFkaXF6a2N4", filed: "2025-11-14", form: "micro entity", url: "https://find-and-update.company-information.service.gov.uk/company/11624419" });
    const net = figs.filter((f) => f.metric === "net_assets");
    expect(net.map((f) => [f.periodEnd, f.value, f.currency])).toEqual([["2024-03-31", -1539, "GBP"], ["2025-03-31", -1539, "GBP"]]);
    expect(figs.find((f) => f.metric === "current_assets" && f.periodEnd === "2025-03-31")!.value).toBe(36);
    // Employees are tagged with a currency unit in this filing; they are never read as money.
    expect(figs.some((f) => /Employees/i.test(f.concept))).toBe(false);
    expect(financialSignals(figs, { now: NOW })).toEqual([]);
    // The same figure tagged twice for one period with different values: neither is trusted.
    const conflicting = html.replace("</body>", '<ix:nonFraction contextRef="CY_END" decimals="0" name="core:CurrentAssets" unitRef="GBP">999</ix:nonFraction></body>');
    expect(parseIxbrlAccounts(conflicting, { companyNumber: "x", filingId: null, filed: null, form: null, url: "https://x.test" }).some((f) => f.metric === "current_assets" && f.periodEnd === "2025-03-31")).toBe(false);
    expect(ixNumber("1.234,5", { format: "ixt4:num-comma-decimal", scale: "3", sign: "-" })).toBe(-1234500);
    expect(ixNumber("-", { format: null, scale: null, sign: null })).toBe(0);
  });

  it("reads Companies House accounts once per filing: history, metadata, then the XBRL document", async () => {
    const meta = "https://document-api.company-information.service.gov.uk/document/example-ixbrl-document-id";
    const f = fakeFetch({
      "https://api.company-information.service.gov.uk/company/11624419/filing-history?category=accounts&items_per_page=5": { body: fixture("intel/companies-house-filing-history-constructed-from-docs.json"), headers: { "content-type": "application/json" } },
      [meta]: { body: fixture("intel/companies-house-document-metadata-constructed-from-docs.json"), headers: { "content-type": "application/json" } },
      [`${meta}/content`]: { body: fixture("intel/companies-house-ixbrl-micro-11624419-names-redacted.xhtml"), headers: { "content-type": "application/xhtml+xml" } },
    });
    const client = financialClient("companies_house", { fetch: f.fetch, ...fakeClock() });
    const r = await readChFinancials(client, "11624419", { apiKey: "test-key" });
    expect(r.format).toBe("ixbrl");
    expect(r.latest).toMatchObject({ transactionId: "MzQ4ODk4NzExMGFkaXF6a2N4", madeUpTo: "2025-03-31" });
    expect(r.figures.find((x) => x.metric === "net_assets" && x.periodEnd === "2025-03-31")).toMatchObject({ value: -1539, form: "micro entity", filingId: "MzQ4ODk4NzExMGFkaXF6a2N4" });
    expect(f.calls[2]!.headers.accept).toBe("application/xhtml+xml");
    const again = await readChFinancials(client, "11624419", { apiKey: "test-key", knownTransaction: "MzQ4ODk4NzExMGFkaXF6a2N4" });
    expect(again.unchanged).toBe(true);
    expect(f.calls).toHaveLength(4);
  });
});

describe("leadership changes", () => {
  it("recognises executive titles and leaves others alone", () => {
    expect(execRole("Co-founder & CEO")).toEqual({ level: "c_level", role: "Chief Executive Officer" });
    expect(execRole("Chief Revenue Officer")).toEqual({ level: "c_level", role: "Chief Revenue Officer" });
    expect(execRole("SVP, Sales")).toEqual({ level: "vp", role: "VP of Sales" });
    expect(execRole("Executive Assistant to the CEO")).toBeNull();
    expect(execRole("Vice President of Engineering")).toEqual({ level: "vp", role: "VP of Engineering" });
    expect(execRole("Senior Engineer")).toBeNull();
  });

  it("history: baseline, a new executive, a departure after two misses, a redesign, an unreadable page", () => {
    const d = "acme.test";
    const a = [{ name: "Ada Lovelace", role: "CEO" }, { name: "Grace Hopper", role: "CTO" }, { name: "Alan Turing", role: "VP Engineering" }, { name: "Joan Clarke", role: "Engineer" }];
    const first = teamChanges(null, teamExecs(a, d), { at: "2026-11-01T00:00:00Z", url: "https://acme.test/team", peopleNow: 4 });
    expect(first.signals).toEqual([]);
    expect(first.state.execs).toHaveLength(3);
    expect(JSON.stringify(first.state)).not.toMatch(/Ada|Grace|Alan/);
    const b = [...a.filter((p) => p.name !== "Grace Hopper"), { name: "Katherine Johnson", role: "Chief Financial Officer" }];
    const second = teamChanges(first.state, teamExecs(b, d), { at: "2026-11-08T00:00:00Z", url: "https://acme.test/team", peopleNow: 4 });
    expect(second.signals.map((s) => s.title)).toEqual(["New Chief Financial Officer on their team page"]);
    const third = teamChanges(second.state, teamExecs(b, d), { at: "2026-11-15T00:00:00Z", url: null, peopleNow: 4 });
    expect(third.signals.map((s) => s.title)).toEqual(["Chief Technology Officer no longer on their team page"]);
    expect(third.signals[0]).toMatchObject({ kind: "leadership", source: "team_page", detail: { change: "left" } });
    // Run again: nothing new (the departure is recorded once).
    expect(teamChanges(third.state, teamExecs(b, d), { at: "2026-11-22T00:00:00Z", url: null, peopleNow: 4 }).signals).toEqual([]);
    // A page that lists nobody today keeps the last state.
    expect(teamChanges(third.state, [], { at: "2026-11-29T00:00:00Z", url: null, peopleNow: 0 }).state.execs).toEqual(third.state.execs);
    // Everyone gone at once twice: a redesign, not departures.
    const empty = teamExecs([{ name: "New Person", role: "VP Marketing" }], d);
    const r1 = teamChanges(third.state, empty, { at: "2026-12-06T00:00:00Z", url: null, peopleNow: 1 });
    const r2 = teamChanges(r1.state, empty, { at: "2026-12-13T00:00:00Z", url: null, peopleNow: 1 });
    expect([...r1.signals, ...r2.signals].filter((s) => (s.detail as { change: string }).change === "left")).toEqual([]);
  });

  it("Companies House: resignations as well as appointments, company-level only", () => {
    const body = { items: [{ officer_role: "director", appointed_on: "2026-10-01" }, { officer_role: "director", appointed_on: "2019-01-01", resigned_on: "2026-11-20", name: "SMITH, Jane" }, { officer_role: "secretary", appointed_on: "2015-01-01", resigned_on: "2026-11-20" }] };
    const now = new Date("2026-12-01T00:00:00Z");
    expect(directorAppointments(body, "01234567", now).map((s) => s.title)).toEqual(["New director appointed (Companies House, 2026-10-01)"]);
    const left = directorResignations(body, "01234567", now);
    expect(left.map((s) => [s.title, s.dedupeKey])).toEqual([["A director resigned (Companies House, 2026-11-20)", "ch_director_left:2026-11-20"]]);
    expect(JSON.stringify(left)).not.toContain("SMITH");
  });
});

describe("Reddit and LinkedIn mentions (search results constructed for the test)", () => {
  const terms = intentTerms({ keywords: ["bookkeeping"] });

  it("builds at most four company searches and the workspace's topic searches, with a stable after: date", () => {
    const q = companyMentionQueries("Acme Robotics", { now: NOW });
    expect(q.map((x) => x.query)).toEqual([
      'site:reddit.com "Acme Robotics" after:2026-09-01',
      'site:linkedin.com/jobs "Acme Robotics" after:2026-09-01',
      'site:linkedin.com/posts "Acme Robotics" (appointed OR "joins as" OR "joined" OR "new role" OR "excited to announce") after:2026-09-01',
      '"Acme Robotics" (appoints OR appointed OR names OR hires) (CEO OR CFO OR CTO OR COO OR CMO OR chief OR president OR "vice president")',
    ]);
    const t = topicQueries({ competitors: ["xero"], terms, now: NOW });
    expect(t.map((x) => [x.platform, x.kind, x.topic])).toEqual([["reddit", "switching", "xero"], ["reddit", "looking", "bookkeeping"], ["linkedin", "looking", "bookkeeping"]]);
  });

  it("keeps only results that name the company, from the right site; complaints, LinkedIn jobs and appointments", () => {
    const s = companyMentionSignals(
      "Acme Robotics",
      [
        { use: "reddit", query: "q1", results: [
          { title: "Acme Robotics support is terrible, anyone else?", url: "https://www.reddit.com/r/robotics/comments/abc/acme/", snippet: "Our Acme Robotics arm broke twice", date: "2 weeks ago" },
          { title: "Best robot arms", url: "https://www.reddit.com/r/robotics/comments/def/", snippet: "no names here", date: "3 days ago" },
          { title: "Acme Robotics on a blog", url: "https://blog.example.com/acme", snippet: "Acme Robotics", date: "1 day ago" },
          { title: "Acme Robotics old thread", url: "https://www.reddit.com/r/robotics/comments/old/", snippet: "Acme Robotics", date: "Jan 2, 2024" },
        ] },
        { use: "linkedin_jobs", query: "q2", results: [{ title: "Acme Robotics hiring Bookkeeping Manager in Austin, TX | LinkedIn", url: "https://www.linkedin.com/jobs/view/bookkeeping-manager-at-acme-robotics-123", snippet: "Acme Robotics is hiring" }] },
        { use: "linkedin_posts", query: "q3", results: [{ title: "Acme Robotics appoints Jo Bloggs as Chief Financial Officer", url: "https://www.linkedin.com/posts/acme-robotics_cfo-activity-1", snippet: "Excited to announce" }] },
        { use: "news", query: "q4", results: [{ title: "Acme Robotics names new CEO", url: "https://news.example.com/acme-ceo", snippet: "", domain: "news.example.com", seendate: "", at: "2026-11-20T00:00:00Z" }] },
      ],
      { now: NOW, terms },
    );
    expect(s.map((x) => [x.kind, x.source, x.reason])).toEqual([
      ["mention", "serper_reddit", "Complaint about them on Reddit"],
      ["hiring", "serper_linkedin", "Hiring for a role that mentions bookkeeping"],
      ["leadership", "serper_linkedin", "Leadership appointment posted on LinkedIn"],
      ["leadership", "serper_news", "Leadership appointment in the news"],
    ]);
    expect(s[0]).toMatchObject({ dedupeKey: "mention:reddit.com/r/robotics/comments/abc/acme", detail: { verification: "observed", complaint: true } });
  });

  it("third-party intent: switching from a competitor, or asking for a provider", () => {
    const [switching, looking] = topicQueries({ competitors: ["xero"], terms, now: NOW });
    const m1 = marketMentions(switching!, [
      { title: "Moving away from Xero, what do you use?", url: "https://www.reddit.com/r/smallbusiness/comments/x1/", snippet: "We're switching from Xero", date: "5 days ago" },
      { title: "Xero tips", url: "https://www.reddit.com/r/xero/comments/x2/", snippet: "how to reconcile", date: "5 days ago" },
    ], { now: NOW, terms });
    expect(m1.map((m) => [m.kind, m.urlKey])).toEqual([["switching", "reddit.com/r/smallbusiness/comments/x1"]]);
    const m2 = marketMentions(looking!, [{ title: "Looking for a bookkeeping service for my bakery", url: "https://old.reddit.com/r/smallbusiness/comments/y1/", snippet: "Any recommendations?", date: "1 week ago" }], { now: NOW, terms });
    expect(m2).toHaveLength(1);
    expect(m2[0]!.postedAt).toBe(new Date(NOW - 7 * 86_400_000).toISOString());
  });
});

describe("compliance and competitors", () => {
  const site = `<html><head><script src="https://app.termly.io/embed.min.js"></script></head><body>
    <h1>Acme</h1><p>We are ISO/IEC 27001 certified and hold Cyber Essentials Plus.</p>
    <a href="/trust">Trust centre</a> <a href="https://www.xero.com/partners">Our Xero integration</a> <p>Migrating from Sage? We help.</p></body></html>`;
  const trust = "<html><body><p>Our SOC 2 Type II report is available on request.</p></body></html>";
  const competitors = [{ domain: "xero.com", name: "xero" }, { domain: "sage.com", name: "Sage" }, { domain: "quickbooks.com", name: "quickbooks" }];

  it("finds stated certifications, security.txt and competitors named or linked", () => {
    expect(detectCertifications("We are ISO 9001 and ISO/IEC 27001 certified; Cyber Essentials Plus.", "https://a.test").map((c) => c.name)).toEqual(["ISO 27001", "ISO 9001", "Cyber Essentials Plus"]);
    expect(isSecurityTxt("Contact: mailto:security@acme.test\nExpires: 2027-01-01T00:00:00Z\n", "text/plain")).toBe(true);
    expect(isSecurityTxt("<html>Contact: x</html>", "text/html")).toBe(false);
    const m = competitorMentions("Our Xero integration. Migrating from Sage? We help.", [{ href: "https://www.xero.com/partners" }], competitors, "acme.test");
    expect(m.map((x) => [x.domain, x.how])).toEqual([["xero.com", "link"]]);
  });

  it("reads the site within robots.txt and records changes once", async () => {
    const f = fakeFetch({
      "https://acme.test/robots.txt": { body: "User-agent: *\nAllow: /\n", headers: { "content-type": "text/plain" } },
      "https://acme.test/": { body: site },
      "https://acme.test/trust": { body: trust },
      "https://acme.test/.well-known/security.txt": { body: "Contact: mailto:security@acme.test\n", headers: { "content-type": "text/plain; charset=utf-8" } },
    });
    const r = await readCompliance("https://acme.test/", competitors, { fetch: f.fetch, sleep: async () => {} });
    expect(r.certifications.map((c) => c.name)).toEqual(["ISO 27001", "Cyber Essentials Plus", "SOC 2"]);
    expect(r.consentTools).toEqual(["Termly"]);
    expect(r.securityTxt).toBe("https://acme.test/.well-known/security.txt");
    expect(r.competitors.map((c) => c.domain)).toEqual(["xero.com"]);
    const first = complianceSignals(r, null, { at: "2026-11-01T00:00:00Z" });
    expect(first.signals.map((s) => [s.kind, s.strength])).toEqual([["compliance", 0.3], ["compliance", 0.3], ["compliance", 0.3], ["competitor", 0.45]]);
    expect(complianceSignals(r, first.state, { at: "2026-11-08T00:00:00Z" }).signals).toEqual([]);
    const later = complianceSignals({ ...r, certifications: [...r.certifications, { name: "ISO 9001", evidence: "ISO 9001", url: "https://acme.test/" }] }, first.state, { at: "2026-11-15T00:00:00Z" });
    expect(later.signals.map((s) => s.title)).toEqual(["Now states ISO 9001 on their site"]);
    expect(competitorToolSignals([{ name: "QuickBooks Online" }], competitors, { at: "2026-11-15T00:00:00Z" })[0]!.title).toBe("Uses QuickBooks Online, from your competitor quickbooks.com");
  });
});

describe("technology history", () => {
  it("detects with evidence and vendor", () => {
    const t = detectTechEvidence('<script src="https://munchkin.marketo.net/munchkin.js"></script>', { "x-hs-hub-id": "123" });
    expect(t.find((x) => x.name === "Marketo")).toMatchObject({ vendor: "Adobe", category: "Marketing automation", evidence: "page contains munchkin.marketo.net", confidence: 0.75 });
    expect(t.find((x) => x.name === "HubSpot CMS")).toMatchObject({ evidence: "header x-hs-hub-id: 123", confidence: 0.9 });
  });

  it("a stop and a start in one group within the window is one replacement", () => {
    const at = (d: string) => `2026-${d}T00:00:00Z`;
    const stored: StoredTool[] = [{ name: "Intercom", grp: "chat", first_seen: at("06-01"), last_seen: at("11-01"), missing: 0, removed_at: null }, { name: "jQuery", grp: "other", first_seen: at("06-01"), last_seen: at("11-01"), missing: 0, removed_at: null }];
    // Week 1: Crisp appears, Intercom is missing once: Crisp "started".
    const w1 = diffTools(stored, [{ name: "Crisp", group: "chat", source: "climbos" }], { at: at("11-08"), firstCheck: false });
    expect(toolSignals(w1, { at: at("11-08"), url: null }).map((s) => s.title)).toEqual(["Started using Crisp (live chat)"]);
    // Week 2: Intercom missing twice: stopped, and Crisp started within the window: one replacement.
    const w2 = diffTools(w1.rows, [{ name: "Crisp", group: "chat", source: "climbos" }], { at: at("11-15"), firstCheck: false });
    const s2 = toolSignals(w2, { at: at("11-15"), url: "https://acme.test/" });
    expect(s2.map((s) => [s.title, s.dedupeKey])).toEqual([["Replaced Intercom with Crisp (live chat)", "tool:replace:intercom:crisp"]]);
    // jQuery (group "other") stopping is history only.
    expect(w2.rows.find((r) => r.name === "jQuery")!.removed_at).toBe(at("11-15"));
    expect(w2.rows.find((r) => r.name === "Crisp")).toMatchObject({ first_seen: at("11-08"), detected_by: "website" });
  });
});


describe("freshness for step 2 kinds (intel/decay.ts)", () => {
  it("built-in profiles for slow and fast kinds; a workspace's own profile wins; tenders count until their deadline", async () => {
    const { KIND_DECAY, DEFAULT_DECAY, profileFor, signalFreshness } = await import("./intel/decay");
    expect(profileFor("financials", {})).toEqual(KIND_DECAY.financials);
    expect(profileFor("financials", { financials: [100, 50, 40, 30, 20, 10] })).toEqual([100, 50, 40, 30, 20, 10]);
    expect(profileFor("funding", {})).toEqual(DEFAULT_DECAY);
    const now = new Date("2026-12-01T00:00:00Z");
    const published = "2026-09-01T00:00:00Z";
    expect(signalFreshness(published, now, profileFor("tender", {}), "2026-12-20T12:00:00Z")).toBe(1);
    expect(signalFreshness(published, now, profileFor("tender", {}), "2026-11-20T12:00:00Z")).toBe(0);
    // Without a deadline, the tender profile: 91 days old is 50%.
    expect(signalFreshness(published, now, profileFor("tender", {}), null)).toBe(0.5);
    // An annual filing nearly a year old still counts 60% (the default profile: 5%).
    expect(signalFreshness("2025-12-20T00:00:00Z", now, profileFor("financials", {}))).toBe(0.6);
  });
});
