// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(""), usePathname: () => "/app/problems" }));
const { draw, clear, said, all, find, click } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { Problems } = await import("./problems-page");

const p = (key: string, title: string, more: object = {}) => ({ key, title, host: "folevi.com", state: "open", severity: "critical", area: "navigation", fix: "Link the app", run: "r", finding: "F1", owner: null, last: 1, first: 1, times: 1, missed: 0, changed: null, due: null, back: false, joined: [], ...more });
const dead = p("a/F1", "App Store button leads to a dead page"), missing = p("b/F1", "App Store button leads to a missing page"), hero = p("c/F2", "Hero says only 'notes'", { severity: "high", area: "clarity" }), away = p("d/F1", "App Store button is broken", { host: "other.com", severity: "low" });
const show = async (list: object[], role = "member") => { server.answer = (fn) => (fn === "problems.list" ? list : fn === "projects.list" ? [] : null); refresh("problems.list", "projects.list"); await draw(<Team role={role}><Problems /></Team>); await wait(); };
beforeEach(() => { server.asked = []; localStorage.clear(); });
afterEach(clear);

test("a problem is joined to another of its website, the likeliest offered first", async () => {
  await show([dead, missing, hero, away]);
  await click("button", "Same as…"); await wait();
  expect(all("radio").map((r) => r.textContent)).toEqual([expect.stringMatching(/missing page.*Sounds the same/), expect.stringMatching(/^Hero says only/)]);
  expect((find("button", "Join them") as HTMLButtonElement).disabled).toBe(true);
  await click("radio", /missing page/); await click("button", "Join them"); await wait();
  expect(askedFor("problems.join")).toEqual([expect.objectContaining({ key: "a/F1", into: "b/F1" })]);
  expect(said()).not.toContain("The same as which problem?");
});
test("what was joined is listed, and can be separated", async () => {
  await show([{ ...dead, times: 2, joined: [{ key: "b/F1", title: "App Store button leads to a missing page", run: "r2", finding: "F1" }] }, hero]);
  expect(said()).toContain("1 problem joined with it"); await click("button", /^Separate/); await wait();
  expect(askedFor("problems.separate")).toEqual([expect.objectContaining({ key: "b/F1" })]);
});
test("a row that sounds like another one says so before it is opened", async () => {
  await show([hero, dead, missing, p("e/F3", "Prices are hard to find", { severity: "low", area: "pricing" })]);
  expect(all("button").filter((b) => b.dataset.entry && b.textContent!.includes("Sounds the same as another one here")).map((b) => b.dataset.entry)).toEqual(["a/F1", "b/F1"]);
  expect(all("button").filter((b) => b.textContent === "Same as…")).toHaveLength(1);
});
test("a refusal is said and the question stays open", async () => {
  await show([dead, missing]); await click("button", "Same as…"); await wait(); await click("radio", /missing/);
  const was = server.answer; server.answer = (fn, a) => (fn === "problems.join" ? refuse("Only problems of the same website can be joined.", "invalid") : was(fn, a));
  await click("button", "Join them"); await wait(); expect(said()).toContain("Only problems of the same website"); expect(said()).toContain("The same as which problem?");
});
test("it isn't offered to a viewer, nor for the only problem of a website", async () => {
  await show([dead, missing], "viewer"); expect(find("button", "Same as…")).toBeUndefined(); await clear();
  await show([dead, away]); expect(find("button", "Same as…")).toBeUndefined();
});

const rows = () => all("button").flatMap((b) => (b.dataset.entry ? [b.dataset.entry] : []));
const project = (host: string, more: object = {}) => ({ host, project: null, archived: false, competitor: false, problems: 1, report: null, latest: { subject: null }, ...more });
const showWith = async (list: object[], projects: object[]) => { history.replaceState(null, "", "/app/problems"); server.answer = (fn) => (fn === "problems.list" ? list : fn === "projects.list" ? projects : null); refresh("problems.list", "projects.list"); await draw(<Team><Problems /></Team>); await wait(); };
test("the worst is open from the start, and marking it as fixed brings the next one in its place", async () => {
  let list = [hero, dead, away]; await showWith(list, [project("folevi.com"), project("other.com")]);
  expect(rows()).toEqual(["a/F1", "c/F2", "d/F1"]); expect(document.querySelector("article h2")!.textContent).toBe(dead.title); expect(document.querySelector("article")!.textContent).toContain("Link the app");
  await act(async () => document.querySelector<HTMLElement>("[data-entry='c/F2']")!.click()); expect(document.querySelector("article h2")!.textContent).toBe(hero.title); expect(location.hash).toBe("#c%2FF2");
  list = [dead, away]; const was = server.answer; server.answer = (fn, a) => (fn === "problems.list" ? list : was(fn, a));
  await click("button", "Mark as fixed"); await wait(); expect(askedFor("problems.mark")).toEqual([expect.objectContaining({ key: "c/F2", fixed: true })]);
  expect(document.querySelector("article h2")!.textContent).toBe(away.title); expect(said()).toContain("is marked as fixed"); expect(find("button", "Undo")).toBeTruthy();
});
test("problems of an archived project and of a competitor stand apart, and aren't counted as open", async () => {
  await showWith([dead, hero, away, p("f/F1", "Their prices are hidden", { host: "rival.com" })], [project("folevi.com"), project("other.com", { archived: true }), project("rival.com", { competitor: true })]);
  expect(find("button", "Open 2")).toBeTruthy(); expect(rows()).toEqual(["a/F1", "c/F2"]);
  await click("button", "Archived and competitors 2"); expect(rows().sort()).toEqual(["d/F1", "f/F1"]);
});
test("a list longer than a screen is drawn a part at a time", async () => {
  await showWith(Array.from({ length: 130 }, (_, i) => p(`x${i}`, `Problem number ${i}`)), [project("folevi.com")]);
  expect(rows()).toHaveLength(100); expect(said()).toContain("1 of 130"); await click("button", "Show 30 more"); expect(rows()).toHaveLength(130);
});
