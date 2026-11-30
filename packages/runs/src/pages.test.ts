// The landing page playbooks: Puck transforms stay valid documents, owner
// facts are parsed and never guessed, and each recipe plans, runs, asks for
// approval, writes its fix brief and can be undone.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { actionFor } from "./actions";
import { siteBrief, fieldAdvice } from "./actions/pages-briefs";
import { applyCta, applyForm, applyPrices, applyQuotes, applyTiers, BLOCKS, parsePrices, parseTiers, puckProblems, quoteName } from "./actions/pages-puck";
import { executeRun } from "./engine";
import { planRun, replanRun } from "./plan";
import { RECIPES } from "./recipes";
import { pickSitePages } from "./recipes/pages";
import { fakeWorld, planFacts, RUN } from "./testing";
import { CTA, FEATURES, FORM, HERO, puck, SAMPLE_QUOTE } from "./testing-pages";
import type { LandingPage, PlanContext, SitePageElements } from "./types";

const ctxOf = (data: PlanContext["data"], over = {}): PlanContext => ({ facts: planFacts(over), data, now: new Date("2026-11-30T12:00:00Z") });
const facts = planFacts();

const PAGE_ID = "00000000-0000-4000-8000-0000000000a1";
const PAGE_2 = "00000000-0000-4000-8000-0000000000a2";
const QUOTE_1 = "00000000-0000-4000-8000-0000000000b1";
const QUOTE_2 = "00000000-0000-4000-8000-0000000000b2";

const page = (id: string, title: string, blocks: { type: string; props: Record<string, unknown> }[], views30 = 100): LandingPage => ({ id, title, slug: title.toLowerCase().replace(/\W+/g, "-"), status: "published", data: puck(blocks), seoTitle: null, seoDescription: null, updatedAt: "2026-11-20T10:00:00.000Z", publicUrl: `https://climbos.app/p/clinic/${id}`, views30 });

const home: SitePageElements = {
  url: "https://brightsmile.example/",
  ok: true,
  title: "Bright Smile",
  h1: "Family dentist in Austin",
  forms: [],
  actions: [{ text: "Book now", href: "/book" }, { text: "Call us", href: "tel:1" }, { text: "Read our blog", href: "/blog" }],
  prices: [],
  quotes: 0,
};
const contact: SitePageElements = {
  url: "https://brightsmile.example/contact",
  ok: true,
  title: "Contact",
  h1: "Get in touch",
  forms: [
    {
      submit: "Send",
      fields: [
        { name: "first_name", label: "First name", type: "text", required: true },
        { name: "email", label: "Email", type: "email", required: true },
        { name: "phone", label: "Phone", type: "tel", required: false },
        { name: "company", label: "Company", type: "text", required: false },
        { name: "budget", label: "Budget", type: "text", required: false },
        { name: "message", label: "Message", type: "textarea", required: true },
      ],
    },
  ],
  actions: [{ text: "Send", href: null }],
  prices: ["$99"],
  quotes: 0,
};

const pricing: SitePageElements = { url: "https://brightsmile.example/pricing", ok: true, title: "Prices", h1: "Our prices", forms: [], actions: [], prices: ["$99", "$1,200"], quotes: 0 };

function world() {
  const f = fakeWorld();
  f.pm.landing.set(PAGE_ID, page(PAGE_ID, "Spring offer", [{ type: "Hero", props: HERO }, { type: "Features", props: FEATURES }, { type: "Testimonial", props: SAMPLE_QUOTE }, { type: "CallToAction", props: CTA }, { type: "LeadForm", props: FORM }], 300));
  f.pm.landing.set(PAGE_2, page(PAGE_2, "Waitlist", [{ type: "Hero", props: { ...HERO, secondaryLabel: "", secondaryHref: "" } }], 20));
  f.pm.audit = {
    url: "https://brightsmile.example/",
    at: "2026-11-20T00:00:00Z",
    pages: [
      { url: "https://brightsmile.example/", title: "Bright Smile", h1: "Family dentist in Austin", words: 500 },
      { url: "https://brightsmile.example/contact", title: "Contact", h1: "Get in touch", words: 80 },
      { url: "https://brightsmile.example/blog", title: "Blog", h1: "News", words: 900 },
      { url: "https://brightsmile.example/pricing", title: "Prices", h1: "Our prices", words: 300 },
    ],
  };
  f.pm.site.set(home.url, home);
  f.pm.site.set(contact.url, contact);
  f.pm.site.set(pricing.url, pricing);
  f.pm.quotes = [
    { id: QUOTE_1, text: "Dr Lee fixed my tooth in one visit and it didn't hurt at all.", author: "Maria Gomez", rating: 5, source: "review", at: "2026-11-01" },
    { id: QUOTE_2, text: "Friendly team, on time, and the price was what they said.", author: "Tom", rating: 4, source: "survey", at: "2026-10-01" },
  ];
  return f;
}

describe("registry", () => {
  it("has the five landing page recipes", () => {
    for (const k of ["one-clear-next-step", "package-services-into-tiers", "shorten-enquiry-form", "show-a-starting-price", "show-testimonials-where-people-decide"]) expect(RECIPES.has(k)).toBe(true);
    expect(RECIPES.get("one-clear-next-step")!.repeatable).toBeFalsy();
  });
});

describe("Puck model", () => {
  it("matches the blocks and props in the web app's puck-config", () => {
    const src = readFileSync(new URL("../../../apps/web/src/components/landing/puck-config.tsx", import.meta.url), "utf8");
    const components = src.slice(src.indexOf("  components: {"));
    for (const [type, props] of Object.entries(BLOCKS)) {
      const at = components.indexOf(`\n    ${type}: {`);
      expect(at, type).toBeGreaterThan(-1);
      const next = components.slice(at + 1).search(/\n {4}[A-Z][A-Za-z]+: \{/);
      const section = components.slice(at, next < 0 ? undefined : at + 1 + next);
      for (const key of Object.keys(props)) expect(section, `${type}.${key}`).toMatch(new RegExp(`\\b${key}\\b`));
    }
  });

  it("finds bad documents", () => {
    expect(puckProblems(null)).toHaveLength(1);
    expect(puckProblems({ root: {}, content: [{ type: "Nope", props: { id: "x" } }] })[0]).toMatch(/unknown type/);
    expect(puckProblems(puck([{ type: "Hero", props: { ...HERO, primaryHref: "javascript:alert(1)" } }]))[0]).toMatch(/bad primaryHref/);
    const dup = puck([{ type: "Hero", props: HERO }, { type: "Hero", props: HERO }]);
    dup.content[1]!.props.id = dup.content[0]!.props.id;
    expect(puckProblems(dup)[0]).toMatch(/repeats the id/);
    expect(puckProblems(puck([{ type: "Hero", props: HERO }, { type: "Features", props: FEATURES }, { type: "LeadForm", props: FORM }]))).toEqual([]);
  });

  it("one clear next step: one button at the top and the end, no second button", () => {
    const d = puck([{ type: "Hero", props: HERO }, { type: "CallToAction", props: CTA }, { type: "Features", props: FEATURES }]);
    const t = applyCta(d, { kind: "cta", label: "Book a visit", href: "#contact", heading: "Ready to book?" });
    expect(puckProblems(t.data)).toEqual([]);
    expect(t.changes[0]).toBe("3 different buttons become one: “Book a visit”");
    expect(t.data.content[0]!.props).toMatchObject({ primaryLabel: "Book a visit", secondaryLabel: "" });
    expect(t.data.content.at(-1)).toMatchObject({ type: "CallToAction", props: { buttonLabel: "Book a visit", heading: "Ready to book?" } });
    expect(d.content[0]!.props.primaryLabel).toBe("Book now"); // the input isn't changed
    expect(applyCta(t.data, { kind: "cta", label: "Book a visit", href: "#contact", heading: "Ready to book?" }).changed).toBe(false);
  });

  it("tiers: the owner's tiers side by side, the middle one highlighted", () => {
    const tiers = parseTiers("Starter, $499 a month, one page and a booking form\nGrowth: $1,299/month; five pages; SEO\nScale, £2,500 per year, everything\nNo price here");
    expect(tiers).toEqual([
      { name: "Starter", price: "$499", period: "/month", includes: ["one page", "a booking form"] },
      { name: "Growth", price: "$1,299", period: "/month", includes: ["five pages", "SEO"] },
      { name: "Scale", price: "£2,500", period: "/year", includes: ["everything"] },
    ]);
    const t = applyTiers(puck([{ type: "Hero", props: HERO }, { type: "Features", props: FEATURES }, { type: "LeadForm", props: FORM }]), { kind: "tiers", tiers, highlight: 1, heading: "Packages" });
    expect(puckProblems(t.data)).toEqual([]);
    expect(t.data.content.map((b) => b.type)).toEqual(["Hero", "Features", "Pricing", "LeadForm"]);
    const plans = t.data.content[2]!.props.plans as { name: string; highlighted: boolean; ctaHref: string; features: string }[];
    expect(plans.map((p) => [p.name, p.highlighted, p.ctaHref])).toEqual([["Starter", false, "#contact"], ["Growth", true, "#contact"], ["Scale", false, "#contact"]]);
    expect(plans[0]!.features).toBe("one page\na booking form");
  });

  it("form: only the fields needed, and when people hear back", () => {
    const t = applyForm(puck([{ type: "LeadForm", props: FORM }]), { kind: "form", keepName: true, keepPhone: false, keepMessage: true, replyTime: "within one working day" });
    expect(puckProblems(t.data)).toEqual([]);
    expect(t.data.content[0]!.props).toMatchObject({ showPhone: false, showName: true, successMessage: "Thanks, we'll reply within one working day." });
    expect(t.changes[0]).toBe("the form “Get in touch” goes from 4 fields to 3");
    expect(applyForm(puck([{ type: "Hero", props: HERO }]), { kind: "form", keepName: true, keepPhone: false, keepMessage: true, replyTime: "" }).changed).toBe(false);
  });

  it("prices: on matching cards, the rest as a pricing section", () => {
    const items = parsePrices("Teeth whitening, from $250\nImplants: starting at $1,800 per tooth\nCheck-ups");
    expect(items).toEqual([{ name: "Teeth whitening", price: "From $250", note: "" }, { name: "Implants", price: "From $1,800", note: "per tooth" }]);
    const t = applyPrices(puck([{ type: "Hero", props: HERO }, { type: "Features", props: FEATURES }]), { kind: "price", items });
    expect(puckProblems(t.data)).toEqual([]);
    expect((t.data.content[1]!.props.items as { body: string }[])[0]!.body).toBe("Brighter in one visit. From $250.");
    expect(t.data.content[2]).toMatchObject({ type: "Pricing", props: { heading: "Prices" } });
    expect(t.changes).toEqual(["“Teeth whitening” shows From $250", "added starting prices for Implants"]);
  });

  it("quotes: only with permission; samples replaced, the rest before the form", () => {
    const quotes = [{ id: QUOTE_1, text: "Great.", name: "Maria G.", role: "Review" }, { id: QUOTE_2, text: "Kind.", name: "Tom", role: "Survey" }];
    const d = puck([{ type: "Hero", props: HERO }, { type: "Testimonial", props: SAMPLE_QUOTE }, { type: "LeadForm", props: FORM }]);
    expect(applyQuotes(d, { kind: "quotes", quotes, permission: false }).changed).toBe(false);
    const t = applyQuotes(d, { kind: "quotes", quotes, permission: true });
    expect(puckProblems(t.data)).toEqual([]);
    expect(t.data.content.map((b) => [b.type, b.props.quote ?? null])).toEqual([["Hero", null], ["Testimonial", "Great."], ["Testimonial", "Kind."], ["LeadForm", null]]);
    expect(quoteName("Maria del Gomez")).toBe("Maria G.");
    expect(quoteName(null)).toBe("A customer");
  });
});

describe("fix briefs for the owner's site", () => {
  it("lists every form field with keep or remove and why", () => {
    const b = siteBrief([contact], { kind: "form", keepName: true, keepPhone: false, keepMessage: true, replyTime: "within a day" })!;
    expect(b.title).toBe("A shorter enquiry form on brightsmile.example");
    expect(b.items[0]!.what).toBe("Shorten the form from 6 fields to 3: remove “Phone”, “Company”, “Budget”");
    expect(b.items[0]!.where).toBe("https://brightsmile.example/contact, the form with the “Send” button");
    expect(b.items[0]!.snippet).toContain('<input type="email" name="email"');
    expect(b.items[0]!.snippet).not.toContain('name="phone"');
    expect(b.items[1]!.what).toContain("within a day");
    expect(fieldAdvice({ name: "hear", label: "How did you hear about us?", type: "select" }, { kind: "form", keepName: true, keepPhone: false, keepMessage: true, replyTime: "" }).keep).toBe(false);
    expect(fieldAdvice({ name: "g-recaptcha", label: "", type: "hidden" }, { kind: "form", keepName: true, keepPhone: false, keepMessage: true, replyTime: "" }).keep).toBe(true);
  });

  it("escapes the owner's words in snippets and says when a page couldn't be read", () => {
    const b = siteBrief([home, { ...home, url: "https://brightsmile.example/x", ok: false, problem: "timed out" }], { kind: "cta", label: "Book <now>", href: "/book", heading: "" })!;
    expect(b.items[0]!.snippet).toContain("Book &lt;now&gt;");
    expect(b.items[1]!.what).toBe("Turn the other buttons into plain links or move them to the footer: “Book now”, “Call us”, “Read our blog”");
    expect(b.items.at(-1)).toMatchObject({ what: "Make this change by hand", where: "https://brightsmile.example/x" });
    expect(siteBrief([], { kind: "cta", label: "x", href: "/", heading: "" })).toBeNull();
  });

  it("picks the owner's pages that match the playbook, then the home page", () => {
    const pages = world().pm.audit!.pages;
    expect(pickSitePages(pages, /contact|book/i)).toEqual(["https://brightsmile.example/contact", "https://brightsmile.example/"]);
  });
});

describe("pages actions", () => {
  it("clamp what they're given", () => {
    const p = actionFor("pages.edit").params.parse({ pageIds: ["x", PAGE_ID], change: { kind: "cta", label: "<b>Book</b>", href: "javascript:alert(1)" } }) as { pageIds: string[]; change: { label: string; href: string } };
    expect(p.pageIds).toEqual([PAGE_ID]);
    expect(p.change).toMatchObject({ label: "bBook/b", href: "#contact" });
    const q = actionFor("pages.edit").params.parse({ change: { kind: "quotes", permission: "yes", quotes: [{ id: QUOTE_1, text: "made up" }] } }) as { change: { permission: boolean; quotes: { text: string }[] } };
    expect(q.change.permission).toBe(false); // only a real true counts
    expect(q.change.quotes[0]!.text).toBe(""); // quote texts never come from params
    const i = actionFor("pages.inspect").params.parse({ urls: ["brightsmile.example/a", "ftp://x", "https://u:p@x.example", "https://brightsmile.example/a#top"] }) as { urls: string[] };
    expect(i.urls).toEqual(["https://brightsmile.example/a"]);
    expect(actionFor("pages.publish").estimate(actionFor("pages.publish").params.parse({}), { facts })).toMatchObject({ approval: true, credits: 0 });
  });
});

describe("one-clear-next-step", () => {
  const recipe = RECIPES.get("one-clear-next-step")!;

  it("plans from the pages and the audit, with real numbers and no credits", async () => {
    const { data } = world();
    const plan = await planRun(recipe, ctxOf(data));
    expect(plan.params.pageIds).toEqual([PAGE_ID, PAGE_2]);
    expect(plan.params.siteUrls).toEqual(["https://brightsmile.example/contact", "https://brightsmile.example/pricing", "https://brightsmile.example/"]);
    expect(plan.params.ctaLabel).toBe("Book now");
    expect(plan.params.siteHref).toBe("https://brightsmile.example/contact");
    expect(plan.estimate.credits).toBe(0);
    expect(plan.estimate.approval).toBe(true);
    expect(plan.estimate.steps.map((s) => s.text)).toEqual([
      "Make new drafts of 2 landing pages with one main button, “Book now”: Spring offer: 3 different buttons become one: “Book now”, removed the second button “See prices”; Waitlist: repeated the button at the end",
      "Send the new drafts to Approvals, so they go live only when you approve",
      "Read 3 pages of your website (nothing there changes)",
      "Write a fix brief for your web person, page by page, with ready-to-paste copy and HTML",
    ]);
    expect(plan.missing).toEqual([]);
  });

  it("takes the model's button text as a guess, and re-previews when the owner changes it", async () => {
    const { data } = world();
    const plan = await planRun(recipe, ctxOf(data), async () => ({ ctaLabel: "Book a free check-up", ctaHeading: "Ready to book?" }));
    expect(plan.guessed).toEqual(["ctaLabel", "ctaHeading"]);
    expect(plan.inputs.find((i) => i.key === "ctaLabel")?.guessed).toBe(true);
    const edited = await replanRun(recipe, plan.params, { ctaLabel: "Book a visit", pageIds: [PAGE_ID] }, plan.guessed, ctxOf(data));
    expect(edited.estimate.steps[0]!.text).toContain("Spring offer: 3 different buttons become one: “Book a visit”");
    expect(edited.params.preview[PAGE_2]).toBeUndefined();
  });

  it("runs: new drafts (live page untouched), one approval per page, a fix brief, and undo", async () => {
    const f = world();
    const plan = await planRun(recipe, ctxOf(f.data));
    const live = structuredClone(f.pm.landing.get(PAGE_ID)!.data);
    const r = await executeRun(recipe, plan.params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Made new drafts of 2 pages: Spring offer, Waitlist.",
      "Sent 2 pages to Approvals.",
      "Read 3 pages: 1 form, 4 buttons.",
      "Wrote a fix brief with 5 changes for your website.",
    ]);
    const draft = f.pm.landing.get(PAGE_ID)!.data;
    expect(puckProblems(draft)).toEqual([]);
    expect(draft).not.toEqual(live);
    expect(f.pm.approvals.map((a) => a.pageId)).toEqual([PAGE_ID, PAGE_2]);
    expect(r.state.briefs[0]!.items[0]).toMatchObject({ what: "Make “Book now” the one main button, at the top and again at the end", where: expect.stringContaining("https://brightsmile.example/contact") });
    const drafts = f.store.items.filter((i) => i.kind === "page_draft");
    expect(drafts.map((i) => i.link)).toEqual([`pages/${PAGE_ID}/edit`, `pages/${PAGE_2}/edit`]);
    expect(f.store.items.filter((i) => i.kind === "fix_brief")).toHaveLength(1);
    // Undo restores the old drafts, newest first, unless the page changed since.
    f.pm.landing.get(PAGE_2)!.data.content[0]!.props.headline = "Edited by hand";
    const after = (id: string) => structuredClone(f.pm.landing.get(id)!.data);
    expect(f.undoDraft(drafts[1]!.ref, puck([]))).toBe("kept");
    expect(f.undoDraft(drafts[0]!.ref, after(PAGE_ID))).toBe("undone");
    expect(f.pm.landing.get(PAGE_ID)!.data).toEqual(live);
  });

  it("reports a page the publish request refuses, without failing the run", async () => {
    const f = world();
    f.pm.refuse.set(PAGE_ID, "Add a link to your privacy notice (https://...) to every form on the page.");
    const plan = await planRun(recipe, ctxOf(f.data));
    const r = await executeRun(recipe, { ...plan.params, siteUrls: [] }, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(r.state.steps[1]!.summary).toBe("Sent 1 page to Approvals. Not sent: Spring offer: Add a link to your privacy notice (https://...) to every form on the page.");
    expect(r.state.steps.map((s) => s.id)).toEqual(["edit", "publish"]);
  });

  it("without climbOS pages it needs a website page, and only writes the brief", async () => {
    const f = fakeWorld();
    const plan = await planRun(recipe, ctxOf(f.data, { profile: { ...facts.profile, website: null } }));
    expect(plan.missing).toEqual(["ctaLabel", "siteUrls"]);
    expect(plan.estimate.steps.map((s) => s.action)).toEqual(["pages.inspect"]);
  });
});

describe("package-services-into-tiers", () => {
  const recipe = RECIPES.get("package-services-into-tiers")!;

  it("never guesses tiers: they're required, then planned with the owner's prices", async () => {
    const f = world();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.missing).toEqual(["tiers"]);
    expect(plan.inputs.find((i) => i.key === "tiers")?.help).toContain("Your profile lists: patient booking websites.");
    expect(plan.estimate.steps.map((s) => s.action)).toEqual(["pages.inspect"]);
    const edited = await replanRun(recipe, plan.params, { tiers: "Starter, $499, one page\nGrowth, $999, five pages\nScale, $1,999, everything" }, [], ctxOf(f.data));
    expect(edited.missing).toEqual([]);
    expect(edited.inputs.find((i) => i.key === "highlight")?.options?.map((o) => o.value)).toEqual(["Starter", "Growth", "Scale"]);
    expect(edited.estimate.steps[0]!.text).toBe("Make new drafts of 1 landing page with 3 tiers (Starter, Growth, Scale): Spring offer: added 3 tiers side by side: Starter, Growth, Scale");
    const r = await executeRun(recipe, edited.params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    const pricing = f.pm.landing.get(PAGE_ID)!.data.content.find((b) => b.type === "Pricing")!;
    expect((pricing.props.plans as { highlighted: boolean }[]).map((p) => p.highlighted)).toEqual([false, true, false]);
    expect(r.state.briefs[0]!.items[0]!.snippet).toContain('<div class="cos-tier cos-pick">');
    expect(r.state.briefs[0]!.items[0]!.where).toContain("https://brightsmile.example/pricing");
  });
});

describe("shorten-enquiry-form", () => {
  it("shortens the climbOS form and briefs the site's contact form", async () => {
    const recipe = RECIPES.get("shorten-enquiry-form")!;
    const f = world();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.params.keep).toEqual(["name", "message"]);
    expect(plan.params.pageIds).toEqual([PAGE_ID]);
    const r = await executeRun(recipe, { ...plan.params, replyTime: "within one working day" }, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    expect(f.pm.landing.get(PAGE_ID)!.data.content.find((b) => b.type === "LeadForm")!.props).toMatchObject({ showPhone: false, successMessage: "Thanks, we'll reply within one working day." });
    expect(r.state.briefs[0]!.items[0]!.what).toBe("Shorten the form from 6 fields to 3: remove “Phone”, “Company”, “Budget”");
  });
});

describe("show-a-starting-price", () => {
  it("needs the owner's prices, then shows them on the page and in the brief", async () => {
    const recipe = RECIPES.get("show-a-starting-price")!;
    const f = world();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.missing).toEqual(["prices"]);
    const edited = await replanRun(recipe, plan.params, { prices: "Teeth whitening, from $250\nCheck-ups, $80" }, [], ctxOf(f.data));
    const r = await executeRun(recipe, edited.params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    const items = f.pm.landing.get(PAGE_ID)!.data.content.find((b) => b.type === "Features")!.props.items as { body: string }[];
    expect(items.map((i) => i.body)).toEqual(["Brighter in one visit. From $250.", "Twice a year. $80."]);
    expect(r.state.briefs[0]!.items.map((i) => i.what)).toEqual(["Show “From $250” next to Teeth whitening", "Show “$80” next to Check-ups"]);
  });
});

describe("show-testimonials-where-people-decide", () => {
  const recipe = RECIPES.get("show-testimonials-where-people-decide")!;

  it("asks for explicit permission and uses the customers' own words", async () => {
    const f = world();
    const plan = await planRun(recipe, ctxOf(f.data));
    expect(plan.params.quoteIds).toEqual([QUOTE_1, QUOTE_2]);
    expect(plan.missing).toEqual(["permission"]);
    expect(plan.estimate.steps.map((s) => s.action)).toEqual(["pages.inspect"]);
    const ok = await replanRun(recipe, plan.params, { permission: ["yes"] }, [], ctxOf(f.data));
    expect(ok.missing).toEqual([]);
    // A tampered quote in the stored params can't change what's published.
    f.pm.quotes[0]!.text = "Dr Lee fixed my tooth in one visit.";
    const r = await executeRun(recipe, ok.params, RUN, null, { services: f.services, store: f.store });
    expect(r.status).toBe("done");
    const quotes = f.pm.landing.get(PAGE_ID)!.data.content.filter((b) => b.type === "Testimonial").map((b) => [b.props.quote, b.props.name]);
    expect(quotes).toEqual([["Dr Lee fixed my tooth in one visit.", "Maria G."], ["Friendly team, on time, and the price was what they said.", "Tom"]]);
    expect(puckProblems(f.pm.landing.get(PAGE_ID)!.data)).toEqual([]);
    expect(r.state.briefs[0]!.items.map((i) => i.where)).toEqual([
      "https://brightsmile.example/contact, just above the form",
      "https://brightsmile.example/pricing, next to the prices (“$99”, “$1,200”)",
      "https://brightsmile.example/, beside the “Book now” button",
    ]);
  });

  it("refuses to run without permission even if the steps were built", async () => {
    const f = world();
    const r = await executeRun(recipe, { quoteIds: [QUOTE_1], permission: [], pageIds: [PAGE_ID] }, RUN, null, { services: f.services, store: f.store });
    expect(r.state.steps.map((s) => s.id)).toEqual(["inspect"]);
    expect(f.pm.approvals).toHaveLength(0);
  });
});
