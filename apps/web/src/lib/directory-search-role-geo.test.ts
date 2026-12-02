import { describe, expect, it } from "vitest";
import { clearSection, filtersFromQuery, filtersToQuery, normaliseFilters, searchBody, sectionCounts } from "./directory-search";
import { createFakeDirectoryClient } from "./directory-search-fake";
import { peopleFilter } from "./leads-filters";

// Find's and People's Time in role and Distance filters: cleaning, the address, saved filters and counts.
describe("Time in role and Distance in Find's filters", () => {
  const f = normaliseFilters({ person: { timeInRole: { preset: "6m" }, near: { lat: 30.2672, lng: -97.7431, km: 80.4672, label: "Austin, TX", unit: "mi" } } });
  it("cleans them, keeps them in the address and counts them as sections", () => {
    expect(f.person).toEqual({ timeInRole: { preset: "6m" }, near: { lat: 30.27, lng: -97.74, km: 80.5, label: "Austin, TX", unit: "mi" } });
    const q = filtersToQuery(f);
    expect(q).toContain("tir=6m");
    expect(filtersFromQuery(q)).toEqual(f);
    expect(filtersFromQuery("tir=2024-01-01..2024-06-30").person?.timeInRole).toEqual({ from: "2024-01-01", to: "2024-06-30" });
    expect(normaliseFilters({ person: { timeInRole: { preset: "9m" }, near: { lat: 200, lng: 0, km: 5 } } })).toEqual({});
    expect(sectionCounts(f)).toMatchObject({ role_time: 1, distance: 1 });
    expect(clearSection(f, "distance").person).toEqual({ timeInRole: { preset: "6m" } });
    expect(searchBody("ws", f).facets).toContain("time_in_role");
  });
  it("searches and counts in the fake client the way the engine does", async () => {
    const client = createFakeDirectoryClient({ count: 200 });
    const all = await client.search(searchBody("ws", {}));
    const counts = Object.fromEntries((all.facets.time_in_role ?? []).map((b) => [b.value, b.count]));
    const r = await client.search(searchBody("ws", { person: { timeInRole: { preset: "3y+" } } }));
    expect(r.total).toBe(counts["3y+"]);
    expect(r.people.every((p) => p.job_start_date)).toBe(true);
    const near = await client.search(searchBody("ws", { person: { near: { lat: 30.27, lng: -97.74, km: 30, label: "Austin, TX" } } }));
    expect(near.people.every((p) => p.city === "Austin")).toBe(true);
  });
  it("People reads the same address keys into contact_search's filter", () => {
    const p = peopleFilter(new URLSearchParams("tir=3m&near=30.27,-97.74,80.5|mi,Austin, TX"));
    expect(p.f).toEqual({ time_in_role: { preset: "3m" }, near: { lat: 30.27, lng: -97.74, km: 80.5 } });
    expect(p.tags.map((t) => t.label)).toEqual(["Time in role: Last 3 months", "Within 50 mi of Austin, TX"]);
  });
});
