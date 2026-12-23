// The built-in groups email tests use: every person has a work and media profile chosen to fit them.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const group = (id: string) => E.builtIn.find((g) => g.id === id)!.people;
const media = ["built-in", "us-mix-1", "us-shoppers", "us-professionals", "us-small-business"];
const work = ["us-professionals", "us-small-business"];

describe("built-in work and media profiles", () => {
  for (const id of media) {
    it(`${id}: media is complete and in its lists`, () => {
      for (const p of group(id)) {
        expect(p.media, p.id).toBeDefined();
        const m = p.media!;
        expect(E.INBOXES, p.id).toContain(m.inbox);
        expect(typeof m.adBlocker, p.id).toBe("boolean");
        expect(new Set(m.networks).size, p.id).toBe(m.networks.length);
        for (const n of m.networks) expect(E.NETWORKS, p.id).toContain(n);
      }
    });
    it(`${id}: every inbox load is at least 15% and 5 networks appear`, () => {
      const people = group(id);
      if (people.length >= 20) for (const i of E.INBOXES) expect(people.filter((p) => p.media!.inbox === i).length / people.length, i).toBeGreaterThanOrEqual(0.15);
      expect(new Set(people.flatMap((p) => p.media!.networks)).size).toBeGreaterThanOrEqual(5);
    });
  }
  for (const id of work) {
    it(`${id}: work is complete and in its lists`, () => {
      for (const p of group(id)) {
        expect(p.work, p.id).toBeDefined();
        const w = p.work!;
        expect(E.WORK_LEVELS, p.id).toContain(w.level);
        expect(E.COMPANY_SIZES, p.id).toContain(w.companySize);
        expect(E.BUYS, p.id).toContain(w.buys);
        expect(w.industry.trim().length, p.id).toBeGreaterThan(2);
      }
    });
  }
  /** Whole words only: "human resources" is a job. */
  const PRIVATE = /\b(?:wom[ae]n|m[ae]n|females?|males?|incomes?|wages?|salar(?:y|ies))\b/;
  it("tells gender and income words from words that hold them", () => {
    for (const text of ["human resources", "talent management", "a german roman"]) expect(text).not.toMatch(PRIVATE);
    for (const text of ["a man", "two women", "female", "males", "salaries", "low wages", "her income"]) expect(text).toMatch(PRIVATE);
  });
  it("fits the person: owners decide, and the profile never mentions gender or income", () => {
    for (const p of group("us-small-business")) expect(p.work!.level, p.id).toBe("owner");
    for (const id of media) for (const p of group(id)) {
      const text = JSON.stringify({ w: p.work, m: p.media }).toLowerCase();
      expect(text, p.id).not.toMatch(PRIVATE);
    }
  });
  it("everyday people have habits that fit a reader of anything, not only of a website", () => {
    expect(E.personas).toHaveLength(50);
    for (const p of E.personas) expect(p.temperament, p.name).not.toMatch(/\b(?:web ?)?sites?\b/i);
  });
  it("no trait gives another away, a tested group's people are new people, and words fit what they do", () => {
    for (const g of E.builtIn.filter((g) => g.people.length >= 10)) expect([g.id, E.spread(g.people).tied]).toEqual([g.id, []]);
    for (const p of E.builtIn.flatMap((g) => g.people)) expect([p.id, E.wrongWords(p.temperament)]).toEqual([p.id, null]);
  });
  it("website and page words are unchanged", () => {
    expect(E.promptsMark()).toBe("1b556a5b8b6d6533");
    expect(E.promptsMark({ subject: { type: "page", title: "", files: [], fields: {} } } as unknown as E.Setup)).toBe("7136afd0365bde2c");
  });
});
