// Every ready-made person of every country: they follow their plan, differ from one another, and are described by what they do.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, test } from "vitest";
import faces from "../shared/faces.json" with { type: "json" };
import { builtIn, spread, TOPICS, TRAITS, wrongWords, type Persona } from "./index.ts";
import { countryOf, planPeople, seeded } from "./world.ts";

type File = { code: string; groups: { id: string; name: string; about: string; people: Persona[] }[] };
const folder = new URL("../shared/world/", import.meta.url), files = readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(new URL(f, folder), "utf8")) as File);
const everyone = files.flatMap((f) => f.groups.flatMap((g) => g.people));

it("twelve countries of a hundred", () => { expect(files.map((f) => f.code).sort()).toEqual(["ae", "au", "bd", "br", "ca", "de", "gb", "in", "jp", "ng", "sg", "us"]); expect(everyone).toHaveLength(1200); });
it("nobody shares an id, with one another or the groups everyone starts with", () => { const ids = [...everyone, ...builtIn.flatMap((g) => g.people)].map((p) => p.id); expect(new Set(ids).size).toBe(ids.length); });
describe.each(files.map((f) => [f.code, f] as const))("%s", (code, f) => {
  const c = countryOf(code)!;
  test("two groups of fifty with an id and a description that can be saved", () => { expect(f.groups.map((g) => [g.id, g.people.length])).toEqual([[`${code}-1`, 50], [`${code}-2`, 50]]); for (const g of f.groups) { expect(g.about.length).toBeLessThanOrEqual(200); expect(g.name.length).toBeLessThanOrEqual(80); } expect(new Set(f.groups.flatMap((g) => g.people.map((p) => p.name))).size).toBe(100); });
  test("everyone is as planned", () => {
    f.groups.forEach((g, part) => planPeople(c, 50, seeded(`${code}-${part + 1}`), part * 50).forEach((r, i) => {
      const p = g.people[i]!; expect(p, p.name).toMatchObject({ age: r.age, gender: r.gender, country: c.name, english: r.english, device: r.device, need: r.need, income: r.income, ...r.traits });
      if (r.language !== "Other") expect(p.language).toBe(r.language); expect(p.language).not.toBe("Other");
      expect(p.life, p.name).toMatchObject({ place: r.place, net: r.net, schooling: r.schooling, faith: r.faith }); for (const x of p.life!.pays) expect(r.pays).toContain(x);
    }));
  });
  test("no trait gives another away, and a face is used once in a group", () => { for (const g of f.groups) { expect(spread(g.people).tied).toEqual([]); expect(new Set(g.people.map((p) => p.face)).size).toBe(50); } });
  test("words say what people do, never which group they belong to", () => {
    for (const p of f.groups.flatMap((g) => g.people)) {
      expect(p.temperament.length, p.name).toBeGreaterThanOrEqual(50); expect(p.temperament.length, p.name).toBeLessThanOrEqual(220);
      for (const t of [p.temperament, p.occupation, p.life!.home, ...Object.values(p.life!.habits ?? {})]) expect([p.name, t, wrongWords(t!)]).toEqual([p.name, t, null]);
      for (const k of Object.keys(p.life!.habits ?? {})) expect(TOPICS).toContain(k); for (const t of TRAITS) expect(p[t]).toBeGreaterThanOrEqual(0);
    }
  });
  test("each topic matters to someone in each group", () => { for (const g of f.groups) for (const t of TOPICS) expect(g.people.filter((p) => p.life!.habits?.[t]).length, `${g.id} ${t}`).toBeGreaterThanOrEqual(8); });
});
it("religious dress in a picture is only for people of that religion", () => {
  const worn = new Map(Object.entries(faces as Record<string, string>).flatMap(([key, ids]) => { const faith = key.split(".")[2]; return faith && /^(?:muslim|hindu|christian|buddhist|sikh)$/.test(faith) ? ids.match(/.{3}/g)!.map((x) => [String(parseInt(x, 36)).padStart(5, "0"), faith] as const) : []; }));
  expect(worn.size).toBeGreaterThan(40);
  for (const p of everyone) if (worn.has(p.face!)) expect([p.name, worn.get(p.face!)]).toEqual([p.name, p.life!.faith!.toLowerCase()]);
});
