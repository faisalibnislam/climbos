import { describe, expect, it } from "vitest";
import {
  cleanField,
  companyCore,
  companyDisplay,
  companyGroupByRules,
  foreignTitle,
  industryByRules,
  junkOf,
  namesAgree,
  placeByRules,
  rulesPhase,
  statusFor,
  junkStatus,
  titleByRules,
  titleRegion,
  valueKey,
  type CleanItem,
  type CleanModels,
} from "./index";

const item = (value: string, rows = 1): CleanItem => ({ key: valueKey(value)!, value, rows });

describe("titles", () => {
  it("takes the region out and places what is left", () => {
    expect(titleRegion("VP, Eng & Ops (EMEA)")).toEqual({ region: "EMEA", rest: "VP, Eng & Ops" });
    expect(titleRegion("Head of Sales - France").region).toBe("FR");
    expect(titleRegion("Country Manager Germany").region).toBe("DE");
    expect(titleRegion("EMEA Sales Director")).toEqual({ region: "EMEA", rest: "Sales Director" });
    expect(titleRegion("Sales Manager, North America").region).toBe("North America");
    // Areas written in capitals are not countries.
    expect(titleRegion("Director (IT)").region).toBeNull();
    expect(titleRegion("Head of HR").region).toBeNull();
    const r = titleByRules("Sales Director (DACH)")!;
    expect(r.suggestion).toEqual({ seniority: "director", department: "sales", region: "DACH" });
    expect(r.complete).toBe(true);
  });

  it("reads German, French and Spanish levels and areas, German compounds included", () => {
    expect(foreignTitle("Vertriebsleiterin")).toMatchObject({ seniority: "head", department: "sales" });
    expect(foreignTitle("Teamleiter Einkauf")).toMatchObject({ seniority: "manager", department: "operations" });
    expect(foreignTitle("Geschäftsführer")).toMatchObject({ seniority: "c_suite", department: "executive" });
    expect(foreignTitle("Ingénieur commercial")).toMatchObject({ department: "sales" });
    expect(foreignTitle("Directrice des ressources humaines")).toMatchObject({ seniority: "director", department: "human_resources" });
    expect(foreignTitle("Jefe de ventas")).toMatchObject({ seniority: "head", department: "sales" });
    expect(foreignTitle("Desarrolladora web")).toMatchObject({ department: "engineering" });
    expect(foreignTitle("Praktikant Marketing")).toMatchObject({ seniority: "intern", department: "marketing" });
    expect(titleByRules("Responsable Comptabilité")!.suggestion).toMatchObject({ seniority: "manager", department: "finance" });
    // Two areas: placed, but less sure.
    const two = titleByRules("Leiter Vertrieb und Einkauf")!;
    expect(two.suggestion.department).toBe("sales");
    expect(two.confidence).toBeLessThan(0.9);
    expect(titleByRules("Barista")).toBeNull();
  });
});

describe("industries", () => {
  it("matches other languages and combined values", () => {
    expect(industryByRules("Maschinenbau")?.industry).toBe("Industrial Machinery Manufacturing");
    expect(industryByRules("Versicherungsmakler")?.industry).toBe("Insurance");
    expect(industryByRules("Services informatiques")?.industry).toBe("IT Services and IT Consulting");
    expect(industryByRules("Construcción")?.industry).toBe("Construction");
    expect(industryByRules("Immobilier & Promotion")?.industry).toBe("Real Estate");
    expect(industryByRules("Something nobody says")).toBeNull();
  });
});

describe("places", () => {
  it("splits, drops streets and postcodes, and fills a country only from evidence", () => {
    expect(placeByRules("Berlin, Germany", null, null)!.suggestion).toEqual({ city: "Berlin", state: null, country: "DE" });
    expect(placeByRules("123 Main St, Springfield, IL 62704", null, null)!.suggestion).toEqual({ city: "Springfield", state: "IL", country: "US" });
    expect(placeByRules("Greater Munich Area", null, null)!.suggestion).toEqual({ city: "Munich", state: null, country: "DE" });
    expect(placeByRules("Paris 75008", null, "Frankreich")!.suggestion).toEqual({ city: "Paris", state: null, country: "FR" });
    expect(placeByRules("Remote", null, null)!.suggestion).toEqual({ city: null, state: null, country: null });
    // A well-known city gives its country, less surely; a country given in the file wins.
    const lon = placeByRules("London", null, null)!;
    expect(lon.suggestion.country).toBe("GB");
    expect(lon.confidence).toBeLessThan(0.9);
    expect(placeByRules("London", "ON", "Canada")!.suggestion).toEqual({ city: "London", state: "ON", country: "CA" });
    // Nothing to change.
    expect(placeByRules("Austin", "TX", "US")).toBeNull();
  });
});

describe("company names", () => {
  it("takes legal endings and noise off for the core", () => {
    expect(companyDisplay("Acme Holdings Ltd.")).toBe("Acme Holdings");
    expect(companyDisplay("Müller GmbH & Co. KG")).toBe("Müller");
    expect(companyCore("ACME Holdings Ltd.")).toBe("acme");
    expect(companyCore("The Acme Group (formerly Acme Inc)")).toBe("acme");
    expect(companyCore("Acme Deutschland GmbH")).toBe("acme");
    expect(namesAgree("Acme Holdings Ltd.", "ACME")).toMatchObject({ how: "same" });
    expect(namesAgree("IBM", "International Business Machines Corp")).toMatchObject({ how: "initials" });
    expect(namesAgree("Acme", "Apex")).toBeNull();
  });

  it("groups names only with evidence, and never names that merely look alike", () => {
    const group = (evidence: "domain" | "place", names: [string, number][]): CleanItem => ({
      key: "g",
      value: "g",
      rows: names.reduce((n, [, r]) => n + r, 0),
      company: { group: evidence === "domain" ? "acme.com" : "berlin|de", evidence, names: names.map(([v, r]) => ({ key: `acme.com|${valueKey(v)}`, value: v, rows: r })) },
    });
    const g = companyGroupByRules(group("domain", [["Acme Inc", 10], ["ACME Holdings Ltd.", 3], ["Apex Widgets", 2]]));
    expect(g.rulings.map((r) => [r.key, r.suggestion.name, r.confidence])).toEqual([
      ["acme.com|acme inc", "Acme", 0.97],
      ["acme.com|acme holdings ltd.", "Acme", 0.97],
    ]);
    // Same domain but a different name: only e5 may judge it, never the rules.
    expect(g.unsure.map((u) => u.value)).toEqual(["Apex Widgets"]);
    // A place alone: the same name only, less sure, and nothing for e5.
    const p = companyGroupByRules(group("place", [["Acme GmbH", 4], ["ACME", 2], ["Acme Two", 1]]));
    expect(p.rulings.map((r) => r.confidence)).toEqual([0.9, 0.9]);
    expect(p.unsure).toEqual([]);
    // One name in a group is no group.
    expect(companyGroupByRules(group("domain", [["Acme Inc", 4]])).rulings).toEqual([]);
  });
});

describe("junk", () => {
  it("flags team inboxes, test names and garbage, not placeholders the import already refused or real names", () => {
    expect(junkOf({ full_name: null, email: "info@acme.com" })).toMatchObject({ reason: "role_only", key: "info" });
    expect(junkOf({ full_name: "Jane Roe", email: "sales@acme.com" })).toMatchObject({ reason: "role_named" });
    expect(junkOf({ full_name: "Demo User 2", email: "d2@acme.com" })).toMatchObject({ reason: "test_name" });
    expect(junkOf({ full_name: "Customer 1042", email: "c@acme.com" })).toMatchObject({ reason: "digits" });
    expect(junkOf({ full_name: "---", email: "x@acme.com" })).toMatchObject({ reason: "no_letters" });
    expect(junkOf({ full_name: "Aaaaa Bbbb", email: "a@acme.com" })).toMatchObject({ reason: "repeated" });
    expect(junkOf({ full_name: "Xkcdq Zrtp", email: "a@acme.com" })).toMatchObject({ reason: "no_vowels" });
    for (const real of ["Zoë Müller", "Nguyen Van An", "Testa Rossi", "陳大文", "Ng Wei", "Sam Sample-Jones"]) {
      const j = junkOf({ full_name: real, email: "p@acme.com" });
      if (real === "Sam Sample-Jones") expect(j?.reason).toBe("test_name");
      else expect(j).toBeNull();
    }
    // Exact placeholders the import refuses aren't counted twice.
    expect(junkOf({ full_name: "Test User", email: "t@acme.com" })).toBeNull();
  });
});

describe("thresholds", () => {
  it("routes by field and method", () => {
    expect(statusFor("title", "rule", 0.93)).toBe("auto");
    expect(statusFor("title", "rule", 0.75)).toBe("review");
    expect(statusFor("title", "rule", 0.5)).toBe("none");
    // Models the gate didn't find precise enough never apply on their own.
    expect(statusFor("title", "e5", 0.99)).toBe("review");
    expect(statusFor("title", "e5", 0.9)).toBe("none");
    expect(statusFor("title", "qwen", 0.99)).toBe("review");
    expect(statusFor("company", "e5", 0.99)).toBe("none");
    expect(statusFor("company", "rule", 0.86)).toBe("review");
    expect(junkStatus("role_only", 0.97)).toBe("auto");
    expect(junkStatus("no_vowels", 0.8)).toBe("review");
  });
});

/** Fake models: vectors by keyword, GLiNER by capitalised words, Qwen by a fixed answer. */
function fakeModels(over: Partial<CleanModels> = {}): CleanModels & { calls: Record<string, number> } {
  const calls: Record<string, number> = { embed: 0, entities: 0, llm: 0 };
  const words = ["sales", "marketing", "engineer", "software", "finance", "nurse", "store", "warehouse", "acme"];
  return {
    calls,
    has: { embed: true, entities: true, llm: true },
    versions: { embed: "e5-small@test", entities: "gliner@test", llm: "qwen@test" },
    async embed(texts) {
      calls.embed! += texts.length;
      return texts.map((t) => {
        const v = words.map((w) => (t.toLowerCase().includes(w) ? 1 : 0.01));
        const n = Math.hypot(...v);
        return v.map((x) => x / n);
      });
    },
    async extractEntities(text) {
      calls.entities!++;
      return [...text.matchAll(/\p{Lu}\p{Ll}+/gu)].map((m) => ({ text: m[0], label: "city", score: 0.6, start: m.index!, end: m.index! + m[0].length }));
    },
    async generateJson<T>() {
      calls.llm!++;
      return null as T | null;
    },
    ...over,
  };
}

describe("pipeline", () => {
  it("rules first, then the model only on what they left, then Qwen only on the residue", async () => {
    const m = fakeModels();
    const items = [item("Vertriebsleiter"), item("Store Associate", 40), item("Head of Sales - France")];
    const r = rulesPhase("title", items);
    expect(r.verdicts.map((v) => v.key).sort()).toEqual(["head of sales - france", "vertriebsleiter"]);
    expect(r.rest.map((x) => x.value)).toEqual(["Store Associate"]);
    const all = await cleanField("title", items, m, { qwenMax: 5 });
    expect(all.get("vertriebsleiter")).toMatchObject({ method: "rule", status: "auto", suggestion: { department: "sales", seniority: "head" } });
    expect(all.get("head of sales - france")?.suggestion).toMatchObject({ region: "FR", department: "sales" });
    // The fake e5 can't place "Store Associate" well enough: it goes to Qwen, which says nothing.
    expect(m.calls.llm).toBe(1);
  });

  it("keeps a region the rules found when the model places the area", async () => {
    const m = fakeModels();
    const out = await cleanField("title", [item("Software Engineer II (APAC)")], m);
    const v = out.get("software engineer ii (apac)")!;
    expect(v.suggestion).toMatchObject({ region: "APAC" });
  });
});
