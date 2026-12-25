import { expect, test, vi } from "vitest";
import raw from "../../../../packages/engine/shared/examples.json" with { type: "json" };
import type { Run } from "@climbos/engine";

vi.mock("server-only", () => ({}));
const { chatReport } = await import("./chat-report");
const run = (raw as unknown as { run: Run }).run;

test("says who each visitor is, so a chat app can ask the right one, and never what stays private", () => {
  const { people } = chatReport(run), one = run.visits.find((v) => v.interview)!, said = people.find((p) => p.id === one.id)!;
  expect(people).toHaveLength(run.visits.length);
  expect(said).toMatchObject({ name: one.persona.name, finished: true, best: one.interview!.best, worst: one.interview!.worst });
  expect(said.who).toContain(one.persona.occupation); expect(said.left_because).toMatch(/[a-z]/);
  expect(JSON.stringify(people)).not.toMatch(/income|gender|faith|religion/i);
});
test("names what is wrong among the checks and only counts what passed", () => {
  const { technical } = chatReport(run), all = run.audit!.checks, bad = all.filter((c) => c.result === "fail" || c.result === "warning");
  expect(technical!.to_fix.map((c) => c.title)).toEqual(bad.map((c) => c.title));
  expect(technical!.passed).toBe(all.filter((c) => c.result === "pass").length);
  expect(JSON.stringify(technical)).not.toContain("selector");
});
test("a test without visits or checks yet is no error", () => { expect(chatReport({ ...run, visits: [], audit: undefined, analysis: undefined })).toMatchObject({ people: [], technical: null }); });
