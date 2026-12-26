// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(""), usePathname: () => "/app/problems" }));
const { draw, clear, said, all, find, click } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { Problems } = await import("./problems");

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
test("a row that sounds like another one offers it without being opened first, and any other row once it is", async () => {
  await show([hero, dead, missing, p("e/F3", "Prices are hard to find", { severity: "low", area: "pricing" })]);
  // The worst is open from the start. The other copy offers it as it is, and the rest don't.
  expect(all("button").filter((b) => b.textContent === "Same as…")).toHaveLength(2);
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
