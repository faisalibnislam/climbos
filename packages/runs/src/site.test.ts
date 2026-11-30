// The growth plan and Measure playbooks: the helpers (replacement links,
// contact consistency, LocalBusiness JSON-LD, the 28-vs-28 maths, titles,
// speed briefs), each action's params and estimate, and the five recipes end
// to end against the in-memory workspace.
import { describe, expect, it } from "vitest";
import { actionFor } from "./actions";
import { speedCandidates } from "./actions/site";
import { lostQueries } from "./actions/measure";
import { executeRun, estimateRun } from "./engine";
import { planRun, replanRun } from "./plan";
import { RECIPES } from "./recipes";
import { contactIssues, sameAddress, siteContacts } from "./site/contact";
import { guessBusinessType, jsonLdScript, localBusinessJsonLd, openingHours, parseAddress, validateLocalBusiness } from "./site/jsonld";
import { landingLinks, replaceLinks } from "./site/landing";
import { linkChanges, suggestReplacement } from "./site/links";
import { comparePages, totals, windows } from "./site/search";
import { speedBrief } from "./site/speed";
import { checkTitles, templateTitles, TITLE_MAX } from "./site/titles";
import { fakeWorld, planFacts, RUN } from "./testing";
import { landingPage, page, sampleAudit, SITE, speedReport } from "./testing-site";
import type { PlanContext, SearchQuery, SearchRow, TitleInput } from "./types";

const NOW = new Date("2026-11-30T12:00:00Z");
const ctxOf = (data: PlanContext["data"], over = {}): PlanContext => ({ facts: planFacts(over), data, now: NOW });
const run = (key: string, params: unknown, w = fakeWorld()) => executeRun(RECIPES.get(key)!, params, RUN, null, { ...w, now: () => NOW });
const row = (key: string, clicks: number, impressions: number, position: number): SearchRow => ({ keys: [key], clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });

describe("broken links", () => {
  const pages = sampleAudit().pages;

  it("suggests the working page whose address or title matches, or nothing", () => {
    expect(suggestReplacement({ to: `${SITE}/whitening`, text: "Teeth whitening" }, pages)).toBe(`${SITE}/services/teeth-whitening`);
    expect(suggestReplacement({ to: `${SITE}/old-blog`, text: "Our blog" }, pages)).toBeNull();
    expect(suggestReplacement({ to: `${SITE}/x`, text: null }, pages)).toBeNull();
  });

  it("counts what's fixed, still broken and new since last time", () => {
    const a = { from: "/", to: "/a" };
    const b = { from: "/", to: "/b" };
    const c = { from: "/x", to: "/c" };
    expect(linkChanges([a, b], [b, c])).toEqual({ fixed: 1, still: 1, added: 1 });
  });

  it("reads and replaces links inside a landing page without touching anything else", () => {
    const data = landingPage().data;
    expect(landingLinks(data).map((l) => l.prop)).toEqual(["primaryHref", "secondaryHref"]);
    const r = replaceLinks(data, new Map([[`${SITE}/whitening`, `${SITE}/services/teeth-whitening`]]));
    expect(r.changed).toBe(1);
    expect(JSON.stringify(r.data)).toContain("services/teeth-whitening");
    expect(JSON.stringify(r.data)).toContain("Whiter teeth for spring");
  });
});

describe("contact details", () => {
  it("finds pages without a phone, other numbers, and an address that's missing", () => {
    const found = siteContacts(sampleAudit().pages);
    expect(found.contactPage).toBe(`${SITE}/contact`);
    const issues = contactIssues(found, { name: "Bright Smile Dental", phone: "+1 512 555 0100", email: "hello@brightsmile.example", address: "1 Congress Ave, Austin, TX 78701" });
    expect(issues.map((i) => i.kind)).toEqual(["missing_phone", "other_phone", "missing_address"]);
    expect(issues[0]).toMatchObject({ pages: [`${SITE}/about`], all: false });
    expect(issues[1]).toMatchObject({ value: "(512) 555-0199", pages: [`${SITE}/contact`] });
  });

  it("matches addresses written differently, but not different streets or postcodes", () => {
    expect(sameAddress("1 Congress Avenue, Austin, TX 78701", "1 Congress Ave Austin TX 78701")).toBe(true);
    expect(sameAddress("1 Congress Ave, Austin, TX 78701", "1 Congress Ave, Austin, TX 78702")).toBe(false);
    expect(sameAddress("1 Congress Ave, Austin", "9 Lamar Blvd, Austin")).toBe(false);
  });
});

describe("LocalBusiness JSON-LD", () => {
  const address = parseAddress("1 Congress Ave, Austin, TX 78701");

  it("reads an address line and opening hours into schema.org's shapes", () => {
    expect(address).toEqual({ streetAddress: "1 Congress Ave", addressLocality: "Austin", addressRegion: "TX", postalCode: "78701", addressCountry: "US" });
    expect(parseAddress("4 High Street, Leeds, LS1 4AB")).toMatchObject({ addressLocality: "Leeds", postalCode: "LS1 4AB", addressCountry: "GB" });
    expect(openingHours("Mon-Fri 9am-5pm; Sat 10:00-14:00; whenever")).toEqual({ hours: ["Mo-Fr 09:00-17:00", "Sa 10:00-14:00"], unread: ["whenever"] });
    expect(guessBusinessType("teeth whitening and dental check-ups")).toBe("Dentist");
  });

  it("builds valid JSON-LD that parses back from the pasted script, with < escaped", () => {
    const obj = localBusinessJsonLd({ type: "Dentist", name: "Bright <Smile>", url: SITE, phone: "+1 512-555-0100", email: "hello@brightsmile.example", address, hours: ["Mo-Fr 09:00-17:00"], areaServed: ["Austin"] });
    expect(validateLocalBusiness(obj)).toEqual([]);
    const script = jsonLdScript(obj);
    expect(script).not.toContain("<Smile>");
    const body = script.replace(/^<script type="application\/ld\+json">\n/, "").replace(/\n<\/script>$/, "");
    expect(JSON.parse(body)).toEqual(obj);
    expect(obj).toMatchObject({ "@context": "https://schema.org", "@type": "Dentist", "@id": `${SITE}/#business`, address: { "@type": "PostalAddress", streetAddress: "1 Congress Ave" } });
  });

  it("reports what's wrong with incomplete or malformed data", () => {
    expect(validateLocalBusiness({ "@context": "https://schema.org", "@type": "Spaceship", name: "", address: { "@type": "PostalAddress", streetAddress: "1 Main" }, telephone: "call us", openingHours: ["weekdays"] })).toEqual([
      "@type must be a LocalBusiness type",
      "name is required",
      "address.addressLocality is required",
      "telephone doesn't look like a phone number",
      "openingHours must look like 'Mo-Fr 09:00-17:00'",
      "name is empty",
    ]);
  });
});

describe("28 days against 28", () => {
  it("ends three days ago, with two back-to-back 28-day windows", () => {
    expect(windows(NOW)).toEqual({ current: { start: "2026-10-31", end: "2026-11-27" }, previous: { start: "2026-10-03", end: "2026-10-30" } });
  });

  it("splits each page's lost clicks exactly into impressions and click-through rate, and says why", () => {
    const before = [row("/ctr", 100, 2000, 3), row("/demand", 100, 2000, 3), row("/slip", 100, 2000, 3), row("/gone", 40, 500, 5), row("/up", 10, 500, 8), row("/tiny", 2, 50, 9)];
    const now = [row("/ctr", 40, 2000, 3.2), row("/demand", 50, 1000, 3.1), row("/slip", 30, 1200, 6.5), row("/up", 30, 700, 6)];
    const changes = comparePages(now, before, 5);
    expect(changes.map((c) => [c.url, c.clicks, c.reason])).toEqual([
      ["/slip", -70, "position"],
      ["/ctr", -60, "ctr"],
      ["/demand", -50, "impressions"],
      ["/gone", -40, "gone"],
      ["/up", 20, "ctr"],
    ]);
    for (const c of changes) expect(c.fromImpressions + c.fromCtr).toBeCloseTo(c.clicks, 9);
    const ctr = changes.find((c) => c.url === "/ctr")!;
    expect(ctr.fromImpressions).toBe(0);
    expect(ctr.fromCtr).toBeCloseTo(-60, 9);
    const demand = changes.find((c) => c.url === "/demand")!;
    expect(demand.fromImpressions).toBeCloseTo(-50, 9);
    expect(demand.fromCtr).toBe(0);
  });

  it("sums repeated rows and weights position by impressions", () => {
    const t = totals([row("/a", 10, 100, 2), row("/b", 30, 300, 6)]);
    expect(t).toEqual({ clicks: 40, impressions: 400, ctr: 0.1, position: 5 });
  });

  it("finds the searches that lost the most clicks on a page", () => {
    expect(lostQueries([row("dentist austin", 10, 200, 6), row("teeth whitening", 30, 300, 2)], [row("dentist austin", 50, 400, 3), row("teeth whitening", 25, 300, 2), row("emergency dentist", 8, 90, 4)]).map((q) => [q.query, q.before, q.now])).toEqual([
      ["dentist austin", 50, 10],
      ["emergency dentist", 8, 0],
    ]);
  });
});

describe("titles", () => {
  const input: TitleInput = {
    url: `${SITE}/services/teeth-whitening`,
    current: { title: "Whitening", description: null, h1: "Teeth whitening" },
    queries: [{ query: "teeth whitening austin", clicks: 12, impressions: 900, position: 7.1 }],
    business: { name: "Bright Smile Dental", website: SITE, address: null, locations: ["Austin, TX"], offerings: "teeth whitening, check-ups", customers: "families", businessModel: "local_services" },
  };

  it("passes a title of the right length that uses the search and claims nothing new", () => {
    expect(checkTitles({ title: "Teeth Whitening in Austin, TX | Bright Smile Dental", description: "Bright Smile Dental offers professional teeth whitening for families in Austin. See how a visit works and book a time that suits you." }, input)).toMatchObject({ ok: true });
  });

  it("rejects wrong lengths, invented claims and numbers, and titles that ignore the searches", () => {
    const r = checkTitles({ title: "Best dentist in Texas with 500 happy patients, 20% off!", description: "Short." }, input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons.join("; ")).toMatch(/description is 6 characters.*invented.*claims "Best"/);
    const ignored = checkTitles({ title: "Family dental care and check-ups | Bright Smile Dental", description: "Bright Smile Dental offers check-ups for families. See how a visit works and book a time that suits you with our friendly team today." }, input);
    expect(ignored.ok ? [] : ignored.reasons).toContain("doesn't use what people search for");
  });

  it("writes a plain title from the search, place and name when AI isn't available", () => {
    const t = templateTitles(input);
    expect(t.title).toBe("Teeth whitening austin | Bright Smile Dental");
    expect(t.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(t.description.length).toBeLessThanOrEqual(160);
    expect(templateTitles({ ...input, queries: [] }).title).toBe("Teeth whitening in Austin | Bright Smile Dental");
  });
});

describe("speed", () => {
  it("picks the home page first, then sitemap pages that answer slowest", () => {
    expect(speedCandidates(sampleAudit().pages, SITE, 3)).toEqual([`${SITE}/`, `${SITE}/services/teeth-whitening`, `${SITE}/contact`]);
  });

  it("writes a brief biggest saving first, with files, sizes and code", () => {
    const b = speedBrief(speedReport(`${SITE}/services/teeth-whitening`, 38, 7200), { performance: 31, lcpMs: 8000 });
    expect(b.title).toBe("Speed up /services/teeth-whitening on phones");
    expect(b.summary).toContain("scores 38 of 100");
    expect(b.summary).toContain("Last time: 31 of 100, 8.0 s.");
    expect(b.items.map((i) => i.what)).toEqual([
      "Shrink this image and serve them as WebP or AVIF at the size they're shown",
      "Stop these 2 files from holding up the first paint",
      "Load outside widgets and trackers after the page, or remove the ones you don't use",
    ]);
    expect(b.items[0]!.where).toBe("/services/teeth-whitening: /img/hero.jpg (1.2 MB, could save 900 KB)");
    expect(b.items[0]!.snippet).toContain('<img src="/img/hero.webp" width="1200" height="800" alt="Describe the image" fetchpriority="high">');
    expect(b.items[1]!.snippet).toContain(`<script src="${SITE}/js/slider.js" defer></script>`);
  });
});

describe("site and measure actions", () => {
  const facts = planFacts({ audit: { url: SITE, finishedAt: "2026-11-28T10:00:00.000Z", pagesCrawled: 24, issues: [{ code: "broken-internal-link", count: 4, pages: 3 }], mobile: { performance: 52, lcpMs: 4800 } } });
  const est = (key: string, params: unknown, f = facts) => {
    const a = actionFor(key);
    return a.estimate(a.params.parse(params), { facts: f });
  };

  it("clamps params", () => {
    expect(actionFor("site.audit").params.parse({ maxAgeDays: 500, fresh: "yes" })).toEqual({ maxAgeDays: 90, fresh: true });
    expect(actionFor("site.speed_check").params.parse({ candidates: 50, pageUrl: "brightsmile.example/pricing" })).toMatchObject({ candidates: 8, pageUrl: "https://brightsmile.example/pricing" });
    expect(actionFor("site.write_titles").params.parse({ max: 99 })).toMatchObject({ max: 20 });
    expect(actionFor("measure.compare_pages").params.parse({ minClicks: 0, maxPages: "100" })).toMatchObject({ minClicks: 1, maxPages: 25 });
    expect(actionFor("site.local_schema").params.parse({ name: "<b>Bright</b>", areas: "Austin, Round Rock" })).toMatchObject({ name: "bBright/b", areas: ["Austin", "Round Rock"] });
  });

  it("estimates with real numbers and credits", () => {
    expect(est("site.audit", { maxAgeDays: 7 }, { ...facts, audit: { ...facts.audit!, finishedAt: "2026-01-01T00:00:00.000Z" } })).toMatchObject({ seconds: 120, text: "Run a fresh website audit of brightsmile.example (about 2 minutes)" });
    expect(est("site.audit", { maxAgeDays: 7 }, { ...facts, audit: { ...facts.audit!, finishedAt: new Date(Date.now() - 86_400_000).toISOString() } }).text).toMatch(/^Use your website audit from .* \(24 pages, 4 broken links\)$/);
    expect(est("site.write_titles", { max: 8 })).toMatchObject({ credits: 8, aiCredits: 8 });
    expect(est("site.landing_titles", { max: 3 })).toMatchObject({ credits: 3, approval: true });
    expect(est("site.fix_landing_links", { enabled: false })).toMatchObject({ credits: 0, text: "Leave your climbOS landing pages as they are" });
    expect(est("site.speed_check", { candidates: 5 })).toMatchObject({ credits: 0, seconds: 120 });
    expect(est("measure.compare_pages", { minClicks: 5 }).text).toMatch(/^Compare search clicks page by page: \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d against /);
    expect(est("measure.page_queries", { pages: 10 }).text).toBe("Pick 10 pages from your audit, starting with weak or missing titles (Search Console isn't connected)");
  });
});

describe("fix-broken-links-and-contact-details", () => {
  const recipe = RECIPES.get("fix-broken-links-and-contact-details")!;

  it("plans from the profile with no credits and an approval only for live landing pages", async () => {
    const { data } = fakeWorld();
    const plan = await planRun(recipe, ctxOf(data, { profile: { ...planFacts().profile, name: "Bright Smile Dental", address: "1 Congress Ave, Austin, TX 78701" } }));
    expect(plan.params).toMatchObject({ name: "Bright Smile Dental", address: "1 Congress Ave, Austin, TX 78701", fixLanding: "yes", maxAgeDays: 7 });
    expect(plan.estimate.credits).toBe(0);
    expect(plan.estimate.approval).toBe(true);
    expect(plan.missing).toEqual([]);
    const off = await replanRun(recipe, plan.params, { fixLanding: "no" }, [], ctxOf(data));
    expect(off.estimate.approval).toBe(false);
  });

  it("runs a fresh audit, asks which phone is right, fixes the landing page as a draft for approval and writes one brief by page", async () => {
    const w = fakeWorld();
    w.world.site.landing.set(landingPage().id, landingPage());
    w.world.site.links = { "https://partner.example/gone": 404 };
    const params = recipe.params.parse({ name: "Bright Smile Dental", email: "hello@brightsmile.example", address: "1 Congress Ave, Austin, TX 78701" });
    const paused = await executeRun(recipe, params, RUN, null, { ...w, now: () => NOW });
    expect(paused.status).toBe("needs_input");
    if (paused.status !== "needs_input") return;
    expect(paused.waiting).toMatchObject({ key: "phone", kind: "choice", value: "+1 512-555-0100", phase: "run" });
    expect(w.world.site.log).toEqual(["audit"]);

    const r = await executeRun(recipe, params, RUN, { ...paused.state, answers: { phone: "+1 512-555-0100" } }, { ...w, now: () => NOW });
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Audited brightsmile.example: read 6 pages.",
      "Found 3 broken links on 2 pages; 2 with a suggested replacement.",
      "Checked 4 pages: 1 page shows no phone number, 1 detail doesn't match your business profile.",
      "Fixed 1 broken link on your climbOS landing pages; 1 live page waits for your approval to publish. 1 link needs you to pick a new address.",
      "Wrote a fix brief with 7 changes on 4 pages.",
    ]);
    const page = w.world.site.landing.get(landingPage().id)!;
    expect(JSON.stringify(page.data)).toContain(`${SITE}/services/teeth-whitening`);
    expect(JSON.stringify(page.data)).toContain("https://partner.example/gone");
    expect(w.world.site.publishRequests).toEqual([landingPage().id]);
    expect(w.store.items.map((i) => i.kind)).toEqual(["page_edit", "fix_brief"]);

    const brief = r.state.briefs[0]!;
    expect(brief.title).toBe("Fix broken links and contact details");
    expect(brief.items.map((i) => i.where)).toEqual(["/", "/about", "/about", "/about (1 page without it)", "/contact", "/contact and the footer", "climbOS > Pages > Spring whitening offer"]);
    expect(brief.items[0]).toMatchObject({ what: "Point the link “Teeth whitening” to /services/teeth-whitening", why: "It goes to /whitening, which is missing (404).", snippet: '<a href="/services/teeth-whitening">Teeth whitening</a>' });
    expect(brief.items[2]!.what).toBe("Remove the link “Our blog”, or point it to a page that exists");
    expect(brief.items[4]!.what).toBe("Replace (512) 555-0199 with +1 512-555-0100");
  });

  it("reuses a recent audit and, as a weekly repeat, crawls again and reports what's fixed", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit());
    const params = recipe.params.parse({ name: "Bright Smile Dental", phone: "+1 512-555-0100", fixLanding: "no" });
    const first = await run(recipe.key, params, w);
    expect(first.state.steps[0]!.summary).toBe("Used your website audit from 28 Nov (6 pages).");
    w.world.site.history[recipe.key] = { runId: "r1", finishedAt: "2026-11-28T12:00:00Z", outputs: first.state.outputs };
    const fixed = sampleAudit();
    fixed.issues[0]!.links = fixed.issues[0]!.links!.slice(1).concat({ from: `${SITE}/contact`, to: `${SITE}/gone`, text: "Gone", status: 404 });
    w.world.site.nextAudit = () => fixed;
    const weekly = await run(recipe.key, recipe.weekly!(params), w);
    expect(w.world.site.log).toEqual(["audit"]);
    expect(weekly.state.steps[1]!.summary).toBe("Found 3 broken links on 2 pages; 1 with a suggested replacement. Since the last check: 1 fixed, 2 still broken, 1 new.");
  });

  it("is repeatable weekly", () => {
    expect(recipe.repeatable).toBe(true);
    expect(recipe.weekly!(recipe.params.parse({}))).toMatchObject({ fresh: "yes" });
  });
});

describe("fix-slowest-mobile-page", () => {
  const recipe = RECIPES.get("fix-slowest-mobile-page")!;

  it("plans 5 pages at about 40 seconds each, free", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(plan.estimate.credits).toBe(0);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Run a fresh website audit of brightsmile.example (about 2 minutes)",
      "Measure up to 5 pages on phones with PageSpeed Insights and pick the slowest",
      "Write a fix brief in order of time saved: images with exact files and sizes, blocking files, fonts and outside scripts",
    ]);
  });

  it("measures the candidates, picks the slowest, and writes a brief; a weekly repeat measures the same page and reports the change", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit());
    w.world.site.speed = (u) => (u.endsWith("/contact") ? new Error("PageSpeed Insights failed (500)") : speedReport(u, u.includes("whitening") ? 38 : 61, u.includes("whitening") ? 7200 : 4100));
    const params = recipe.params.parse({ candidates: 3 });
    const r = await run(recipe.key, params, w);
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Measured 2 pages; the slowest on phones is /services/teeth-whitening: 38 of 100, main content after 7.2 s.");
    expect(r.state.steps[2]!.summary).toBe("Wrote a fix brief with 3 changes; the first saves about 2.1 s.");
    expect(r.state.briefs[0]!.title).toBe("Speed up /services/teeth-whitening on phones");
    expect(w.store.items.map((i) => i.kind)).toEqual(["fix_brief"]);

    w.world.site.history[recipe.key] = { runId: "r1", finishedAt: "2026-11-23T12:00:00Z", outputs: r.state.outputs };
    w.world.site.log.length = 0;
    w.world.site.speed = (u) => speedReport(u, 70, 2900);
    const again = await run(recipe.key, recipe.weekly!(params), w);
    expect(w.world.site.log).toEqual([`speed:${SITE}/services/teeth-whitening`]);
    expect(again.state.steps[1]!.summary).toBe("/services/teeth-whitening scores 70 of 100 on phones, main content after 2.9 s. Last time: 38 and 7.2 s.");
  });

  it("fails plainly when PageSpeed answers for no page", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit());
    w.world.site.speed = () => new Error("quota");
    const r = await run(recipe.key, recipe.params.parse({}), w);
    expect(r.status).toBe("failed");
    if (r.status === "failed") expect(r.error).toMatch(/^PageSpeed Insights didn't answer for any page/);
  });
});

describe("local-search-basics", () => {
  const recipe = RECIPES.get("local-search-basics")!;
  const facts = { profile: { ...planFacts().profile, name: "Bright Smile Dental", address: "1 Congress Ave, Austin, TX 78701", offerings: "teeth whitening and check-ups" } };

  it("fills the details from the profile as guesses the owner must confirm", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data, facts));
    expect(plan.params).toMatchObject({ name: "Bright Smile Dental", type: "Dentist", street: "1 Congress Ave", locality: "Austin", region: "TX", postcode: "78701", country: "US" });
    expect(plan.inputs.filter((i) => i.guessed).map((i) => i.key)).toEqual(["type", "street", "locality", "region", "postcode", "country"]);
    expect(plan.missing).toEqual(["confirmed"]);
    const ok = await replanRun(recipe, plan.params, { confirmed: "yes", street: "1 Congress Avenue" }, [], ctxOf(fakeWorld().data, facts));
    expect(ok.missing).toEqual([]);
    expect(ok.inputs.filter((i) => i.guessed)).toEqual([]);
  });

  it("writes valid JSON-LD, titles before and after, consistency fixes and a Business Profile checklist that says climbOS can't change it", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit({ finishedAt: "2026-11-29T10:00:00.000Z" }));
    const params = recipe.params.parse({ name: "Bright Smile Dental", type: "Dentist", street: "1 Congress Ave", locality: "Austin", region: "TX", postcode: "78701", country: "US", phone: "+1 512-555-0100", website: SITE, hours: "Mon-Fri 9am-5pm", areas: ["Austin"], confirmed: "yes" });
    const r = await run(recipe.key, params, w);
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Wrote valid Dentist structured data, titles for your home and contact pages, 3 consistency fixes and a Google Business Profile checklist.");
    const [site, gbp] = r.state.briefs;
    const script = site!.items[0]!.snippet!;
    const obj = JSON.parse(script.replace(/^<script[^>]*>\n/, "").replace(/\n<\/script>$/, ""));
    expect(validateLocalBusiness(obj)).toEqual([]);
    expect(obj).toMatchObject({ "@type": "Dentist", telephone: "+1 512-555-0100", openingHours: ["Mo-Fr 09:00-17:00"] });
    expect(site!.items[1]!.snippet).toMatch(/^Title before \(19 characters\): Home \| Bright Smile\nTitle after \(\d+ characters\): /);
    expect(site!.items[2]!.where).toBe("/contact");
    expect(gbp).toMatchObject({ kind: "report", title: "Google Business Profile: check these by hand" });
    expect(gbp!.summary).toContain("climbOS can't read or change your Google Business Profile");
    expect(w.store.items.map((i) => i.kind)).toEqual(["fix_brief"]);
  });

  it("fails plainly when the details can't make valid structured data", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit({ finishedAt: "2026-11-29T10:00:00.000Z" }));
    const r = await run(recipe.key, recipe.params.parse({ name: "Bright Smile Dental", phone: "+1 512-555-0100", confirmed: "yes" }), w);
    expect(r.status).toBe("failed");
    if (r.status === "failed") expect(r.error).toContain("address must be a PostalAddress");
  });
});

describe("rewrite-titles-for-searchers", () => {
  const recipe = RECIPES.get("rewrite-titles-for-searchers")!;

  it("costs one credit per page, Search Console optional", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(plan.estimate.credits).toBe(13);
    expect(plan.estimate.aiCredits).toBe(13);
    expect(plan.missing).toEqual([]);
    expect(plan.inputs[0]).toMatchObject({ kind: "connection", providers: ["search_console"] });
    expect(estimateRun(recipe, plan.params, planFacts({ ownAiKey: true })).reserve).toBe(0);
  });

  it("with Search Console: picks the most-seen pages, writes titles from their searches, retitles landing pages as drafts for approval", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit({ finishedAt: "2026-11-29T10:00:00.000Z" }));
    w.world.site.landing.set(landingPage().id, landingPage());
    w.world.site.searchConsole = {
      site: "sc-domain:brightsmile.example",
      rows: (q: SearchQuery) =>
        q.dimensions[0] === "page" ? [row(`${SITE}/`, 50, 3000, 4), row(`${SITE}/services/teeth-whitening`, 20, 5000, 9)] : q.page?.includes("whitening") ? [row("teeth whitening austin", 15, 4000, 8)] : [row("dentist austin", 40, 2500, 3)],
    };
    const r = await run(recipe.key, recipe.params.parse({ pages: 2, landing: 2 }), w);
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Used your website audit from 29 Nov (6 pages).",
      "Picked the 2 pages with the most search impressions, each with its top searches from Search Console.",
      "Wrote new titles and descriptions for 2 pages with AI.",
      "Retitled 1 landing page; 1 live page waits for your approval to publish.",
    ]);
    expect(w.world.site.titleInputs[0]).toMatchObject({ url: `${SITE}/services/teeth-whitening`, queries: [{ query: "teeth whitening austin", impressions: 4000 }] });
    const items = r.state.briefs[0]!.items;
    expect(items[0]!.why).toBe("People find this page searching for “teeth whitening austin”.");
    expect(items[0]!.snippet).toMatch(/^Title before \(30 characters\): Teeth whitening \| Bright Smile\nTitle after \(\d+ characters\): teeth whitening austin in Austin/);
    expect(w.world.site.landing.get(landingPage().id)!.seoTitle).toMatch(/Bright Smile Dental$/);
    expect(w.world.site.publishRequests).toEqual([landingPage().id]);
    expect(w.store.items.map((i) => i.kind)).toEqual(["fix_brief", "page_edit"]);
    // Every query reads only the last 28 complete days.
    for (const q of w.world.site.searchQueries) expect([q.start, q.end]).toEqual(["2026-10-31", "2026-11-27"]);
  });

  it("without Search Console works from the crawl, and falls back to plain titles when AI credits run out", async () => {
    const w = fakeWorld();
    w.world.site.audits.push(sampleAudit({ finishedAt: "2026-11-29T10:00:00.000Z" }));
    w.world.site.titles = "credits";
    const r = await run(recipe.key, recipe.params.parse({ pages: 6, fixLanding: "no" }), w);
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Picked 4 pages from your audit (0 with weak or missing titles). Search Console wasn't available, so there are no real searches to work from.");
    expect(r.state.steps[2]!.summary).toBe("Wrote new titles and descriptions for 4 pages (0 with AI, 4 from a plain pattern because AI ran out of reserved credits).");
    // Three are asked at once; once the reservation is used up, the rest aren't sent to AI.
    expect(w.world.site.titleInputs).toHaveLength(3);
    expect(r.state.briefs[0]!.summary).toContain("Without Search Console");
  });
});

describe("find-pages-losing-search-clicks", () => {
  const recipe = RECIPES.get("find-pages-losing-search-clicks")!;
  const sc = (q: SearchQuery) => {
    const current = q.start === "2026-10-31";
    if (q.dimensions[0] === "page") return current ? [row(`${SITE}/pricing`, 40, 2000, 3.1), row(`${SITE}/blog/whitening`, 30, 1500, 9), row(`${SITE}/`, 200, 4000, 2)] : [row(`${SITE}/pricing`, 100, 2000, 3), row(`${SITE}/blog/whitening`, 90, 2500, 4), row(`${SITE}/`, 180, 3800, 2)];
    return current ? [row("dental prices austin", 10, 900, 3)] : [row("dental prices austin", 60, 900, 3)];
  };

  it("needs Search Console and says so", async () => {
    const plan = await planRun(recipe, ctxOf(fakeWorld().data));
    expect(plan.missing).toEqual(["searchConsole"]);
    expect(plan.inputs[0]!.help).toMatch(/^This needs Search Console/);
    const connected = await planRun(recipe, ctxOf(fakeWorld().data, { connections: { search_console: "connected" } }));
    expect(connected.missing).toEqual([]);
    expect(connected.estimate.credits).toBe(0);
  });

  it("fails plainly at run time when Search Console can't be read", async () => {
    const r = await run(recipe.key, recipe.params.parse({}));
    expect(r.status).toBe("failed");
    if (r.status === "failed") expect(r.error).toBe("Connect Google Search Console first.");
  });

  it("compares 28 days with 28, says why each page lost clicks, and writes a report and fixes, pointing CTR drops to the titles playbook", async () => {
    const w = fakeWorld();
    w.world.site.searchConsole = { site: "sc-domain:brightsmile.example", rows: sc };
    w.world.site.history[recipe.key] = { runId: "r0", finishedAt: "2026-11-23T12:00:00Z", outputs: { compare: { losing: 1, totals: { now: { clicks: 300 } } } } };
    const r = await run(recipe.key, recipe.params.parse({ minClicks: 5 }), w);
    expect(r.status).toBe("done");
    expect(r.state.steps[0]!.summary).toBe("Search clicks: 270 in the last 28 days, down 27% from 370. 2 pages lost clicks; the biggest drop is /pricing (-60). A week ago 1 page was losing clicks.");
    const [report, fixes] = r.state.briefs;
    expect(report).toMatchObject({ kind: "report", title: "Pages losing search clicks" });
    expect(report!.items.map((i) => i.what)).toEqual(["/pricing: 100 to 40 clicks (-60%)", "/blog/whitening: 90 to 30 clicks (-66.7%)"]);
    expect(report!.items[0]!.why).toBe("It showed up about as often, but fewer people clicked: 5% of searchers before, 2% now.");
    expect(report!.items[1]!.why).toBe("It slipped from position 4 to 9 in Google's results, so fewer people see it.");
    expect(report!.items[0]!.snippet).toContain("“dental prices austin”: 60 to 10 clicks");
    expect(fixes!.items[0]!.why).toContain("“Rewrite page titles so searchers see what you offer”");
    expect(fixes!.items[1]!.what).toBe("Refresh the page so it answers “dental prices austin” more fully than before");
    expect(w.store.items.map((i) => i.kind)).toEqual(["fix_brief"]);
    expect(recipe.repeatable).toBe(true);
  });
});
