// The cost shown before a test follows how long a visit of its kind usually is. A website's figures stay as they are.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const on = (id: string) => Object.fromEntries(E.jobs.map((j) => [j.id, id])) as E.ModelUse, of = (type: E.Subject["type"]) => ({ subject: { type } });

describe("the likely length of a visit", () => {
  it("is the engine's own 12 steps for a website and every kind that sets neither steps nor pace", () => {
    expect(E.likelyVisit({})).toBeUndefined();
    for (const type of ["page", "newsletter", "coldEmail", "searchAd", "socialAd", "socialPost", "banner", "profile", "prototype", "pressRelease", "jobPost"] as const) expect([type, E.likelyVisit(of(type))]).toEqual([type, undefined]);
  });
  it("follows the kind's pace, up to its limit on steps", () => {
    expect(E.likelyVisit(of("deck"))).toEqual({ steps: 40 });
    expect(E.likelyVisit(of("proposal"))).toEqual({ steps: 40 });
    expect(E.likelyVisit(of("onePager"))).toEqual({ steps: 6 });
  });
  it("is close to how long people's patience lasts in a deck", () => {
    const all = E.personas.map((p) => { const patience = new E.Patience(p, E.KINDS.deck!.pace); let n = 0; while (!patience.isGone) { patience.spend("neutral", false, 0); n++; } return Math.min(n, E.KINDS.deck!.steps!); }).toSorted((a, b) => a - b);
    expect(Math.abs(all[Math.floor(all.length / 2)]! - E.likelyVisit(of("deck"))!.steps)).toBeLessThanOrEqual(3);
  });
});

describe("what a test is expected to cost", () => {
  it("stays the same to the cent without a visit, and with one of 12 steps", () => {
    const before = { "claude-fable-5-2": 4.33, "claude-opus-5-6": 2.26, "claude-opus-5-5": 2.26, "claude-sonnet-5-6": 1.13, "claude-sonnet-5-5": 1.13, "claude-haiku-5-5": 0.06 };
    expect(E.models.map((m) => m.id).toSorted()).toEqual(Object.keys(before).toSorted());
    for (const [id, dollars] of Object.entries(before)) {
      expect([id, E.estimate(on(id), 7).toFixed(2)]).toEqual([id, dollars.toFixed(2)]);
      expect(E.estimate(on(id), 7, { steps: 12 })).toBe(E.estimate(on(id), 7));
      expect(E.estimate(on(id), 7, E.likelyVisit({}))).toBe(E.estimate(on(id), 7));
    }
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
