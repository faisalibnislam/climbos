// A preset must not undo what was decided about a job. People come back in test after test, so Opus writes them (decided 2026-12-21); two presets still put them back on the cheapest model.
// Their reason to visit is new in every test and shapes the whole visit, so Opus writes that too (decided 2026-12-25).
import { expect, test } from "vitest";
import { PRESETS } from "./presets";
test("people are written by Opus, except when the lowest cost was asked for", () => {
  expect(PRESETS.map((p) => [p.title, /opus/.test(p.use.people)])).toEqual([["Lowest cost", false], ["Balanced", true], ["Recommended", true]]);
});
test("so are their reasons to visit", () => {
  expect(PRESETS.map((p) => [p.title, /opus/.test(p.use.situations)])).toEqual([["Lowest cost", false], ["Balanced", true], ["Recommended", true]]);
});
