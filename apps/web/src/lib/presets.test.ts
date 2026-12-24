// A preset must not undo what was decided about a job. People come back in test after test, so Opus writes them (decided 2026-12-21); two presets still put them back on the cheapest model.
import { expect, test } from "vitest";
import { PRESETS } from "./presets";
test("people are written by Opus, except when the lowest cost was asked for", () => {
  expect(PRESETS.map((p) => [p.title, /opus/.test(p.use.people)])).toEqual([["Lowest cost", false], ["Balanced", true], ["Recommended", true]]);
});
