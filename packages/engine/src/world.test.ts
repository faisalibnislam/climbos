// The plan for a country's people: its shares are kept, its traits are free of one another, and it works with as little as we know.
import { describe, expect, it, test } from "vitest";
import { Analyst, KINDS, spread, together, TRAITS, type Kind, type Persona } from "./index.ts";
import { countries, countryOf, planPeople, quota, seeded, type Country, type Row } from "./world.ts";
import { peoples, plainJob, wrongWords } from "./wording.ts";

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
    for (const r of rows) { if (r.language === "Malay") expect(r.faith).toBe("Muslim"); if (r.language === "Chakma") expect(r.faith).toBe("Buddhist"); if (r.language === "Urdu" && c.code === "in") expect(r.faith).toBe("Muslim"); }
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

describe("people written to a plan", () => {
  const rows = planPeople(countryOf("ke")!, 3, seeded("k")), reply = (o: object = {}) => ({ n: 1, name: "Achieng Otieno", occupation: "tailor", region: "Kisumu", home: "with a husband and a daughter", temperament: "Checks the price twice. A devout Christian who reads slowly.", pays: ["M-Pesa"], speaks: ["Swahili"], look: "black", food: "You cook with little oil.", faith: "", money: "You are a Muslim and avoid interest.", family: "", public: "Better roads would help.", age: 99, ...o });
  const write = async (people: object[]) => { let asked = ""; const a = new Analyst({ send: async (r: object) => { asked = JSON.stringify(r); return { content: [{ type: "text", text: JSON.stringify({ people }) }], stopReason: "end_turn", usage: {} }; } } as never, "m", new AbortController().signal); return { people: await a.people("", 3, () => "id", undefined, KINDS.website as Kind, { country: "Kenya", rows }), asked }; };
  it("a job, a place and habits never carry a religion, a gender or a people, and all of it can be saved", async () => {
    const long = `with a wife and ${"many ".repeat(40)}cousins`, { people } = await write([
      reply({ occupation: "Catholic priest", region: "the Muslim quarter of Mombasa", home: long, temperament: "A proud Luo who skims. A Kenyan patriot.", food: "You cook Kikuyu dishes and only buy Kenyan tea.", family: `You call your wife ${"and your aunt ".repeat(20)}` }), reply({ n: 2, occupation: "housewife", temperament: "Prefers simple English and quick pages." })]);
    const [a, b] = people as [Persona, Persona];
    expect(a.occupation).toBe("priest"); expect(a.life!.region).not.toMatch(/muslim/i); expect(a.life!.habits?.food).toBeUndefined(); expect(a.temperament).not.toMatch(/Luo|Kenyan/); expect(a.temperament.length).toBeGreaterThan(20);
    expect(a.life!.home).toMatch(/^with a partner/); expect(a.life!.home.length).toBeLessThanOrEqual(120); expect(a.life!.habits!.family!.length).toBeLessThanOrEqual(200);
    expect(b).toMatchObject({ occupation: "homemaker", temperament: "Prefers simple English and quick pages." });
  });
  it("keeps what the plan decided, and nothing that names a group", async () => {
    const { people, asked } = await write([reply(), reply({ n: 2, home: "He lives with his mother", name: "Brian Kiptoo" })]), [p, q] = people;
    expect(people).toHaveLength(2); expect(asked).toContain("Kenya"); expect(asked).toContain(rows[0]!.language);
    expect(p).toMatchObject({ name: "Achieng Otieno", country: "Kenya", age: rows[0]!.age, language: rows[0]!.language, device: rows[0]!.device, need: rows[0]!.need, ...rows[0]!.traits, temperament: "Checks the price twice." });
    expect(p!.life).toEqual({ place: rows[0]!.place, region: "Kisumu", home: "with a partner and a daughter", net: rows[0]!.net, schooling: rows[0]!.schooling, pays: ["M-Pesa"], speaks: ["Swahili"], habits: { food: "You cook with little oil." } });
    expect(q!.life!.home).toBe("with other people"); expect(p!.face).toMatch(/^\d{5}$/);
  });
  it("an answer without anyone in it is refused", async () => { await expect(write([])).rejects.toThrow(); });
});
it("green is a color and greens are food, but the Greens are a party", () => {
  for (const t of ["Red-green color blindness hides sale prices.", "You cook greens every Sunday.", "You grow the greens yourself."]) expect(wrongWords(t)).toBeNull();
  for (const t of ["You vote for the Greens.", "You joined the Green Party."]) expect(wrongWords(t)).toMatch(/party/);
});
it("a nationality or an ethnic group is found, and a language isn't", () => {
  const re = peoples(["Kikuyu", "Luo", "Swahili"]);
  for (const t of ["You cook Kikuyu dishes on Sundays.", "You only buy Kenyan tea.", "A proud Luo who skims.", "A Kenyan patriot.", "Prefers American brands and quick pages."]) expect(wrongWords(t, re), t).toMatch(/nationality/);
  for (const t of ["Simple English helps.", "Reads slowly in English and quits long pages.", "Thinks in Kikuyu and speaks Swahili at work.", "Struggles with written English.", "Looks for the Swahili version first.", "Polishes every form twice."]) expect(wrongWords(t, re), t).toBeNull();
});
it("a job says no religion and no gender", () => {
  for (const [from, to] of [["housewife", "homemaker"], ["Catholic priest", "priest"], ["delivery man", "delivery worker"], ["stay-at-home mother", "stay-at-home parent"], ["handyman", "handyman"], ["men's barber", "barber"], ["Muslim", "between jobs"], ["nurse", "nurse"]]) { expect(plainJob(from!), from).toBe(to); expect(wrongWords(plainJob(from!))).toBeNull(); }
});
