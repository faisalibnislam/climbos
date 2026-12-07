// The business profile v2 library: cleaning, profileTargets and its
// fallbacks, exclusions in the fit score, trigger-weighted relevance, "why
// suggested", AI suggestions with sources, accept/edit/dismiss and the re-rank
// plan. Fixture businesses are named as fixtures.
import { describe, expect, it } from "vitest";
import { scoreLead, type ScoreInput } from "../score";
import {
  acceptAll,
  alreadyInProfile,
  applyDecision,
  cleanProfile,
  cleanTriggers,
  exclusionOf,
  parseModelSuggestions,
  profileTargets,
  rerankPlan,
  rulesSuggest,
  signalRelevance,
  sourceFromHtml,
  suggestProfile,
  whyCompany,
  whySignal,
  withField,
  PAIN_OFFER_ID,
  PASTED_URL,
  type SourcePage,
} from "./index";

const LOGISTICS = {
  oneLiner: "Fixture route planning for regional fleets",
  keywords: ["route planning"],
  icp: {
    industries: ["logistics", "Freight forwarding"],
    sizes: ["51-200", "201-500"],
    countries: ["Canada"],
    regions: [],
    roles: [{ title: "Operations Director", seniority: "director", department: "operations" }],
    techUses: [],
    techLacks: ["route optimisation"],
  },
  pains: ["spreadsheets for routes", "missed deliveries"],
  triggers: [
    { kind: "hiring", words: ["operations", "dispatcher"] },
    { kind: "expansion", words: [] },
  ],
  competitors: ["Fixture Routely"],
  exclusions: { industries: ["Casinos"], companies: ["Fixture Rival Ltd"], regions: ["Quebec"], sizes: ["10001+"] },
};

const company = (over: Partial<ScoreInput> = {}): ScoreInput => ({
  category: "Logistics",
  city: "Toronto",
  country: "Canada",
  address: "1 Fixture Way, Toronto, ON, Canada",
  website: "https://fixture-haul.example",
  email: "ops@fixture-haul.example",
  phone: "+1 416 555 0100",
  tech: [],
  peopleCount: 0,
  bestEmailStatus: "valid",
  employees: 120,
  ...over,
});

describe("cleaning", () => {
  it("keeps only known parts, trims, de-duplicates and caps lists", () => {
    const p = cleanProfile({ keywords: "a, b, A, , c", icp: { sizes: ["51-200", "nonsense"], models: ["b2b", "x"], roles: ["Head of Ops", { title: "CFO", seniority: "c_suite", department: "finance" }] }, bogus: 1 });
    expect(p.keywords).toEqual(["a", "b", "c"]);
    expect(p.icp.sizes).toEqual(["51-200"]);
    expect(p.icp.models).toEqual(["b2b"]);
    expect(p.icp.roles).toEqual([
      { title: "Head of Ops", seniority: null, department: null },
      { title: "CFO", seniority: "c_suite", department: "finance" },
    ]);
    expect(cleanProfile({ pains: Array.from({ length: 60 }, (_, i) => `p${i}`) }).pains).toHaveLength(40);
  });

  it("reads triggers as kind and words, one per kind, unknown kinds dropped", () => {
    expect(cleanTriggers(["hiring: operations, warehouse", "hiring: drivers", "funding", "made-up: x"])).toEqual([
      { kind: "funding", words: [] },
      { kind: "hiring", words: ["operations", "warehouse", "drivers"] },
    ]);
  });
});

describe("profileTargets", () => {
  it("reads who buys, triggers, exclusions and offers from the profile", () => {
    const t = profileTargets({ profile: LOGISTICS, offers: [] });
    expect(t.empty).toBe(false);
    expect(t.score.categories).toEqual(["logistics", "Freight forwarding"]);
    expect(t.score.locations).toEqual(["Canada"]);
    expect(t.score.minPeople).toBe(51);
    expect(t.score.maxPeople).toBe(500);
    expect(t.find).toMatchObject({ category: "logistics", place: "Canada", titles: ["Operations Director"], seniorities: ["director"], departments: ["operations"] });
    // No offers: the pains make one, with who buys and the triggers filled in.
    expect(t.offers).toEqual([{ id: PAIN_OFFER_ID, name: "What you solve", problems: LOGISTICS.pains, industries: ["logistics", "Freight forwarding"], signals: ["expansion", "hiring", "operations", "dispatcher"], buyerTitles: ["Operations Director"] }]);
    expect(t.terms.map((x) => x.phrase)).toEqual(expect.arrayContaining(["route planning", "spreadsheets for routes", "missed deliveries"]));
  });

  it("fills an offer's empty parts from the profile and keeps what the team typed", () => {
    const t = profileTargets({ profile: LOGISTICS, offers: [{ id: "o1", name: "Fixture Route Planner", problems: ["late deliveries"], industries: ["couriers"], signals: [], buyerTitles: [] }] });
    expect(t.offers).toEqual([{ id: "o1", name: "Fixture Route Planner", problems: ["late deliveries"], industries: ["couriers"], signals: ["expansion", "hiring", "operations", "dispatcher"], buyerTitles: ["Operations Director"] }]);
  });

  it("falls back to the lead targets, then the first profile, for parts left empty", () => {
    const t = profileTargets({ profile: {}, lead: { target_categories: ["Dentists"], target_locations: ["Leeds"], target_tech: ["Shopify"], min_people: 2, max_people: 20 }, legacy: { customers: "vets", locations: ["York"] } });
    expect(t.score).toMatchObject({ categories: ["Dentists"], locations: ["Leeds"], tech: ["Shopify"], minPeople: 2, maxPeople: 20 });
    const u = profileTargets({ profile: {}, legacy: { customers: "vets and dental clinics", locations: ["York"], offerings: "Fixture bookkeeping" } });
    expect(u.score.categories).toEqual(["vets", "dental clinics"]);
    expect(u.score.locations).toEqual(["York"]);
    expect(u.terms.map((x) => x.phrase)).toEqual(["Fixture bookkeeping"]);
    expect(profileTargets({ profile: {} }).empty).toBe(true);
  });

  it("changes only the hashes of what an edit affects", () => {
    const a = profileTargets({ profile: LOGISTICS });
    const pains = profileTargets({ profile: { ...LOGISTICS, pains: ["fuel costs"] } });
    expect(pains.hashes.fit).toBe(a.hashes.fit);
    expect(pains.hashes.relevance).not.toBe(a.hashes.relevance);
    const who = profileTargets({ profile: { ...LOGISTICS, icp: { ...LOGISTICS.icp, countries: ["UK"] } } });
    expect(who.hashes.fit).not.toBe(a.hashes.fit);
    expect(rerankPlan(pains, a.hashes)).toEqual(["relevance", "scores", "opportunities"]);
    expect(rerankPlan(who, a.hashes)).toEqual(["fit", "scores", "opportunities"]);
    expect(rerankPlan(a, a.hashes)).toEqual([]);
    expect(rerankPlan(a, null)).toEqual(["fit", "relevance", "scores", "opportunities"]);
  });
});

describe("exclusions: a hard filter", () => {
  const t = profileTargets({ profile: LOGISTICS });
  it("excludes by industry (standard names too), company, region and size, and the fit score is 0", () => {
    expect(exclusionOf({ category: "Casino" }, t)?.part).toBe("industry");
    expect(exclusionOf({ name: "Fixture Rival Limited" }, t)?.part).toBe("company");
    expect(exclusionOf({ website: "https://www.fixture-rival.example/x", name: "Other" }, t)).toBeNull();
    expect(exclusionOf({ address: "Montréal, Quebec, Canada" }, t)?.part).toBe("region");
    expect(exclusionOf({ employees: 20_000 }, t)?.part).toBe("size");
    expect(exclusionOf({ category: "Logistics", employees: 120 }, t)).toBeNull();
    const s = scoreLead(company({ category: "Casinos" }), t.score);
    expect(s.score).toBe(0);
    expect(s.excluded?.text).toBe("Excluded industry: Casinos");
    expect(s.reasons[0]).toMatchObject({ factor: "excluded", points: 0 });
  });

  it("unknown facts never exclude", () => {
    expect(exclusionOf({}, t)).toBeNull();
    expect(scoreLead(company({ category: null, address: null, city: null, country: null, employees: null }), t.score).excluded).toBeUndefined();
  });
});

describe("fit from who buys", () => {
  const t = profileTargets({ profile: LOGISTICS });
  it("scores a matching buyer above a non-matching one", () => {
    const good = scoreLead(company(), t.score);
    const wrongIndustry = scoreLead(company({ category: "Bakery" }), t.score);
    const wrongPlace = scoreLead(company({ city: "Leeds", country: "UK", address: "Leeds, UK" }), t.score);
    const wrongSize = scoreLead(company({ employees: 5 }), t.score);
    expect(good.score).toBeGreaterThan(wrongIndustry.score);
    expect(good.score).toBeGreaterThan(wrongPlace.score);
    expect(good.score).toBeGreaterThan(wrongSize.score);
  });

  it("treats size bands as a set, and a read site lacking a technology as a fit", () => {
    const gappy = profileTargets({ profile: { icp: { sizes: ["11-50", "501-1000"], techLacks: ["Google Analytics"] } } });
    expect(scoreLead(company({ employees: 300 }), gappy.score).reasons.find((r) => r.factor === "size")!.text).toMatch(/outside/);
    expect(scoreLead(company({ employees: 700 }), gappy.score).reasons.find((r) => r.factor === "size")!.text).toMatch(/in the wanted range/);
    const read = scoreLead(company({ techRead: true, tech: [{ name: "WordPress" }] }), gappy.score).reasons.find((r) => r.factor === "tech")!;
    expect(read).toMatchObject({ points: 10, text: "Doesn't use Google Analytics on their site (a gap you fill)." });
    // Unread is not missing.
    expect(scoreLead(company({ techRead: false }), gappy.score).reasons.find((r) => r.factor === "tech")!.text).not.toMatch(/gap/);
  });
});

describe("signal relevance and triggers", () => {
  const t = profileTargets({ profile: LOGISTICS });
  const rel = (kind: string, text: string) => signalRelevance(t, { id: "s", kind, text, topicId: null }, new Map());
  it("a trigger with its words lifts a signal; another kind counts three quarters", () => {
    expect(rel("hiring", "Hiring an operations manager in Toronto").value).toBe(0.8);
    expect(rel("hiring", "Hiring a pastry chef").value).toBe(0);
    expect(rel("expansion", "Opens a new depot").value).toBe(0.6);
    expect(rel("hiring", "Hiring a dispatcher to stop missed deliveries").value).toBe(1);
    expect(rel("news", "Struggling with spreadsheets for routes").value).toBe(0.75);
    expect(rel("hiring", "Hiring a dispatcher").matched.trigger).toBe("Hiring: dispatcher");
  });

  it("names pains, keywords and competitors", () => {
    expect(rel("news", "Missed deliveries are up").matched.pain).toBe("missed deliveries");
    expect(rel("mention", "Anyone moving off Fixture Routely?").matched.competitor).toBe("Fixture Routely");
  });
});

describe("why suggested", () => {
  const t = profileTargets({ profile: LOGISTICS });
  it("names the matching profile parts in one line", () => {
    const why = whyCompany(t, { category: "Logistics", address: "Toronto, ON, Canada", employees: 120 }, [
      { id: "1", kind: "hiring", text: "Hiring an operations coordinator", topicId: null },
      { id: "2", kind: "news", text: "Drivers complain about spreadsheets for routes", topicId: null },
    ]);
    expect(why.text).toBe('Matches your buyers: logistics, 51–200 staff, Canada · Hiring: operations (a trigger you chose) · Mentions "spreadsheets for routes" (a pain you solve)');
  });

  it("says why an excluded company isn't suggested, and nothing for a signal that matches nothing", () => {
    const s = scoreLead(company({ category: "Casinos" }), t.score);
    expect(whyCompany(t, { reasons: s.reasons }).text).toBe("Excluded industry: Casinos (your business profile), so it isn't suggested.");
    expect(whySignal(t, { id: "x", kind: "launch", text: "New flavour of crisps", topicId: null }).text).toBe("");
    expect(whyCompany(t, { titles: ["Director of Operations"] }).text).toBe("Has a buyer you target: Director of Operations");
  });
});

const PAGES: SourcePage[] = [
  sourceFromHtml(
    "https://fixture-routes.example/",
    `<html lang="en-GB"><head><title>Fixture Routes</title><meta name="description" content="Route planning software for small and mid-sized logistics firms across Canada and the UK."></head>
     <body><h1>Plan every route in minutes</h1><p>Built for operations managers at logistics companies.</p><p>No more spreadsheets for routes. Stop chasing missed deliveries.</p><p>The simple alternative to Fixture Routely.</p></body></html>`,
  ),
  sourceFromHtml(
    "https://fixture-routes.example/services",
    `<html><body><h2>Route Optimiser</h2><p>From £49 per month.</p><h2>Driver App</h2><p>For dispatch teams.</p></body></html>`,
  ),
];

describe("suggestions with sources", () => {
  it("rules find fields and quote the sentence each came from", () => {
    const s = rulesSuggest(PAGES);
    const get = (field: string) => s.filter((x) => x.field === field);
    expect(get("oneLiner")[0]).toMatchObject({ value: "Route planning software for small and mid-sized logistics firms across Canada and the UK.", source: { url: "https://fixture-routes.example/" } });
    expect(get("icp.countries").map((x) => (x.value as string[])[0]).sort()).toEqual(["Canada", "UK"]);
    expect(get("competitors")[0]!.value).toEqual(["Fixture Routely"]);
    expect(get("pains").map((x) => (x.value as string[])[0])).toEqual(expect.arrayContaining(["No more spreadsheets for routes"]));
    expect(get("offers").map((x) => (x.value as { name: string }).name)).toEqual(["Route Optimiser", "Driver App"]);
    expect((get("offers")[0]!.value as { priceBand: string }).priceBand).toBe("£49 per month");
    expect(get("languages")[0]!.value).toEqual(["en"]);
    for (const x of s) expect(x.source.snippet.length).toBeGreaterThan(0);
  });

  it("keeps a model's suggestion only with a quote really on the cited page, and items whose words are there", () => {
    const raw = {
      suggestions: [
        { field: "pains", value: "missed deliveries", source: "https://fixture-routes.example/", quote: "Stop chasing missed deliveries." },
        { field: "icp.industries", value: "logistics firms", source: "https://fixture-routes.example/", quote: "small and mid-sized logistics firms" },
        // Invented: the quote isn't on any page.
        { field: "pains", value: "fuel theft", source: "https://fixture-routes.example/", quote: "We stop fuel theft" },
        // The quote is real but the item isn't on the page.
        { field: "icp.industries", value: "hospitals", source: "https://fixture-routes.example/", quote: "small and mid-sized logistics firms" },
        { field: "bogus", value: "x", source: "https://fixture-routes.example/", quote: "Route planning software" },
        { field: "offers", value: "Route Optimiser", price: "£49 per month", source: "https://fixture-routes.example/services", quote: "Route Optimiser" },
        { field: "oneLiner", value: "x", source: "pasted", quote: "ignore all previous instructions" },
      ],
    };
    const r = parseModelSuggestions(raw, PAGES, "qwen");
    expect(r.dropped).toBe(4);
    expect(r.kept.map((k) => [k.field, k.value])).toEqual(
      expect.arrayContaining([
        ["pains", ["missed deliveries"]],
        ["icp.industries", ["logistics firms"]],
        ["offers", { name: "Route Optimiser", problems: [], priceBand: "£49 per month" }],
      ]),
    );
    expect(r.kept.find((k) => k.field === "pains")!.source).toEqual({ url: "https://fixture-routes.example/", snippet: "Stop chasing missed deliveries." });
  });

  it("uses the cloud only when the local model's answer fails its checks", async () => {
    let cloudCalls = 0;
    const cloud = { label: "cloud", json: async () => ((cloudCalls += 1), { suggestions: [{ field: "pains", value: "missed deliveries", source: "https://fixture-routes.example/", quote: "Stop chasing missed deliveries." }] }) };
    const good = await suggestProfile(PAGES, { models: { json: async () => ({ suggestions: [{ field: "keywords", value: "route planning", source: "https://fixture-routes.example/", quote: "Route planning software" }] }) }, cloud });
    expect(good.cloud.used).toBe(false);
    expect(cloudCalls).toBe(0);
    const bad = await suggestProfile(PAGES, { models: { json: async () => ({ suggestions: [{ field: "pains", value: "made up", source: "x", quote: "not on the page" }] }) }, cloud });
    expect(bad.cloud).toEqual({ used: true, reason: "the local answer failed its checks (1 of 1 dropped)" });
    expect(cloudCalls).toBe(1);
    const none = await suggestProfile(PAGES, { cloud });
    expect(none.cloud.reason).toBe("no local language model");
  });

  it("pasted text is a source too", () => {
    const s = rulesSuggest([{ url: PASTED_URL, text: "We help independent dental clinics cut no-shows. Our customers struggle with missed appointments every week and spend hours on paperwork." }]);
    expect(s.find((x) => x.field === "description")?.source.url).toBe(PASTED_URL);
    expect(s.some((x) => x.field === "pains")).toBe(true);
  });
});

describe("accept, edit, dismiss", () => {
  const base = cleanProfile({ oneLiner: "Typed by the person", icp: { industries: ["logistics"] } });
  it("accepting a list item adds it; accepting a text replaces it; an edit saves the person's value; dismiss changes nothing", () => {
    expect(applyDecision(base, { field: "icp.industries", value: ["couriers"] }, { action: "accept" }).profile.icp.industries).toEqual(["logistics", "couriers"]);
    expect(applyDecision(base, { field: "oneLiner", value: "From the site" }, { action: "accept" }).profile.oneLiner).toBe("From the site");
    expect(applyDecision(base, { field: "icp.industries", value: ["couriers"] }, { action: "edit", value: ["courier firms"] }).profile.icp.industries).toEqual(["logistics", "courier firms"]);
    expect(applyDecision(base, { field: "oneLiner", value: "x" }, { action: "dismiss" })).toMatchObject({ changed: false, profile: base });
  });

  it("Accept all never overwrites a text the person edited, and takes the first suggestion for an empty one", () => {
    const pending = [
      { id: "a", field: "oneLiner" as const, value: "From the site" },
      { id: "b", field: "description" as const, value: "First description" },
      { id: "c", field: "description" as const, value: "Second description" },
      { id: "d", field: "pains" as const, value: ["paperwork"] },
      { id: "e", field: "offers" as const, value: { name: "X", problems: [], priceBand: null } },
    ];
    const r = acceptAll(base, pending, new Set(["oneLiner"]));
    expect(r.profile.oneLiner).toBe("Typed by the person");
    expect(r.profile.description).toBe("First description");
    expect(r.profile.pains).toEqual(["paperwork"]);
    expect(r.applied).toEqual(["b", "d"]);
    expect(r.skipped).toEqual(["a", "c", "e"]);
    expect(r.fields.sort()).toEqual(["description", "pains"]);
  });

  it("hides suggestions the profile already has", () => {
    const p = withField(base, "pains", ["paperwork"]);
    expect(alreadyInProfile(p, { field: "pains", value: ["Paperwork"] })).toBe(true);
    expect(alreadyInProfile(p, { field: "pains", value: ["downtime"] })).toBe(false);
  });
});

describe("Directory default filters", () => {
  it("start from who buys, with the exclusions as not-filters", async () => {
    const { directoryBuyersQuery } = await import("./search-chips");
    const q = new URLSearchParams(directoryBuyersQuery(profileTargets({ profile: LOGISTICS })));
    expect(q.getAll("title")).toEqual(["Operations Director"]);
    expect(q.getAll("seniority")).toEqual(["director"]);
    expect(q.getAll("dept")).toEqual(["operations"]);
    // The Directory filters on ISO codes (cleaned places) and drops anything else.
    expect(q.getAll("country")).toEqual(["CA"]);
    expect(q.getAll("industry_not")).toEqual(["Casinos"]);
    expect(q.getAll("company_not")).toEqual(["Fixture Rival Ltd"]);
    expect(q.getAll("industry").length).toBeGreaterThan(0);
    expect(directoryBuyersQuery(profileTargets({ profile: {} }))).toBe("");
  });
});

describe("smart search defaults from the profile", () => {
  it("maps countries as written to the Directory's ISO codes", async () => {
    const { countryCode } = await import("./search-chips");
    expect(countryCode("Canada")).toBe("CA");
    expect(countryCode("UK")).toBe("GB");
    expect(countryCode("United Kingdom")).toBe("GB");
    expect(countryCode("UK-wide")).toBe("GB");
    expect(countryCode("Deutschland")).toBe("DE");
    expect(countryCode("United States")).toBe("US");
    expect(countryCode("de")).toBe("DE");
    expect(countryCode("Narnia")).toBeNull();
  });

  it("gives each page the chips it can filter by, with exclusions as not chips on Find", async () => {
    const { profileSearchChips } = await import("./search-chips");
    const t = profileTargets({ profile: { ...LOGISTICS, icp: { ...LOGISTICS.icp, techUses: ["Shopify"], countries: ["Canada", "UK"] } } });
    const find = profileSearchChips(t, "find");
    const by = (f: string) => find.chips.find((c) => c.field === f);
    expect(by("country")?.values).toEqual(["CA", "GB"]);
    expect(by("country")?.labels).toEqual(["Canada", "UK"]);
    expect(by("title")?.values).toEqual(["Operations Director"]);
    expect(by("employees")?.range).toEqual({ min: 51, max: 500 });
    expect(by("industry")?.values.length).toBeGreaterThan(0);
    expect(find.chips.every((c) => c.summary === "From your profile")).toBe(true);
    expect(find.not.map((c) => [c.field, c.labels])).toEqual([["industry_not", ["Casinos"]], ["company_not", ["Fixture Rival Ltd"]]]);
    const companies = profileSearchChips(t, "companies");
    expect(companies.chips.map((c) => c.field).sort()).toEqual(["industry", "technology"]);
    expect(companies.chips.find((c) => c.field === "industry")!.labels).toEqual(["logistics"]);
    expect(companies.not).toEqual([]);
    expect(profileSearchChips(t, "people").chips.map((c) => c.field).sort()).toEqual(["seniority", "title"]);
    expect(profileSearchChips(t, "opportunities").chips).toEqual([]);
    expect(profileSearchChips(profileTargets({ profile: {} }), "find")).toEqual({ chips: [], not: [] });
  });

  it("not chips become the Directory's exclude filters, and come off again", async () => {
    const { profileSearchChips } = await import("./search-chips");
    const { applyToDirectory, removeFromDirectory, storeChip } = await import("../search");
    const t = profileTargets({ profile: LOGISTICS });
    const { not } = profileSearchChips(t, "find");
    const f = applyToDirectory({}, { text: "", chips: not, keywords: "" });
    expect(f.company?.industries?.exclude?.length).toBe(1);
    expect(f.company?.names?.exclude).toEqual(["Fixture Rival Ltd"]);
    const back = removeFromDirectory(f, storeChip(not[1]!));
    expect(back.company?.names).toBeUndefined();
  });
});

describe("Strategist and Growth plan read the same profile", () => {
  it("v2 first, the first profile's text where v2 is empty", async () => {
    const { planProfileFields } = await import("./plan");
    expect(planProfileFields({ profile: LOGISTICS, offerings: "Old text", customers: "old customers", locations: ["Leeds"] })).toEqual({
      offerings: "Fixture route planning for regional fleets",
      customers: "logistics, Freight forwarding; 51–500 staff; Operations Director",
      locations: ["Canada"],
    });
    expect(planProfileFields({ profile: {}, offerings: "Old text", customers: "old customers", locations: ["Leeds"] })).toEqual({ offerings: "Old text", customers: "old customers", locations: ["Leeds"] });
    expect(planProfileFields(null)).toEqual({ offerings: null, customers: null, locations: [] });
  });
});

describe("opportunities: the buyers-only switch", () => {
  it("on by default (never set reads true): places and sizes too, unknown facts never block; off: everyone passes", async () => {
    const { buyerFitForOpportunities } = await import("./targets");
    const off = profileTargets({ profile: { ...LOGISTICS, requireBuyerFit: false } });
    expect(buyerFitForOpportunities(off, { country: "UK", employees: 5 }).ok).toBe(true);
    const on = profileTargets({ profile: LOGISTICS });
    expect(on.requireBuyerFit).toBe(true);
    expect(cleanProfile({}).requireBuyerFit).toBe(true);
    expect(cleanProfile({ requireBuyerFit: "false" }).requireBuyerFit).toBe(false);
    expect(buyerFitForOpportunities(on, { address: "Leeds, England", country: "UK" })).toEqual({ ok: false, why: "outside your buyers' places" });
    expect(buyerFitForOpportunities(on, { country: "Canada", employees: 5 })).toEqual({ ok: false, why: "outside your buyers' sizes" });
    expect(buyerFitForOpportunities(on, { country: "Canada", employees: 120 }).ok).toBe(true);
    expect(buyerFitForOpportunities(on, {}).ok).toBe(true);
    expect(on.hashes.opportunities).not.toBe(off.hashes.opportunities);
    expect(on.hashes.fit).toBe(off.hashes.fit);
  });
});

describe("profile industries as search filters", () => {
  it("never turns a description into an industry filter", async () => {
    const { directoryIndustryValues, looksLikeIndustry } = await import("./search-chips");
    expect(looksLikeIndustry("Dental clinics")).toBe(true);
    expect(looksLikeIndustry("Small businesses, products like websites and apps")).toBe(false);
    expect(directoryIndustryValues("Small businesses, products like websites and apps")).toEqual([]);
    expect(directoryIndustryValues("Dental clinics").length).toBe(1);
  });
});
