// @vitest-environment happy-dom
// The hill of a finished report, one step of it, and the hill of a running test, as someone uses them.
import { act } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const { draw, clear, said, find, click, all } = await import("./dom.fixture");
const { server, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { reportPieces, BUSY_PAUSE } = await import("@climbos/engine");
const { Report, wholeReport } = await import("./report"), { Live } = await import("./test"), { fixFirst, withoutFixes, twoSentences } = await import("./report-summary"), { stepAsked } = await import("@/lib/climb");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
const base = ((await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run }).run;

for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }
const NAMES = ["Maya Thompson", "Robert Hayes", "Priya Nair", "Carlos Mendoza", "Ingrid Solberg", "Kwame Asante"];
const run = (o: Partial<Run> = {}, reasons = ["satisfied", "confused", "too_expensive", "ran_out_of_patience", "satisfied", "broken"]): Run => ({ ...base, ...o, visits: base.visits.map((v, i) => ({ ...v, persona: { ...v.persona, name: NAMES[i]! }, leaveReason: reasons[i] })) }) as Run;
const info = (o: object = {}) => ({ uuid: "me", host: "shop.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: null, title: null, audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 6, visitors: 6, charged: 4_800_000, limit: 20_000_000, cost: null, held: true, mine: true, detail: true, ...o }) as unknown as Stored;
/** The hill with everyone on it is on the People tab. */
const people = async (r = run(), i = info()) => { history.replaceState(null, "", "/app/tests/me?tab=visitors"); await report(r, i); };
const report = (r = run(), i = info()) => draw(<Team><Report run={r} info={i} testAgain={() => {}} testFully={() => {}} /></Team>);
const hill = () => document.querySelector<HTMLElement>("#where-people-stopped")!, top = () => document.querySelector<HTMLElement>("#result")!, card = () => hill().querySelector<HTMLElement>("section[aria-live]")!;
const key = async (k: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });
// The other tabs have come by the time anybody opens one.
beforeAll(wholeReport);
beforeEach(() => { history.replaceState(null, "", "/app/tests/me"); server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

test("the summary says the verdict once, the grade with its weakest part, four counts and what works", async () => {
  await report(); const page = said();
  expect(document.querySelectorAll(".rf-hero")).toHaveLength(0); expect(document.querySelectorAll("#result")).toHaveLength(1);
  expect(top().textContent).toContain(base.analysis!.headline); expect(top().textContent).toContain(base.analysis!.summary);
  expect(top().textContent).toMatch(/Grade F50 of 100Weakest: accessibility, 38/); expect(document.querySelectorAll("dl[aria-label='In numbers'] > div")).toHaveLength(4);
  for (const x of [...base.analysis!.strengths.flatMap((s) => [s.title, s.detail]), ...base.analysis!.checkWithPeople]) expect(page).toContain(x);
  await click("button", /^Grade F50/); expect(location.search).toBe("?tab=grade");
});
test("where people stopped names who, and opens everyone who ended that way", async () => {
  await report(); expect(hill().textContent).toContain("Left satisfied2"); expect(hill().textContent).toContain("Maya, Ingrid"); expect(hill().textContent).toContain("Nobody");
  await click("button", /^Looked, then left/); expect(location.search).toBe("?at=1"); expect(said()).toContain("Robert Hayes");
});
test("opens with the first who left over a problem, and picking someone shows them", async () => {
  await people();
  expect(card().textContent).toContain("Robert Hayes"); expect(card().textContent).toContain("Left: confused");
  await click("button", "Priya Nair, left: too expensive");
  expect(card().textContent).toContain("Priya Nair"); expect(find("button", "Priya Nair, left: too expensive")!.getAttribute("aria-pressed")).toBe("true");
  await click("button", "Watch the visit");
  expect(location.search).toBe("?tab=visitors&visitor=V03&step=5");
});
test("arrow keys go from person to person, with one stop for Tab", async () => {
  await people(); const all = [...hill().querySelectorAll<HTMLElement>("[data-person]")], start = all.find((e) => e.tabIndex === 0)!;
  expect(all.filter((e) => e.tabIndex === 0)).toHaveLength(1);
  start.focus(); await key("ArrowRight");
  const next = document.activeElement as HTMLElement; expect(next).toBe(all[(all.indexOf(start) + 1) % all.length]);
  expect(card().textContent).toContain(next.getAttribute("aria-label")!.split(",")[0]!);
  await key("Home"); expect(document.activeElement).toBe(all[0]); await key("ArrowLeft"); expect(document.activeElement).toBe(all.at(-1));
});
test("the first three fixes come before where people stopped, worst first, and can be copied", async () => {
  await report(); const fixes = fixFirst(run()), box = document.querySelector("section[aria-label='Fix these first']")!, text = box.textContent!;
  expect(fixes).toHaveLength(3); for (const f of fixes) { expect(text).toContain(f.title); expect(text).toContain(f.recommendation); }
  expect(all("button").filter((b) => b.textContent === "Copy the fix")).toHaveLength(3);
  expect(box.compareDocumentPosition(hill()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click("button", base.analysis!.findings.length > 3 ? `All ${base.analysis!.findings.length} problems` : "See the proof"); expect(location.search).toBe("?tab=findings");
});
test("a quick check doesn't list the same fixes again below, and keeps its notes", () => {
  const quick = reportPieces(run({ setup: { ...base.setup, quick: true } })).summary, out = withoutFixes(quick);
  expect(quick).toContain("Fix these first"); expect(out).not.toContain("Fix these first"); expect(out).not.toContain(base.analysis!.findings[0]!.recommendation); expect(out).toContain("What they made of it");
  expect(out.split("<section").length).toBe(out.split("</section>").length); expect(withoutFixes("<div class=rf></div>")).toBe("<div class=rf></div>");
});
test("a link inside a chart opens the problem it names, in its own tab", async () => {
  history.replaceState(null, "", "/app/tests/me?tab=grade"); await report(); const f = base.analysis!.findings.at(-1)!;
  await act(async () => document.querySelector<HTMLElement>(`.rf a[href="#${f.id}"]`)!.click()); await wait(200);
  expect(location.search + location.hash).toBe(`?tab=findings#${f.id}`); expect(document.querySelector("article")!.textContent).toContain(f.title);
});
test("an address of one problem opens it beside the list, and pressing another one opens that", async () => {
  const [a, b] = base.analysis!.findings; history.replaceState(null, "", `/app/tests/me?tab=findings#${b!.id}`); await report();
  expect(document.querySelector("article")!.textContent).toContain(b!.recommendation);
  await act(async () => document.querySelector<HTMLElement>(`[data-entry="${a!.id}"]`)!.click()); expect(document.querySelector("article")!.textContent).toContain(a!.recommendation); expect(location.hash).toBe(`#${a!.id}`);
});
test("the arrow keys go through the problems, and each opens beside the list", async () => {
  history.replaceState(null, "", "/app/tests/me?tab=findings"); await report(); const rows = [...document.querySelectorAll<HTMLElement>("[data-entry]")];
  expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1); rows[0]!.focus(); await key("ArrowDown");
  expect((document.activeElement as HTMLElement).dataset.entry).toBe(rows[1]!.dataset.entry); expect(document.querySelector("article h2")!.textContent).toBe(base.analysis!.findings.find((f) => f.id === rows[1]!.dataset.entry)!.title);
  await key("End"); await key("ArrowDown"); expect((document.activeElement as HTMLElement).dataset.entry).toBe(rows.at(-1)!.dataset.entry); await key("Home"); await key("ArrowUp"); expect((document.activeElement as HTMLElement).dataset.entry).toBe(rows[0]!.dataset.entry);
});
test("where both don't fit, the list comes first, a problem opens over it, and Back returns to its row", async () => {
  const wide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth") ?? Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!; Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 360 });
  try {
    history.replaceState(null, "", "/app/tests/me?tab=findings"); await report(); expect(document.querySelector("article")).toBeNull();
    const row = document.querySelector<HTMLElement>("[data-entry]")!, id = row.dataset.entry!; await act(async () => row.click());
    expect(document.querySelector("article")).not.toBeNull(); expect(document.querySelector("[data-entry]")).toBeNull(); expect(location.hash).toBe(`#${id}`);
    await click("button", "Problems"); await wait(50); expect(document.querySelector("article")).toBeNull(); expect(location.hash).toBe(""); expect((document.activeElement as HTMLElement).dataset.entry).toBe(id);
  } finally { Object.defineProperty(HTMLElement.prototype, "clientWidth", wide); }
});
test("addresses of the tabs from before open where those parts are now", async () => {
  history.replaceState(null, "", "/app/tests/me?tab=groups"); await report(); expect(said()).toContain("Compare by"); await clear();
  history.replaceState(null, "", "/app/tests/me?tab=technical"); await report(); expect(said()).toContain("Every check"); expect(said()).toContain(base.audit!.checks[0]!.detail);
});
test("one step: its people, their problems with the fix, and the way back", async () => {
  await people(); await click("button", "Everyone who ended this way");
  const at = stepAsked(new URLSearchParams(location.search).get("at"))!; expect(at).not.toBeNull();
  expect(said()).toContain("left over a problem"); expect(said()).toContain("Robert Hayes"); expect(find("button", "Copy the fix")).toBeTruthy();
  await click("button", /^Left satisfied/); expect(location.search).toBe("?tab=visitors&at=2"); expect(said()).not.toContain("Robert Hayes");
  await act(async () => { history.replaceState(null, "", "/app/tests/me"); });
  expect(hill()).toBeTruthy();
});
test("an address with a step opens it, and a wrong one opens the hill", async () => {
  history.replaceState(null, "", "/app/tests/me?at=2"); await report(); expect(said()).toContain("Two left satisfied");
  await click("button", "Back to the report"); expect(location.search).toBe(""); expect(hill()).toBeTruthy();
  for (const x of ["3", "6", "-1", "two", "", null]) expect(stepAsked(x)).toBeNull();
});
test("with one finished visit there is no comparing how visits ended", async () => {
  const r = run(); r.visits = r.visits.slice(0, 1); history.replaceState(null, "", "/app/tests/me?at=1"); await report(r);
  expect(document.querySelectorAll("#result")).toHaveLength(1); expect(hill()).toBeNull(); expect(said()).toContain("Fix these first");
});
test("the same people came before: says who got further, and loads that test once", async () => {
  const old = run({}, ["satisfied", "confused", "too_expensive", "ran_out_of_patience", "bored", "broken"]), row = (uuid: string, date: number) => ({ uuid, date, status: "finished", kind: "full", subject: null, title: null, audienceSet: null, condition: null, visitors: 6 });
  server.answer = (fn) => fn === "projects.tests" ? { tests: [row("me", 9e12), row("old", 8e12)], audiences: [] } : fn === "runs.get" ? { uuid: "old", date: 8e12, body: JSON.stringify({ ...old, visits: [] }), visits: old.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) } : null;
  await people(); expect(askedFor("runs.get")).toHaveLength(0); await wait(800); await wait();
  expect(said()).toContain("1 person got further than last time."); expect(said()).toContain("Ingrid was here");
  await act(async () => { dispatchEvent(new Event("focus")); }); await wait();
  expect(askedFor("runs.get")).toEqual([{ team: "t1", uuid: "old" }]);
});
test("a long summary folds away but stays in the page", () => {
  const s = "One sentence here. A second one here. ".repeat(8).trim(), [a, b] = twoSentences(s);
  expect(a + b).toBe(s); expect(a.trim()).toBe("One sentence here. A second one here."); expect(twoSentences("Short. Text. Here.")).toEqual(["Short. Text. Here.", ""]);
});

const going = (n: number): Run => { const r = run({ analysis: undefined, setup: { ...base.setup, visitorModel: "claude-sonnet-5-6" } }); r.visits = r.visits.map((v, i) => (i < n ? { ...v, status: { browsing: {} }, interview: undefined } : v)) as Run["visits"]; return r; };
const live = (r: Run, o: object = {}, role = "member") => draw(<Team role={role}><Live run={r} info={info({ status: "running", ...o })} again={() => {}} /></Team>);
test("a running test: who is still there, what it cost, and Pause and Stop", async () => {
  server.answer = (fn) => (fn === "ready.of" ? { on: true } : null);
  await live(going(3)); await wait();
  expect(said()).toContain("Three are still looking around"); expect(said()).toContain("3 of 6 have left.");
  expect(said()).toContain("You can close this page. We’ll email you when it’s done.");
  expect(all("progressbar").find((e) => e.getAttribute("aria-label") === "Used of the limit")!.getAttribute("aria-valuetext")).toBe("480 credits of 2,000 credits");
  await click("button", "Pause"); expect(askedFor("runs.control")[0]).toMatchObject({ command: "pause" });
  await click("button", "Stop"); expect(said()).toContain("Stop the test?");
});
test("promises an email only when one is sent", async () => {
  server.answer = (fn) => (fn === "ready.of" ? { on: false } : null);
  await live(going(3)); await act(async () => refresh("ready.of")); await wait(); expect(said()).not.toContain("email you"); expect(said()).toContain("The test goes on without it.");
  await clear(); server.answer = (fn) => (fn === "ready.of" ? { on: true } : null); await act(async () => refresh("ready.of")); await live(going(3), { mine: false }); await wait(); expect(said()).not.toContain("email you");
  await clear(); await live(going(3), { schedule: "s" }); await wait(); expect(said()).not.toContain("email you");
});
test("picking someone on the hill follows them below", async () => {
  await live(going(3)); await click("button", /^Priya Nair, step/);
  expect(document.querySelector('[aria-label="Watching Priya Nair"]')).toBeTruthy(); expect(find("button", "Follow whoever is active")).toBeTruthy();
});
test("its other states", async () => {
  const wait0 = going(6); wait0.visits = wait0.visits.map((v) => ({ ...v, status: { waiting: {} }, steps: [] })) as Run["visits"];
  await live({ ...wait0, site: undefined }); expect(said()).toContain("Reading the website");
  await live(wait0); expect(said()).toContain("Getting everyone ready");
  const asked = going(2); asked.visits = asked.visits.map((v, i) => (i < 2 ? { ...v, status: { interview: {} } } : v)) as Run["visits"]; await live(asked); expect(said()).toContain("Two are answering questions");
  await live(going(0)); expect(said()).toContain("Everyone is done.");
  await live(going(2), { status: "queued" }); expect(said()).toContain("Waiting to start");
  await live(going(2), { status: "paused", pause: "limit" }); expect(said()).toContain("The limit is reached"); expect(find("button", "Pause")).toBeUndefined(); expect(find("button", /^Finish with \d/)).toBeTruthy(); expect(find("button", "Stop")).toBeTruthy();
  await live(going(2), { status: "paused", pause: "owner", stage: BUSY_PAUSE }); expect(said()).toContain("The AI service is busy"); expect(find("button", "Resume")).toBeTruthy();
  await live(going(2), { place: "mac", held: false, updatedAt: 0 }); expect(said()).toContain("Waiting for the Mac that started it"); expect(find("button", "Pause")).toBeUndefined();
  // On another Mac than the one that had it, whoever wants to press the button is told what this one lacks.
  let app: object = { version: "9", mac: "mac-b", reads: true, battle: true };
  const sent: { name: string; args: unknown }[] = [], w = window as unknown as { webkit?: unknown }; let signedIn: string[] = [];
  w.webkit = { messageHandlers: { climbos: { postMessage: async (m: { name: string; args: unknown }) => { sent.push(m); if (m.name === "signIn") signedIn = ["shop.example"]; return m.name === "info" ? app : m.name === "signIns" ? signedIn : true; } } } };
  try {
    const away = { place: "mac", held: false, updatedAt: 0, mine: true, mac: "mac-a" };
    await live(going(2), { ...away, only: "network" }); await wait(); expect(said()).toContain("shop.example is on the network of the Mac that had this test."); expect(find("button", "Play on this Mac")).toBeTruthy();
    await live(going(2), { ...away, only: "network", mac: "mac-b" }); await wait(); expect(said()).not.toContain("on the network of the Mac");
    await live(going(2), { ...away, only: null }); await wait(); expect(said()).toContain("The test goes on as soon as it is there."); expect(find("button", "Sign in…")).toBeUndefined();
    await live(going(2), { ...away, only: "signIn" }); await wait(); expect(said()).toContain("This test starts signed in to shop.example, and this Mac has no sign-in for it."); expect(find("button", "Play on this Mac")).toBeTruthy();
    await click("button", "Sign in…"); await wait(); expect(sent.find((m) => m.name === "signIn")!.args).toEqual({ url: base.setup.url, host: "shop.example" }); expect(said()).not.toContain("has no sign-in for it");
    // An app from before battles isn't asked to play one: the page says which version is.
    await clear(); vi.resetModules(); app = { version: "1.7.9", mac: "mac-b", more: true };
    const { Live: Older } = await import("./test"), { Team: T } = await import("./audit.fixture"), older = (o: object) => draw(<T><Older run={going(2)} info={info({ status: "running", ...away, only: null, ...o })} again={() => {}} /></T>), NEEDS = "This test needs climbOS for Mac 1.8.0 or later.";
    await older({ battle: true }); await wait(); expect(said()).toContain(NEEDS); expect(find("button", "Play on this Mac")).toBeUndefined();
    await older({ status: "paused", pause: "limit", subject: "story" }); await wait(); await click("button", "Finish with 3"); expect(said()).toContain(NEEDS); expect(askedFor("runs.control")).toEqual([]);
    await older({}); await wait(); expect(find("button", "Play on this Mac")).toBeTruthy();
  } finally { delete w.webkit; }
  await live(going(2), {}, "viewer"); expect(find("button", "Pause")).toBeUndefined(); expect(find("button", "Stop")).toBeUndefined();
});
