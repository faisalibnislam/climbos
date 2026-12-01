// Enrichment fixes (2026-11-30): Reacher waking up, BetterContact in one go,
// pages built by scripts, more job boards and JobPosting data, websites from
// known places, and one technology detector.
import { describe, expect, it, vi } from "vitest";
import { betterContactBatch, betterContactCacheKey, type PaidLookupCache } from "./bettercontact";
import { detectAtsBoards, feedUrl, fetchJobs, parseBambooHr, parseBreezy, parseJobPostingsJsonLd, parsePinpoint, parseWorkday } from "./hiring";
import { enrichCompanyPeople, enrichCompanyWithoutWebsite } from "./people";
import { planEnrichmentWrite, enrichmentSentence } from "./persist";
import { parseReacherKey, reacherClient, ReacherError } from "./reacher";
import { looksClientRendered } from "./render";
import { fakeFetch } from "./test-helpers";
import { detectStack, stackTech, toolsFromTech } from "./tools";
import type { MxResolver } from "./verify";
import { enrichFromWebsite } from "./website";
import { companyDomainFromEmail, domainFromEmails, websiteFromKnownPlaces, websiteFromValue, wikidataWebsiteQuery } from "./website-fallback";
import { snapshotSite } from "./watch";

const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const html = (body: string) => ({ body, headers: { "content-type": "text/html" } });
const mx: MxResolver = async () => [{ exchange: "mx.acme.test", priority: 10 }];

// ---------------------------------------------------------------------------

describe("Reacher on a server that sleeps", () => {
  const verdict = { input: "a@acme.test", is_reachable: "safe", smtp: { is_deliverable: true, is_catch_all: false }, mx: { accepts_mail: true }, misc: {} };

  it("waits for the machine to wake: retries a refused connection and a 503, and says it's waking once", async () => {
    let n = 0;
    const fetch = vi.fn(async () => {
      n++;
      if (n === 1) throw new Error("connect ECONNREFUSED");
      if (n === 2) return new Response("starting", { status: 503 });
      return new Response(JSON.stringify(verdict), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;
    const waking = vi.fn();
    const sleeps: number[] = [];
    const check = reacherClient({ baseUrl: "https://climbos-reacher.fly.dev", secret: "s" }, { fetch, onWaking: waking, sleep: async (ms) => void sleeps.push(ms) });
    expect((await check("a@acme.test")).status).toBe("valid");
    expect(waking).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([2000, 5000]);
    // Awake now: the next check is one request.
    await check("b@acme.test");
    expect(n).toBe(4);
  });

  it("doesn't retry a wrong secret or give up on a server that never wakes without saying why", async () => {
    const bad = vi.fn(async () => new Response('Missing request header "x-reacher-secret"', { status: 400 })) as unknown as typeof globalThis.fetch;
    await expect(reacherClient({ baseUrl: "https://r.test" }, { fetch: bad, sleep: async () => {} })("a@b.co")).rejects.toThrow(/secret/);
    expect(bad).toHaveBeenCalledTimes(1);
    const down = vi.fn(async () => new Response("", { status: 502 })) as unknown as typeof globalThis.fetch;
    await expect(reacherClient({ baseUrl: "https://r.test" }, { fetch: down, sleep: async () => {}, wakeRetries: 2 })("a@b.co")).rejects.toBeInstanceOf(ReacherError);
    expect(down).toHaveBeenCalledTimes(3);
  });

  it("reads its address and secret as saved in the admin console", () => {
    expect(parseReacherKey("https://climbos-reacher.fly.dev s3cret")).toEqual({ baseUrl: "https://climbos-reacher.fly.dev", secret: "s3cret" });
    expect(parseReacherKey("https://r.fly.dev/ | abc")).toEqual({ baseUrl: "https://r.fly.dev", secret: "abc" });
    expect(parseReacherKey('{"url":"https://r.fly.dev","secret":"x"}')).toEqual({ baseUrl: "https://r.fly.dev", secret: "x" });
    expect(parseReacherKey("https://r.fly.dev")).toEqual({ baseUrl: "https://r.fly.dev" });
    expect(parseReacherKey("not a url")).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("BetterContact in one go", () => {
  const BASE = "https://bc.test/api/v2";
  function memoryCache(): PaidLookupCache & { m: Map<string, unknown> } {
    const m = new Map<string, unknown>();
    return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
  }

  it("submits every group before polling, polls them together and matches rows by custom field", async () => {
    const events: string[] = [];
    const f = fakeFetch({
      [`${BASE}/async`]: () => {
        events.push("post");
        return json({ success: true, id: `req-${events.filter((e) => e === "post").length}`, message: "Processing..." }, 201);
      },
      [`${BASE}/async/req-1`]: () => {
        events.push("get-1");
        return json({
          id: "req-1",
          status: "terminated",
          credits_consumed: 1,
          data: [
            // Rows come back in any order: matched by custom field.
            { enriched: true, custom_fields: [{ name: "climbos_key", value: "b", position: 0 }], contact_email_address: null, contact_email_address_status: "not_found" },
            { enriched: true, custom_fields: [{ name: "climbos_key", value: "a", position: 0 }], contact_email_address: "Ana@Acme.test", contact_email_address_status: "deliverable", contact_email_address_provider: "x" },
          ],
        });
      },
      [`${BASE}/async/req-2`]: () => {
        events.push("get-2");
        return json({ id: "req-2", status: "terminated", data: [{ custom_fields: [{ name: "climbos_key", value: "c" }], contact_phone_number: "+447700900123" }] });
      },
    });
    const input = (first: string) => ({ firstName: first, lastName: "Lee", companyDomain: "acme.test" });
    const r = await betterContactBatch(
      [
        { key: "a", input: input("Ana"), email: true, phone: false },
        { key: "b", input: input("Bo"), email: true, phone: false },
        { key: "c", input: input("Cy"), email: false, phone: true },
      ],
      { apiKey: "k", baseUrl: BASE, fetch: f.fetch, sleep: async () => {}, pollIntervalMs: 0 },
    );
    expect(events.slice(0, 2)).toEqual(["post", "post"]);
    expect(events.filter((e) => e.startsWith("get"))).toHaveLength(2);
    expect(r.requests).toBe(2);
    expect(r.results.get("a")).toMatchObject({ found: true, email: "ana@acme.test", emailStatus: "valid" });
    expect(r.results.get("b")).toMatchObject({ found: false });
    expect(r.results.get("c")).toMatchObject({ found: true, phone: "+447700900123" });
    const posts = f.calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body!));
    expect(posts.find((p) => p.enrich_phone_number)).toMatchObject({ enrich_email_address: false, enrich_phone_number: true, data: [{ first_name: "Cy", custom_fields: { climbos_key: "c" } }] });
  });

  it("a lookup that doesn't finish is left running, costs nothing, and is read (not paid again) next time", async () => {
    let done = false;
    const f = fakeFetch({
      [`${BASE}/async`]: json({ success: true, id: "slow" }, 201),
      [`${BASE}/async/slow`]: () =>
        done
          ? json({ id: "slow", status: "terminated", data: [{ custom_fields: [{ name: "climbos_key", value: "a" }], contact_email_address: "ana@acme.test", contact_email_address_status: "deliverable" }] })
          : json({ id: "slow", status: "processing", message: "Processing..." }, 202),
    });
    const cache = memoryCache();
    let clock = 0;
    const req = { key: "a", input: { firstName: "Ana", lastName: "Lee", companyDomain: "acme.test" }, email: true, phone: false };
    const opts = { apiKey: "k", baseUrl: BASE, fetch: f.fetch, cache, maxWaitMs: 10, pollIntervalMs: 0, sleep: async () => void (clock += 6), now: () => clock };
    const first = await betterContactBatch([req], opts);
    expect(first.timedOut).toEqual(["a"]);
    expect(first.results.size).toBe(0);
    expect(cache.m.get(betterContactCacheKey(req))).toEqual({ pending: "slow", key: "a" });

    done = true;
    const second = await betterContactBatch([{ ...req, key: "z" }], opts);
    expect(second.requests).toBe(0); // no new (paid) request
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(second.results.get("z")).toMatchObject({ email: "ana@acme.test" });

    // A third run reads the stored answer: flagged as already paid for.
    const third = await betterContactBatch([{ ...req, key: "y" }], opts);
    expect(third.results.get("y")).toMatchObject({ email: "ana@acme.test", cached: true });
  });

  it("enrichment charges per email and phone found, nothing on a timeout, and stays within the budget", async () => {
    const site = "https://acme.test";
    const f = fakeFetch({
      [`${site}/robots.txt`]: { status: 404 },
      [`${site}/`]: html(`<html><body><h2>Team</h2>
        <div class="team"><h3>Ana Lee</h3><p>Owner</p></div><div class="team"><h3>Bo Chan</h3><p>Manager</p></div><div class="team"><h3>Cy Diaz</h3><p>Sales</p></div>
        <p>Ana Lee, Owner. Bo Chan, Manager. Cy Diaz, Sales.</p></body></html>`),
    });
    const batch = vi.fn(async (requests: { key: string; email: boolean; phone: boolean }[]) => ({
      requests: 1,
      timedOut: requests.slice(2).map((r) => r.key),
      results: new Map([
        [requests[0]!.key, { found: true, email: "ana.lee@acme.test", emailStatus: "valid" as const, rawEmailStatus: "deliverable", phone: "+15550001", provider: "x", creditsConsumed: 11, unverifiedFields: [] }],
        [requests[1]!.key, { found: false, email: null, emailStatus: null, rawEmailStatus: "not_found", phone: null, provider: null, creditsConsumed: 0, unverifiedFields: [] }],
      ]),
    }));
    const people = [
      { name: "Ana Lee", role: "Owner", foundOn: site, email: null, linkedin: null },
      { name: "Bo Chan", role: "Manager", foundOn: site, email: null, linkedin: null },
      { name: "Cy Diaz", role: "Sales", foundOn: site, email: null, linkedin: null },
      { name: "Di Eng", role: "Staff", foundOn: site, email: null, linkedin: null },
    ];
    const out = await enrichCompanyPeople(
      { name: "Acme", website: site, domain: "acme.test" },
      {
        crawl: async () => ({ url: `${site}/`, title: null, description: null, emails: [], phones: [], socials: [], people, tech: [], contactPage: null, address: null }),
        resolveMx: mx,
        betterContactBatch: batch as never,
        allowPaid: true,
        // 3 people fit at the worst case of 1 + 10 credits each.
        budgetCredits: 33,
        paidCostCredits: 1,
        enrichPhone: true,
        phoneCostCredits: 10,
      },
    );
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]![0]).toHaveLength(3);
    // Ana: email (1) + phone (10). Bo: nothing found. Cy: timed out. Di: no budget left.
    expect(out.costCredits).toBe(11);
    const byName = Object.fromEntries(out.people.map((p) => [p.name, p]));
    expect(byName["Ana Lee"]).toMatchObject({ phone: "+15550001", costCredits: 11, email: { address: "ana.lee@acme.test", source: "bettercontact" } });
    expect(byName["Cy Diaz"]!.log.at(-1)).toMatchObject({ source: "bettercontact", costCredits: 0, note: expect.stringMatching(/didn't finish in time\. Nothing was charged/) });
    expect(byName["Di Eng"]!.log.at(-1)).toMatchObject({ source: "bettercontact", note: expect.stringMatching(/no paid credits left/) });
    expect(f.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("pages built by scripts", () => {
  const SPA = `<!doctype html><html><head><title>Acme</title><script type="module" src="/assets/index-Bx81kZ2a.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;
  const RENDERED = `<html><body><div id="root"><h1>Acme Dental</h1><p>Call us at +44 113 496 0000 or hello@acme.test</p><a href="/team">Team</a>${"<p>We look after families in Leeds.</p>".repeat(20)}</div></body></html>`;

  it("tells an empty app shell from a page with its text", () => {
    expect(looksClientRendered(SPA)).toMatchObject({ clientRendered: true });
    expect(looksClientRendered(`<html><body><app-root></app-root><script src="/main.4f3a9c1b2d.js"></script></body></html>`).clientRendered).toBe(true);
    // Server-rendered by a framework, with real text: left alone.
    expect(looksClientRendered(`<html><body><div id="__next"><h1>Acme</h1>${"<p>Plenty of words about the business here.</p>".repeat(30)}</div><script src="/_next/static/chunks/main-abc123.js"></script></body></html>`).clientRendered).toBe(false);
    // A short plain page with no app signs.
    expect(looksClientRendered("<html><body><p>Coming soon.</p></body></html>").clientRendered).toBe(false);
  });

  it("enrichment reads a script-built page through the browser, and only pages robots.txt allows", async () => {
    const site = "https://acme.test";
    const f = fakeFetch({
      [`${site}/robots.txt`]: { body: "User-agent: *\nDisallow: /private", headers: { "content-type": "text/plain" } },
      [`${site}/`]: html(SPA),
      [`${site}/sitemap.xml`]: { status: 404 },
    });
    const rendered: string[] = [];
    const facts = await enrichFromWebsite(site, { fetch: f.fetch, maxPages: 1, render: async (url) => (rendered.push(url), { html: RENDERED, url }) });
    expect(rendered).toEqual([`${site}/`]);
    expect(facts.emails.map((e) => e.address)).toEqual(["hello@acme.test"]);
    expect(facts.rendered).toBe(1);

    // Without a browser the plain page is used, and nothing breaks.
    const plain = await enrichFromWebsite(site, { fetch: f.fetch, maxPages: 1, render: null });
    expect(plain.emails).toEqual([]);
    // robots.txt says no: nothing is fetched or rendered.
    const blocked = vi.fn();
    await enrichFromWebsite(`${site}/private`, { fetch: f.fetch, render: blocked });
    expect(blocked).not.toHaveBeenCalled();
  });

  it("the weekly watch snapshots the browser's view, or nothing (never the empty shell)", async () => {
    const site = "https://acme.test";
    const f = fakeFetch({ [`${site}/robots.txt`]: { status: 404 }, [`${site}/`]: html(SPA) });
    const withBrowser = await snapshotSite(site, { fetch: f.fetch, sleep: async () => {}, render: async (url) => ({ html: RENDERED, url }) });
    expect(withBrowser.pages[0]!.content).toMatch(/Acme Dental/);
    const without = await snapshotSite(site, { fetch: f.fetch, sleep: async () => {} });
    expect(without.pages).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("more job boards", () => {
  it("recognises Workday, BambooHR, Breezy, Pinpoint, Rippling, JazzHR and Homerun boards, never Indeed or LinkedIn Jobs", () => {
    const page = `
      <a href="https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers">Jobs</a>
      <a href="https://acme.bamboohr.com/careers">BambooHR</a>
      <a href="https://acme.breezy.hr/">Breezy</a>
      <a href="https://acme.pinpointhq.com/">Pinpoint</a>
      <a href="https://ats.rippling.com/acme-inc/jobs">Rippling</a>
      <a href="https://acme.applytojob.com/apply">JazzHR</a>
      <a href="https://acme.homerun.co/">Homerun</a>
      <a href="https://www.homerun.co/">Homerun's own site</a>
      <a href="https://www.indeed.com/cmp/Acme/jobs">Indeed</a>
      <a href="https://www.linkedin.com/company/acme/jobs/">LinkedIn</a>`;
    expect(detectAtsBoards(page).map((b) => `${b.provider}:${b.token}`)).toEqual([
      "workday:acme/wd5/AcmeCareers",
      "bamboohr:acme",
      "breezy:acme",
      "pinpoint:acme",
      "rippling:acme-inc",
      "jazzhr:acme",
      "homerun:acme",
    ]);
    const [wd] = detectAtsBoards(page);
    expect(feedUrl(wd!)).toBe("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/AcmeCareers/jobs");
  });

  it("reads each feed's roles", () => {
    expect(parseWorkday({ total: 42, jobPostings: [{ title: "Data Engineer", locationsText: "Austin, TX", postedOn: "Posted Today", externalPath: "/job/x" }] })).toEqual({
      total: 42,
      jobs: [{ title: "Data Engineer", department: null, location: "Austin, TX" }],
    });
    expect(parseBambooHr({ result: [{ id: "1", jobOpeningName: "Nurse", departmentLabel: "Clinical", location: { city: "Leeds", state: "West Yorkshire" } }] })).toEqual([
      { title: "Nurse", department: "Clinical", location: "Leeds, West Yorkshire" },
    ]);
    expect(parseBreezy([{ name: "Sales Lead", department: "Sales", location: { name: "Remote", city: null } }])).toEqual([{ title: "Sales Lead", department: "Sales", location: "Remote" }]);
    expect(parsePinpoint({ data: [{ title: "Designer", location: { name: "London" }, job: { department: { name: "Design" } } }] })).toEqual([{ title: "Designer", department: "Design", location: "London" }]);
  });

  it("reads a Workday board with one POST, where robots.txt allows it", async () => {
    const f = fakeFetch({
      "https://acme.wd5.myworkdayjobs.com/robots.txt": { body: "User-agent: *\nAllow: /", headers: { "content-type": "text/plain" } },
      "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/AcmeCareers/jobs": json({ total: 3, jobPostings: [{ title: "A" }, { title: "B" }] }),
    });
    const r = await fetchJobs({ provider: "workday", token: "acme/wd5/AcmeCareers", url: "https://acme.wd5.myworkdayjobs.com/AcmeCareers" }, { fetch: f.fetch });
    expect(r).toMatchObject({ total: 3, more: true, jobs: [{ title: "A" }, { title: "B" }] });
    expect(JSON.parse(f.calls.find((c) => c.method === "POST")!.body!)).toEqual({ appliedFacets: {}, limit: 20, offset: 0, searchText: "" });
    const no = fakeFetch({ "https://acme.breezy.hr/robots.txt": { body: "User-agent: *\nDisallow: /", headers: { "content-type": "text/plain" } } });
    expect(await fetchJobs({ provider: "breezy", token: "acme", url: "https://acme.breezy.hr/" }, { fetch: no.fetch, allowed: async () => false })).toBeNull();
  });

  it("reads schema.org JobPosting data on any careers page", () => {
    const page = `
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Dental Nurse","occupationalCategory":"Clinical",
        "jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Leeds","addressCountry":"GB"}},"description":"<p>Join our &amp; team</p>","validThrough":"2027-01-31"}</script>
      <script type="application/ld+json">{"@graph":[{"@type":["JobPosting"],"title":"Practice Manager","jobLocationType":"TELECOMMUTE"},{"@type":"Organization","name":"Acme"}]}</script>
      <script type="application/ld+json">[{"@type":"JobPosting","title":"Old Role","validThrough":"2020-01-01"},{"@type":"JobPosting","title":"Dental Nurse","jobLocation":{"address":{"addressLocality":"Leeds","addressCountry":"GB"}}}]</script>
      <script type="application/ld+json">{ broken </script>`;
    expect(parseJobPostingsJsonLd(page, new Date("2026-11-30"))).toEqual([
      { title: "Dental Nurse", department: "Clinical", location: "Leeds, GB", text: "Join our & team" },
      { title: "Practice Manager", department: null, location: "Remote" },
    ]);
    expect(parseJobPostingsJsonLd('<script type="application/ld+json">{"@type":"Organization"}</script>')).toBeNull();
    expect(parseJobPostingsJsonLd("<p>no data</p>")).toBeNull();
  });

  it("a careers page with JobPosting data becomes the company's hiring summary in enrichment", async () => {
    const out = await enrichCompanyPeople(
      { name: "Acme", website: "https://acme.test", domain: "acme.test" },
      {
        crawl: async () => ({
          url: "https://acme.test/",
          title: null,
          description: null,
          emails: [],
          phones: [],
          socials: [],
          people: [],
          tech: [],
          contactPage: null,
          address: null,
          jobPostings: { url: "https://acme.test/careers", jobs: [{ title: "Nurse", department: null, location: "Leeds" }, { title: "Receptionist", department: null, location: "Leeds" }] },
        }),
        resolveMx: mx,
        findHiring: async () => null,
      },
    );
    expect(out.hiring).toMatchObject({ provider: "website", board_url: "https://acme.test/careers", open_roles: 2, titles: ["Nurse", "Receptionist"] });
  });
});

// ---------------------------------------------------------------------------

describe("companies without a website", () => {
  it("finds the website from a business email, never a free mailbox", () => {
    expect(companyDomainFromEmail("info@AcmeDental.co.uk")).toBe("acmedental.co.uk");
    expect(companyDomainFromEmail("acme.dental@gmail.com")).toBeNull();
    expect(companyDomainFromEmail("x@mailinator.com")).toBeNull();
    expect(domainFromEmails(["a@gmail.com", "ana@acme.test", "bo@acme.test", "cy@other.test"])).toBe("acme.test");
    expect(websiteFromValue("www.Acme.com/about")).toEqual({ website: "https://www.acme.com/", domain: "acme.com" });
  });

  it("tries the company's email, its people's, then the Directory before any search", async () => {
    expect(await websiteFromKnownPlaces({ name: "Acme", email: "hello@acme.test", contactEmails: [], source: null }, { offline: true })).toMatchObject({ domain: "acme.test", source: "company_email" });
    expect(await websiteFromKnownPlaces({ name: "Acme", email: "acme@gmail.com", contactEmails: ["ana@acme.test"], source: null }, { offline: true })).toMatchObject({ source: "contact_email" });
    const dir = vi.fn(async () => "acmefreight.com");
    expect(await websiteFromKnownPlaces({ name: "Acme Freight", email: null, contactEmails: [], source: null }, { offline: true, directoryDomain: dir })).toMatchObject({ domain: "acmefreight.com", source: "directory" });
    expect(await websiteFromKnownPlaces({ name: "Nobody", email: null, contactEmails: [], source: null }, { offline: true })).toBeNull();
  });

  it("asks OpenStreetMap's tag and Wikidata's official website when online", async () => {
    const f = fakeFetch({
      "https://api.openstreetmap.org/api/0.6/node/42.json": json({ elements: [{ type: "node", id: 42, tags: { name: "Acme", website: "https://www.acme-cafe.test/menu" } }] }),
    });
    expect(await websiteFromKnownPlaces({ name: "Acme", email: null, contactEmails: [], source: { kind: "openstreetmap", id: "node/42" } }, { fetch: f.fetch })).toMatchObject({ domain: "acme-cafe.test", source: "openstreetmap" });
    expect(wikidataWebsiteQuery({ qid: "Q95" })).toMatch(/wd:Q95 wdt:P856/);
    expect(wikidataWebsiteQuery({ name: "Acme Holdings Ltd" })).toMatch(/"Acme Holdings"@en/);
  });

  it("enriches what it can from registries and marks the company 'website not found'", async () => {
    const outcome = await enrichCompanyWithoutWebsite(
      { name: "Acme Ltd", email: "hello@acme.test", country: "GB" },
      {
        resolveMx: mx,
        findFacts: async () => ({
          facts: { employees: { value: "11-50", source: "companies_house", at: "2026-11-30", count: 20, min: 11, max: 50 } },
          directors: [{ name: "Jane Smith", firstName: "Jane", lastName: "Smith", role: "Director", appointedOn: "2020-01-01", url: "https://find-and-update.company-information.service.gov.uk/company/1/officers" }],
          log: [{ source: "companies_house", ok: true, fields: ["employees"], confidence: 0.9, costCredits: 0, ms: 5 }],
        }),
      },
    );
    expect(outcome).toMatchObject({ websiteNotFound: true, facts: null, people: [{ name: "Jane Smith", source: "companies_house" }] });
    const plan = planEnrichmentWrite({
      company: { name: "Acme Ltd", website: null, domain: null, email: null, phone: null, address: null, city: null, country: "GB", category: null, enrichment: null },
      outcome,
      existingContacts: [],
      profile: { categories: [], locations: [], tech: [], minPeople: null, maxPeople: null },
      at: "2026-11-30T00:00:00.000Z",
    });
    expect(plan.companyPatch).toMatchObject({ enriched_at: "2026-11-30T00:00:00.000Z", email: "hello@acme.test", enrichment: { website: { source: "not_found" } } });
    expect(plan.inserts).toHaveLength(1);
    expect(enrichmentSentence(plan.summary)).toBe("Website not found. Found 1 person and 1 email.");
  });
});

// ---------------------------------------------------------------------------

describe("one technology detector", () => {
  const page = `<html><head><meta name="generator" content="WordPress 6.6"></head><body>
    <script src="https://js.hs-scripts.com/123.js"></script>
    <script src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>
    <script src="https://cdn.shopify.com/s/files/1/theme.js"></script></body></html>`;

  it("gives enrichment's companies.tech and the watch's tools from one pass", () => {
    const { tech, tools } = detectStack(page, {});
    const names = tech.map((t) => t.name);
    expect(names).toContain("WordPress"); // a CMS: in companies.tech, not a signal-group tool
    for (const t of tools) expect(names).toContain(t.name); // every tool is in companies.tech too
    expect(tools.map((t) => t.group)).toEqual(expect.arrayContaining(["email", "analytics", "ecommerce"]));
  });

  it("enrichment with the shared detector reports the same tools", async () => {
    const f = fakeFetch({ "https://acme.test/robots.txt": { status: 404 }, "https://acme.test/": html(page), "https://acme.test/sitemap.xml": { status: 404 } });
    const facts = await enrichFromWebsite("https://acme.test", { fetch: f.fetch, maxPages: 1, detectStack: (h, hd) => detectStack(h, hd) });
    expect(facts.tools!.map((t) => t.name).sort()).toEqual(detectStack(page, {}).tools.map((t) => t.name).sort());
    expect(facts.tech.map((t) => t.name).sort()).toEqual(detectStack(page, {}).tech.map((t) => t.name).sort());
  });

  it("maps stored tech back to tools and tools to tech", () => {
    expect(toolsFromTech([{ name: "HubSpot", category: "CRM" }, { name: "WordPress", category: "CMS" }, { name: "Meta Pixel", category: "Analytics" }])).toEqual([
      { name: "HubSpot", group: "crm", source: "climbos" },
      // Step 2: the website platform is a tracked group too (technology history).
      { name: "WordPress", group: "cms", source: "climbos" },
      { name: "Meta Pixel", group: "ads", source: "climbos" },
    ]);
    expect(stackTech([], [{ name: "Calendly", group: "booking", source: "webappanalyzer" }])).toEqual([{ name: "Calendly", category: "Scheduling" }]);
  });
});
