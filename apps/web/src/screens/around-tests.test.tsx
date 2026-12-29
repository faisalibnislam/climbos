// @vitest-environment happy-dom
// What the app says of a project whose newest test isn't of its website, how a dropped grade is told, and what "Test the new version" carries on. Nothing here reaches the cloud.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
const went = vi.hoisted(() => ({ to: [] as string[], query: "" }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => went.to.push(to), replace: () => {} }), usePathname: () => "/app", useSearchParams: () => new URLSearchParams(went.query) }));
const { draw, clear, said, find, click } = await import("./dom.fixture");
const { server, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { COMING, KINDS, reportWords } = await import("@climbos/engine");
type Run = import("@climbos/engine").Run; type Kind = import("@climbos/engine").SubjectType;
const example = ((await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run }).run;

const site = (host: string, more: object = {}) => ({ host, pinned: false, archived: false, running: false, competitor: false, latest: { uuid: "x", date: 1, status: "finished", pair: null, relation: null, other: null, title: null, subject: null, page: null, headline: null, done: 3, visitors: 3 }, tests: 2, grade: null, problems: 0, trend: [], move: null, report: null, nextAt: null, more: false, icon: null, ...more });
const REPORT = { uuid: "mail1", subject: "newsletter", title: "Spring sale", name: null, date: Date.UTC(2026, 11, 20), score: 71 };
const mailed = (more: object = {}) => site("larkfield.example", { latest: { ...site("").latest, uuid: "mail1", subject: "newsletter", title: "Spring sale" }, report: REPORT, ...more });
const FIXES = { total: 4, first: [{ id: "f1", title: "The price comes last", severity: "high", fix: "Put it first." }, { id: "f2", title: "Two offers fight", severity: "medium", fix: "Keep one." }] };
const problem = (key: string, more: object = {}) => ({ key, host: "a.com", title: `Problem ${key}`, area: "trust", severity: "high", fix: `Fix ${key}`, first: 1, last: 1, times: 1, run: "r1", finding: "F1", state: "open", how: null, changed: null, back: false, missed: 0, missedAt: null, measured: false, owner: null, due: null, ...more });
/** Nothing here may be said of a project whose newest report is about something else. */
const CALM = /No open problems|Nothing needs you|Nothing to fix|None yet|No problems|Nothing left to fix|Nothing open|No grade yet/;
const answers = (sites: object[], more: Record<string, unknown> = {}) => { server.answer = (fn) => (fn in more ? more[fn] : fn === "projects.list" ? sites : fn === "problems.list" ? [] : fn === "problems.ofReport" ? FIXES : null); refresh("projects.list", "problems.list", "projects.tests", "problems.ofReport"); };
let n = 0;
/** A team of its own for each test, so nothing kept from another is shown. */
const fresh = () => `around${++n}`;
beforeEach(() => { server.asked = []; went.to = []; went.query = ""; localStorage.clear(); });
afterEach(clear);

describe("a project whose newest report isn't of its website", () => {
  test("Home shows the report's first fixes and grade, with the test they come from", async () => {
    const { Home } = await import("./home"); answers([mailed()]);
    await draw(<Team team={fresh()}><Home /></Team>); await wait(80);
    for (const x of ["Newsletter “Spring sale”", "larkfield.example", "71 of 100", "The price comes last", "Put it first.", "Two offers fight", "2 more in the report"]) expect(said()).toContain(x);
    expect(said()).not.toMatch(CALM); expect(askedFor("problems.ofReport")[0]).toMatchObject({ uuid: "mail1" });
    expect(document.querySelector('a[href="/app/tests/mail1?tab=findings#f1"]')).toBeTruthy();
  });
  test("a report without a finding or a grade says that, and a test that never got one says so", async () => {
    const { Home } = await import("./home"); answers([mailed({ report: { ...REPORT, score: null } })], { "problems.ofReport": { total: 0, first: [] } });
    await draw(<Team team={fresh()}><Home /></Team>); await wait(80);
    expect(said()).toContain("This test found nothing to fix."); expect(said()).toContain("No grade"); expect(said()).not.toMatch(CALM); await clear();
    answers([mailed({ report: null, latest: { ...site("").latest, subject: "newsletter", status: "failed" } })]);
    await draw(<Team team={fresh()}><Home /></Team>); await wait(80);
    expect(said()).toContain("Your newest test has no report"); expect(said()).not.toMatch(CALM);
  });
  test("a website's open problems stay beside it", async () => {
    const { Home } = await import("./home"); answers([mailed(), site("a.com", { grade: 80, problems: 1 })], { "problems.list": [problem("one")] });
    await draw(<Team team={fresh()}><Home /></Team>); await wait(80);
    expect(said()).toContain("1 open problem on a.com"); expect(said()).toContain("Problem one"); expect(said()).toContain("The price comes last");
  });
  test("the website's page, the dashboard and Problems say the same", async () => {
    const { Project } = await import("./projects"), { Dashboard } = await import("./projects-dashboard"), { Problems } = await import("./problems-page");
    const row = { uuid: "mail1", pair: null, other: null, status: "finished", date: REPORT.date, score: 71, kind: "full", visitors: 5, done: 5, relation: null, retest: false, condition: null, headline: null, study: null, audience: null, audienceSet: null, subject: "newsletter", title: "Spring sale", name: null, short: null, uuids: ["mail1"], mine: true, page: null };
    answers([mailed()], { "projects.tests": { host: "larkfield.example", competitor: false, pinned: false, folder: null, archived: false, tests: [row], audiences: [], move: null, more: false } });
    const team = fresh();
    for (const page of [<Project key="p" host="larkfield.example" />, <Problems key="q" />]) {
      await draw(<Team team={team}>{page}</Team>); await wait(80);
      expect(said()).toContain("The price comes last"); expect(said()).toMatch(/newsletter “Spring sale”/i); expect(said()).toContain("71 of 100"); expect(said()).not.toMatch(CALM);
      await clear();
    }
    await draw(<Team team={team}><Dashboard sites={[mailed()] as never} /></Team>); expect(said()).not.toMatch(CALM); expect(said()).toMatch(/Newsletter “Spring sale”/);
  });
  test("a website link to Problems shows that website's report", async () => {
    const { Problems } = await import("./problems-page"); went.query = "site=larkfield.example"; answers([mailed(), site("a.com")], { "problems.list": [problem("one")] });
    await draw(<Team team={fresh()}><Problems /></Team>); await wait(80);
    expect(said()).toContain("The price comes last"); expect(said()).not.toContain("Problem one"); expect(said()).not.toMatch(CALM);
  });
});

describe("a dropped grade", () => {
  const moved = (by: number, group: string | null = null) => ({ by, before: 80, after: 80 + by, uuid: "t9", date: 2, since: 1, group });
  test("is said only past five points, and names the group of an audience test", async () => {
    const { Home } = await import("./home"); answers([site("a.com", { grade: 75, trend: [80, 75], move: moved(-5) }), site("b.com", { grade: 70, trend: [80, 70], move: moved(-10, "Buyers") }), site("c.com", { grade: 60, trend: [90, 60] })]);
    await draw(<Team team={fresh()}><Home /></Team>); await wait(80);
    expect(said()).toContain("b.com dropped 10 points"); expect(said()).toContain("From 80 to 70 with Buyers"); expect(said()).not.toContain("a.com dropped"); expect(said()).not.toContain("c.com dropped");
    // The list below says the same: about the same, down, and nothing to hold it against.
    expect(said()).toContain("About the same"); expect(said()).toContain("Down 10 points"); expect(said()).toContain("Nothing to compare"); expect(said()).not.toMatch(/Down (5|30)/);
  });
});

describe("Test the new version", () => {
  const { visits: _, ...rest } = example, of = (type: Kind): Run => ({ ...rest, visits: example.visits, setup: { ...example.setup, subject: { type, title: "Plan", files: [], fields: {} } } }) as unknown as Run;
  test("stands where Retest was, for everything but a website", async () => {
    const { Follow } = await import("./problems"), { TestAgain } = await import("./app"), again = vi.fn(), finding = example.analysis!.findings[0]!;
    answers([]);
    await draw(<Team team={fresh()}><TestAgain.Provider value={again}><Follow run={of("proposal")} id="r1" finding={finding} /></TestAgain.Provider></Team>); await wait();
    expect(find("button", "Retest this")).toBeUndefined(); await click("button", "Test the new version"); expect(again).toHaveBeenCalledOnce(); await clear();
    await draw(<Team team={fresh()}><TestAgain.Provider value={again}><Follow run={example} id="r1" finding={finding} /></TestAgain.Provider></Team>); await wait();
    expect(find("button", "Retest this")).toBeTruthy(); expect(find("button", "Test the new version")).toBeUndefined();
  });
  test("the draft names the test it came from, until another type or a new form is chosen", async () => {
    const { againDraft } = await import("./new-test-types"), { pickType, afterStart, fromLink } = await import("./new-test-types");
    const d = againDraft(of("proposal"), { uuid: "r1", host: "larkfield.example", relation: null, side: 0, place: "cloud" });
    expect(d).toMatchObject({ again: "r1", type: "proposal", count: example.setup.personas.length });
    expect(pickType(d, "deck").again).toBeUndefined(); expect(pickType(d, "proposal").again).toBe("r1"); expect(afterStart(d, "proposal").again).toBeUndefined(); expect(fromLink(d, "a.com", "b.com").again).toBeUndefined();
    expect(againDraft(example, { uuid: "r1", host: "a.com", relation: null, side: 0, place: "cloud" }).again).toBeUndefined();
  });
});

describe("Compare", () => {
  test("a test that isn't of a website is held against another only when it came from it or someone picks it", async () => {
    const { CompareTab } = await import("./compare-extra"), t = (uuid: string, date: number, o: object = {}) => ({ uuid, date, host: "larkfield.example", status: "finished", score: 70, kind: "full", relation: null, retest: false, condition: null, audience: null, audienceSet: null, subject: "newsletter", title: `Mail ${uuid}`, name: null, again: null, ...o });
    const list = [t("me", 9), t("old", 1)], r = { ...example, setup: { ...example.setup, subject: { type: "newsletter", title: "x", files: [], fields: {} } } } as unknown as Run;
    const show = async (me: object) => { server.asked = []; answers([], { "projects.tests": { tests: list }, "runs.list": [me, list[1]], "insights.site": { notes: [] }, "runs.get": { ...list[1], body: JSON.stringify({ ...r, visits: [] }), visits: [] } }); await draw(<Team team={fresh()}><CompareTab run={r} info={me as never} testAgain={() => {}} /></Team>); await wait(60); await wait(60); };
    await show(list[0]!); expect(askedFor("runs.get")).toEqual([]); expect(find("combobox", "Compare with") ?? find("button", /Compare with/)).toBeTruthy(); await clear();
    await show(t("me", 9, { again: "old" })); expect(askedFor("runs.get")[0]).toMatchObject({ uuid: "old" });
  });
});

describe("words for every type", () => {
  const types = (Object.keys(KINDS) as Kind[]).filter((t) => !COMING.includes(t));
  test("the live screen has its own for each, and leaves in the report's words", async () => {
    const { LIVE_WORDS, liveWords } = await import("./live"), run = (type: Kind) => ({ setup: { subject: { type, title: "x", files: [], fields: {} } }, visits: [] }) as unknown as Run;
    // What is read, watched or heard part by part takes its words from the work itself.
    const own = types.filter((t) => LIVE_WORDS[t]), parts = types.filter((t) => !LIVE_WORDS[t]); expect(parts.sort()).toEqual(["article", "audioAd", "script", "song", "speech", "spoken", "story", "video", "videoScript"]);
    // Whoever only answers questions is done when they are through. Nobody left.
    for (const t of own.filter((x) => x !== "website")) expect([t, LIVE_WORDS[t]!.left]).toEqual([t, ["look", "idea", "shelf"].includes(t) ? "Done" : reportWords(run(t)).left]);
    for (const t of types.filter((x) => x !== "website")) expect(JSON.stringify(liveWords(run(t).setup))).not.toMatch(/website|brows|visit/i);
  });
  test("three questions fit each, and only what sells asks about buying", async () => {
    const { IDEAS } = await import("./after");
    expect(types.filter((t) => new Set(IDEAS[t]).size !== 3)).toEqual([]);
    for (const t of ["page", "proposal", "jobPost", "pressRelease", "brandVoice", "support", "profile", "prototype"] as const) expect(IDEAS[t]!.join()).not.toMatch(/buy/);
  });
});

test("the Stop dialog says that nothing is given back, but not of a chat app's test", async () => {
  const { earlyTitle, stopText } = await import("./test");
  expect(stopText(example.setup, false)).toBe("Visitors who are still browsing are left out. Finished visits are kept. What it has cost so far isn’t given back."); expect(stopText(example.setup, true)).not.toContain("cost");
  // Read together, part by part, those on their way are asked the last questions and count.
  const novel = { ...example.setup, subject: { type: "story" as const, title: "x", files: [], fields: { form: "novel" } } }, said = stopText(novel, false);
  expect(said).toBe("If you write the report, readers who are still reading stop there, answer the last questions and count too. What it has cost so far isn’t given back, and the questions and the report take a few more credits.");
  expect(stopText(novel, true)).not.toMatch(/cost|credits/); expect([earlyTitle(novel, 2), earlyTitle(example.setup, 2)]).toEqual(["Write the report now", "Write report from 2 finished"]);
  // Listening is paid for from the moment it is asked for, also with a chat app, whose visitors cost nothing.
  for (const chat of [false, true]) expect(stopText(example.setup, chat, true)).toContain("The listening that is under way is charged too.");
});
