import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EMPLOYEE_BANDS,
  FACETS,
  MAX_VALUES,
  REVENUE_BANDS,
  activeFilterCount,
  addMatchingBody,
  bandsInRange,
  clearAll,
  clearSection,
  countryLabel,
  createDirectoryClient,
  describeAddResult,
  filtersFromQuery,
  filtersToQuery,
  formatNewHeld,
  formatTotal,
  normaliseFilters,
  rangeFromBands,
  searchBody,
  sectionCounts,
  sectionsToTry,
  SECTION_LABEL,
  type DirectorySearchFilters,
} from "./directory-search";
import { createFakeDirectoryClient, samplePeople } from "./directory-search-fake";

const full: DirectorySearchFilters = {
  keywords: "growth lead",
  person: {
    titles: { include: ["Head of Marketing", "CMO"], exclude: ["Intern"] },
    seniority: ["head", "c_suite"],
    department: ["marketing"],
    countries: ["US", "CA"],
    states: ["TX"],
    cities: ["Austin", "San Antonio"],
    hasEmail: true,
    hasPhone: false,
    emailStatus: ["valid", "risky"],
    hasLinkedin: true,
    hasWorkEmail: true,
  },
  company: {
    names: { include: ["Acme & Sons"], exclude: ["Globex"] },
    domains: { include: ["acme.com"], exclude: ["globex.com"] },
    industries: { include: ["Health care"], exclude: ["Retail"] },
    employees: { min: 11, max: 200 },
    revenue: { min: 1_000_000 },
    technologies: ["HubSpot", "Shopify"],
    founded: { max: 2015 },
  },
  sort: { field: "employees", dir: "asc" },
};

describe("URL <-> filters", () => {
  it("round-trips every filter", () => {
    const q = filtersToQuery(full);
    expect(filtersFromQuery(q)).toEqual(normaliseFilters(full));
    expect(filtersFromQuery(`?${q}`)).toEqual(normaliseFilters(full));
    expect(filtersFromQuery(new URLSearchParams(q))).toEqual(normaliseFilters(full));
  });

  it("writes readable, stable params", () => {
    const q = filtersToQuery(full);
    const sp = new URLSearchParams(q);
    expect(sp.get("q")).toBe("growth lead");
    expect(sp.getAll("title")).toEqual(["Head of Marketing", "CMO"]);
    expect(sp.getAll("title_not")).toEqual(["Intern"]);
    expect(sp.getAll("company")).toEqual(["Acme & Sons"]);
    expect(sp.get("employees")).toBe("11-200");
    expect(sp.get("revenue")).toBe("1000000-");
    expect(sp.get("founded")).toBe("-2015");
    expect(sp.get("has_phone")).toBe("0");
    expect(sp.get("work_email")).toBe("1");
    expect(filtersFromQuery("personal_email=1").person).toEqual({ personalEmailOnly: true });
    expect(sp.get("sort")).toBe("employees.asc");
    // Same filters, different key order: same string.
    const shuffled = { sort: full.sort, company: full.company, person: full.person, keywords: full.keywords };
    expect(filtersToQuery(shuffled)).toBe(q);
  });

  it("leaves out empty values and the default sort", () => {
    expect(filtersToQuery({})).toBe("");
    expect(filtersToQuery({ keywords: "  ", person: { seniority: [], titles: { include: [] } }, sort: { field: "relevance", dir: "desc" } })).toBe("");
    expect(filtersFromQuery("")).toEqual({});
  });

  it("ignores malformed params", () => {
    const f = filtersFromQuery("employees=lots&revenue=5-x&has_email=yes&sort=price.up&founded=2020-1990&title=%20%20&seniority=vp&seniority=VP");
    expect(f).toEqual({ person: { seniority: ["vp"] }, company: { founded: { min: 1990, max: 2020 } } });
  });

  it("caps the number and length of values", () => {
    const many = new URLSearchParams(Array.from({ length: 80 }, (_, i) => ["city", `City ${i}`]));
    many.append("title", "x".repeat(500));
    const f = filtersFromQuery(many);
    expect(f.person?.cities).toHaveLength(MAX_VALUES);
    expect(f.person?.titles?.include?.[0]).toHaveLength(120);
  });

  it("normalises a saved search's jsonb, dropping unknown keys and wrong types", () => {
    expect(normaliseFilters({ keywords: 3, person: { seniority: "vp", hasEmail: "true", countries: ["US", 4] }, company: { employees: { min: -1, max: 50 } }, extra: 1 })).toEqual({
      person: { countries: ["US"] },
      company: { employees: { max: 50 } },
    });
    expect(normaliseFilters(null)).toEqual({});
    expect(normaliseFilters("x")).toEqual({});
  });
});

describe("request bodies", () => {
  it("adds the default sort, all facets and a capped limit", () => {
    const body = searchBody("ws-1", { keywords: "ana" }, { limit: 500 });
    expect(body).toEqual({ ws: "ws-1", keywords: "ana", sort: { field: "relevance", dir: "desc" }, facets: [...FACETS], cursor: null, limit: 100 });
    expect(searchBody("ws-1", {}, { cursor: "abc", facets: [] })).toMatchObject({ cursor: "abc", facets: [], limit: 25 });
  });

  it("add-matching takes the filters without the sort, with max and list", () => {
    const body = addMatchingBody("ws-1", full, 1234.7, "list-1");
    expect("sort" in body).toBe(false);
    expect(body).toMatchObject({ ws: "ws-1", max: 1234, list_id: "list-1", keywords: "growth lead" });
    expect(addMatchingBody("ws-1", {}, 5)).toEqual({ ws: "ws-1", max: 5 });
  });
});

describe("sections", () => {
  it("counts the values in each section", () => {
    const c = sectionCounts(full);
    expect(c).toMatchObject({ titles: 3, seniority: 2, department: 1, location: 5, company: 4, industry: 2, employees: 1, revenue: 1, technologies: 2, founded: 1, reach: 3, contact: 3 });
    expect(activeFilterCount(full)).toBe(28 + 1);
    expect(activeFilterCount({})).toBe(0);
  });

  it("clears one section, or everything but the sort", () => {
    const f = clearSection(full, "location");
    expect(f.person?.countries).toBeUndefined();
    expect(f.person?.cities).toBeUndefined();
    expect(f.person?.seniority).toEqual(["head", "c_suite"]);
    expect(clearSection({ person: { seniority: ["vp"] } }, "seniority")).toEqual({});
    expect(clearAll(full)).toEqual({ sort: full.sort });
  });

  it("keeps Can reach (email, phone, LinkedIn: all of them) as its own section, in the URL and saved searches", () => {
    const f: DirectorySearchFilters = { person: { hasEmail: true, hasPhone: true, hasLinkedin: true, emailStatus: ["valid"] } };
    expect(sectionCounts(f).reach).toBe(3);
    expect(sectionCounts(f).contact).toBe(1);
    const q = filtersToQuery(f);
    expect(new URLSearchParams(q).get("has_phone")).toBe("1");
    expect(filtersFromQuery(q)).toEqual(normaliseFilters(f));
    expect(clearSection(f, "reach")).toEqual({ person: { emailStatus: ["valid"] } });
    expect(clearSection(f, "contact")).toEqual({ person: { hasEmail: true, hasPhone: true, hasLinkedin: true } });
    expect(SECTION_LABEL.reach).toBe("Can reach");
  });

  it("suggests the narrowest sections to remove first", () => {
    expect(sectionsToTry(full)).toEqual(["reach", "contact", "technologies"]);
    expect(sectionsToTry({ person: { seniority: ["vp"], countries: ["US"] } })).toEqual(["seniority", "location"]);
  });
});

describe("bands", () => {
  it("turns picked bands into the covering range and back", () => {
    expect(rangeFromBands(["11-50", "51-200"], EMPLOYEE_BANDS)).toEqual({ min: 11, max: 200 });
    expect(rangeFromBands(["1-10"], EMPLOYEE_BANDS)).toEqual({ min: 1, max: 10 });
    expect(rangeFromBands(["5001-10000", "10001+"], EMPLOYEE_BANDS)).toEqual({ min: 5001 });
    expect(rangeFromBands(["0-1M"], REVENUE_BANDS)).toEqual({ max: 1_000_000 });
    expect(rangeFromBands([], EMPLOYEE_BANDS)).toBeUndefined();
    expect(bandsInRange({ min: 11, max: 200 }, EMPLOYEE_BANDS)).toEqual(["11-50", "51-200"]);
    expect(bandsInRange({ min: 5001 }, EMPLOYEE_BANDS)).toEqual(["5001-10000", "10001+"]);
    expect(bandsInRange({ min: 30, max: 40 }, EMPLOYEE_BANDS)).toEqual([]);
    expect(bandsInRange(undefined, EMPLOYEE_BANDS)).toEqual([]);
  });
});

describe("formatting", () => {
  it("says 'about' only for estimates", () => {
    expect(formatTotal(1_234_567, true)).toBe("About 1.2M people");
    expect(formatTotal(1_234, false)).toBe("1,234 people");
    expect(formatTotal(1, false)).toBe("1 person");
  });
  it("says how many matches are new and how many are already leads, so nobody pays twice", () => {
    expect(formatNewHeld(1_200, 34, false)).toBe("1,166 new · 34 already in your leads");
    expect(formatNewHeld(12, 0, false)).toBe("All 12 are new");
    expect(formatNewHeld(1, 0, false)).toBe("New to your leads");
    expect(formatNewHeld(5, 5, false)).toBe("All already in your leads");
    expect(formatNewHeld(1_234_567, 12_000, true)).toBe("About 1.2M new · 12K already in your leads");
    expect(formatNewHeld(1_234_567, 0, true)).toBe("None in your leads yet");
    // Unknown (later pages, a very large workspace) or nothing found: nothing to say.
    expect(formatNewHeld(40, null, false)).toBeNull();
    expect(formatNewHeld(0, 0, false)).toBeNull();
  });
  it("names countries and summarises adds", () => {
    expect(countryLabel("US")).toBe("United States");
    expect(countryLabel("Texas")).toBe("Texas");
    expect(describeAddResult({ added: 2, already: 1, skipped: 0, limited: 0 })).toBe("Added 2 people to your leads. 1 was already there.");
    expect(describeAddResult({ added: 0, already: 0, skipped: 0, limited: 0 })).toBe("Nothing to add.");
  });
});

// A chainable stand-in for the bits of supabase-js the client uses.
function fakeSupabase(responses: Record<string, { data?: unknown; error?: { code?: string; message?: string } | null }>) {
  const calls: { kind: string; name: string; args?: unknown; chain: unknown[][] }[] = [];
  const builder = (kind: string, name: string, args?: unknown) => {
    const call = { kind, name, args, chain: [] as unknown[][] };
    calls.push(call);
    const res = responses[`${kind}:${name}`] ?? { data: null, error: null };
    const b: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: res.data ?? null, error: res.error ?? null }).then(ok, bad),
    };
    for (const m of ["select", "eq", "in", "order", "limit", "insert", "update", "delete", "single", "abortSignal"]) {
      b[m] = (...a: unknown[]) => {
        call.chain.push([m, ...a]);
        return b;
      };
    }
    return b;
  };
  const supabase = { rpc: vi.fn((name: string, args: unknown) => builder("rpc", name, args)), from: vi.fn((table: string) => builder("from", table)) };
  return { supabase: supabase as unknown as SupabaseClient, calls };
}

describe("createDirectoryClient", () => {
  it("calls the search RPC with the body as its arguments", async () => {
    const { supabase, calls } = fakeSupabase({ "rpc:climbos_directory_search": { data: { total: 3, totalIsEstimate: false, people: [], facets: { seniority: [{ value: "vp", count: 3 }] }, nextCursor: null, tookMs: 4 } } });
    const body = searchBody("ws-1", { keywords: "ana" });
    const r = await createDirectoryClient(supabase).search(body, new AbortController().signal);
    expect(calls[0]).toMatchObject({ kind: "rpc", name: "climbos_directory_search", args: body });
    expect(calls[0].chain[0][0]).toBe("abortSignal");
    expect(r).toMatchObject({ total: 3, facets: { seniority: [{ value: "vp", count: 3 }] } });
  });

  it("turns database errors into plain words", async () => {
    const { supabase } = fakeSupabase({
      "rpc:climbos_directory_search": { error: { code: "XX000", message: "relation does not exist" } },
      "rpc:climbos_directory_add_matching": { error: { code: "42501", message: "Only people on the team can add leads." } },
    });
    const c = createDirectoryClient(supabase);
    await expect(c.search(searchBody("ws", {}))).rejects.toThrow("The Directory search didn't work. Try again.");
    await expect(c.addMatching(addMatchingBody("ws", {}, 10))).rejects.toThrow("Only people on the team can add leads.");
  });

  it("adds selected people to the leads, then their companies to the list by name", async () => {
    const { supabase, calls } = fakeSupabase({
      "rpc:directory_add_to_leads": { data: { added: 2, already: 0, skipped: 0, limited: 0, people: [{ person_id: 1, contact_id: "c1", added: true }, { person_id: 2, contact_id: "c2", added: true }] } },
      "from:contacts": { data: [{ company_id: "co1" }, { company_id: "co1" }] },
      "rpc:add_companies_to_list": { data: [{ list_id: "l1", added: 1, total: 1 }] },
    });
    const r = await createDirectoryClient(supabase).addToList("ws-1", [1, 2], { id: "l1", name: "Dentists" });
    expect(r).toMatchObject({ added: [1, 2], listAdded: 1, message: "Added 2 people to your leads." });
    expect(calls.map((c) => c.name)).toEqual(["directory_add_to_leads", "contacts", "add_companies_to_list"]);
    expect(calls[2].args).toEqual({ ws: "ws-1", list_name: "Dentists", ids: ["co1"] });
  });

  it("reads and writes saved searches with workspace and clean filters", async () => {
    const row = { id: "s1", workspace_id: "ws-1", name: "Heads", filters: { person: { seniority: ["head"] }, junk: true }, created_by: null, created_at: "", updated_at: "" };
    const { supabase, calls } = fakeSupabase({ "from:directory_saved_searches": { data: row } });
    const saved = await createDirectoryClient(supabase).createSaved("ws-1", "  Heads  ", { person: { seniority: ["head"] } });
    expect(saved.filters).toEqual({ person: { seniority: ["head"] } });
    expect(calls[0].chain[0]).toEqual(["insert", { workspace_id: "ws-1", name: "Heads", filters: { person: { seniority: ["head"] } } }]);
  });

  it("maps a duplicate name to a readable error", async () => {
    const { supabase } = fakeSupabase({ "from:directory_saved_searches": { error: { code: "23505", message: "duplicate key" } } });
    await expect(createDirectoryClient(supabase).createSaved("ws", "x", {})).rejects.toThrow("A saved search with that name already exists.");
  });
});

describe("fake client", () => {
  it("filters, pages with a cursor and counts facets without their own filter", async () => {
    const fake = createFakeDirectoryClient({ people: samplePeople(120, 3) });
    const all = await fake.search(searchBody("ws", {}, { limit: 50 }));
    expect(all.total).toBe(120);
    expect(all.nextCursor).toBe("50");
    const vp = await fake.search(searchBody("ws", { person: { seniority: ["vp"] } }));
    expect(vp.people.every((p) => p.seniority === "vp")).toBe(true);
    // The seniority facet still lists other levels, so you can add to the choice.
    expect(vp.facets.seniority?.length).toBeGreaterThan(1);
    expect(vp.facets.department?.reduce((a, b) => a + b.count, 0)).toBe(vp.total);
  });
});
