// What New test says a test may spend, against what the server shares out.
import { describe, expect, test } from "vitest";
import { adShare, eachShown, writingAhead, writingCost } from "./ad-limits";

const T = { use: { prepare: "claude-opus-5-6" }, pays: "credit" };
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
