// @vitest-environment happy-dom
// "Test again" on a project's page: New test opens with what was tested last, already filled in. Nothing here reaches the cloud.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const went = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => went.to.push(to), replace: () => {} }), usePathname: () => "/app", useSearchParams: () => new URLSearchParams() }));
const { draw, clear, said, find, click, all } = await import("./dom.fixture");
const { server, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call"), { blank, draft } = await import("./app"), { toRepeat } = await import("./test-again");
const example = ((await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: import("@climbos/engine").Run }).run;

/** Until New test opens or a message is there. Its parts load when they are asked for, which can take a second here. */
const done = async () => { for (let i = 0; i < 100 && !went.to.length && !/can’t be|went wrong|gone/.test(said()); i++) await wait(50); };
const KEY = "~k3f9a2m7q1xz", row = (uuid: string, more: object = {}) => ({ uuid, pair: null, other: null, status: "finished", date: Date.UTC(2026, 11, 28), score: 79, kind: "full", visitors: 5, done: 5, relation: null, retest: false, condition: null, battle: false, siteAs: null, copy: false, headline: null, study: null, audience: null, audienceSet: null, subject: null, title: null, name: null, short: null, uuids: [uuid], mine: true, page: null, ...more });
const setup = (more: object = {}) => ({ ...example.setup, url: "https://folevi.com/pricing", mode: "task", task: "Find what sharing costs", devices: ["phone"], ...more });
let n = 0;
const open = async (tests: object[], setups: Record<string, object>, { host = "folevi.com", project = null as string | null, role = "member" } = {}) => {
  server.answer = (fn, a) => (fn === "projects.tests" ? { host, project, about: null, competitor: false, pinned: false, folder: null, archived: false, tests, audiences: [], move: null, more: false } : fn === "runs.get" ? (() => { const s = setups[(a as unknown as { uuid: string }).uuid]; if (!s) throw new Error("gone"); return { uuid: (a as unknown as { uuid: string }).uuid, host, relation: null, side: 0, place: "cloud", status: "finished", body: JSON.stringify({ ...example, setup: s, visits: [] }), visits: [] }; })() : ["projects.list", "problems.list"].includes(fn) ? [] : null);
  refresh("projects.tests", "projects.list", "problems.list");
  const { Project } = await import("./projects");
  await draw(<Team team={`again${++n}`} role={role as never}><Project host={host} /></Team>); await wait(80);
};
beforeEach(() => { server.asked = []; went.to = []; draft.now = blank(); });
afterEach(clear);

test("Test again opens New test with the page, the goal and the people of the last test", async () => {
  await open([row("t2"), row("t1")], { t2: setup() });
  expect(all("button").map((b) => b.textContent)).toContain("Test again"); await click("button", "Test again"); await done();
  expect(went.to).toEqual(["/app/new"]); expect(draft.now).toMatchObject({ address: "https://folevi.com/pricing", mode: "task", task: "Find what sharing costs", devices: ["phone"], count: example.setup.personas.length });
  // The visits of the old test can be many, and none is needed.
  expect(askedFor("runs.get")).toHaveLength(1); expect((askedFor("runs.get")[0] as { since: number }).since).toBeGreaterThan(Date.now());
});
test("something that isn't a website comes back with its words, in its own project", async () => {
  const subject = { type: "coldEmail", title: "A short hello", text: "Hi Ann, could we talk?", files: [], fields: { from: "Sam" } };
  await open([row("m1", { subject: "coldEmail", title: "A short hello" })], { m1: setup({ url: "", subject }) }, { host: KEY, project: "Job search" });
  await click("button", "Test again"); await done();
  expect(draft.now).toMatchObject({ project: KEY, address: "", type: "coldEmail", again: "m1", subject: { type: "coldEmail", title: "A short hello", text: "Hi Ann, could we talk?" } });
});
test("a test with several audiences is repeated with all of them", async () => {
  const part = (uuid: string, set: string) => row(uuid, { study: "s1", audience: set, audienceSet: set });
  await open([part("b", "buyers"), part("a", "parents"), row("old")], { a: setup(), b: setup() });
  await click("button", "Test again"); await done();
  expect(draft.now).toMatchObject({ address: "https://folevi.com/pricing", sets: ["parents", "buyers"] });
});
test("the newest finished test is repeated, never the check of one problem", () => {
  const pick = (...rows: object[]) => toRepeat(rows as never).map((t) => t.uuid);
  expect(pick(row("now", { status: "running" }), row("one", { retest: true }), row("full"), row("older"))).toEqual(["full"]);
  expect(pick(row("broke", { status: "failed" }))).toEqual(["broke"]); expect(pick(row("one", { retest: true }))).toEqual(["one"]);
});
test("when the last test can't be read it says so and stays here", async () => {
  await open([row("t2")], {}); await click("button", "Test again"); await done();
  expect(went.to).toEqual([]); expect(said()).toMatch(/gone/);
});
test("someone who only reads gets no Test again", async () => { await open([row("t2")], {}, { role: "viewer" }); expect(all("button").map((b) => b.textContent)).not.toContain("Test again"); });
