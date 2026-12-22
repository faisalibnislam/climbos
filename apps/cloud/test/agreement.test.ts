// How often the simulated people pointed the same way as the real numbers: the counting itself.
import { describe, expect, test } from "vitest";
import { agreementOf, LEAST_RESULTS, preferredSide, SIM_OF, simOf, soundSignals } from "../convex/agreement";

const rows = (...pairs: [number, number][]) => pairs.map(([value, sim], n) => ({ run: `r${n}`, value, sim, at: n }));

describe("agreementOf", () => {
  test("five results that rise together agree on every pair", () => {
    expect(agreementOf(rows([1, 10], [2, 20], [3, 30], [4, 40], [5, 50]))).toEqual({ results: 5, pairs: 10, agreed: 10 });
    expect(LEAST_RESULTS).toBe(5);
  });
  test("opposite directions make a pair that doesn't agree", () => expect(agreementOf(rows([1, 20], [2, 10]))).toEqual({ results: 2, pairs: 1, agreed: 0 }));
  test("equal real values or equal shares make no pair", () => {
    expect(agreementOf(rows([2, 10], [2, 20]))).toEqual({ results: 2, pairs: 0, agreed: 0 });
    expect(agreementOf(rows([1, 10], [2, 10]))).toEqual({ results: 2, pairs: 0, agreed: 0 });
  });
  test("a run counts once, by its newest result, in any order", () => {
    const old = { run: "a", value: 9, sim: 10, at: 1 }, now = { run: "a", value: 1, sim: 10, at: 2 }, other = { run: "b", value: 5, sim: 20, at: 1 };
    expect(agreementOf([old, now, other])).toEqual({ results: 2, pairs: 1, agreed: 1 });
    expect(agreementOf([now, old, other])).toEqual({ results: 2, pairs: 1, agreed: 1 });
  });
  test("0% and 100% are fine, and nothing gives nothing", () => {
    expect(agreementOf(rows([0, 0], [100, 100]))).toEqual({ results: 2, pairs: 1, agreed: 1 });
    expect(agreementOf([])).toEqual({ results: 0, pairs: 0, agreed: 0 });
  });
  test("only the newest 40 runs count", () => {
    // The ten oldest point the wrong way.
    const list = Array.from({ length: 50 }, (_, n) => ({ run: `r${n}`, value: n < 10 ? 100 - n : n, sim: n, at: n }));
    expect(agreementOf(list)).toEqual({ results: 40, pairs: 780, agreed: 780 });
  });
});

describe("simOf", () => {
  test("a rate's share of the people who finished, rounded", () => {
    expect(simOf("clickRate", { people: 10, clicked: 4, acted: 1 })).toBe(40);
    expect(simOf("openRate", { people: 3, opened: 2, acted: 0 })).toBe(67);
    expect(simOf("replyRate", { people: 10, replied: 0, acted: 1 })).toBe(0);
    expect(simOf("conversionRate", { people: 10, acted: 1 })).toBe(10);
    expect(simOf("engagementRate", { people: 10, engaged: 3, acted: 0 })).toBe(30);
  });
  test("nothing without the signal, the people or the run's numbers", () => {
    expect(simOf("openRate", { people: 10, acted: 1 })).toBeUndefined();
    expect(simOf("other", { people: 10, acted: 1 })).toBeUndefined();
    expect(simOf("winner", { people: 10, acted: 1 })).toBeUndefined();
    expect(simOf("clickRate", { people: 0, clicked: 0, acted: 0 })).toBeUndefined();
    expect(simOf("clickRate", undefined)).toBeUndefined();
    expect(SIM_OF).toEqual({ openRate: "opened", clickRate: "clicked", replyRate: "replied", conversionRate: "acted", engagementRate: "engaged", winner: null, other: null });
  });
});

test("soundSignals refuses counts that can't be right", () => {
  expect(soundSignals({ people: 10, clicked: 4, acted: 0 })).toBe(true);
  expect(soundSignals({ people: 0, acted: 0 })).toBe(true);
  for (const bad of [{ people: 4, acted: 5 }, { people: 4, clicked: 9, acted: 0 }, { people: 4, engaged: 5, acted: 0 }, { people: 4, acted: -1 }, { people: NaN, acted: 0 }]) expect(soundSignals(bad)).toBe(false);
});

describe("preferredSide, by who counted on every side", () => {
  const ids = (s: string) => [...s].map((c) => `p${c}`);
  /** Everyone of `counted` finished and reached it, and those of `did` did what decides. */
  const side = (n: number, counted: string, did: string, o: { subject?: string; score?: number } = {}) => ({ side: n, subject: o.subject ?? "socialAd", score: o.score, signals: { people: 10, clicked: did.length, engaged: did.length, acted: 0, who: { counted: ids(counted), did: ids(did) } } });
  test("only the same people are compared", () => {
    expect(preferredSide([side(0, "0123456789", "0123"), side(1, "456789", "45")])).toBe(1);
    expect(preferredSide([side(0, "0123456789", "01234"), side(1, "56789", "5678"), side(2, "0123456789", "01")])).toBe(1);
    for (const subject of ["socialPost", "banner"]) expect(preferredSide([side(0, "0123456789", "012", { subject }), side(1, "3456789", "34", { subject })])).toBe(1);
  });
  test("nobody in common, or a tie among them, is no preference", () => {
    expect(preferredSide([side(0, "01", "01", { score: 90 }), side(1, "23", "", { score: 10 })])).toBeNull();
    expect(preferredSide([side(0, "0123", "01"), side(1, "23", "")])).toBeNull();
  });
  test("a side saved without it keeps the rule of before, and so does every other type", () => {
    const old = { side: 1, subject: "socialAd", score: 10, signals: { people: 6, clicked: 2, acted: 0 } };
    expect(preferredSide([side(0, "0123456789", "0123"), old])).toBe(0);
    expect(preferredSide([side(0, "0123456789", "0123", { subject: "searchAd" }), { ...side(1, "456789", "45", { subject: "searchAd" }) }])).toBe(0);
  });
  test("a list that can't be right is refused with its counts", () => {
    const s = { people: 3, clicked: 1, acted: 0 };
    expect(soundSignals({ ...s, who: { counted: ["a", "b"], did: ["a"] } })).toBe(true);
    for (const who of [{ counted: ["a", "b", "c", "d"], did: [] }, { counted: ["a"], did: ["b"] }, { counted: ["a", "a"], did: [] }, { counted: ["a", "b"], did: ["a", "a"] }]) expect(soundSignals({ ...s, who })).toBe(false);
  });
});

describe("preferredSide", () => {
  const side = (n: number, subject: string | undefined, score: number | undefined, signals?: { people: number; opened?: number; clicked?: number; engaged?: number; acted: number }) => ({ side: n, subject, score, signals });
  test("search ads by clicks, emails by opens, websites by grade", () => {
    expect(preferredSide([side(0, "searchAd", 90, { people: 10, clicked: 2, acted: 0 }), side(1, "searchAd", 50, { people: 10, clicked: 5, acted: 0 })])).toBe(1);
    for (const kind of ["newsletter", "coldEmail"])
      expect(preferredSide([side(0, kind, 50, { people: 10, opened: 6, clicked: 0, acted: 0 }), side(1, kind, 90, { people: 10, opened: 3, clicked: 3, acted: 0 })])).toBe(0);
    expect(preferredSide([side(0, undefined, 80, { people: 10, acted: 1 }), side(1, undefined, 60, { people: 10, acted: 9 })])).toBe(0);
  });
  test("social ads and banners by clicks, posts by who engaged, and by grade when a side has no counts", () => {
    for (const kind of ["socialAd", "banner"])
      expect(preferredSide([side(0, kind, 90, { people: 10, clicked: 2, engaged: 9, acted: 0 }), side(1, kind, 50, { people: 10, clicked: 5, engaged: 1, acted: 0 })])).toBe(1);
    const post = side(1, "socialPost", 50, { people: 10, clicked: 0, engaged: 6, acted: 0 });
    expect(preferredSide([side(0, "socialPost", 90, { people: 10, clicked: 8, engaged: 2, acted: 0 }), post])).toBe(1);
    expect(preferredSide([side(0, "socialPost", 90), post])).toBe(0);
  });
  test("compares shares, not counts", () =>
    expect(preferredSide([side(0, "searchAd", 50, { people: 10, clicked: 4, acted: 0 }), side(1, "searchAd", 50, { people: 5, clicked: 3, acted: 0 })])).toBe(1));
  test("nobody on a tie for the highest, and up to four sides", () => {
    expect(preferredSide([side(0, "searchAd", 90, { people: 10, clicked: 5, acted: 0 }), side(1, "searchAd", 50, { people: 10, clicked: 5, acted: 0 })])).toBeNull();
    expect(preferredSide([side(0, undefined, 70), side(1, undefined, 70)])).toBeNull();
    expect(preferredSide([side(0, undefined, 70), side(1, undefined, 80), side(2, undefined, 80)])).toBeNull();
    expect(preferredSide([side(0, undefined, 70), side(1, undefined, 70), side(2, undefined, 80), side(3, undefined, 10)])).toBe(2);
  });
  test("goes by grade when any side lacks the numbers, as older tests do", () => {
    expect(preferredSide([side(0, "newsletter", 80), side(1, "newsletter", 60)])).toBe(0);
    expect(preferredSide([side(0, "newsletter", 80), side(1, "newsletter", 60, { people: 10, opened: 9, acted: 0 })])).toBe(0);
    expect(preferredSide([side(0, "newsletter", 80, { people: 10, opened: 1, acted: 0 }), side(1, "newsletter", 60, { people: 0, opened: 0, acted: 0 })])).toBe(0);
  });
  test("one side alone, or one grade alone, is no preference", () => {
    expect(preferredSide([])).toBeNull();
    expect(preferredSide([side(0, undefined, 70)])).toBeNull();
    expect(preferredSide([side(0, undefined, 70), side(1, undefined, undefined)])).toBeNull();
  });
});

test("versions of a press release are compared by opens, as a cold email's are", () => {
  const side = (n: number, subject: string, opened: number, score: number) => ({ side: n, subject, score, signals: { people: 10, opened, acted: 0 } });
  for (const subject of ["coldEmail", "pressRelease"]) expect(preferredSide([side(0, subject, 3, 90), side(1, subject, 7, 60)])).toBe(1);
  // A document has no such count, so its grade decides.
  expect(preferredSide([side(0, "deck", 3, 90), side(1, "deck", 7, 60)])).toBe(0);
});

describe("versions of a job post", () => {
  const ids = (s: string) => [...s], side = (n: number, did: string, row: string | undefined, o: { score?: number; counted?: string } = {}) => ({ side: n, subject: "jobPost", score: o.score, signals: { people: 10, clicked: did.length, acted: 0, ...(row === undefined ? {} : { row }), who: { counted: ids(o.counted ?? "0123456789"), did: ids(did) } } });
  test("go by who opened them, among the same people", () => {
    expect(preferredSide([side(0, "0123", "a", { score: 90 }), side(1, "45", "b", { score: 10, counted: "456789" })])).toBe(1);
  });
  test("have no preferred side when the one that led looks like another in the list", () => {
    expect(preferredSide([side(0, "0", "a"), side(1, "012345", "a")])).toBeNull();
    expect(preferredSide([side(0, "0", "a"), side(1, "012345", "a"), side(2, "", "b")])).toBeNull();
    expect(preferredSide([side(0, "0", "a"), side(1, "", "a"), side(2, "012345", "b")])).toBe(2);
  });
  test("have none either when a side doesn't say what it looked like, whatever the grades", () => {
    expect(preferredSide([side(0, "0", undefined), side(1, "012345", "a")])).toBeNull();
    expect(preferredSide([{ side: 0, subject: "jobPost", score: 90 }, side(1, "012345", "a", { score: 10 })])).toBeNull();
    expect(preferredSide([{ side: 0, subject: "jobPost", score: 90 }, { side: 1, subject: "jobPost", score: 10 }])).toBeNull();
    // Two different kinds go by the grade, as the page does.
    expect(preferredSide([{ side: 0, subject: "deck", score: 90 }, side(1, "012345", "a", { score: 10 })])).toBe(0);
  });
  test("are refused with a row that isn't a short key", () => {
    expect([soundSignals({ people: 1, acted: 0, row: "1x2y3z4" }), soundSignals({ people: 1, acted: 0, row: "x".repeat(33) })]).toEqual([true, false]);
  });
});
