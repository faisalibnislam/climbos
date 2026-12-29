// The two groups for jobs and career: who is in them, that each has a picture of their own, and that nobody's private side reaches a prompt.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";
import { countryCode } from "./traffic.ts";

describe.each([["hiring", "Hiring managers and recruiters"], ["job-seekers", "Job seekers"]])("%s", (id, name) => {
  const group = E.builtIn.find((g) => g.id === id)!, all = group.people;
  it("is twenty people from many countries, half of them women, of every age", () => {
    expect(group.name).toBe(name);
    expect(all).toHaveLength(20);
    expect(new Set(all.map((p) => p.country)).size).toBeGreaterThanOrEqual(15);
    expect(all.filter((p) => p.gender === "Woman").length).toBe(10);
    expect(new Set(all.map(E.ageBand)).size).toBe(4);
    for (const p of all) expect([p.name, countryCode(p.country) !== null && countryCode(p.country) !== undefined]).toEqual([p.name, true]);
  });
  it("gives each a face, a job and habits of their own", () => {
    for (const k of ["id", "name", "face", "occupation", "temperament"] as const) expect([k, new Set(all.map((p) => p[k])).size]).toEqual([k, 20]);
    const g = (p: E.Persona) => (E.faceOf(p) === p.face);
    expect(all.every(g)).toBe(true);
    for (const p of all) expect([p.name, Boolean(p.work && p.media && p.life)]).toEqual([p.name, true]);
  });
  it("is mixed enough for a test of five or ten", () => {
    for (const n of [5, 10]) expect([n, E.groupSpread(all.slice(0, n), "mixed").lopsided]).toEqual([n, []]);
  });
  it("tells no reader a gender, an income or a schooling", () => {
    for (const p of all) for (const type of ["application", "cv", "portfolio", "jobPost"] as const) expect([p.name, E.person(p, p.device, E.KINDS[type]!.wants, E.KINDS[type])]).not.toEqual([p.name, expect.stringMatching(/\bwoman\b|\bman\b|non-binary|income|schooling|vocational/i)]);
  });
});
it("people who hire say so in their work", () => { for (const p of E.builtIn.find((g) => g.id === "hiring")!.people) expect([p.name, p.work!.level !== "individual" || /recruit/.test(p.occupation)]).toEqual([p.name, true]); });
