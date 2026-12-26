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
test("a list tells an email's test from the website's, and which group each test sent", async () => {
  const { shape } = await import("./api"), row = { uuid: "u1", host: "airly.io", project: null, status: "finished", pause: null, date: 1, updatedAt: 2, visitors: 5, done: 5, score: 71, headline: null, charged: 0, limit: 0, kind: "full", schedule: null, pair: null, relation: null, side: 0, study: null, audience: null, subject: null, title: null, name: null };
  expect(shape(row as never)).toMatchObject({ tested: "website", name: null, group: null, study: null });
  expect(shape({ ...row, subject: "coldEmail", title: "Requesting for work" } as never)).toMatchObject({ tested: "coldEmail", name: "Requesting for work" });
  expect(shape({ ...row, name: "Before the new home page", study: "s1", audience: { set: "us-parents", name: "US parents" } } as never)).toMatchObject({ name: "Before the new home page", group: { id: "us-parents", name: "US parents" }, study: "s1" });
});
test("a test without visits or checks yet is no error", () => { expect(chatReport({ ...run, visits: [], audit: undefined, analysis: undefined })).toMatchObject({ people: [], technical: null }); });
