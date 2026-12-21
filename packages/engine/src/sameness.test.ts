import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, sameness, type Interview, type Run } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const done = completed(base);

/** A finished run with `n` interviews made by `make`. */
function runOf(n: number, make: (i: number) => Interview): Run {
  const visits = Array.from({ length: n }, (_, i) => ({ ...done[i % done.length]!, id: `V${i}`, interview: make(i) }));
  return { ...base, visits };
}
const WORDS = ["Pictures load fast", "Checkout felt long", "Menu hides the pricing", "Photos are lovely here", "Search never found things", "Footer links were tiny", "Delivery cost came late", "Tidy layout overall", "Phone number was hard to find", "Reviews looked made up"];

describe("sameness", () => {
  test("everyone agreeing with near-identical words is flagged, and says what repeated", () => {
    const r = runOf(10, () => ({ ...done[0]!.interview!, clarity: 4, ease: 4, trust: 4, would_return: 4, intent: "act_now", best: "Clear pictures", worst: "Hidden prices", one_change: "Show the prices" }));
    const s = sameness(r)!;
    expect(s.flagged).toBe(true);
    expect(s.score).toBeLessThan(10);
    expect(s.why).toContain("10 of 10");
    expect(s.why).toContain("Clear pictures");
  });
  test("varied answers from the fixture's interviews are not flagged", () => {
    const r = runOf(10, (i) => ({ ...done[i % done.length]!.interview!, best: WORDS[i]!, worst: WORDS[(i + 3) % 10]!, one_change: WORDS[(i + 6) % 10]! }));
    const s = sameness(r)!;
    expect(s.flagged).toBe(false);
    expect(s.score).toBeGreaterThan(60);
  });
  test("under five finished readers gives null", () => {
    expect(sameness(runOf(4, (i) => done[i]!.interview!))).toBeNull();
  });
  test("only finished interviews count", () => {
    const r = runOf(10, (i) => done[i % done.length]!.interview!);
    r.visits = r.visits.map((v, i) => (i < 6 ? { ...v, status: { failed: { _0: "x" } }, interview: undefined } : v));
    expect(sameness(r)).toBeNull();
  });

  const mk = (n: number, scale: (i: number) => number, intent: (i: number) => Interview["intent"]) =>
    runOf(n, (i) => ({ ...done[0]!.interview!, clarity: scale(i), ease: scale(i + 1), trust: scale(i + 2), would_return: scale(i + 3), intent: intent(i), best: WORDS[i % 10]!, worst: WORDS[(i + 3) % 10]!, one_change: WORDS[(i + 6) % 10]! }));
  const INTENTS: Interview["intent"][] = ["act_now", "maybe_later", "unlikely", "no"];

  test("a realistic varied test (scales 3 to 5, mixed intents, varied words) is not flagged", () => {
    const s = sameness(mk(10, (i) => 3 + (i % 3), (i) => INTENTS[i % 4]!))!;
    expect(s.flagged).toBe(false);
  });
  test("mostly 4s and 5s with 80% one intent is flagged, even with varied words, and the why says so", () => {
    const s = sameness(mk(10, (i) => (i % 5 === 0 ? 5 : 4), (i) => (i < 8 ? "act_now" : "no")))!;
    expect(s.flagged).toBe(true);
    expect(s.why).not.toMatch(/spread about as widely/);
    expect(s.why).toContain("8 of 10");
    expect(s.why.length).toBeLessThanOrEqual(141);
  });
  test("all 5s, one intent, near-identical words scores near zero", () => {
    const r = runOf(10, () => ({ ...done[0]!.interview!, clarity: 5, ease: 5, trust: 5, would_return: 5, intent: "act_now", best: "Great", worst: "Nothing", one_change: "Nothing" }));
    expect(sameness(r)!.score).toBeLessThan(5);
  });
  test("the line sits at 50: a little more spread in intents crosses it", () => {
    const flat = (top: number) => mk(10, () => 4, (i) => (i < top ? "act_now" : INTENTS[1 + (i % 3)]!));
    const low = sameness(flat(5))!, high = sameness(flat(3))!;
    expect(low.score).toBeLessThan(50);
    expect(low.flagged).toBe(true);
    expect(high.score).toBeGreaterThanOrEqual(50);
    expect(high.flagged).toBe(false);
  });
  test("empty answers are skipped and never quoted", () => {
    const r = runOf(10, () => ({ ...done[0]!.interview!, clarity: 4, ease: 4, trust: 4, would_return: 4, intent: "act_now", best: "", worst: "", one_change: "" }));
    expect(sameness(r)!.why).not.toContain('""');
  });
});
