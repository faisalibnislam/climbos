import { describe, expect, it } from "vitest";
import {
  addMeaning,
  applyToDirectory,
  applyToParams,
  chipText,
  modelAsk,
  ParseCache,
  parseCached,
  parseQuery,
  rankPalette,
  readModelAnswer,
  removeFromDirectory,
  restoreChip,
  storeChip,
  toParams,
  type Chip,
  type Nearest,
  type PageId,
  type ParseResult,
} from "./index";

const NOW = new Date("2026-12-01T12:00:00Z");
const p = (q: string, page: PageId = "find", vocab?: Parameters<typeof parseQuery>[1]["vocab"]) => parseQuery(q, { page, now: NOW, vocab });
const chip = (r: ParseResult, field: string) => r.chips.find((c) => c.field === field);
const vals = (r: ParseResult, field: string) => chip(r, field)?.values ?? null;

describe("the rules", () => {
  it("reads seniority, department and country", () => {
    const r = p("VPs of sales in Germany");
    expect(vals(r, "seniority")).toEqual(["vp"]);
    expect(vals(r, "department")).toEqual(["sales"]);
    expect(vals(r, "country")).toEqual(["DE"]);
    expect(r.keywords).toBe("");
    expect(r.ambiguities).toEqual([]);
  });

  it("reads titles, industries with a company word, and cities", () => {
    const r = p("CTOs at fintech startups in Berlin");
    expect(vals(r, "title")).toEqual(["CTO"]);
    expect(vals(r, "industry")).toEqual(["Financial Services"]);
    expect(vals(r, "city")).toEqual(["DE:Berlin"]);
    // "startups" belongs to the industry here: not asked about.
    expect(r.ambiguities).toEqual([]);
  });

  it("reads sizes, revenue and founding years", () => {
    expect(chip(p("marketing managers with more than 50 employees"), "employees")?.range).toEqual({ min: 51 });
    expect(chip(p("companies with 50-200 employees"), "employees")?.range).toEqual({ min: 50, max: 200 });
    expect(chip(p("under 10 employees"), "employees")?.range).toEqual({ max: 10 });
    expect(chip(p("500+ employees"), "employees")?.range).toEqual({ min: 500 });
    expect(chip(p("revenue over $10M"), "revenue")?.range).toEqual({ min: 10_000_000 });
    expect(chip(p("founded after 2015"), "founded")?.range).toEqual({ min: 2016 });
    expect(chip(p("founded in the last 5 years"), "founded")?.range).toEqual({ min: 2021 });
    expect(chip(p("small businesses in Ohio"), "employees")?.range).toEqual({ min: 1, max: 50 });
    expect(vals(p("small businesses in Ohio"), "state")).toEqual(["US:OH"]);
  });

  it("reads other languages", () => {
    const de = p("Geschäftsführer von Softwarefirmen in München");
    expect(vals(de, "seniority")).toEqual(["c_suite"]);
    expect(vals(de, "industry")).toEqual(["Software Development"]);
    expect(vals(de, "city")).toEqual(["DE:Munich"]);
    const fr = p("directeurs commerciaux en France");
    expect(vals(fr, "seniority")).toEqual(["director"]);
    expect(vals(fr, "department")).toEqual(["sales"]);
    expect(vals(fr, "country")).toEqual(["FR"]);
    const es = p("gerentes de ventas en España con más de 100 empleados");
    expect(vals(es, "seniority")).toEqual(["manager"]);
    expect(vals(es, "department")).toEqual(["sales"]);
    expect(vals(es, "country")).toEqual(["ES"]);
    expect(chip(es, "employees")?.range).toEqual({ min: 101 });
    expect(vals(p("Signale diesen Monat", "signals"), "since_days")).toEqual(["30"]);
  });

  it("reads technologies after a cue, lists of them, and their absence", () => {
    const r = p("Shopify stores without Klaviyo in London", "companies");
    expect(vals(r, "technology")).toEqual(["Shopify"]);
    expect(vals(r, "technology_not")).toEqual(["Klaviyo"]);
    expect(vals(r, "city")).toEqual(["GB:London"]);
    expect(r.ambiguities).toEqual([]);
    expect(vals(p("companies using Shopify or WooCommerce", "companies"), "technology")).toEqual(["Shopify", "WooCommerce"]);
    // An everyday word is only a technology after a cue.
    expect(vals(p("companies on Square", "companies"), "technology")).toEqual(["Square"]);
    expect(chip(p("square footage", "companies"), "technology")).toBeUndefined();
  });

  it("reads a company after 'at' and keeps names as keywords", () => {
    const r = p("John Smith at Acme Corp");
    expect(vals(r, "company")).toEqual(["Acme Corp"]);
    expect(r.keywords).toBe("John Smith");
    expect(vals(p("engineers at stripe.com"), "company")).toEqual(["stripe.com"]);
  });

  it("reads signals pages: kinds, windows, topics", () => {
    const r = p("funding rounds in the last 90 days about payments", "signals", { topics: [{ id: "t1", name: "Payments" }] });
    expect(vals(r, "signal_kind")).toEqual(["funding"]);
    expect(vals(r, "since_days")).toEqual(["90"]);
    expect(vals(r, "topic")).toEqual(["t1"]);
    expect(vals(p("hiring this week", "signals"), "since_days")).toEqual(["7"]);
    expect(vals(p("rising intent", "intent"), "trend")).toEqual(["rising"]);
    expect(vals(p("open tenders on TED", "tenders"), "open_only")).toEqual(["true"]);
    expect(vals(p("open tenders on TED", "tenders"), "source")).toEqual(["ted"]);
  });

  it("keeps everyday words as words on pages without that filter", () => {
    const r = p("lost deals", "find");
    expect(r.chips).toEqual([]);
    expect(r.keywords).toBe("lost deals");
    expect(r.notes).toEqual([]);
  });

  it("notes filters a page doesn't have, and searches their words", () => {
    const r = p("hiring this month", "find");
    expect(r.chips).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/isn't a filter on Find/);
    expect(r.keywords).toContain("hiring");
  });

  it("is fast", () => {
    p("warm up");
    const t = performance.now();
    for (let i = 0; i < 200; i++) p(`VPs of sales at logistics companies in Germany with more than ${i} employees`);
    expect((performance.now() - t) / 200).toBeLessThan(5);
  });
});

describe("questions", () => {
  it("asks about a bare industry word, best guess first, keyword meanwhile", () => {
    const r = p("logistics", "companies");
    expect(r.chips).toEqual([]);
    expect(r.keywords).toBe("logistics");
    expect(r.ambiguities).toHaveLength(1);
    const a = r.ambiguities[0]!;
    expect(a.question).toMatch(/industry = Transportation, Logistics/);
    expect(a.choices[0]!.chips[0]!.field).toBe("industry");
    expect(a.choices.at(-1)!.keywords).toBe("logistics");
    // With a company word it's sure.
    expect(vals(p("logistics companies", "companies"), "industry")).toEqual(["Transportation, Logistics, Supply Chain and Storage"]);
  });

  it("asks department or industry when a word is both", () => {
    const r = p("marketing");
    expect(r.ambiguities[0]!.choices.map((c) => c.chips[0]?.field ?? "keyword")).toEqual(["department", "industry", "keyword"]);
    expect(vals(p("marketing managers"), "department")).toEqual(["marketing"]);
    expect(vals(p("marketing agencies"), "industry")).toEqual(["Marketing Services"]);
  });

  it("asks city or state, and what startups means", () => {
    const r = p("startups in New York");
    expect(r.ambiguities.map((a) => a.question)).toEqual([
      "Did you mean city = New York, or state = New York?",
      "Did you mean small companies (up to 50 people), or young ones (founded in the last five years)?",
    ]);
    expect(r.keywords).toBe("startups New York");
  });

  it("asks about country names that are also given names", () => {
    expect(p("Jordan Peterson").ambiguities[0]!.question).toMatch(/country = Jordan/);
    expect(vals(p("companies in Jordan"), "country")).toEqual(["JO"]);
  });
});

describe("the model for leftover words", () => {
  it("asks with a schema of the page's own values", () => {
    const ask = modelAsk("find", "Zahnärzte", undefined)!;
    expect(ask.prompt).toContain('Text: "Zahnärzte"');
    const items = (ask.schema.properties as { filters: { items: { anyOf: { properties: { field: { const: string }; value: { enum?: string[] } } }[] } } }).filters.items.anyOf;
    const seniority = items.find((x) => x.properties.field.const === "seniority")!;
    expect(seniority.properties.value.enum).toContain("vp");
    expect(items.find((x) => x.properties.field.const === "industry")!.properties.value.enum).toContain("Software Development");
    expect(modelAsk("find", "a")).toBeNull();
  });

  it("turns a checked answer into a question, never a chip", () => {
    const r = { ...p("Zahnärzte in Hamburg"), keywords: "Zahnärzte" };
    const asks = readModelAnswer(r, { filters: [{ field: "industry", value: "Medical Practices", words: "Zahnärzte" }] });
    expect(asks).toHaveLength(1);
    expect(asks[0]!.choices[0]!.chips[0]).toMatchObject({ field: "industry", values: ["Medical Practices"], source: "model", confidence: 0.6 });
    expect(asks[0]!.choices.at(-1)!.keywords).toBe("Zahnärzte");
  });

  it("drops answers with unknown values, words not typed, or a chip already there", () => {
    const r = p("Einkaufsleiter at Siemens");
    expect(r.keywords).toBe("Einkaufsleiter");
    expect(readModelAnswer(r, { filters: [{ field: "industry", value: "Space Pirates", words: "Einkaufsleiter" }] })).toEqual([]);
    expect(readModelAnswer(r, { filters: [{ field: "department", value: "operations", words: "purchasing" }] })).toEqual([]);
    expect(readModelAnswer(r, { filters: [{ field: "city", value: "Paris", words: "Einkaufsleiter" }] })).toEqual([]);
    expect(readModelAnswer(r, { filters: [{ field: "nope", value: "x", words: "Einkaufsleiter" }] })).toEqual([]);
    expect(readModelAnswer(r, { filters: [{ field: "company", value: "Siemens", words: "Siemens" }] })).toEqual([]);
    expect(readModelAnswer(r, null)).toEqual([]);
    expect(readModelAnswer(r, { filters: [{ field: "department", value: "operations", words: "Einkaufsleiter" }] })).toHaveLength(1);
  });
});

describe("meaning", () => {
  const titles: Record<string, { value: string; score: number }[]> = {
    "Head of IT": [
      { value: "Head of IT", score: 0.93 },
      { value: "IT Director", score: 0.92 },
      { value: "Chief Information Officer", score: 0.9 },
      { value: "IT Manager", score: 0.88 },
    ],
  };
  const nearest: Nearest = async (kind, queries, { floor }) =>
    queries.map((q) => (kind === "title" ? (titles[q] ?? (q === "klempner" ? [{ value: "Plumber", score: 0.95 }] : [])) : q === "klempner" ? [{ value: "Construction", score: 0.89 }] : []).filter((h) => h.score >= floor));

  it("replaces the rules' reading of a role with the nearest titles above the floor", async () => {
    const r = p("people who run IT in Austria");
    expect(vals(r, "department")).toEqual(["information_technology"]);
    const m = await addMeaning(r, nearest);
    const t = chip(m, "title_like")!;
    expect(t.values).toEqual(["Head of IT", "IT Director", "Chief Information Officer"]);
    expect(t.summary).toBe("IT leadership");
    expect(chipText(t, "Title like")).toBe("Title like: IT leadership (3 titles)");
    expect(chip(m, "department")).toBeUndefined();
    expect(vals(m, "country")).toEqual(["AT"]);
    expect(m.by).toContain("meaning");
    // A higher floor keeps fewer; below two titles the rules' reading stays.
    expect(chip(await addMeaning(r, nearest, { titleFloor: 0.91 }), "title_like")!.values).toEqual(["Head of IT", "IT Director"]);
    const strict = await addMeaning(r, nearest, { titleFloor: 0.95 });
    expect(chip(strict, "title_like")).toBeUndefined();
    expect(vals(strict, "department")).toEqual(["information_technology"]);
  });

  it("asks about words the rules didn't know", async () => {
    const m = await addMeaning(p("klempner"), nearest);
    expect(m.ambiguities[0]!.choices.map((c) => c.label)).toEqual(["Titles like “klempner” (1)", "Industry: Construction", "Keyword “klempner”"]);
    expect(m.keywords).toBe("klempner");
  });
});

describe("each page's filters", () => {
  it("Find: applies, replaces and removes chips without touching the panel's filters", () => {
    const panel = { person: { seniority: ["owner"] }, company: { technologies: ["HubSpot"] } };
    const r1 = p("VPs of sales in Germany with more than 50 employees");
    const f1 = applyToDirectory(panel, r1);
    expect(f1.person?.seniority).toEqual(["owner", "vp"]);
    expect(f1.person?.department).toEqual(["sales"]);
    expect(f1.person?.countries).toEqual(["DE"]);
    expect(f1.company?.employees).toEqual({ min: 51 });
    expect(f1.smart?.text).toBe("VPs of sales in Germany with more than 50 employees");
    // A new reading takes the old chips out first.
    const f2 = applyToDirectory(f1, p("directors in France"));
    expect(f2.person?.seniority).toEqual(["owner", "director"]);
    expect(f2.person?.department).toBeUndefined();
    expect(f2.person?.countries).toEqual(["FR"]);
    expect(f2.company?.employees).toBeUndefined();
    expect(f2.company?.technologies).toEqual(["HubSpot"]);
    // Removing one chip.
    const f3 = removeFromDirectory(f2, f2.smart!.chips.find((c) => c.f === "country")!);
    expect(f3.person?.countries).toBeUndefined();
    expect(f3.smart!.chips.map((c) => c.f)).toEqual(["seniority"]);
    // Cleared text: back to the panel's own filters.
    expect(applyToDirectory(f2, { text: "", chips: [], keywords: "" })).toEqual(panel);
  });

  it("Find: removing a chip clears its filter even when the stored value has different spacing", () => {
    const f = { company: { industries: { include: ["Dental clinics"] } }, smart: { text: "", chips: [{ f: "industry" as const, v: ["Dental clinics "], l: ["Dental  clinics"] }] } };
    expect(removeFromDirectory(f, f.smart.chips[0]!).company?.industries).toBeUndefined();
  });

  it("Find: a title expansion is an exact list of titles, saved without repeating them", () => {
    const tl: Chip = { id: "x", field: "title_like", values: ["Head of IT", "CIO"], labels: ["Head of IT", "CIO"], summary: "IT leadership", span: [0, 10], confidence: 0.9, source: "meaning" };
    const f = applyToDirectory({}, { text: "people who run IT", chips: [tl], keywords: "" });
    expect(f.person?.titleValues).toEqual(["Head of IT", "CIO"]);
    expect(f.smart!.chips[0]).toEqual({ f: "title_like", v: [], l: ["Head of IT", "CIO"], s: "IT leadership", src: "meaning" });
    expect(restoreChip(f.smart!.chips[0]!, f.person!.titleValues).values).toEqual(["Head of IT", "CIO"]);
    expect(removeFromDirectory(f, f.smart!.chips[0]!).person).toBeUndefined();
    expect(storeChip(tl).v).toEqual([]);
  });

  it("the other pages: chips as their address parameters", () => {
    const text = "hot logistics companies using HubSpot without Klaviyo in London";
    const r = p(text, "companies");
    expect(toParams("companies", text, r.chips, r.keywords)).toEqual({ intent: "hot", category: "logistic", tech_any: "HubSpot", tech_none: "Klaviyo", city: "London" });
    const s = p("funding in the last 90 days at Acme", "signals");
    expect(toParams("signals", "funding in the last 90 days at Acme", s.chips, s.keywords)).toEqual({ kind: "funding", since_days: "90", q: "Acme" });
    const i = p("very high intent rising", "intent");
    expect(toParams("intent", "", i.chips, i.keywords)).toEqual({ band: "very_high", trend: "rising" });
    const o = p("saved opportunities with score above 70", "opportunities");
    expect(toParams("opportunities", "", o.chips, o.keywords)).toEqual({ status: "saved", min_score: "70" });
    const t = p("open tenders on TED for cleaning", "tenders");
    expect(toParams("tenders", "", t.chips, t.keywords)).toEqual({ open: "true", source: "ted", q: "cleaning" });
    const pe = p("CTOs with verified emails", "people");
    expect(toParams("people", "", pe.chips, pe.keywords)).toEqual({ role: "CTO", has_email: "verified" });
  });

  it("the other pages: a new reading clears what the last one set and keeps the rest", () => {
    const first = applyToParams("signals", new URLSearchParams("view=list&verification=verified"), "hiring this month", p("hiring this month", "signals").chips, "");
    expect(Object.fromEntries(first)).toEqual({ view: "list", verification: "verified", kind: "hiring", since_days: "30", sq: "hiring this month", sk: "kind,since_days" });
    const second = applyToParams("signals", first, "funding", p("funding", "signals").chips, "");
    expect(Object.fromEntries(second)).toEqual({ view: "list", verification: "verified", kind: "funding", sq: "funding", sk: "kind" });
    expect(Object.fromEntries(applyToParams("signals", second, "", [], ""))).toEqual({ view: "list", verification: "verified" });
  });
});

describe("caching and ⌘K", () => {
  it("caches parses by page, words and vocabulary", () => {
    const a = parseCached("VPs in Germany", { page: "find" });
    expect(parseCached("VPs in Germany", { page: "find" })).toBe(a);
    expect(parseCached("VPs in Germany", { page: "companies" })).not.toBe(a);
    const c = new ParseCache<number>(2);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a");
    c.set("c", 3);
    expect([c.get("a"), c.get("b"), c.get("c")]).toEqual([1, undefined, 3]);
  });

  it("ranks keyword and meaning hits together and groups them", () => {
    const groups = rankPalette("acme", {
      keyword: [
        { kind: "company", id: "1", title: "Acme Logistics", source: "keyword", rank: 0 },
        { kind: "contact", id: "2", title: "Jane Doe", subtitle: "jane@acme.com", source: "keyword", rank: 0 },
      ],
      meaning: [
        { kind: "company", id: "3", title: "Roadrunner Freight", score: 0.86, source: "meaning" },
        { kind: "company", id: "1", title: "Acme Logistics", score: 0.9, source: "meaning" },
      ],
      local: [
        { kind: "page", id: "p1", title: "Companies", keywords: "accounts", source: "static" },
        { kind: "action", id: "a1", title: "Search “acme” in Find", keywords: "acme", source: "static" },
      ],
    });
    expect(groups[0]!.label).toBe("Companies");
    expect(groups[0]!.items.map((i) => i.title)).toEqual(["Acme Logistics", "Roadrunner Freight"]);
    expect(groups.map((g) => g.label)).toEqual(["Companies", "People", "Actions"]);
    // Nothing typed: actions first.
    expect(rankPalette("", { keyword: [], meaning: [], local: [{ kind: "page", id: "p", title: "Find", source: "static" }, { kind: "action", id: "a", title: "Run audit", source: "static" }] })[0]!.label).toBe("Actions");
  });

  it("groups campaigns, conversations and mailboxes under their own headings", () => {
    const groups = rankPalette("spring", {
      keyword: [
        { kind: "campaign", id: "c", title: "Spring dentists", subtitle: "Sending", source: "keyword", rank: 0 },
        { kind: "thread", id: "t", title: "Bob Buyer", subtitle: "Spring offer", source: "keyword", rank: 1 },
        { kind: "mailbox", id: "m", title: "spring@acme.test", source: "keyword", rank: 2 },
      ],
      meaning: [],
      local: [],
    });
    expect(groups.map((g) => g.label).sort()).toEqual(["Campaigns", "Conversations", "Mailboxes"]);
  });
});
