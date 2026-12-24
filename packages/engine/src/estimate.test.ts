// The cost shown before a test follows how long a visit of its kind usually is, and stays close to what real tests cost.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const on = (id: string) => Object.fromEntries(E.jobs.map((j) => [j.id, id])) as E.ModelUse, of = (type: E.Subject["type"]) => ({ subject: { type } });

describe("the likely length of a visit", () => {
  it("is the engine's own usual visit for a website and every kind that sets neither steps nor pace", () => {
    expect(E.likelyVisit({})).toBeUndefined();
    for (const type of ["page", "searchAd", "socialAd", "socialPost", "banner", "profile", "prototype", "pressRelease", "jobPost"] as const) expect([type, E.likelyVisit(of(type))]).toEqual([type, undefined]);
  });
  it("follows the kind's pace, up to its limit on steps", () => {
    expect(E.likelyVisit(of("deck"))).toEqual({ steps: 40 });
    expect(E.likelyVisit(of("proposal"))).toEqual({ steps: 40 });
    expect(E.likelyVisit(of("onePager"))).toEqual({ steps: 6 });
    for (const type of ["newsletter", "coldEmail", "productEmail"] as const) expect(E.likelyVisit(of(type))).toEqual({ steps: 4 });
  });
  it("is close to how long people's patience lasts in a deck", () => {
    const all = E.personas.map((p) => { const patience = new E.Patience(p, E.KINDS.deck!.pace); let n = 0; while (!patience.isGone) { patience.spend("neutral", false, 0); n++; } return Math.min(n, E.KINDS.deck!.steps!); }).toSorted((a, b) => a - b);
    expect(Math.abs(all[Math.floor(all.length / 2)]! - E.likelyVisit(of("deck"))!.steps)).toBeLessThanOrEqual(3);
  });
});

describe("what a test is expected to cost", () => {
  it("is a usual visit's when nothing else is said", () => {
    for (const { id } of E.models) {
      expect(E.estimate(on(id), 7, { steps: E.USUAL_VISIT })).toBe(E.estimate(on(id), 7));
      expect(E.estimate(on(id), 7, E.likelyVisit({}))).toBe(E.estimate(on(id), 7));
    }
  });
  it("is never less than real tests cost, and at most half more", () => {
    // Dollars at Claude's price of finished tests on production: people, cost. Visits and report by Opus 5.5.
    const use = { ...on("claude-opus-5-5"), prepare: "claude-sonnet-5-5", situations: "claude-haiku-5-5" } as E.ModelUse, sites = [[5, 0.83], [8, 1.29], [10, 1.47], [20, 2.84], [25, 3.24]] as const, emails = [[13, 1.12]] as const;
    for (const [people, cost] of sites) { const x = E.estimate(use, people) / cost; expect([people, x >= 1 && x <= 1.5]).toEqual([people, true]); }
    for (const [people, cost] of emails) { const x = E.estimate(use, people, E.likelyVisit(of("coldEmail"))) / cost; expect([people, x >= 1 && x <= 1.5]).toEqual([people, true]); }
  });
  it("is more for a deck and less for a one-pager, only by what the visits cost", () => {
    for (const { id } of E.models) {
      const use = on(id), deck = E.likelyVisit(of("deck")), usual = E.estimate(use, 7);
      expect(E.estimate(use, 7, deck)).toBeGreaterThan(usual * 3);
      expect(E.estimate(use, 7, E.likelyVisit(of("onePager")))).toBeLessThan(usual);
      expect(E.estimate(use, 7, deck) - usual).toBeCloseTo(7 * (E.perVisitor(id, deck) - E.perVisitor(id)), 8);
      expect(E.estimateJob("visitors", use, 7, deck)).toBeCloseTo(7 * E.perVisitor(id, deck), 8);
      expect(E.estimateJob("report", use, 7, deck)).toBe(E.estimateJob("report", use, 7));
      expect(E.estimateConfirm(use, deck) - E.estimateConfirm(use)).toBeCloseTo(3 * (E.perVisitor(id, deck) - E.perVisitor(id)), 8);
    }
  });
});
