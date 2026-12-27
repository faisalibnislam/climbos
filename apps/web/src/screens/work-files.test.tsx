// @vitest-environment happy-dom
// "Delete files" of a test of writing, video or sound: who sees it, what the question says, and the line that stays in the report.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { novel } from "../../../../packages/engine/test/reading-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams() }));
const { draw, clear, click } = await import("./dom.fixture");
const { server, Team, pick, wait } = await import("./audit.fixture");
const { Report } = await import("./report"), { Unfinished } = await import("./test"), { againDraft } = await import("./new-test-types");
type Stored = import("./test").Stored;

const UNTIL = Date.UTC(2027, 1, 10, 12), info = { uuid: "me", host: "saltroad.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: "story", title: "Salt Road", audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e11, mine: true, filesUntil: UNTIL, filesGone: null } as unknown as Stored;
const report = async (o: Partial<Stored> = {}, again = vi.fn()) => { await draw(<Team><Report run={novel().run} info={{ ...info, ...o }} again={again} testAgain={() => {}} testFully={() => {}} /></Team>); await act(async () => {}); return again; };
const shown = () => document.body.textContent!.replace(/\s+/g, " ");
beforeEach(() => { server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

describe("a report whose files are still there", () => {
  test("asks first, says what stays, then deletes them and is read again", async () => {
    const again = await report();
    await pick("More", "Delete files…");
    expect(shown()).toContain("Delete the files of this test?");
    expect(shown()).toMatch(/instead of on .*Feb.*10|instead of on .*10.*Feb/);
    expect(shown()).toContain("The report stays, with its short quotes and the pictures it shows.");
    expect(server.asked.some((a) => a.fn === "runs.deleteFiles")).toBe(false);
    await click("button", "Delete files"); await wait(20);
    expect(server.asked.filter((a) => a.fn === "runs.deleteFiles").map((a) => a.args)).toEqual([expect.objectContaining({ uuid: "me" })]);
    expect(again).toHaveBeenCalledTimes(1);
  });
  test("says nothing of it, and offers it to nobody who may not delete the test or whose test has none", async () => {
    await report({ filesUntil: null });
    expect(shown()).not.toContain("were deleted");
    await expect(pick("More", "Delete files…")).rejects.toThrow("No Delete files… in the menu");
  });
});
test("a report whose files are gone says since when, in one line", async () => {
  await report({ filesUntil: null, filesGone: UNTIL });
  expect(shown()).toMatch(/The files of this test were deleted on .*2027\. A file another test uses goes with that test’s\. Testing it again takes the file\./);
  await expect(pick("More", "Delete files…")).rejects.toThrow("in the menu");
});
test("a test that didn’t finish has the same", async () => {
  const again = vi.fn(), run = { ...novel().run, status: "interrupted" as const, analysis: undefined };
  await draw(<Team><Unfinished run={run} info={{ ...info, status: "interrupted" }} again={again} testAgain={() => {}} /></Team>);
  await click("button", "Delete files…"); await click("button", "Delete files"); await wait(20);
  expect(again).toHaveBeenCalledTimes(1);
});
test("Test again asks for the picture of a look, whether its files are gone or not: the form keeps its own", () => {
  const run = novel().run, look = { ...run, setup: { ...run.setup, subject: { type: "look" as const, title: "Larkfield", files: [{ asset: "a1", name: "logo.png", mime: "image/png", size: 5 }], fields: { form: "logo" } } } };
  expect(againDraft(look, info).subject).toMatchObject({ files: [], fields: { form: "logo" } });
  expect(againDraft(look, { ...info, filesGone: UNTIL }).subject!.files).toEqual([]);
});
