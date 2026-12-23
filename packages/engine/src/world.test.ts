// The plan for a country's people: its shares are kept, its traits are free of one another, and it works with as little as we know.
import { describe, expect, it, test } from "vitest";
import { countries, countryOf, planPeople, quota, seeded, spread, together, TRAITS, type Country, type Row } from "./index.ts";

const count = (rows: Row[], f: (r: Row) => boolean) => rows.filter(f).length, strongest = (rows: Row[]) => Math.max(...TRAITS.flatMap((a, i) => TRAITS.slice(i + 1).map((b) => Math.abs(together(rows.map((r) => r.traits[a]), rows.map((r) => r.traits[b]))))));
const bare: Country = { code: "zz", name: "Nowhere", ages: [25, 25, 25, 25], urban: 50, internet: 60, languages: [] };

describe("shares become people", () => {
  it("adds up, rounds fairly, and a second part goes on where the first stopped", () => {
    expect([...quota([["a", 60], ["b", 39], ["c", 1]], 10)]).toEqual([["a", 6], ["b", 4], ["c", 0]]);
    for (const n of [1, 3, 7, 50]) for (const before of [0, 10, 50]) expect([...quota([["a", 57.3], ["b", 31.1], ["c", 9.6], ["d", 2]], n, before).values()].reduce((a, b) => a + b, 0)).toBe(n);
    expect([...quota([["Uzbek", 50], ["Russian", 10], ["Uzbek", 40]], 10)]).toEqual([["Uzbek", 9], ["Russian", 1]]);
    expect(quota([["a", 99], ["b", 1]], 50).get("b")).toBe(1 - quota([["a", 99], ["b", 1]], 50, 50).get("b")!);
  });
});
describe("a plan", () => {
  test.each(countries.map((c) => [c.name, c] as const))("%s: fifty people who follow what is known", (_, c) => {
    const rows = planPeople(c, 50, seeded(c.code));
    expect(rows).toHaveLength(50); expect(strongest(rows)).toBeLessThan(0.6);
    for (const r of rows) { expect(r.age).toBeGreaterThanOrEqual(18); expect(r.age).toBeLessThanOrEqual(84); expect(r.need).not.toBe("screenReader"); expect(r.language === "English").toBe(r.english === "native"); expect(Object.values(r).every((v) => v !== undefined)).toBe(true); }
    expect(count(rows, (r) => r.need !== "none")).toBe(10);
    const d = c.detail;
    if (!d) return;
    const total = d.regions.reduce((s, r) => s + r.share, 0);
    for (const g of d.regions) expect(Math.abs(count(rows, (r) => r.region === g.name) - (50 * g.share) / total), g.name).toBeLessThanOrEqual(1);
    expect(Math.abs(count(rows, (r) => r.device === "phone") - d.phone / 2)).toBeLessThanOrEqual(1);
    // Religion follows the regions, which follow the country.
    const from = d.origins ?? d.regions, sum = from.reduce((s, r) => s + r.share, 0), regional = from.some((r) => r.faiths), faith = (name: string) => from.reduce((s, r) => { const f = r.faiths ?? d.faiths; return s + (r.share / sum) * ((f.find(([n]) => n === name)?.[1] ?? 0) / f.reduce((x, [, v]) => x + v, 0)); }, 0) * 50;
    for (const [name] of d.faiths) expect(Math.abs(count(rows, (r) => r.faith === name) - faith(name)), name).toBeLessThanOrEqual(regional ? 3 : 1);
  });
  test.each([10, 20, 50])("%i people: no trait gives another away", (n) => { for (const s of ["a", "b", "c"]) expect(strongest(planPeople(bare, n, seeded(s)))).toBeLessThan(0.6); });
  it("is the same for the same seed, and other people for another", () => {
    const c = countries[0]!; expect(planPeople(c, 20, seeded("x"))).toEqual(planPeople(c, 20, seeded("x"))); expect(planPeople(c, 20, seeded("x"))).not.toEqual(planPeople(c, 20, seeded("y")));
  });
  it("works with almost nothing known, and says nothing it doesn't know", () => {
    const rows = planPeople(bare, 50, seeded("n")); expect(rows.every((r) => r.region === undefined && r.faith === undefined && r.pays === undefined)).toBe(true);
    expect(planPeople(bare, 1, seeded("n"))).toHaveLength(1);
  });
  it("the first ten are mixed as well", () => {
    for (const s of ["a", "b", "c", "d"]) { const ten = planPeople(bare, 50, seeded(s)).slice(0, 10); expect(count(ten, (r) => r.device === "phone")).toBeGreaterThanOrEqual(5); expect(count(ten, (r) => r.gender === "Woman")).toBeGreaterThanOrEqual(4); expect(spread(ten.map((r) => ({ ...r, ...r.traits }) as never)).traits.filter((t) => t.missing.length).length).toBeLessThanOrEqual(2); }
  });
  it("finds a country by its code", () => { expect(countryOf("BD")?.name).toBe("Bangladesh"); expect(countryOf("xx")).toBeUndefined(); });
});
