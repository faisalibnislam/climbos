// What New test says a test may spend, against what the server shares out.
import { describe, expect, test } from "vitest";
import type { ModelUse } from "@climbos/engine";
import { costsOf } from "./costs";
import { testCost } from "./more-cost";
import { adShare, audienceShares, eachShown, writingAhead, writingCost } from "./ad-limits";

const T = { costs: costsOf({ prepare: "claude-opus-5-6" }) };
describe("the writing call before a test", () => {
  test("is counted for a job post, and not when an earlier test's posts are used again or a chat app plays it", () => {
    expect(writingAhead("jobPost", T, {})).toBe(writingCost("jobPost", T));
    expect(writingAhead("jobPost", T, { fields: { boardOf: "r1" } })).toBe(0);
    for (const type of ["jobPost", "searchAd"]) expect(writingAhead(type, T, { chat: true })).toBe(0);
    expect(writingAhead("deck", T, {})).toBe(0);
  });
  test("comes off each test's share only then, as on the server", () => {
    expect(eachShown("jobPost", T, 5, 2, {})).toBe(adShare(T, 5, 2, writingCost("jobPost", T)).each);
    expect(eachShown("jobPost", T, 5, 2, {})).toBeLessThan(2.5);
    for (const type of ["jobPost", "searchAd"]) expect(eachShown(type, T, 5, 2, { chat: true })).toBe(2.5);
    expect(eachShown("jobPost", T, 5, 2, { fields: { boardOf: "r1" } })).toBe(2.5);
    expect(eachShown("website", undefined, 5, 2, {})).toBe(2.5);
  });
});

describe("audiences of unequal size", () => {
  const use = Object.fromEntries(["prepare", "situations", "visitors", "report", "check"].map((k) => [k, "claude-haiku-5-5"])) as unknown as ModelUse, sum = (all: number[]) => Math.round(all.reduce((a, b) => a + b, 0) * 100) / 100;
  test("share the limit by what each is likely to cost, so the largest doesn't pause first", () => {
    const people = [50, 5, 10], shares = audienceShares(costsOf(use), 12, people), covers = shares.map((s, n) => s / testCost(costsOf(use), people[n]!).likely);
    expect(shares[0]).toBeGreaterThan(shares[2]!); expect(shares[2]).toBeGreaterThan(shares[1]!);
    expect(Math.max(...covers) / Math.min(...covers)).toBeLessThan(1.02);
  });
  test("never add up to more than the limit, and each has the least a test needs", () => {
    for (const total of [0.3, 0.31, 0.37, 1, 4.99, 20, 500]) for (const people of [[1, 1, 1], [50, 1, 1], [1, 50, 2], [7, 11, 13]]) for (const type of [undefined, "aiAnswer", "sequence"]) {
      const shares = audienceShares(costsOf(use), total, people, { type });
      expect(sum(shares), `${total} ${people} ${type}`).toBeLessThanOrEqual(total);
      expect(Math.min(...shares)).toBeGreaterThanOrEqual(0.1);
    }
    expect(sum(audienceShares(costsOf(use), 5, [50, 5], { writing: 0.4 }))).toBeLessThanOrEqual(4.6);
    // Too little left after the writing, so nothing is written and the tests share it all.
    expect(audienceShares(costsOf(use), 0.3, [2, 2], { writing: 0.2 })).toEqual([0.15, 0.15]);
  });
  test("alike, they get the same", () => { expect(audienceShares(costsOf(use), 0.25, [2, 2])).toEqual([0.12, 0.12]); });
});
