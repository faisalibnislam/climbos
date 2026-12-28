// A preset must not undo what was decided about a job. People come back in test after test, so Opus writes them (decided 2026-12-21); two presets still put them back on the cheapest model.
// Their reason to visit is new in every test and shapes the whole visit, so Opus writes that too (decided 2026-12-25).
import { expect, test } from "vitest";
import { estimate } from "@climbos/engine";
import { PRESETS, RECOMMENDED } from "./presets";
test("people are written by Opus, except when the lowest cost was asked for", () => {
  expect(PRESETS.map((p) => [p.title, /opus/.test(p.use.people)])).toEqual([["Lowest cost", false], ["Recommended", true], ["Balanced", true], ["Most thorough", true]]);
});
test("so are their reasons to visit", () => {
  expect(PRESETS.map((p) => [p.title, /opus/.test(p.use.situations)])).toEqual([["Lowest cost", false], ["Recommended", true], ["Balanced", true], ["Most thorough", true]]);
});
test("the recommended set has Haiku play the visitors, and costs less than every set but the lowest", () => {
  expect(RECOMMENDED.visitors).toBe("claude-haiku-5-5");
  const cost = PRESETS.map((p) => estimate(p.use, 10));
  expect(cost).toEqual([...cost].sort((a, b) => a - b));
});
