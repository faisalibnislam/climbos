// @vitest-environment happy-dom
// While nobody answers for 20 seconds, a running test says what it waits for, in plain words, and stops saying so by itself.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Run, SubjectType } from "@climbos/engine";
import { short, song } from "../../../../packages/engine/test/media-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams() }));
const { draw, clear } = await import("./dom.fixture"), { server, Team } = await import("./audit.fixture"), { Live } = await import("./test"), { EVERY } = await import("./two-groups.fixture"), { waitedFor } = await import("./slow-answer");

const said = () => document.querySelector("[role=status]")?.textContent ?? "", LINE = /^Waiting for (.+) to answer\. This can take a few minutes\. Nothing is lost, and the test goes on by itself\.$/;
const going = (run: Run, over: Partial<Run> = {}, done = 0): Run => ({ ...run, status: "running", analysis: undefined, visits: run.visits.map((v, i) => (i < done ? v : { ...v, status: { browsing: {} }, interview: undefined, leaveReason: "not_leaving", steps: v.steps.slice(0, 2) })), ...over }) as unknown as Run;
const info = (more: object = {}) => ({ uuid: "me", host: "~key", project: "My tests", status: "running", pause: null, stage: "Visitors are browsing", place: "cloud", pair: null, side: 0, relation: null, subject: "song", title: "Kitchen Light", name: null, date: Date.now(), updatedAt: Date.now(), done: 0, visitors: 8, charged: 1, limit: 2, cost: null, mine: true, held: false, detail: null, ...more }) as never;
const show = (run: Run, more: object = {}) => draw(<Team><Live run={run} info={info(more)} again={() => {}} /></Team>), pass = (s: number) => act(async () => { await vi.advanceTimersByTimeAsync(s * 1000); });
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); server.answer = () => null; localStorage.clear(); });
afterEach(async () => { await clear(); vi.useRealTimers(); });

test("after 20 seconds without anything new it says who is waited for, and it goes with the next answer", async () => {
  const run = going(song().run);
  await show(run); await pass(18); expect(said()).toBe("");
  // The same again, as every two seconds, is nothing new.
  await show(structuredClone(run), { updatedAt: Date.now() }); await pass(3);
  expect(LINE.exec(said())?.[1]).toBe("the AI that plays the listeners");
  const next = structuredClone(run); next.visits[0]!.steps = song().run.visits[0]!.steps.slice(0, 1);
  await show(next); expect(said()).toBe(""); await pass(18); expect(said()).toBe(""); await pass(3); expect(said()).toMatch(LINE);
});
test("nothing is said of a test that stands still for another reason", async () => {
  const nobody = { ...song().run, visits: song().run.visits.map((v) => ({ ...v, status: { waiting: {} }, steps: [], interview: undefined })) } as unknown as Run;
  for (const more of [{ status: "paused", pause: "owner" }, { status: "queued" }, { side: 1, relation: "adToPage", status: "queued" }, { place: "mac", held: false, updatedAt: Date.now() - 60_000 }]) { await show(more.side ? nobody : going(song().run), more); await pass(25); expect([more, said()]).toEqual([more, ""]); await clear(); }
});
test("it names what is waited for at every stage, and no company", () => {
  const film = short().run, { site: _, ...bare } = film, over = (type: SubjectType) => EVERY.find(([, t]) => t === type)![2]();
  expect(waitedFor(bare as Run, "Listening to it")).toBe("the AI that listens to it");
  expect(waitedFor(bare as Run, "Watching and listening to it: 1 of 3 parts done")).toBe("the AI that listens to it");
  expect(waitedFor(bare as Run, "Watching it")).toBe("the AI that watches it");
  expect(waitedFor(bare as Run, "Reading the site")).toBe("the AI that gets the test ready");
  expect(waitedFor(going(film), "Visitors are browsing")).toBe("the AI that plays the viewers");
  expect(waitedFor(film, "Writing the report")).toBe("the AI that writes the report");
  expect(waitedFor(going(over("website")), "Visitors are browsing")).toBe("the website, or the AI that plays the visitors,");
  for (const [, , make] of EVERY) for (const run of [going(make()), make()]) for (const stage of ["Reading the site", "Writing the report", "Listening to it"]) expect(waitedFor(run, stage)).not.toMatch(/Claude|Google|Anthropic|Gemini|climbOS/);
});
