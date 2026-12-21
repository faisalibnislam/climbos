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
    expect(s.why).toContain("Show the prices");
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
});
