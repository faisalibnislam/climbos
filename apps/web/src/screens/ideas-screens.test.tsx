// @vitest-environment happy-dom
// The report and the live screen of a quick look, an idea, a price list and a shelf, as the app shows them: what was counted and what people answered, and nothing about stopping, screens or grades.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORMS, idea, logo, name, names, packages, packaging, rivals } from "../../../../packages/engine/test/idea-reports.ts";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const { draw, clear, click } = await import("./dom.fixture");
const { server, Team } = await import("./audit.fixture");
const { Report } = await import("./report"), { LiveDetail } = await import("./live"), { CompareTab } = await import("./compare-extra"), { cardOf, askedOf } = await import("@/lib/visitor-cards"), { studyHtml } = await import("@/server/study-html"), { differences, leaving, matrix } = await import("@/lib/study"), { studySummary } = await import("@/lib/study-summary");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }

const info = { uuid: "me", host: "norrland.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: "look", title: "Norrland", audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 10, visitors: 10, charged: 4_800_000, limit: 20_000_000, cost: null } as unknown as Stored;
const report = async (r: Run, search = "") => { history.replaceState(null, "", `/app/tests/me${search}`); await draw(<Team><Report run={r} info={{ ...info, subject: r.setup.subject!.type } as Stored} testAgain={() => {}} testFully={() => {}} /></Team>); /* A tab comes when it is opened. */ for (let n = 0; n < 200 && /Opening |Comparing the groups/.test(document.body.textContent); n++) await act(async () => { await new Promise((go) => setTimeout(go, 5)); }); };
const shown = () => { const page = document.body.cloneNode(true) as HTMLElement; page.querySelectorAll("style").forEach((s) => s.remove()); return page.textContent.replace(/\s+/g, " "); };
/** What only a website's or a story's report says. */
const OTHERS = /\bclick|Pages? seen|Safari|\bvisitors?\b|website|Desktop|page speed|other sites|undefined|NaN|part:|\[object|[Pp]ut off|got to the end|Who stayed|Ended|ended|Wanted to go on|Would act|had seen enough|Had seen enough|Went on\b|Problem exits|simulated persons|what the .{3,20} is about/i;
beforeEach(() => { server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

test("every form draws every tab, and none of them speaks of what only others have", async () => {
  for (const [form, make] of Object.entries(FORMS)) for (const tab of ["", "findings", "visitors", "groups", "technical"]) {
    await report(make().run, tab && `?tab=${tab}`);
    expect([form, tab, shown().length > 80, OTHERS.exec(shown())?.[0]]).toEqual([form, tab, true, undefined]);
    await clear();
  }
});
test("the overview opens with the verdict and why there is no grade, then what was counted", async () => {
  await report(packaging().run);
  for (const t of ["No grade: people chose between several things.", "Fix these first", "What they looked at and took", "Took nothing"]) expect(shown()).toContain(t);
  expect(document.querySelector("#where-people-stopped")).toBeNull();
  expect(document.querySelectorAll("dl[aria-label='In numbers'] > div")).toHaveLength(3); expect(document.querySelector("#what-they-looked-at-and-took")).not.toBeNull();
});
test("somebody's page has their answers at each step, and what the closing questions were about", async () => {
  await report(logo().run, "?tab=visitors&visitor=V02&step=1");
  expect(shown()).toContain("What did you think it was, and why?"); expect(shown()).not.toContain("Where did your mind wander?");
  for (const t of ["Right after", "Took it for: An airline", "Meant for: People who fly", "What they took it for", "Easy to take in 4"]) expect(shown().replace(/ · /g, " ")).toContain(t);
  await clear();
  await report(packaging().run, "?tab=visitors&visitor=V01&step=0");
  expect(shown()).toContain("Saw first: Norrland");
});
test("the team reads its rivals' real names", async () => {
  await report(rivals().run); expect(shown()).toContain("Oatsworth Barista");
});
test("groups are told apart by what counts there", async () => {
  await report(idea().run, "?tab=groups"); expect(shown()).toContain("Would change to it"); expect(shown()).not.toContain("Who was put off most");
});
test("while it runs, it counts questions and says which one they are at", async () => {
  const { run } = idea(), going = { ...run, status: "running", analysis: undefined, visits: run.visits.map((v, i) => (i ? { ...v, status: { waiting: {} }, steps: [], interview: undefined } : { ...v, status: { browsing: {} }, interview: undefined, leaveReason: "not_leaving", steps: v.steps.slice(0, 2) })) } as unknown as Run;
  await draw(<Team><LiveDetail run={going} info={info} /></Team>);
  for (const w of ["Questions asked", "The idea", "Answering now"]) expect(shown()).toContain(w);
  expect(OTHERS.exec(shown())?.[0]).toBeUndefined();
});
test("a card says what they answered and nothing about an end", () => {
  const { run } = name(), card = cardOf(run.visits[0]!, askedOf(run));
  expect([card.did, card.said[0]]).toEqual(["Answered 7 questions.", ["What they took it for", "A cleaning spray"]]);
  expect(card.ratings).toBe("Clear what it is 4, easy to take in 4, trusted who is behind it 3, would know it again 4, out of 5");
});
test("a second test is held against the first by its counts", async () => {
  const [a, b] = names().map((x) => x.run) as [Run, Run];
  server.answer = (fn) => (fn === "projects.tests" ? { tests: [{ uuid: "old", date: 1, status: "finished", score: null, kind: "full", subject: "look", audience: null }] } : fn === "runs.list" ? [] : fn === "insights.site" ? { notes: [] } : fn === "runs.get" ? { body: JSON.stringify({ ...a, visits: [] }), visits: a.visits.map((v) => ({ body: JSON.stringify(v) })), date: 1 } : null);
  await draw(<Team><CompareTab run={b} info={{ ...info, again: "old" } as unknown as Stored} testAgain={() => {}} /></Team>); await act(async () => {});
  // Another name isn't the version before, but it can be chosen though neither has a grade.
  expect(shown()).toContain("Pick a test");
  await click("combobox", "Compare with"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); await click("option", /Jan 1/); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  for (const t of ["Since the test before", "Told rightly what it is", "3 of 10", "9 of 10"]) expect(shown()).toContain(t);
  expect(shown()).not.toContain("has no grade");
});
test("several audiences are put side by side by the same counts, and a shared page names no rival", () => {
  const parts = [{ name: "Cooks", set: "a", uuid: "1", run: rivals().run }, { name: "Runners", set: "b", uuid: "2", run: rivals().run }];
  expect(matrix(parts).map((r) => [r.measure.title, r.cells[0]!.text])).toEqual([["Saw it first", "4 of 10"], ["Picked it up", "6 of 10"], ["Took it", "3 of 10"], ["Easy to tell apart", expect.any(String)], ["Easy to choose", expect.any(String)], ["Sure they chose right", expect.any(String)], ["Would choose the same again", expect.any(String)]]);
  expect([leaving(parts), differences(parts)]).toEqual([[], []]);
  expect(studySummary(parts, [])!.people.line).toBe("8 of 20 saw it first, 12 picked it up, and 6 took it.");
  const html = studyHtml(parts, { host: "Norrland", weight: "equal", matching: null, brand: null, date: "2026-12-27T00:00:00Z" });
  expect(html).not.toMatch(/Oatsworth|Dale|Why visitors left/i);
  expect(html).toContain("Rival C");
  expect(packages()).toHaveLength(3);
});
