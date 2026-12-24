// The spread of a group of people before a test starts, and which people a test gets.
import { describe, expect, test } from "vitest";
import { quickPeople, type Persona } from "./types.ts";
import { builtIn } from "./people.ts";
import { groupSpread, testPeople } from "./spread.ts";

const base = builtIn[0]!.people[0]!;
const who = (n: number, over: Partial<Persona> = {}): Persona => ({ ...base, id: `p${n}`, age: 35, country: "France", device: "desktop", techSkill: 55, gender: "female", income: base.income, ...over });
const many = (n: number, over: (i: number) => Partial<Persona> = () => ({})) => Array.from({ length: n }, (_, i) => who(i, over(i)));

describe("testPeople", () => {
  test("picks exactly what a test chose before, for every built-in group", () => {
    for (const set of builtIn) {
      expect(testPeople(set.people, 7, true)).toEqual(quickPeople(set.people));
      for (const n of [1, 5, 10, 99]) expect(testPeople(set.people, n, false)).toEqual(set.people.slice(0, n));
    }
  });
});

describe("groupSpread", () => {
  test("counts ages, countries, devices and skill", () => {
    const g = groupSpread(many(4, (i) => ({ age: i < 2 ? 25 : 65, device: i === 0 ? "phone" : "desktop", techSkill: i === 0 ? 10 : 80 })), "mixed");
    expect(g.total).toBe(4);
    expect(g.ages).toEqual([{ name: "18–29", count: 2 }, { name: "60+", count: 2 }]);
    expect(g.devices).toEqual([{ name: "Phone", count: 1 }, { name: "Desktop", count: 3 }]);
    expect(g.skill).toEqual([{ name: "Low", count: 1 }, { name: "High", count: 3 }]);
    expect(g.lopsided).toEqual([]);
  });
  test("names a part holding 70% or more once there are 5 people", () => {
    expect(groupSpread(many(10, (i) => ({ age: i < 8 ? 65 : 30 })), "mixed").lopsided).toContain("8 of 10 are 60+.");
    expect(groupSpread(many(10, (i) => ({ device: i < 9 ? "phone" : "desktop" })), "mixed").lopsided).toContain("9 of 10 are on phones.");
    expect(groupSpread(many(10, () => ({ country: "Germany" })), "mixed").lopsided).toContain("All 10 live in Germany.");
    expect(groupSpread(many(10, (i) => ({ techSkill: i < 8 ? 10 : 90 })), "mixed").lopsided).toContain("8 of 10 have low technology skill.");
  });
  test("a small group gets no lopsided lines", () => {
    expect(groupSpread(many(4, () => ({ age: 65 })), "mixed").lopsided).toEqual([]);
  });
  test("six countries show the top 4 and Other countries", () => {
    const names = ["A", "B", "C", "D", "E", "F"], g = groupSpread(many(12, (i) => ({ country: names[i % 6]! })), "mixed");
    expect(g.countries.map((c) => c.name)).toEqual(["A", "B", "C", "D", "Other countries"]);
    expect(g.countries[4]!.count).toBe(4);
  });
  test("a desktop-only test counts everyone as desktop", () => {
    const g = groupSpread(many(6, () => ({ device: "phone" })), "desktop");
    expect(g.devices).toEqual([{ name: "Desktop", count: 6 }]);
  });
  test("never carries gender or income", () => {
    const people = many(6, (i) => ({ gender: i % 2 ? "zzgenderx" : "zzgendery" }));
    const out = JSON.stringify(groupSpread(people, "mixed"));
    expect(out).not.toMatch(/gender|income|zzgender/);
  });
});
