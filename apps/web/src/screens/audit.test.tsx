// @vitest-environment happy-dom
// Faults found in the audit of 23 December 2026, each as the person met it.
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

const me = (role = "member", more: object = {}) => ({ stage: "full", id: "u1", name: "Ann", email: "ann@example.com", picture: null, staff: false, platformOwner: false, openSignUp: false, team: "t1", invites: [], teams: [{ id: "t1", name: "One", role, logo: null }, { id: "t2", name: "Two", role: "member", logo: null }], ...more }) as never;
const site = (host: string, more: object = {}) => ({ host, pinned: false, archived: false, running: false, competitor: false, latest: { uuid: "x", date: 1, status: "finished", relation: null, other: null, title: null, subject: null, page: null, headline: null, done: 3, visitors: 3 }, tests: 2, grade: 80, problems: 1, trend: [], move: null, report: null, nextAt: null, more: false, icon: null, ...more });
const press = (keys: KeyboardEventInit) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...keys })); });

test("a team that can’t be opened says why, and an invitation names the role", async () => {
  const { Shell } = await import("./shell"), person = me("member", { invites: [{ id: "i1", team: "Three", role: "viewer" }] });
  server.answer = (fn) => (fn === "auth.me" ? person : fn === "auth.chooseTeam" ? refuse("You left that team.") : fn === "projects.list" ? [] : fn === "credits.balance" ? { balance: 0 } : null);
  await draw(<Shell first={person}><p>Page</p></Shell>); await wait();
  expect(said()).toContain("You’re invited to Three as a viewer.");
  await pick(/One/, "Two"); await wait();
  expect(said()).toContain("You left that team.");
});

test("the menu on a phone closes on the page that is already open", async () => {
  const { Shell } = await import("./shell"), person = me();
  server.answer = (fn) => (fn === "auth.me" ? person : fn === "projects.list" ? [] : null);
  await draw(<Shell first={person}><p>Page</p></Shell>); await click("button", "Menu"); await wait();
  const link = document.querySelector<HTMLElement>('[role=dialog] a[href="/app"]')!; link.addEventListener("click", (e) => e.preventDefault());
  await act(async () => link.click()); await wait(400);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

test("a test being prepared stays in its own team", async () => {
  const { draft, draftFor, blank } = await import("./app");
  draftFor("t1" as never); draft.now = { ...blank(), address: "https://a.com" };
  expect(draftFor("t1" as never)).toBe(false); expect(draft.now.address).toBe("https://a.com");
  expect(draftFor("t2" as never)).toBe(true); expect(draft.now.address).toBe("");
});

test("a message the assistant couldn’t take comes back to the box", async () => {
  const { Assistant } = await import("./assistant"), answer = later<null>();
  Element.prototype.scrollIntoView ??= () => {};
  server.answer = (fn) => (fn === "assistant.say" ? answer.promise.then(() => refuse("The assistant is busy.")) : []);
  await draw(<Team><Assistant /></Team>); await click("button", "Open the assistant"); await click("button", "What should I fix first?");
  expect(find("button", "New chat")).toHaveProperty("disabled", true);
  await answer.give(null); await wait();
  expect(said()).toContain("The assistant is busy.");
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("What should I fix first?");
});

const open = (key: string, more: object = {}) => ({ key, host: "a.com", title: `Problem ${key}`, area: "trust", severity: "high", fix: `Fix ${key}`, first: 1, last: 1, times: 1, run: "r1", finding: "F1", state: "open", how: null, back: false, missed: 0, owner: null, due: null, ...more });
test("Home: a problem marked as fixed leaves the list and can be put back", async () => {
  const { Home } = await import("./home"), fixed = new Set<string>();
  server.answer = (fn, args) => (fn === "projects.list" ? [site("a.com", { problems: 2 - fixed.size })] : fn === "problems.list" ? [open("one", { severity: "critical" }), open("two")].map((p) => (fixed.has(p.key) ? { ...p, state: "fixed" } : p)) : fn === "problems.mark" ? void (args["fixed"] ? fixed.add(args["key"]) : fixed.delete(args["key"])) : null);
  refresh("projects.list", "problems.list");
  await draw(<Team team="home1"><Home /></Team>); await wait(60);
  expect(said().indexOf("Problem one")).toBeLessThan(said().indexOf("Problem two")); expect(said()).toContain("2 open problems on a.com");
  await click("button", "Mark as fixed"); await wait(80);
  expect(askedFor("problems.mark")[0]).toMatchObject({ key: "one", fixed: true }); expect(said()).toContain("“Problem one” is marked as fixed.");
  await click("button", "Undo"); await wait(80);
  expect(askedFor("problems.mark")[1]).toMatchObject({ key: "one", fixed: false }); expect(said()).not.toContain("is marked as fixed.");
});
test("Home: a viewer can copy a fix, not mark it, and a calm team is told so", async () => {
  const { Home } = await import("./home");
  server.answer = (fn) => (fn === "projects.list" ? [site("a.com")] : fn === "problems.list" ? [open("one")] : null); refresh("projects.list", "problems.list");
  await draw(<Team role="viewer" team="home2"><Home /></Team>); await wait(60);
  expect(find("button", "Copy the fix")).toBeTruthy(); expect(find("button", "Mark as fixed")).toBeUndefined(); await clear();
  server.answer = (fn) => (fn === "projects.list" ? [site("a.com", { problems: 0 })] : fn === "problems.list" ? [] : null); refresh("projects.list", "problems.list");
  await draw(<Team team="home3"><Home /></Team>); await wait(60);
  expect(said()).toContain("Nothing needs you right now");
});

test("viewers can open projects, not change them", async () => {
  const { Projects } = await import("./projects"), { SmartFind } = await import("./find"); server.answer = (fn) => (fn === "projects.list" ? [site("a.com")] : null); refresh("projects.list");
  await draw(<Team role="viewer"><Projects /><SmartFind value="price" onChange={() => {}} /></Team>); await wait();
  expect(said()).toContain("a.com"); expect(said()).not.toContain("New test"); expect(said()).not.toContain("Ask about");
  expect(find("checkbox", /./)).toBeUndefined();
  await pick("More for a.com", "Open");
  expect(find("menuitem", "Delete…")).toBeUndefined();
});

test("a project that couldn’t be pinned says why", async () => {
  const { Projects } = await import("./projects");
  server.answer = (fn) => (fn === "projects.list" ? [site("a.com")] : fn === "projects.set" ? refuse("Try that again later.") : null); refresh("projects.list");
  await draw(<Team><Projects /></Team>); await wait(); await pick("More for a.com", "Pin to top"); await wait();
  expect(said()).toContain("Try that again later.");
});

test("the most schedules can cost counts every audience, rounded up", async () => {
  const { Schedules } = await import("./schedules"), { DOLLAR } = await import("@/lib/format");
  const s = { id: "s", host: "a.com", url: "", every: "month", on: true, nextAt: 9e12, lastAt: null, visitors: 5, limit: 2.4 * DOLLAR, most: 7.2 * DOLLAR, kind: "full", drop: 10, folder: null, audiences: ["A", "B", "C"], by: "Ann", grades: [], problem: null, hook: "" };
  server.answer = (fn) => (fn === "schedules.list" ? [s] : fn === "watches.list" ? [] : null);
  await draw(<Team role="viewer"><Schedules /></Team>); await wait();
  expect(said()).toContain("at most 800 credits a month");
  expect(document.querySelector('input[aria-label="Points the grade drops"]')).toBeNull();
});

test("the sign-in window can be left with the keyboard, and saved again after a failed save", async () => {
  const { SignInWindow } = await import("./window"); let saves = 0, looks = 0;
  server.answer = (fn) => (fn === "window.open" ? { id: "w" } : fn === "window.look" ? (looks++ ? new Promise((r) => setTimeout(() => r({ picture: null, seen: "1", url: "https://a.com/", title: "A", loading: false }), 20)) : { picture: "AAAA", seen: "1", url: "https://a.com/", title: "A", loading: false }) : fn === "window.keep" ? (saves++ ? null : refuse("That didn’t save.")) : null);
  let closed = false; await draw(<Team><SignInWindow address="https://a.com" host="a.com" onClose={() => { closed = true; }} /></Team>); await wait(60);
  await act(async () => document.querySelector("textarea")!.focus()); expect(said()).toContain("Press Control and Enter");
  await press({ key: "Enter", ctrlKey: true });
  expect(document.activeElement?.textContent).toBe("Save sign-in");
  await click("button", "Save sign-in"); await wait(); expect(said()).toContain("That didn’t save.");
  const before = looks; await wait(80); expect(looks).toBeGreaterThan(before);
  await click("button", "Save sign-in"); await wait(); expect(closed).toBe(true);
  await clear(); expect(askedFor("window.close")).toEqual([]);
});

const team = (more: object = {}) => ({ name: "One", owner: "u1", pays: "credit", balance: 0, people: [{ id: "u1", name: "Ann", email: "ann@example.com", role: "owner", you: true, picture: null }], invites: [], picture: null, branding: { on: true, company: "Studio", color: "#112233", website: "", footer: "" }, domain: null, customKey: { allowed: false }, ...more });
test("branding saves the rest while the color isn’t finished", async () => {
  const { Settings } = await import("./settings"); server.answer = (fn) => (fn === "teams.get" ? team() : null); refresh("teams.get");
  await draw(<Team role="owner"><Settings section="branding" /></Team>); await wait();
  await type("Color", "#11"); await type("Website", "example.com"); expect(said()).toContain("Use # and six"); await wait(700);
  expect(askedFor("teams.setBranding").at(-1)).toMatchObject({ website: "https://example.com", color: "#112233" });
});
test("the owner’s own row has no empty menu", async () => {
  const { Settings } = await import("./settings"); server.answer = (fn) => (fn === "teams.get" ? team() : fn === "teams.history" ? [] : null); refresh("teams.get");
  await draw(<Team role="owner"><Settings section="team" /></Team>); await wait();
  expect(said()).toContain("(you)"); expect(find("button", "More for Ann")).toBeUndefined();
});
test("credit from an old purchase isn’t taken for the new one", async () => {
  const { Settings } = await import("./settings"); place.search = "paid";
  const credit = { balance: 5, held: 0, packs: [{ price: 10, credits: 1000 }, { price: 30, credits: 3300 }], buying: false, entries: [{ id: "e", kind: "purchase", amount: 5, at: 1 }], topUp: null };
  server.answer = (fn) => (fn === "teams.get" ? team() : fn === "credits.history" ? credit : fn === "spending.list" ? refuse("Not now.") : []); refresh("teams.get");
  await draw(<Team role="owner"><p>x</p></Team>); const { useData: read } = await import("@/lib/call");
  const Warm = () => { read("credits.history", { team: "t1" } as never); return null; }; await draw(<Team role="owner"><Warm /></Team>); await wait();
  const seen: string[] = [], watch = new MutationObserver(() => seen.push(said())); watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  await draw(<Team role="owner"><Settings section="credits" /></Team>); await wait(); watch.disconnect();
  expect(said()).toContain("Waiting for the payment"); expect(seen.join()).not.toContain("Your credits are here");
});

test("a filter that hides every problem says so, and can be cleared", async () => {
  const { Problems } = await import("./problems");
  const p = { key: "k", host: "a.com", state: "open", severity: "high", area: "copy", title: "Hard to read", run: "r", finding: "f", owner: "u2", last: 1, first: 1, seen: 1, tests: 1, history: [], changed: 1, due: null };
  server.answer = (fn) => (fn === "problems.list" ? [p] : fn === "teams.get" ? team({ people: [{ id: "u1", you: true, name: "Ann" }, { id: "u2", you: false, name: "Bob" }] }) : null); refresh("teams.get");
  await draw(<Team><Problems /></Team>); await wait();
  const menu = find("combobox", /Anyone|Owner/)!; await act(async () => { for (const e of ["pointerdown", "mousedown", "pointerup", "mouseup"]) menu.dispatchEvent(new MouseEvent(e, { bubbles: true })); menu.click(); }); await wait(60);
  await act(async () => find("option", "Mine")!.click()); await wait(60);
  expect(said()).toContain("No problem matches"); expect(said()).not.toContain("marked as fixed");
  await click("button", "Clear filters"); await wait(); expect(said()).toContain("Hard to read");
});

test("a comparison that couldn’t load doesn’t claim it was deleted", async () => {
  const { Pair } = await import("./pair"); server.answer = () => refuse("climbOS had a problem.", "server");
  await draw(<Team team="t9"><Pair id="p" /></Team>); await wait();
  expect(said()).toContain("climbOS had a problem."); expect(said()).not.toContain("deleted");
});

test("setting up the authenticator can be tried again", async () => {
  const { SignIn } = await import("./sign-in"); let n = 0;
  server.answer = (fn) => (fn === "auth.me" ? { stage: "setup", needsName: false } : fn === "auth.beginTotp" ? (n++ ? { secret: "ABCD", uri: "otpauth://totp/x?secret=ABCD" } : refuse("Try later.", "server")) : null);
  await draw(<SignIn next="/app" isNew={false} start={{ stage: "setup", email: "a@example.com", needsName: false }} />); await wait();
  expect(said()).toContain("Try later."); await click("button", "Try again"); await wait();
  expect(find("img", "QR code for your authenticator app")).toBeDefined();
});

test("a real rate is typed before it can be added", async () => {
  const { RealResults } = await import("./real-results"); let added: unknown;
  server.answer = (fn, a) => { if (fn === "outcomes.add") added = a; return fn === "outcomes.forRun" ? { subject: "website", sides: 0, side: 0, outcomes: [], grade: null, signals: {}, canRemoveAny: false } : null; };
  await draw(<Team><RealResults uuid="r" pair={null} /></Team>); await wait();
  expect(find("button", "Add result")).toHaveProperty("disabled", true);
  await type("Rate in percent", "1,5"); await click("button", "Add result"); await wait();
  expect(added).toMatchObject({ value: 1.5 });
});

test("a question typed while a visitor answers is kept, and one that failed comes back", async () => {
  const { Ask } = await import("./after"), first = later<null>(); let n = 0;
  server.answer = (fn) => (fn === "visitor.ask" ? (n++ ? refuse("Out of reach.", "server") : first.promise) : []);
  const visit = { id: "v1", status: { finished: {} }, interview: {}, persona: person("Ann"), leaveReason: "done", steps: [] } as never;
  const { isComplete } = await import("@climbos/engine"); expect(isComplete(visit)).toBe(true);
  await draw(<Team><Ask id="r" visit={visit} /></Team>); await wait(); const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Question for Ann"]')!.value;
  await type("Question for Ann", "One?"); await click("button", "Ask"); expect(field()).toBe("");
  await type("Question for Ann", "Two?"); await first.give(null); await wait(); expect(field()).toBe("Two?");
  await click("button", "Ask"); await wait(); expect(said()).toContain("Out of reach."); expect(field()).toBe("Two?");
});

test("one project isn’t “1 projects”, and nothing uses the browser’s own tooltip", async () => {
  const { Dashboard } = await import("./projects-dashboard"); await draw(<Team><Dashboard sites={[site("a.com", { trend: [80, 81] })] as never} /></Team>);
  expect(said()).toContain("Across 1 project"); expect(document.querySelector("[title]")).toBeNull();
});

test("a weighting that wasn’t saved goes back, with the reason", async () => {
  const { StudyReport } = await import("./study");
  const study = { uuid: "s2", host: "a.com", weight: "equal", createdAt: 1, matching: [], matchingFailed: false, audiences: ["A", "B"].map((n) => ({ name: n, set: n, run: n, test: { status: "finished", visitors: 3, done: 3, chat: null, stage: null } })) };
  server.answer = (fn) => (fn === "runs.get" ? { body: JSON.stringify(run("A")), visits: [], date: 1 } : fn === "studies.get" ? study : fn === "runs.list" ? [] : fn === "studies.setWeight" ? refuse("Try later.") : null);
  await draw(<Team><StudyReport id="s2" /></Team>); await wait(80);
  const menu = find("combobox", /Weighting|counts the same/)!; await act(async () => { for (const e of ["pointerdown", "mousedown", "pointerup", "mouseup"]) menu.dispatchEvent(new MouseEvent(e, { bubbles: true })); menu.click(); }); await wait(60);
  await act(async () => find("option", "By number of visitors")!.click()); await wait(60);
  expect(said()).toContain("The weighting wasn’t saved. Try later."); expect(find("combobox", /Weighting|counts the same/)!.textContent).toContain("Each audience counts the same");
});

test("viewers see kept searches, and no question is asked for them", async () => {
  const { SearchPage } = await import("./search"); server.answer = (fn) => (fn === "savedSearches.list" ? [{ id: "k", query: "price", lastAt: null, news: 0 }] : []);
  await draw(<Team role="viewer"><SearchPage q="who left" /></Team>); await wait();
  expect(said()).toContain("Kept searches"); expect(askedFor("search.plan")).toEqual([]);
});

test("leaving the replay while it records downloads nothing", async () => {
  const { Player } = await import("./visitor-player"), saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}); let stopped = 0;
  vi.stubGlobal("MediaRecorder", class { static isTypeSupported = () => true; ondataavailable?: ((e: object) => void) | null; onstop?: (() => void) | null; start() {} stop() { stopped++; this.ondataavailable?.({ data: new Blob(["x"]) }); this.onstop?.(); } });
  HTMLCanvasElement.prototype.captureStream = () => ({}) as MediaStream; vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  const frame = { uuid: "r", step: { screenshot: "", act: { comment: "Looking" }, action: {} } } as never;
  await draw(<Team><Player frames={[frame]} name="Ann" /></Team>); await wait(); await click("button", /Record|Download|Save|video/i);
  await clear(); expect(stopped).toBe(1); expect(saved).not.toHaveBeenCalled();
});

describe("what the browser walk found", () => {
  test("white never sits on a color that is light in dark mode", async () => {
    const { readdirSync, readFileSync } = await import("node:fs"), bad: string[] = [];
    for (const dir of ["src/screens", "src/ui"]) for (const f of readdirSync(dir)) if (f.endsWith(".tsx") && !f.includes(".test."))
      for (const l of readFileSync(`${dir}/${f}`, "utf8").split("\n")) if (/bg-(sage|red|leaf|amber)\b[^"]*\btext-white\b/.test(l)) bad.push(f);
    expect(bad).toEqual([]);
  });

  test("words people read aren’t in the grey meant for icons", async () => {
    const { Projects } = await import("./projects"), { Dashboard } = await import("./projects-dashboard"), quiet = site("a.com", { problems: 0, grade: null });
    server.answer = (fn) => (fn === "projects.list" ? [quiet] : null); refresh("projects.list");
    await draw(<Team><Projects /><Dashboard sites={[quiet] as never} /></Team>); await wait();
    const grey = [...document.querySelectorAll(".text-fg-3")].map((e) => e.textContent!.trim()).filter((t) => /\w/.test(t));
    expect(said()).toContain("No problems"); expect(said()).toContain("Not scheduled"); expect(grey).toEqual([]);
  });

  test("the live figures are a list a screen reader can read", async () => {
    const { Counters } = await import("./live"); await draw(<Team><Counters run={run("A") as never} /></Team>);
    const terms = [...document.querySelectorAll("dt")]; expect(terms).toHaveLength(5);
    for (const dt of terms) { expect(dt.parentElement!.parentElement!.tagName).toBe("DL"); expect(dt.nextElementSibling!.tagName).toBe("DD"); }
  });

  test("a chart’s own title is under the page’s, not a second one", async () => {
    const { Chart } = await import("./report"); await draw(<Chart html="<h1>What we found</h1>" />);
    expect(document.querySelector("h1:not([aria-level='2'])")).toBeNull(); expect(said()).toContain("What we found");
  });

  test("on a phone the authenticator app opens from the page", async () => {
    const { Authenticator } = await import("./sign-in"); await draw(<Authenticator secret="ABCDEFGH" uri="otpauth://totp/x?secret=ABCDEFGH" />);
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent === "Open your authenticator app")!;
    expect(link.getAttribute("href")).toBe("otpauth://totp/x?secret=ABCDEFGH"); expect(link.className).toContain("md:hidden");
    expect(link.compareDocumentPosition(find("img", /QR code/)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click("button", /Type a key/); expect(said()).toContain("ABCD EFGH");
  });

  test("the project list is asked for often only while something runs", async () => {
    const { whileRunning } = await import("@/lib/call");
    expect(whileRunning([{ running: true }])).toBe(6000); expect(whileRunning([{ running: false }])).toBe(30_000);
    const { useData: read } = await import("@/lib/call"); let running = true, asked = 0;
    server.answer = () => { asked++; return [site("a.com", { running })]; };
    const Poll = () => { read("projects.list", { team: "poll" } as never, (d) => ((d as { running: boolean }[] | undefined)?.[0]?.running === false ? 100_000 : 20)); return null; };
    await draw(<Poll />); await wait(90); expect(asked).toBeGreaterThan(2);
    running = false; await wait(50); const then = asked; await wait(90); expect(asked).toBe(then);
  });

  test("links inside sentences are underlined", async () => {
    const { ButtonLinkText } = await import("./report"); await draw(<p>Add your logo in <ButtonLinkText href="/x">Branding</ButtonLinkText></p>);
    expect(document.querySelector("a")!.className.split(" ")).toContain("underline");
  });
});
