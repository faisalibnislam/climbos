// @vitest-environment happy-dom
// Faults found in the audit of 23 December 2026, each as the person met it.
import { act, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const place = { search: "", path: "/app", pushed: [] as string[] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => place.pushed.push(to), replace: () => {} }), useSearchParams: () => new URLSearchParams(place.search), usePathname: () => place.path }));
const { draw, clear, said, find, click, later, type } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team, pick, person } = await import("./audit.fixture");
const { refresh, useData, call } = await import("@/lib/call");
const { readNumber } = await import("@/ui/kit");

beforeEach(() => { place.search = ""; place.path = "/app"; place.pushed = []; server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);
const run = (id: string) => ({ id, setup: { url: "https://a.com/", personas: [], devices: "mixed", mode: "motivation", task: "", visitorModel: "claude-sonnet-5-6" }, visits: [], status: "finished", analysis: null });

test("typing an email address keeps the cursor in it", async () => {
  const { SignIn } = await import("./sign-in");
  await draw(<SignIn next="/app" isNew={false} start={null} />);
  await type("Email", "a");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Email");
});

test("Compare opens when the last test has no grade, and offers it", async () => {
  const { CompareTab } = await import("./compare-extra");
  const row = (uuid: string, date: number, score: number | null) => ({ uuid, date, score, host: "a.com", status: "finished", kind: "full", relation: null, retest: false, retestOf: null, condition: null, audience: null, subject: null, study: null, schedule: null, watch: null });
  const list = [row("me", 9e12, 70), row("n1", 8e12, null), row("g1", 7e12, 50), row("g2", 6e12, 40)];
  server.answer = (fn) => fn === "projects.tests" ? { tests: list } : fn === "runs.list" ? list : fn === "insights.site" ? { notes: [] } : fn === "runs.get" ? { body: JSON.stringify(run("n1")), visits: [], date: 8e12 } : null;
  await draw(<Team><CompareTab run={run("me") as never} info={list[0] as never} testAgain={() => {}} /></Team>); await wait(); await wait();
  expect(said()).toContain("Compare with");
  expect(said()).toContain("the last test");
});

test("a late old answer doesn’t replace the new one", async () => {
  const first = later<string>(), second = later<string>(); let n = 0; server.answer = () => (n++ ? second.promise : first.promise);
  const Show = () => <p>{String(useData("digest.of" as never, {} as never).data)}</p>;
  await draw(<Show />); await act(async () => refresh("digest.of" as never));
  await second.give("new"); await wait(); await first.give("old"); await wait();
  expect(said()).toBe("new");
});

test("a project that couldn’t be deleted says why", async () => {
  const { DeleteConfirm } = await import("./projects"), answer = later<null>();
  server.answer = (fn) => (fn === "projects.remove" ? answer.promise.then(() => refuse("A test is still running.")) : []);
  const Page = () => { const [open, setOpen] = useState(true); return open ? <DeleteConfirm hosts={["a.com"]} tests={2} onClose={() => setOpen(false)} /> : null; };
  await draw(<Team><Page /></Team>); await click("button", "Delete");
  expect(find("button", "Delete")).toHaveProperty("disabled", true);
  await answer.give(null); await wait();
  expect(said()).toContain("A test is still running.");
  server.answer = () => null; await click("button", "Delete"); await wait();
  expect(said()).toBe("");
});

const group = (people: string[]) => [{ id: "mine", name: "Mine", about: "", people: JSON.stringify(people.map(person)), hidden: false }];
test("people deleted one after the other all stay deleted, and a teammate’s stay", async () => {
  const { Visitors } = await import("./visitors"); place.search = "set=mine";
  let now = ["Ann", "Bob", "Cat"]; const saves = [later<null>(), later<null>()]; let n = 0;
  server.answer = async (fn, a) => {
    if (fn === "runs.sets") return group(now);
    if (fn !== "people.save") return null;
    const names = (a.people as { name: string }[]).map((p) => p.name); const mine = n++; await saves[mine]!.promise; now = mine ? names : [...names, "Dan"]; return null; // a teammate adds Dan in between
  };
  await draw(<Team><Visitors /></Team>); await wait();
  await pick("More for Ann", "Delete…"); await click("button", "Delete");
  await pick("More for Bob", "Delete…"); await click("button", "Delete"); await wait();
  await saves[0]!.give(null); await wait(); await saves[1]!.give(null); await wait();
  expect(askedFor("people.save").map((a) => (a.people as { name: string }[]).map((p) => p.name).join("+"))).toEqual(["Bob+Cat", "Cat+Dan"]);
});

test("viewers aren’t offered what they can’t do to people", async () => {
  const { Visitors } = await import("./visitors"); place.search = "set=mine";
  server.answer = (fn) => (fn === "runs.sets" ? group([]) : null);
  refresh("runs.sets"); await draw(<Team role="viewer"><Visitors /></Team>); await wait();
  expect(said()).toContain("Nobody in this group yet");
  expect([...document.querySelectorAll("button")].filter((b) => /Create people|Add a person/.test(b.textContent!) && !b.disabled)).toEqual([]);
  server.answer = (fn) => (fn === "runs.sets" ? group(["Ann"]) : null); await act(async () => refresh("runs.sets")); await wait();
  await click("button", /baker/); await wait();
  expect(find("button", "Save")).toBeUndefined();
});

test("a combined report opens when two audiences finish at different times", async () => {
  const { StudyReport } = await import("./study"), a = later<unknown>(), b = later<unknown>();
  const study = (second: string) => ({ uuid: "s1", host: "a.com", weight: "equal", createdAt: 1, matching: null, matchingFailed: false, audiences: ["A", "B"].map((n) => ({ name: n, set: n, run: n, test: { status: n === "A" ? "finished" : second, visitors: 3, done: 3, chat: null, stage: null } })) });
  let now = study("running");
  server.answer = (fn, x) => (fn === "runs.get" ? (x.uuid === "A" ? a.promise : b.promise) : fn === "studies.get" ? now : fn === "runs.list" ? [] : null);
  await draw(<Team><StudyReport id="s1" /></Team>); await wait(); now = study("finished"); await act(async () => refresh("studies.get")); await wait();
  const report = (n: string) => ({ body: JSON.stringify(run(n)), visits: [], date: 1 });
  await a.give(report("A")); await b.give(report("B")); await wait(60);
  expect(said()).not.toContain("Opening the reports");
});

test("a comma is a decimal point where it can’t be anything else", () => {
  expect(["1,5", "1.5", "$20", "1,500", "1.234,5", "1,234.5", "0,5", "1,234,567", "", "abc"].map(readNumber)).toEqual([1.5, 1.5, 20, 1500, 1234.5, 1234.5, 0.5, 1234567, null, null]);
});

test("signing in again comes back to the same tab", async () => {
  const go = vi.spyOn(location, "assign").mockImplementation(() => {}); history.replaceState(null, "", "/app/tests/x?tab=findings");
  server.answer = () => refuse("Sign in again.", "signed_out");
  await call("auth.me", {}).catch(() => {});
  expect(go).toHaveBeenCalledWith(`/sign-in?next=${encodeURIComponent("/app/tests/x?tab=findings")}`);
});
