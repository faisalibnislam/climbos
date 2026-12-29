// @vitest-environment happy-dom
// The report and the live screen of a work read part by part, as the app shows them: parts by their titles, no pictures where there are none, and nothing of a website.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { article, film, novel } from "../../../../packages/engine/test/reading-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const { draw, clear } = await import("./dom.fixture");
const { server, Team } = await import("./audit.fixture");
const { Report } = await import("./report"), { LiveDetail } = await import("./live"), { pageName } = await import("@/lib/climb"), { cardOf, askedOf } = await import("@/lib/visitor-cards");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }

const info = { uuid: "me", host: "saltroad.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: "story", title: "Salt Road", audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 10, visitors: 10, charged: 4_800_000, limit: 20_000_000, cost: null } as unknown as Stored;
// The parts of a report that load once they are looked at. They are here already, so a busy computer doesn’t decide whether a test sees them.
await Promise.all([import("./after"), import("./compare-extra"), import("./groups-extra"), import("./report-problems"), import("./report-sharing"), import("./report-technical-extra"), import("./step-page"), import("./visitor-player"), import("./visitors-extra")]);
const report = async (r: Run, search = "") => { history.replaceState(null, "", `/app/tests/me${search}`); await draw(<Team><Report run={r} info={info} testAgain={() => {}} testFully={() => {}} /></Team>); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const shown = () => { const page = document.body.cloneNode(true) as HTMLElement; page.querySelectorAll("style").forEach((s) => s.remove()); return page.textContent.replace(/\s+/g, " "); };
/** What only a website's report says. */
const WEBSITE = /\bclick|\bscreens?\b|Pages? seen|Safari|\bvisitors?\b|website|No screenshot|Desktop|page speed|other sites|undefined|NaN/i;
beforeEach(() => { server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

test("the overview opens with the verdict and the first fixes, then who stayed, and never the hill of how visits ended", async () => {
  await report(novel().run);
  expect(shown()).toContain("Fix these first");
  expect(document.querySelector("#who-stayed")).not.toBeNull();
  expect(document.querySelector("#where-people-stopped")).toBeNull();
  expect(shown()).toContain("4 of 10 readers got to the end.");
  expect(shown()).not.toMatch(WEBSITE);
});
test("an address of one step of the hill shows the whole report", async () => {
  await report(novel().run, "?at=1");
  expect(document.querySelector("#who-stayed")).not.toBeNull();
});
test("a finding names its part, quotes one sentence of the novel, and has no empty picture", async () => {
  await report(novel().run, "?tab=findings");
  expect(shown()).toContain("In “Chapter 3: What the Salt Is For”");
  expect(shown()).toContain("In the novel: “In the oldest, the sea was led over clay in shallow steps");
  expect(shown()).toContain("Maya Thompson, 22, at “Chapter 3: What the Salt Is For”");
  expect(shown()).toContain("A second look at those parts agreed.");
  expect(shown()).not.toMatch(WEBSITE);
});
test("a visit goes part by part, with what held them and how much they wanted to go on", async () => {
  await report(novel().run, "?tab=visitors&visitor=V01&step=4");
  expect(shown()).toContain("Chapter 3: What the Salt Is For");
  expect(shown()).toContain("Wanted to go on 1 of 5");
  expect(shown()).toContain("Stopped here");
  expect(shown()).toContain("What the novel is about");
  expect(shown()).not.toMatch(WEBSITE); expect(shown()).not.toContain("part:");
  expect(shown()).not.toContain("Hardest moments");
});
test("the first look says whether they would have picked it", async () => {
  await report(novel().run, "?tab=visitors&visitor=V02&step=0");
  expect(shown()).toContain("Would have picked another one");
});
test("groups leave out the device, and checks leave out pages and speed", async () => {
  await report(novel().run, "?tab=groups");
  expect(shown()).toContain("Could say what it is about"); expect(shown()).toContain("Who was put off most"); expect(shown()).not.toMatch(WEBSITE); expect(shown()).not.toMatch(/Problem exits|left over a problem|Technology/);
  // Two different traits are crossed from the start.
  expect(document.querySelectorAll("table").length).toBeGreaterThan(2);
  await clear();
  await report(novel().run, "?tab=technical");
  expect(shown()).toContain("Counted by climbOS in the novel itself"); expect(shown()).not.toMatch(WEBSITE);
});
test("the four types all draw every tab", async () => {
  for (const { run } of [article(), film()]) for (const tab of ["", "findings", "visitors", "groups", "technical", "compare"]) { await report(run, tab && `?tab=${tab}`); expect(shown().length).toBeGreaterThan(50); await clear(); }
});
test("while it runs, it counts parts and shows the part they are at", async () => {
  const { run } = novel(), going = { ...run, status: "running", analysis: undefined, visits: run.visits.map((v, i) => (i ? { ...v, status: { waiting: {} }, steps: [], interview: undefined } : { ...v, status: { browsing: {} }, interview: undefined, leaveReason: "not_leaving", steps: v.steps.slice(0, 3) })) } as unknown as Run;
  await draw(<Team><LiveDetail run={going} info={info} /></Team>);
  for (const w of ["Getting the novel ready", "Reasons to read", "Parts read", "Reading now", "Chapter 1: The Weighbridge"]) expect(shown()).toContain(w);
  expect(shown()).not.toMatch(WEBSITE);
});
test("a part’s name is its title everywhere, and a printed card speaks of parts", () => {
  const { run } = novel(), v = run.visits[0]!;
  expect(pageName(run, v.steps[1]!)).toBe("First page");
  const card = cardOf(v, askedOf(run));
  expect(card.did).toBe("Read 4 of 12 parts. Ended: bored.");
  expect(card.device).toBe("");
});
