import { describe, expect, it } from "vitest";
import { profileTargets } from "./targets";
import { directoryFacts, directoryProfileAi, modelSuggestions, rulesSuggestions, suggestionFrom } from "./directory-ai";
import { fitIsEmpty, meaningWanted, personFit, rankByFit, reachOf, type FitPerson, type PersonFit } from "./directory-fit";

const logistics = profileTargets({
  profile: {
    oneLiner: "Route planning software for delivery fleets",
    pains: ["late deliveries"],
    icp: {
      industries: ["Logistics", "Trucking"],
      countries: ["Canada", "United States"],
      sizes: ["51-200"],
      roles: [
        { title: "Operations Director", seniority: "director", department: "operations" },
        { title: "Fleet Manager", seniority: null, department: null },
      ],
    },
    exclusions: { industries: ["Moving company"], companies: ["Acme Freight"] },
  },
});

const sp = (q: string) => new URLSearchParams(q);

describe("directory suggestions from the business profile", () => {
  it("reads the profile's searchable facts", () => {
    const facts = directoryFacts(logistics);
    expect(facts.map((f) => f.id)).toEqual(["role:0", "role:1", "seniority:director", "department:operations", "industry:0", "industry:1", "country:0", "country:1", "size"]);
    expect(facts.find((f) => f.id === "country:0")).toMatchObject({ label: "Canada", values: ["CA"] });
    expect(facts.find((f) => f.id === "size")).toMatchObject({ label: "51–200 staff", range: { min: 51, max: 200 } });
  });

  it("makes one rules search per buyer role, each saying where it comes from", () => {
    const ai = directoryProfileAi(logistics)!;
    const rules = ai.rules;
    expect(rules.length).toBeGreaterThanOrEqual(2);
    expect(rules.length).toBeLessThanOrEqual(4);
    expect(rules[0]!.title).toBe("Operations Director in Logistics and 1 more");
    expect(rules[0]!.why).toBe("From your profile: buyer role Operations Director · industries Logistics, Trucking · Canada, United States · 51–200 staff");
    const q = sp(rules[0]!.query);
    expect(q.getAll("title")).toEqual(["Operations Director"]);
    expect(q.getAll("country")).toEqual(["CA", "US"]);
    expect(q.get("employees")).toBe("51-200");
    // The never-suggest filters ride along.
    expect(q.getAll("industry_not")).toEqual(["Moving company"]);
    expect(q.getAll("company_not")).toEqual(["Acme Freight"]);
    expect(rules[1]!.title).toBe("Fleet Manager in Logistics and 1 more");
    expect(new Set(rules.map((r) => r.query)).size).toBe(rules.length);
    expect(rules.every((r) => r.source === "rules")).toBe(true);
  });

  it("splits one role across its industries", () => {
    const t = profileTargets({ profile: { icp: { roles: ["Plant Manager"], industries: ["Food production", "Plastics manufacturer", "Metal fabrication"], countries: ["United States"] } } });
    const rules = directoryProfileAi(t)!.rules;
    // Plastics and metal work are both "Manufacturing" in the Directory: one search, not two of the same.
    expect(rules.slice(0, 2).map((r) => r.title)).toEqual(["Plant Manager in Food production", "Plant Manager in Plastics manufacturer"]);
    expect(rules[2]!.why).toContain("industries Food production, Plastics manufacturer, Metal fabrication");
    expect(new Set(rules.map((r) => r.query)).size).toBe(rules.length);
  });

  it("uses seniorities and departments when there are no titled roles", () => {
    const t = profileTargets({ profile: { icp: { roles: [{ title: "", seniority: "director", department: "finance" }], industries: ["Manufacturing", "Food production"] } } });
    const rules = directoryProfileAi(t)!.rules;
    expect(rules[0]!.title).toBe("Director Finance in Manufacturing and 1 more");
    expect(sp(rules[0]!.query).getAll("seniority")).toEqual(["director"]);
    expect(sp(rules[0]!.query).getAll("dept")).toEqual(["finance"]);
    expect(rules[0]!.why).toContain("buyers: director finance");
  });

  it("makes nothing from an empty profile or one with only places", () => {
    expect(directoryProfileAi(profileTargets({ profile: {} }))).toBeNull();
    expect(directoryProfileAi(profileTargets({ profile: { icp: { countries: ["Canada"] } } }))).toBeNull();
  });

  it("reads the model's picks, keeping only what the profile says", () => {
    const ai = directoryProfileAi(logistics)!;
    const got = modelSuggestions(ai, [
      { facts: ["role:1", "industry:1", "country:0"], title: "Fleet Managers in trucking" },
      { facts: ["role:0", "role:1"], title: "Both" },
      { facts: ["country:0", "size"], title: "Canada" },
      { facts: ["role:0", "industry:0", "industry:9"], title: null },
      { facts: ["industry:1", "role:1", "country:0"], title: "Same facts again" },
    ])!;
    expect(got.map((s) => s.title)).toEqual(["Fleet Managers in trucking", "Operations Director in Logistics"]);
    expect(got.every((s) => s.source === "model")).toBe(true);
    expect(got[1]!.facts).toEqual(["role:0", "industry:0"]);
    expect(got[0]!.why).toBe("From your profile: buyer role Fleet Manager · industry Trucking · Canada");
    // Fewer than two usable: the rules answer instead.
    expect(modelSuggestions(ai, [{ facts: ["role:0"], title: "x" }])).toBeNull();
    expect(modelSuggestions(ai, "nonsense")).toBeNull();
  });

  it("changes version when the profile changes", () => {
    const a = directoryProfileAi(logistics)!;
    const b = directoryProfileAi(profileTargets({ profile: { ...logistics.profile, icp: { ...logistics.profile.icp, countries: ["Canada"] } } }))!;
    expect(a.version).not.toBe(b.version);
    expect(directoryProfileAi(logistics)!.version).toBe(a.version);
    expect(suggestionFrom(a, ["country:0"], "rules")).toBeNull();
  });
});

const person = (id: number, over: Partial<FitPerson> = {}): FitPerson => ({
  id,
  job_title: null,
  seniority: null,
  department: null,
  city: null,
  state: null,
  country: null,
  has_email: true,
  email_status: "valid",
  has_phone: false,
  company: null,
  ...over,
});
const co = (industry: string, employees: number | null, name = "Fixture Co") => ({ name, domain: null, industry, employees });

describe("fit order", () => {
  const f = directoryProfileAi(logistics)!.fit;

  it("scores a buyer at a target company highly, with reasons from what matched", () => {
    const r = personFit(f, person(1, { job_title: "Director of Operations", seniority: "director", department: "operations", country: "CA", company: co("Truck Transportation", 120) }));
    expect(r.fit).toBeGreaterThan(0.9);
    expect(r.why).toBe("Buyer you target: Operations Director · Matches your buyers: Trucking, 51–200 staff, Canada");
    const weak = personFit(f, person(2, { job_title: "Software Engineer", seniority: "staff", department: "engineering", country: "AU", company: co("Software Development", 30) }));
    expect(weak.fit).toBe(0);
    expect(weak.reasons).toEqual([]);
  });

  it("adds meaning for titles the rules don't read", () => {
    const p = person(3, { job_title: "Transport Supervisor", country: "US", company: co("Logistics", 80) });
    const rules = personFit(f, p);
    const meant = personFit(f, p, { title: { i: 1, score: 0.92 } });
    expect(meant.fit).toBeGreaterThan(rules.fit);
    expect(meant.reasons[0]).toBe("Role like Fleet Manager");
    // Below the floor counts nothing.
    expect(personFit(f, p, { title: { i: 1, score: 0.8 } }).fit).toBe(rules.fit);
  });

  it("puts excluded companies last with the exclusion as the reason", () => {
    const r = personFit(f, person(4, { job_title: "Operations Director", company: co("Logistics", 100, "Acme Freight") }));
    expect(r).toMatchObject({ excluded: true, score: 0, why: "You chose never to suggest Acme Freight" });
  });

  it("treats reach as a tie-breaker that never beats a clearly better fit", () => {
    expect(reachOf({ has_email: true, email_status: "valid", has_phone: false })).toBe("checked");
    expect(reachOf({ has_email: false, email_status: null, has_phone: true })).toBe("checked");
    expect(reachOf({ has_email: true, email_status: "unverified", has_phone: false })).toBe("unchecked");
    expect(reachOf({ has_email: false, email_status: null, has_phone: false })).toBe("none");
    const base = { job_title: "Fleet Manager", country: "CA", company: co("Logistics", 120) };
    const reachable = personFit(f, person(5, base));
    const unreachable = personFit(f, person(6, { ...base, has_email: false, email_status: null }));
    expect(reachable.fit).toBe(unreachable.fit);
    expect(reachable.score).toBeGreaterThan(unreachable.score);
    expect(unreachable.reasons.at(-1)).toBe("No email or phone yet");
    // A clearly better fit without contact details stays ahead of a weaker one with them.
    const better = personFit(f, person(7, { ...base, seniority: "director", department: "operations", has_email: false, email_status: null }));
    const worse = personFit(f, person(8, { job_title: "Fleet Manager", country: "CA", company: co("Software Development", 5000), has_phone: true }));
    expect(better.fit - worse.fit).toBeGreaterThan(0.1);
    expect(better.score).toBeGreaterThan(worse.score);
  });

  it("scores a person without a company on what's known, with no further penalty", () => {
    const none = personFit(f, person(9, { job_title: "Fleet Manager", country: "CA" }));
    const other = personFit(f, person(10, { job_title: "Fleet Manager", country: "CA", company: co("Banking", 9000) }));
    expect(none.fit).toBe(other.fit);
    expect(none.reasons).toEqual(["Buyer you target: Fleet Manager", "Matches your buyers: Canada"]);
  });

  it("orders each page on its own, best first, ties in the search's order", () => {
    const people = [1, 2, 3, 4, 5].map((id) => ({ id }));
    const fits = new Map<number, PersonFit>([
      [1, { score: 0.2 } as PersonFit],
      [2, { score: 0.9 } as PersonFit],
      [3, { score: 0.5 } as PersonFit],
      [4, { score: 0.95 } as PersonFit],
      [5, { score: 0.95 } as PersonFit],
    ]);
    expect(rankByFit(people, fits, 3).map((p) => p.id)).toEqual([2, 3, 1, 4, 5]);
    expect(rankByFit(people, fits, 10).map((p) => p.id)).toEqual([4, 5, 2, 3, 1]);
  });

  it("asks e5 only for values it hasn't scored", () => {
    const page = [person(1, { job_title: "A", company: co("X", 1) }), person(2, { job_title: "A", company: co("Y", 1) }), person(3, { job_title: "B" })];
    expect(meaningWanted(page, { titles: new Set(["B"]), industries: new Set(["X"]) })).toEqual({ titles: ["A"], industries: ["Y"] });
    expect(fitIsEmpty(f)).toBe(false);
  });

  it("scores a page of 100 well within the budget", () => {
    const page = Array.from({ length: 100 }, (_, i) => person(i, { job_title: ["Fleet Manager", "Head of Ops", "Driver", "CFO"][i % 4]!, country: ["CA", "US", "AU"][i % 3]!, company: co(["Logistics", "Retail", "Truck Transportation"][i % 3]!, 20 + i * 7) }));
    personFit(f, page[0]!);
    const t = performance.now();
    const fits = new Map(page.map((p) => [p.id, personFit(f, p, { title: { i: 0, score: 0.9 } })]));
    rankByFit(page, fits, 25);
    const ms = performance.now() - t;
    expect(ms).toBeLessThan(50);
  });
});

describe("rules suggestions", () => {
  it("never repeats a search", () => {
    const ai = directoryProfileAi(logistics)!;
    expect(rulesSuggestions({ facts: ai.facts, exclusions: ai.exclusions }).length).toBe(ai.rules.length);
  });
});
