// @vitest-environment happy-dom
// The hill of a finished report, one step of it, and the hill of a running test, as someone uses them.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async () => { const { useSyncExternalStore } = await import("react"); const now = (l: () => void) => { addEventListener("moved", l); return () => removeEventListener("moved", l); }; return { useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/app/tests/me", useSearchParams: () => new URLSearchParams(useSyncExternalStore(now, () => location.search)) }; });
const { draw, clear, said, find, click, all } = await import("./dom.fixture");
const { server, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { overview, BUSY_PAUSE } = await import("@climbos/engine");
const { Report } = await import("./report"), { Live } = await import("./test"), { fixFirst, withoutFixes, withoutHeader, twoSentences } = await import("./result-hill"), { stepAsked } = await import("./step-page");
type Run = import("@climbos/engine").Run; type Stored = import("./test").Stored;
const base = ((await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run }).run;

for (const how of ["pushState", "replaceState"] as const) { const real = history[how].bind(history); history[how] = (...a) => { real(...a); dispatchEvent(new Event("moved")); }; }
const NAMES = ["Maya Thompson", "Robert Hayes", "Priya Nair", "Carlos Mendoza", "Ingrid Solberg", "Kwame Asante"];
const run = (o: Partial<Run> = {}, reasons = ["satisfied", "confused", "too_expensive", "ran_out_of_patience", "satisfied", "broken"]): Run => ({ ...base, ...o, visits: base.visits.map((v, i) => ({ ...v, persona: { ...v.persona, name: NAMES[i]! }, leaveReason: reasons[i] })) }) as Run;
const info = (o: object = {}) => ({ uuid: "me", host: "shop.example", status: "finished", pause: null, stage: null, place: "cloud", pair: null, side: 0, relation: null, subject: null, title: null, audience: null, kind: "full", study: null, watch: null, schedule: null, retest: null, retestOf: null, date: 9e12, updatedAt: Date.now(), done: 6, visitors: 6, charged: 4_800_000, limit: 20_000_000, cost: null, held: true, mine: true, detail: true, ...o }) as unknown as Stored;
const report = (r = run(), i = info()) => draw(<Team><Report run={r} info={i} testAgain={() => {}} testFully={() => {}} /></Team>);
const hill = () => document.querySelector<HTMLElement>("#where-people-stopped")!, top = () => document.querySelector<HTMLElement>("#result")!, card = () => hill().querySelector<HTMLElement>("section[aria-live]")!;
const key = async (k: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });
beforeEach(() => { history.replaceState(null, "", "/app/tests/me"); server.asked = []; server.answer = () => null; localStorage.clear(); });
afterEach(clear);

test("the engine's header is cut out whole, and only when it is there", () => {
  const html = overview(run({ analysis: { ...base.analysis!, headline: "Odd </header> <b>words</b>" } })), rest = withoutHeader(html)!;
  expect(rest.startsWith("<div class=rf>")).toBe(true); expect(rest).not.toMatch(/rf-hero|Odd|id="result"/); expect(rest).toContain("In five lines");
  expect(withoutHeader("<div class=rf><p>else</p></div>")).toBeNull();
});
test("opens with the first who left over a problem, and picking someone shows them", async () => {
  await report();
  expect(document.querySelectorAll(".rf-hero")).toHaveLength(0); expect(document.querySelectorAll("#result")).toHaveLength(1);
  expect(top().textContent).toContain(base.analysis!.headline); expect(top().textContent).toContain(base.analysis!.summary);
  expect(card().textContent).toContain("Robert Hayes"); expect(card().textContent).toContain("Left: confused");
  await click("button", "Priya Nair, left: too expensive");
  expect(card().textContent).toContain("Priya Nair"); expect(find("button", "Priya Nair, left: too expensive")!.getAttribute("aria-pressed")).toBe("true");
  await click("button", "Watch the visit");
  expect(location.search).toBe("?tab=visitors&visitor=V03&step=5");
});
test("arrow keys go from person to person, with one stop for Tab", async () => {
  await report(); const people = [...hill().querySelectorAll<HTMLElement>("[data-person]")], start = people.find((e) => e.tabIndex === 0)!;
  expect(people.filter((e) => e.tabIndex === 0)).toHaveLength(1);
  start.focus(); await key("ArrowRight");
  const next = document.activeElement as HTMLElement; expect(next).toBe(people[(people.indexOf(start) + 1) % people.length]);
  expect(card().textContent).toContain(next.getAttribute("aria-label")!.split(",")[0]!);
  await key("Home"); expect(document.activeElement).toBe(people[0]); await key("ArrowLeft"); expect(document.activeElement).toBe(people.at(-1));
});
test("the first three fixes come before the hill, worst first, and can be copied", async () => {
  await report(); const fixes = fixFirst(run()), text = top().textContent!;
  expect(fixes).toHaveLength(3); for (const f of fixes) { expect(text).toContain(f.title); expect(text).toContain(f.recommendation); }
  expect(all("button").filter((b) => b.textContent === "Copy the fix")).toHaveLength(3);
  expect(top().compareDocumentPosition(hill()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click("button", base.analysis!.findings.length > 3 ? `All ${base.analysis!.findings.length} problems` : "See the evidence"); expect(location.search).toBe("?tab=findings");
});
test("the same fixes aren't listed again below", () => {
  const full = withoutHeader(overview(run()))!, quick = withoutHeader(overview(run({ setup: { ...base.setup, quick: true } })))!;
  expect(withoutFixes(full, false)).toContain("<h2>Problems by size of fix</h2>"); expect(withoutFixes(full, false)).not.toMatch(/Fix these first|Top problems|<dt>Do first/); expect(withoutFixes(full, false)).toMatch(/In short.*<dt>Grade.*<dt>Best thing/s); expect(withoutFixes("<div class=rf-do><dt>Do first</dt><dd>Move the ad.</dd></div>", false)).toContain("Move the ad.");
  const out = withoutFixes(quick, true); expect(quick).toContain("Fix these first"); expect(out).not.toContain("Fix these first"); expect(out).not.toContain(base.analysis!.findings[0]!.recommendation);
  expect(out.split("<section").length).toBe(out.split("</section>").length); expect(withoutFixes("<div class=rf></div>", true)).toBe("<div class=rf></div>");
});
test("Result in the contents goes to the top", async () => {
  await report(); let went = ""; Element.prototype.scrollIntoView = function () { went = this.id; };
  await act(async () => document.querySelector<HTMLElement>('.rf-toc a[href="#result"]')!.click());
  expect(went).toBe("result"); expect(location.search).toBe("");
});
test("one step: its people, their problems with the fix, and the way back", async () => {
  await report(); await click("button", "Everyone who ended this way");
  const at = stepAsked(new URLSearchParams(location.search).get("at"))!; expect(at).not.toBeNull();
  expect(said()).toContain("left over a problem"); expect(said()).toContain("Robert Hayes"); expect(find("button", "Copy the fix")).toBeTruthy();
  await click("button", /^Left satisfied/); expect(location.search).toBe("?at=2"); expect(said()).not.toContain("Robert Hayes");
  await act(async () => { history.replaceState(null, "", "/app/tests/me"); });
  expect(hill()).toBeTruthy();
});
test("an address with a step opens it, and a wrong one opens the hill", async () => {
  history.replaceState(null, "", "/app/tests/me?at=2"); await report(); expect(said()).toContain("Two left satisfied");
  await click("button", "Back to the report"); expect(location.search).toBe(""); expect(hill()).toBeTruthy();
  for (const x of ["3", "6", "-1", "two", "", null]) expect(stepAsked(x)).toBeNull();
});
test("with one finished visit the engine's header stays", async () => {
  const r = run(); r.visits = r.visits.slice(0, 1); history.replaceState(null, "", "/app/tests/me?at=1"); await report(r);
  expect(document.querySelectorAll(".rf-hero")).toHaveLength(1); expect(hill()).toBeNull();
});
test("the same people came before: says who got further, and loads that test once", async () => {
  const old = run({}, ["satisfied", "confused", "too_expensive", "ran_out_of_patience", "bored", "broken"]), row = (uuid: string, date: number) => ({ uuid, date, status: "finished", kind: "full", subject: null, title: null, audienceSet: null, condition: null, visitors: 6 });
  server.answer = (fn) => fn === "projects.tests" ? { tests: [row("me", 9e12), row("old", 8e12)], audiences: [] } : fn === "runs.get" ? { uuid: "old", date: 8e12, body: JSON.stringify({ ...old, visits: [] }), visits: old.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) } : null;
  await report(); expect(askedFor("runs.get")).toHaveLength(0); await wait(800); await wait();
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
