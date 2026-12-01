// People, email patterns, verification, the waterfall, scoring, CSV and the
// polite runner. All network and DNS are fakes.
import { describe, expect, it, vi } from "vitest";
import { betterContactEnrich, BETTERCONTACT_UNVERIFIED } from "./bettercontact";
import { csvCell, guessMapping, mapCompanies, mapPeople, parseConsent, parseCsv, toCsv } from "./csv";
import { extractPage } from "./extract";
import { seniorityOf, splitName } from "./names";
import { candidateEmails, inferEmailPattern } from "./pattern";
import { enrichCompanyPeople, matchEmailToPerson } from "./people";
import { planEnrichmentWrite } from "./persist";
import { politeMap } from "./polite";
import { reacherVerify } from "./reacher";
import { profileFromBusiness, scoreLead, SCORE_WEIGHTS, type ScoreInput } from "./score";
import { fakeFetch, fixture } from "./test-helpers";
import { checkEmail, isDisposableDomain, isValidEmailSyntax, type MxResolver } from "./verify";
import { findPersonEmail, runWaterfall } from "./waterfall";
import type { WebsiteFacts } from "./types";

const mx: MxResolver = async (domain) => {
  if (domain === "nomail.example") return [{ exchange: ".", priority: 0 }];
  if (domain === "gone.example") throw Object.assign(new Error("nope"), { code: "ENOTFOUND" });
  if (domain === "flaky.example") throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
  return [{ exchange: `mx.${domain}`, priority: 10 }];
};

describe("people on a company's own site", () => {
  it("keeps the LinkedIn profile and email shown in a person's own card", () => {
    const page = extractPage(fixture("site-team.html"), "https://www.brightsmile.co.uk/meet-the-team/", "GB");
    const byName = Object.fromEntries(page.people.map((p) => [p.name, p]));
    expect(byName["Priya Shah"]?.linkedin).toBe("https://www.linkedin.com/in/priya-shah-example");
    // The wrapping team grid lists several people, so nobody else gets Priya's profile.
    expect(byName["Dr Sarah O'Neill"]?.linkedin).toBeNull();
  });

  it("reads a staff member's work email and profile from schema.org Person", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Organization",
      name: "Acme",
      employee: [{ "@type": "Person", name: "Jane Doe", jobTitle: "Founder", email: "mailto:jane@acme.co", sameAs: ["https://linkedin.com/in/janedoe/"] }],
    })}</script>`;
    const page = extractPage(html, "https://acme.co/", null);
    expect(page.people).toEqual([{ name: "Jane Doe", role: "Founder", email: "jane@acme.co", linkedin: "https://www.linkedin.com/in/janedoe" }]);
  });

  it("splits names and reads seniority", () => {
    expect(splitName("Dr Sarah O'Neill, BDS MSc")).toEqual({ display: "Sarah O'Neill", first: "Sarah", last: "O'Neill" });
    expect(splitName("John Q. Public")).toMatchObject({ first: "John", last: "Public" });
    expect(splitName("Madonna")).toMatchObject({ first: "Madonna", last: null });
    expect(seniorityOf("Co-founder & CEO")).toBe("owner");
    expect(seniorityOf("Head of Marketing")).toBe("director");
    expect(seniorityOf("Practice Manager")).toBe("manager");
    expect(seniorityOf("Hygienist")).toBe("staff");
    expect(seniorityOf(null)).toBeNull();
  });

  it("matches published emails to the people they belong to", () => {
    const m = matchEmailToPerson([{ name: "Priya Shah" }, { name: "Tom Baker" }], ["priya.shah@x.co", "info@x.co", "zed@x.co"]);
    expect([...m]).toEqual([["Priya Shah", "priya.shah@x.co"]]);
  });
});

describe("email pattern inference", () => {
  it("learns first.last from named examples and applies it", () => {
    const p = inferEmailPattern(
      [
        { name: "Priya Shah", email: "priya.shah@brightsmile.co.uk" },
        { name: "Tom Baker", email: "tom.baker@brightsmile.co.uk" },
      ],
      "brightsmile.co.uk",
    );
    expect(p).toMatchObject({ pattern: "first.last", conflicts: 0 });
    expect(p!.confidence).toBeCloseTo(0.8);
    const c = candidateEmails({ first: "Sarah", last: "O'Neill" }, "brightsmile.co.uk", p);
    expect(c[0]).toMatchObject({ address: "sarah.oneill@brightsmile.co.uk", pattern: "first.last" });
    expect(c).toHaveLength(3);
  });

  it("lowers confidence when examples disagree and ignores other domains and role addresses", () => {
    const p = inferEmailPattern(
      [
        { name: "Ann Lee", email: "alee@acme.co" },
        { name: "Bob Ray", email: "bob.ray@acme.co" },
        { name: "Cat Fox", email: "cfox@acme.co" },
        { name: "Dan Oak", email: "dan@gmail.com" },
      ],
      "acme.co",
      ["info@acme.co"],
    );
    expect(p).toMatchObject({ pattern: "flast", evidence: 3, conflicts: 1 });
    expect(p!.confidence).toBeLessThan(0.6);
    expect(inferEmailPattern([], "acme.co", ["info@acme.co"])).toBeNull();
  });
});

describe("free email checks", () => {
  it("checks syntax", () => {
    for (const ok of ["a@b.co", "first.last+tag@sub.example.co.uk"]) expect(isValidEmailSyntax(ok)).toBe(true);
    for (const bad of ["a@b", "a..b@c.com", ".a@b.com", "a@b@c.com", "a@-b.com", `${"x".repeat(65)}@b.com`]) expect(isValidEmailSyntax(bad)).toBe(false);
  });

  it("flags throwaway domains, role addresses and domains without mail", async () => {
    expect(isDisposableDomain("mailinator.com")).toBe(true);
    expect(isDisposableDomain("x.mailinator.com")).toBe(true);
    expect(isDisposableDomain("acme.co")).toBe(false);
    expect((await checkEmail("bob@mailinator.com", { resolveMx: mx })).status).toBe("risky");
    expect(await checkEmail("info@acme.co", { resolveMx: mx })).toMatchObject({ status: "risky", checks: { role: true } });
    expect(await checkEmail("bob@nomail.example", { resolveMx: mx })).toMatchObject({ status: "invalid", checks: { mx: false } });
    expect(await checkEmail("bob@gone.example", { resolveMx: mx })).toMatchObject({ status: "invalid" });
    expect(await checkEmail("bob@flaky.example", { resolveMx: mx })).toMatchObject({ status: "unknown", checks: { mx: null } });
    expect(await checkEmail("Bob@Acme.co", { resolveMx: mx })).toMatchObject({ email: "bob@acme.co", status: "unknown", checks: { mx: true, mxHosts: ["mx.acme.co"] } });
    expect((await checkEmail("nope", { resolveMx: mx })).status).toBe("invalid");
  });

  it("looks up each domain's mail servers once", async () => {
    const resolver = vi.fn(mx);
    const cache = new Map();
    await checkEmail("a@acme.co", { resolveMx: resolver, mxCache: cache });
    await checkEmail("b@acme.co", { resolveMx: resolver, mxCache: cache });
    expect(resolver).toHaveBeenCalledTimes(1);
  });
});

describe("Reacher client", () => {
  it("posts to the self-hosted backend with its secret and maps the verdict", async () => {
    const f = fakeFetch({
      "https://reacher.internal.test/v1/check_email": {
        body: JSON.stringify({ input: "jane@acme.co", is_reachable: "safe", misc: { is_disposable: false, is_role_account: false }, mx: { accepts_mail: true }, smtp: { is_catch_all: false, is_deliverable: true } }),
        headers: { "content-type": "application/json" },
      },
    });
    const v = await reacherVerify("jane@acme.co", { baseUrl: "https://reacher.internal.test/", fetch: f.fetch, secret: "s3cret", fromEmail: "check@climbos.app" });
    expect(v).toMatchObject({ status: "valid", reachable: "safe", catchAll: false, deliverable: true, mxAcceptsMail: true });
    expect(f.calls[0]).toMatchObject({ method: "POST", headers: { "x-reacher-secret": "s3cret" } });
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ to_email: "jane@acme.co", from_email: "check@climbos.app" });
  });

  it("explains refused and failed requests", async () => {
    const f = fakeFetch({ "https://r.test/v1/check_email": { status: 401 } });
    await expect(reacherVerify("a@b.co", { baseUrl: "https://r.test", fetch: f.fetch })).rejects.toThrow(/REACHER_SECRET/);
    // What warp sends for a missing or wrong x-reacher-secret.
    const wrong = fakeFetch({ "https://r.test/v1/check_email": { status: 400, body: 'Invalid request header "x-reacher-secret"' } });
    await expect(reacherVerify("a@b.co", { baseUrl: "https://r.test", fetch: wrong.fetch })).rejects.toThrow(/REACHER_SECRET/);
    const busy = fakeFetch({ "https://r.test/v1/check_email": { status: 429, body: JSON.stringify({ error: "Rate limit per_minute exceeded" }) } });
    await expect(reacherVerify("a@b.co", { baseUrl: "https://r.test", fetch: busy.fetch })).rejects.toThrow(/throttle/);
    await expect(reacherVerify("a@b.co", { baseUrl: "ftp://r.test", fetch: f.fetch })).rejects.toThrow(/http/);
  });
});

describe("BetterContact client (fake fetch, shapes from doc.bettercontact.rocks)", () => {
  it("starts a lookup, polls until it's done and maps the answer", async () => {
    let polls = 0;
    const f = fakeFetch({
      "https://bc.test/api/v2/async": { body: JSON.stringify({ success: true, id: "req_1" }) },
      "https://bc.test/api/v2/async/req_1": () => {
        polls++;
        return polls < 2
          ? { status: 202, body: JSON.stringify({ id: "req_1", status: "processing", message: "Processing..." }) }
          : { body: JSON.stringify({ status: "terminated", credits_consumed: 1, data: [{ enriched: true, contact_email_address: "Jane@Acme.co", contact_email_address_status: "deliverable", contact_email_address_provider: "vendor_x", email_provider: "google" }] }) };
      },
    });
    const r = await betterContactEnrich(
      { firstName: "Jane", lastName: "Doe", companyDomain: "acme.co" },
      { apiKey: "k", fetch: f.fetch, baseUrl: "https://bc.test/api/v2", sleep: async () => {} },
    );
    expect(r).toMatchObject({ found: true, email: "jane@acme.co", emailStatus: "valid", creditsConsumed: 1, provider: "vendor_x" });
    expect(r.unverifiedFields).toBe(BETTERCONTACT_UNVERIFIED);
    expect(f.calls[0]!.headers["x-api-key"]).toBe("k");
    expect(JSON.parse(f.calls[0]!.body!)).toMatchObject({ data: [{ first_name: "Jane", last_name: "Doe", company_domain: "acme.co" }], enrich_email_address: true });
  });

  it("refuses lookups without enough to go on", async () => {
    await expect(betterContactEnrich({ firstName: "Jane", lastName: "" }, { apiKey: "k", fetch: fakeFetch({}).fetch })).rejects.toThrow(/first and last name/);
    // A LinkedIn URL alone isn't enough: the API needs company or company_domain.
    await expect(
      betterContactEnrich({ firstName: "Jane", lastName: "Doe", linkedinUrl: "https://www.linkedin.com/in/jane" }, { apiKey: "k", fetch: fakeFetch({}).fetch }),
    ).rejects.toThrow(/company name or website/);
  });

  it("doesn't count an undeliverable address as found, and maps every status", async () => {
    const f = fakeFetch({
      "https://bc.test/api/v2/async": { status: 201, body: JSON.stringify({ success: true, id: "req_2", message: "Processing..." }) },
      "https://bc.test/api/v2/async/req_2": {
        body: JSON.stringify({ id: "req_2", status: "terminated", credits_consumed: 0, data: [{ enriched: false, contact_email_address: "x@acme.co", contact_email_address_status: "undeliverable" }] }),
      },
    });
    const r = await betterContactEnrich({ firstName: "Jane", lastName: "Doe", companyName: "Acme" }, { apiKey: "k", fetch: f.fetch, baseUrl: "https://bc.test/api/v2", sleep: async () => {} });
    expect(r).toMatchObject({ found: false, emailStatus: "invalid", creditsConsumed: 0 });
    expect(BETTERCONTACT_UNVERIFIED.length).toBeGreaterThan(0);
  });

  it("tells running out of credits apart from a missing add-on", async () => {
    const input = { firstName: "Jane", lastName: "Doe", companyDomain: "acme.co" };
    const noCredits = fakeFetch({ "https://bc.test/api/v2/async": { status: 402, body: JSON.stringify({ message: "Not enough credits" }) } });
    await expect(betterContactEnrich(input, { apiKey: "k", fetch: noCredits.fetch, baseUrl: "https://bc.test/api/v2" })).rejects.toThrow(/out of credits/);
    const addon = fakeFetch({ "https://bc.test/api/v2/async": { status: 402, body: JSON.stringify({ message: "Phone enrichment is not enabled" }) } });
    await expect(betterContactEnrich(input, { apiKey: "k", fetch: addon.fetch, baseUrl: "https://bc.test/api/v2", enrichPhone: true })).rejects.toThrow(/add-on/);
    const bad = fakeFetch({ "https://bc.test/api/v2/async": { status: 401, body: JSON.stringify({ error: "Your are not authorized." }) } });
    await expect(betterContactEnrich(input, { apiKey: "k", fetch: bad.fetch, baseUrl: "https://bc.test/api/v2" })).rejects.toThrow(/refused the API key/);
  });
});

describe("the enrichment waterfall", () => {
  const person = {
    name: { first: "Sarah", last: "O'Neill" },
    fullName: "Sarah O'Neill",
    websiteEmail: null,
    linkedin: null,
    companyName: "Bright Smile",
    domain: "brightsmile.co.uk",
  };
  const pattern = { pattern: "first.last" as const, confidence: 0.8, examples: ["priya.shah@brightsmile.co.uk"], evidence: 2, conflicts: 0 };

  it("tries guesses with Reacher until one is valid, and never pays when free steps answer", async () => {
    const reacher = vi.fn(async (email: string) => ({
      email,
      reachable: email === "sarah@brightsmile.co.uk" ? ("safe" as const) : ("invalid" as const),
      status: email === "sarah@brightsmile.co.uk" ? ("valid" as const) : ("invalid" as const),
      catchAll: false,
      disposable: false,
      role: false,
      deliverable: true,
      mxAcceptsMail: true,
    }));
    const betterContact = vi.fn();
    const r = await findPersonEmail(person, { pattern, resolveMx: mx, reacher, betterContact, allowPaid: true, budgetCredits: 5 });
    expect(r.email).toMatchObject({ address: "sarah@brightsmile.co.uk", status: "valid", source: "reacher", confidence: 0.95 });
    expect(r.rejected).toContain("sarah.oneill@brightsmile.co.uk");
    expect(betterContact).not.toHaveBeenCalled();
    expect(r.log.map((l) => l.source)).toEqual(["pattern", "checks", "reacher"]);
    expect(r.costCredits).toBe(0);
  });

  it("uses the email shown on the website first", async () => {
    const r = await findPersonEmail({ ...person, websiteEmail: "s.oneill@brightsmile.co.uk" }, { pattern, resolveMx: mx });
    expect(r.email).toMatchObject({ address: "s.oneill@brightsmile.co.uk", status: "unverified", source: "website" });
    expect(r.log.map((l) => l.source)).toEqual(["website", "checks"]);
  });

  it("only pays when allowed and in budget, and records the cost", async () => {
    const betterContact = vi.fn(async () => ({
      found: true,
      email: "sarah.oneill@brightsmile.co.uk",
      emailStatus: "valid" as const,
      rawEmailStatus: "deliverable",
      phone: null,
      provider: "p",
      creditsConsumed: 1,
      unverifiedFields: BETTERCONTACT_UNVERIFIED,
    }));
    const notAllowed = await findPersonEmail(person, { pattern, resolveMx: mx, betterContact, allowPaid: false, budgetCredits: 10 });
    expect(betterContact).not.toHaveBeenCalled();
    expect(notAllowed.email?.status).toBe("unverified");

    const noBudget = await findPersonEmail(person, { pattern, resolveMx: mx, betterContact, allowPaid: true, budgetCredits: 0 });
    expect(betterContact).not.toHaveBeenCalled();
    expect(noBudget.log.at(-1)).toMatchObject({ source: "bettercontact", note: expect.stringMatching(/no paid credits/) });

    const paid = await findPersonEmail(person, { pattern, resolveMx: mx, betterContact, allowPaid: true, budgetCredits: 3, paidCostCredits: 2 });
    expect(betterContact).toHaveBeenCalledTimes(1);
    expect(paid.email).toMatchObject({ status: "valid", source: "bettercontact" });
    expect(paid.costCredits).toBe(2);
    expect(paid.log.at(-1)).toMatchObject({ source: "bettercontact", ok: true, costCredits: 2, fields: ["email", "email_status"] });
  });

  it("logs a step that throws and carries on", async () => {
    const out = await runWaterfall(
      { n: 0 },
      [
        { source: "a", costCredits: 0, run: async () => { throw new Error("boom"); } },
        { source: "b", costCredits: 0, run: async (s) => { s.n = 1; return { ok: true, fields: ["x"], confidence: 1 }; } },
        { source: "c", costCredits: 0, run: async () => ({ ok: true, fields: [], confidence: null }) },
      ],
      { done: (s) => s.n === 1 },
    );
    expect(out.log.map((l) => [l.source, l.ok, l.error ?? null])).toEqual([["a", false, "boom"], ["b", true, null]]);
  });
});

describe("enriching a company's people", () => {
  const facts: WebsiteFacts = {
    url: "https://www.brightsmile.co.uk/",
    title: "Bright Smile",
    description: null,
    emails: [
      { address: "hello@brightsmile.co.uk", kind: "generic", foundOn: "https://www.brightsmile.co.uk/contact" },
      { address: "priya.shah@brightsmile.co.uk", kind: "personal", foundOn: "https://www.brightsmile.co.uk/team" },
    ],
    phones: [{ number: "+441179000000", foundOn: "https://www.brightsmile.co.uk/" }],
    socials: [],
    people: [
      { name: "Tom Baker", role: "Hygienist", foundOn: "https://www.brightsmile.co.uk/team", email: null, linkedin: null },
      { name: "Priya Shah", role: "Practice Manager", foundOn: "https://www.brightsmile.co.uk/team", email: null, linkedin: "https://www.linkedin.com/in/priya" },
      { name: "Dr Sarah O'Neill", role: "Principal Dentist", foundOn: "https://www.brightsmile.co.uk/team", email: null, linkedin: null },
    ],
    tech: [{ name: "WordPress", category: "CMS" }],
    contactPage: null,
    address: null,
  };

  it("runs website -> people -> pattern -> checks, decision makers first", async () => {
    const r = await enrichCompanyPeople({ name: "Bright Smile", website: "https://brightsmile.co.uk" }, { crawl: async () => facts, resolveMx: mx });
    expect(r.pattern).toMatchObject({ pattern: "first.last" });
    expect(r.companyEmail).toMatchObject({ address: "hello@brightsmile.co.uk", check: { status: "risky" } });
    expect(r.people.map((p) => p.name)).toEqual(["Sarah O'Neill", "Priya Shah", "Tom Baker"]);
    const priya = r.people.find((p) => p.name === "Priya Shah")!;
    expect(priya).toMatchObject({ seniority: "manager", linkedin: "https://www.linkedin.com/in/priya", email: { address: "priya.shah@brightsmile.co.uk", source: "website" } });
    expect(r.people[0]!.email).toMatchObject({ address: "sarah.oneill@brightsmile.co.uk", source: "pattern", status: "unverified" });
    // The phones the site lists are checked (libphonenumber) before the pattern step.
    expect(r.log.map((l) => l.source)).toEqual(["website", "phones", "pattern"]);
    expect(r.costCredits).toBe(0);
  });

  it("records a site it couldn't read", async () => {
    const r = await enrichCompanyPeople({ name: "X", website: "https://x.co" }, { crawl: async () => { throw new Error("timed out"); } });
    expect(r.people).toEqual([]);
    expect(r.log).toMatchObject([{ source: "website", ok: false, error: "timed out" }]);
  });
});

describe("lead scoring", () => {
  const base: ScoreInput = {
    category: "dentist",
    city: "Leeds",
    country: "GB",
    address: null,
    website: "https://x.co",
    email: "hello@x.co",
    phone: "+44",
    tech: [{ name: "WordPress" }],
    peopleCount: 4,
    bestEmailStatus: "valid",
  };

  it("scores a perfect fit 100 with a reason for every factor", () => {
    const s = scoreLead(base, { categories: ["Dentists"], locations: ["Leeds"], tech: ["WordPress"], minPeople: 2, maxPeople: 20 });
    expect(s.score).toBe(100);
    expect(s.reasons.map((r) => r.factor)).toEqual(Object.keys(SCORE_WEIGHTS));
    expect(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("drops points for a poor fit and is neutral where no targets are set", () => {
    const poor = scoreLead({ ...base, category: "bakery", city: "York", email: null, phone: null, bestEmailStatus: null }, { categories: ["dentist"], locations: ["Leeds"], tech: [] });
    expect(poor.score).toBeLessThan(30);
    expect(poor.reasons.find((r) => r.factor === "category")).toMatchObject({ points: 0, text: expect.stringMatching(/bakery/) });
    const neutral = scoreLead(base, { categories: [], locations: [], tech: [] });
    expect(neutral.reasons.find((r) => r.factor === "category")!.points).toBe(13);
  });

  it("reads targets from the business profile", () => {
    expect(profileFromBusiness({ customers: "dentists, vets and physiotherapists", locations: ["Leeds", "York"] })).toEqual({
      categories: ["dentists", "vets", "physiotherapists"],
      locations: ["Leeds", "York"],
      tech: [],
    });
  });
});

describe("CSV", () => {
  it("parses quotes, newlines, semicolons and a BOM", () => {
    expect(parseCsv('﻿name,notes\r\n"Acme, Ltd","line1\nline2 ""q"""\r\n\r\nBeta,\n')).toEqual([
      ["name", "notes"],
      ["Acme, Ltd", 'line1\nline2 "q"'],
      ["Beta", ""],
    ]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("writes cells that spreadsheets can't run as formulas", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(toCsv(["x"], [[null], [3]])).toBe("x\r\n\r\n3\r\n");
  });

  it("maps company columns and skips rows without a name", () => {
    const rows = parseCsv("Company Name,Website,Town,Junk\nAcme,acme.co,Leeds,x\n,,York,\n,https://beta.io/about,,\n");
    const mapping = guessMapping(rows[0]!, "companies");
    expect(mapping).toEqual({ 0: "name", 1: "website", 2: "city" });
    const out = mapCompanies(rows, mapping);
    expect(out.rows).toEqual([{ name: "Acme", website: "acme.co", city: "Leeds" }, { name: "beta.io", website: "https://beta.io/about" }]);
    expect(out.skipped).toEqual([{ line: 3, reason: "No company name or website." }]);
  });

  it("maps people and only records consent the file clearly states", () => {
    const rows = parseCsv("First name,Last name,Email,Consent,Company\nJane,Doe,JANE@acme.co,opted in,Acme\nBob,Ray,bob@beta.io,maybe,\nX,,not-an-email,,\n");
    const out = mapPeople(rows, guessMapping(rows[0]!, "people"));
    expect(out.rows).toMatchObject([
      { full_name: "Jane Doe", email: "jane@acme.co", consent: "opted_in", company: "Acme" },
      { full_name: "Bob Ray", consent: "none" },
    ]);
    expect(out.skipped[0]).toMatchObject({ line: 4 });
    expect(parseConsent("Legitimate interest")).toBe("legitimate_interest");
    expect(parseConsent("")).toBe("none");
  });
});

describe("polite bulk runs", () => {
  it("caps concurrency, runs one job per domain at a time with a gap, and keeps order", async () => {
    let running = 0;
    let peak = 0;
    const active = new Set<string>();
    const sleeps: number[] = [];
    const items = ["a.co", "a.co", "b.co", "c.co", "a.co", "d.co"].map((d, i) => ({ d, i }));
    const out = await politeMap(
      items,
      async (it) => {
        expect(active.has(it.d)).toBe(false);
        active.add(it.d);
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 2));
        running--;
        active.delete(it.d);
        if (it.i === 3) throw new Error("bad");
        return it.i;
      },
      { concurrency: 2, keyOf: (it) => it.d, gapMs: 50, sleep: async (ms) => void sleeps.push(ms) },
    );
    expect(peak).toBe(2);
    expect(sleeps).toEqual([50, 50]);
    expect(out.map((r) => (r.ok ? r.value : "error" in r ? r.error : "skipped"))).toEqual([0, 1, 2, "bad", 4, 5]);
  });

  it("stops starting jobs when told to", async () => {
    let n = 0;
    const out = await politeMap([1, 2, 3], async (x) => x, { concurrency: 1, keyOf: String, shouldStop: () => n++ >= 1 });
    expect(out.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("planning the enrichment write", () => {
  const outcome = {
    facts: {
      url: "https://smile.co.uk/",
      title: null,
      description: null,
      emails: [],
      phones: [{ number: "+441130000000", foundOn: "https://smile.co.uk/" }],
      socials: [],
      people: [],
      tech: [{ name: "WordPress", category: "CMS" }],
      contactPage: null,
      address: "1 High St, Leeds",
    },
    pattern: { pattern: "first.last" as const, confidence: 0.8, examples: ["ana.lee@smile.co.uk"], evidence: 1, conflicts: 0 },
    companyEmail: { address: "hello@smile.co.uk", check: { email: "hello@smile.co.uk", status: "risky" as const, reason: "", checks: { syntax: true, disposable: false, role: true, mx: true, mxHosts: [] } } },
    people: [
      { name: "Ana Lee", firstName: "Ana", lastName: "Lee", role: "Owner", seniority: "owner" as const, linkedin: null, foundOn: "https://smile.co.uk/team", email: { address: "ana.lee@smile.co.uk", status: "valid" as const, source: "reacher" as const, confidence: 0.95 }, phone: null, log: [{ source: "reacher", ok: true, fields: ["email"], confidence: 0.95, costCredits: 0, ms: 5 }], costCredits: 0 },
      { name: "Bo Ray", firstName: "Bo", lastName: "Ray", role: "Nurse", seniority: "staff" as const, linkedin: "https://www.linkedin.com/in/bo", foundOn: "https://smile.co.uk/team", email: { address: "taken@smile.co.uk", status: "unverified" as const, source: "pattern" as const, confidence: 0.3 }, phone: null, log: [], costCredits: 0 },
    ],
    log: [{ source: "website", ok: true, fields: ["phone"], confidence: 0.9, costCredits: 0, ms: 100 }],
    costCredits: 0,
  };

  it("adds new people with consent none, updates known ones, keeps provenance and scores", () => {
    const w = planEnrichmentWrite({
      company: { name: "Smile", website: "https://smile.co.uk", domain: "smile.co.uk", email: null, phone: null, address: null, city: "Leeds", country: "GB", category: "dentist", enrichment: {} },
      outcome,
      existingContacts: [
        { id: "c1", full_name: "Ana Lee", email: null, email_status: null },
        { id: "c2", full_name: "Someone", email: "taken@smile.co.uk", email_status: "unverified" },
      ],
      profile: { categories: ["dentist"], locations: ["Leeds"], tech: [] },
      at: "2026-11-29T00:00:00.000Z",
    });
    expect(w.companyPatch).toMatchObject({ phone: "+441130000000", address: "1 High St, Leeds", email: "hello@smile.co.uk", email_pattern: { pattern: "first.last" } });
    expect((w.companyPatch.enrichment as Record<string, { source: string }>).phone?.source).toBe("website");
    expect(w.updates).toEqual([{ id: "c1", key: "ana lee", patch: expect.objectContaining({ email: "ana.lee@smile.co.uk", email_status: "valid", seniority: "owner" }) }]);
    expect(w.inserts).toHaveLength(1);
    expect(w.inserts[0]).toMatchObject({ full_name: "Bo Ray", consent: "none", kind: "business", email: null, linkedin_url: "https://www.linkedin.com/in/bo" });
    expect(w.log.map((l) => [l.contactKey, l.source])).toEqual([[null, "website"], ["ana lee", "reacher"]]);
    expect(w.summary).toMatchObject({ people_found: 2, people_added: 1, verified: 1, pattern: "first.last" });
    expect(w.score.score).toBeGreaterThan(80);
    expect(w.companyPatch.fit_score).toBe(w.score.score);
  });
});
