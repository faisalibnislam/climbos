// Starting a test on a saved copy: only with the copy the website has now, from an app that plays one, without anything that needs the live website, and with a task a copy can carry. Nothing reaches the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { newRun, type Run, type Setup } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
const { DOLLAR } = await import("@climbos/cloud/money"), { startTest, startAudiences, retest, summaryOf } = await import("./tests"), { cloud } = await import("./cloud"), { custom } = await import("./actions"), { shape, start: byProgram } = await import("./api");

type Input = Parameters<typeof startTest>[1];
const MODEL = "claude-opus-5-6", use = { people: MODEL, visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL, questions: MODEL, translate: MODEL }, start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false, pays: "credit" } as unknown as Parameters<typeof startTest>[2];
const web = { token: "t", team: "team1" as never, source: "web" as const }, mac = { ...web, source: "mac" as const, place: "mac" as const, macScreenReader: true };
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message), made: Record<string, unknown>[] = [], SHOP = "https://www.shop.example/";
let kept: Record<string, unknown> | null, before: Record<string, unknown> | null = null;
const asked = (more: object = {}): Input => ({ url: "shop.example", count: 5, copy: { id: "c1" }, ...more }) as Input, setupOf = (n = 0) => (JSON.parse(made[n]!.body as string) as { setup: Setup }).setup;
beforeEach(() => {
  made.length = 0; before = null;
  kept = { id: "c1", url: SHOP, at: Date.UTC(2026, 11, 29, 10), until: 0, pages: 3, list: [{ url: SHOP, title: "Shop" }, { url: `${SHOP}mugs`, title: "Mugs" }, { url: `${SHOP}pricing`, title: "Prices" }], asked: false };
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "runs.sets") return [];
    if (name === "teams.get") return { ...start, role: "member", pays: "credit" };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "copies.ofHost") { expect(["shop.example", "localhost"]).toContain(args.host); return kept; }
    if (name === "runs.get") return before;
    if (name === "runs.create" || name === "studies.create") { made.push(args); return { uuid: args.uuid, status: "queued", runs: [], pair: null, side: 0 }; }
    throw new Error(`${name} isn't asked`);
  }) as never);
});

describe("a start on a saved copy", () => {
  test("goes by the copy the website has now, on climbOS's servers or on a Mac that plays one", async () => {
    await startTest(web, asked({ copy: { id: "an older one" } }), start);
    expect(setupOf()).toMatchObject({ url: "https://shop.example", copy: { id: "c1", at: "2026-12-29T10:00:00.000Z", pages: 3 } });
    expect(made[0]).toMatchObject({ host: "shop.example" });
    expect(await failure(startTest(mac, asked(), start))).toBe("This Mac can’t play a saved copy yet. Update climbOS, or run the test on climbOS servers.");
    await startTest({ ...mac, macCopies: true }, asked(), start);
    expect(made[1]).toMatchObject({ place: "mac" });
  });
  test("starts at the page asked for, or at its first when that isn't in it, and says so", async () => {
    await startTest(web, asked({ url: "shop.example/pricing" }), start);
    expect(setupOf().url).toBe("https://shop.example/pricing");
    const r = await startTest(web, asked({ url: "shop.example/jobs" }), start);
    expect(setupOf(1).url).toBe(SHOP);
    expect(r.note).toBe("That page isn’t in the saved copy, so visitors start at its first page.");
  });
  test("may be of a website that only the Mac which saved it can reach, since nobody visits it", async () => {
    kept = { ...kept, url: "http://localhost:3000/", list: [{ url: "http://localhost:3000/", title: "Mine" }] };
    await startTest(web, asked({ url: "http://localhost:3000/" }), start);
    expect(setupOf()).toMatchObject({ url: "http://localhost:3000/", copy: { id: "c1" } });
    expect(await failure(startTest(web, { url: "http://localhost:3000/", count: 5 }, start))).toContain("only reachable from your own computer");
  });
  test("says when there is none", async () => { kept = null; expect(await failure(startTest(web, asked(), start))).toContain("no saved copy"); });
  test.each<[string, object]>([["a second website", { other: { url: "rival.example", relation: "competitor" } }], ["a trial condition", { condition: "slow" }], ["a translation", { translated: { language: "de" } }], ["a panel", { panel: "p1" }], ["a watch", { watch: "w1" }]])("refuses %s", async (_, more) => {
    expect(await failure(startTest(web, asked(more), start))).toBe("A saved copy is tested by itself: without a second website, a sign-in, a panel, a translation, trial conditions or a schedule.");
  });
  test("refuses a sign-in and a schedule", async () => {
    expect(await failure(startTest({ ...web, signedIn: true }, asked(), start))).toContain("by itself");
    expect(await failure((custom["schedules.create"] as (a: unknown, p: unknown) => Promise<unknown>)({ token: "t" }, { ...asked() as object, team: "team1", every: "week", firstAt: 0, drop: 5 }))).toContain("saved copy");
  });
  test("refuses a task that needs a cart, unless the test may end where the copy does", async () => {
    const buy = { mode: "task", task: "Buy a mug" };
    expect(await failure(startTest(web, asked(buy), start))).toContain("nobody could finish this task");
    expect(await failure(startTest(web, asked({ mode: "task", task: "Find the prices", goal: { page: "/thanks" } }), start))).toContain("/thanks isn’t in the saved copy");
    await startTest(web, asked({ mode: "task", task: "Find the prices", goal: { page: "/pricing" } }), start);
    expect(setupOf().copy).not.toHaveProperty("ends");
    await startTest(web, asked({ ...buy, copy: { id: "c1", ends: true } }), start);
    expect(setupOf(1).copy).toMatchObject({ ends: true });
  });
  test("sends several groups through the same copy", async () => {
    await startAudiences(web, asked({ sets: ["built-in", "hiring"] }) as never, start, ["built-in", "hiring"]);
    const tests = made[0]!.tests as { body: string }[];
    expect(tests.map((t) => (JSON.parse(t.body) as { setup: Setup }).setup.copy?.id)).toEqual(["c1", "c1"]);
  });
  test("isn't for programs", async () => { expect(await failure(byProgram({ token: "cos_x", source: "api" }, asked() as never))).toBe("A program can’t start a test on a saved copy. Start it in climbOS."); });
});

describe("a problem looked for again", () => {
  const stored = (id: string) => { const run = newRun("r1", { url: SHOP, mode: "blind", task: "", devices: "mixed", personas: [], signedIn: false, spendLimit: 5, visitorModel: MODEL, reportModel: MODEL, parallelVisitors: 1, copy: { id, at: "2026-12-01T10:00:00.000Z", pages: 9 } } as Setup), analysis = { headline: "h", summary: "", understood: [], features: [], strengths: [], groupNotes: [], earlier: [], checkWithPeople: [], findings: [{ id: "F1", title: "No price", area: "pricing", severity: "high", detail: "", recommendation: "", effort: "small", visitors: [], evidence: [] }] }; return { status: "finished", place: "cloud", host: "shop.example", limit: 5 * DOLLAR, body: JSON.stringify({ ...run, analysis }), visits: [] }; };
  test("is looked for in a newer copy, and never in the same one, where nothing can have changed", async () => {
    before = stored("c1");
    expect(await failure(retest(web, "r1", "F1"))).toContain("same saved copy");
    before = stored("c0");
    await retest(web, "r1", "F1");
    expect(setupOf().copy).toEqual({ id: "c1", at: "2026-12-29T10:00:00.000Z", pages: 3 });
    kept = null;
    expect(await failure(retest(web, "r1", "F1"))).toContain("no saved copy");
  });
  test("keeps the task and where it may end", async () => {
    const task = (more: Partial<Setup>, ends?: true) => { before = stored("c0"); const run = JSON.parse(before.body as string) as { setup: Setup }; run.setup = { ...run.setup, mode: "task", ...more, copy: { ...run.setup.copy!, ...(ends ? { ends } : {}) } }; before = { ...before, body: JSON.stringify(run) }; };
    task({ task: "Buy a mug" }, true); await retest(web, "r1", "F1");
    expect(setupOf()).toMatchObject({ task: "Buy a mug", copy: { id: "c1", ends: true } });
    task({ task: "Find the prices", goal: { page: "/pricing" } }); await retest(web, "r1", "F1");
    expect(setupOf(1).copy).not.toHaveProperty("ends");
    // The newer copy may lack the page the task ends at.
    task({ task: "Find the jobs", goal: { page: "/jobs" } });
    expect(await failure(retest(web, "r1", "F1"))).toContain("/jobs isn’t in the saved copy");
  });
});

test("programs read when the copy was made and how many pages it has, and what the report says of it", () => {
  const row = { uuid: "r1", host: "shop.example", project: null, subject: null, siteAs: null, status: "finished", date: 0, updatedAt: 0, charged: 0, limit: 0, score: null, found: null, copy: { savedAt: Date.UTC(2026, 11, 29, 10), pages: 18 } };
  expect(shape(row as never).copy).toEqual({ saved_at: "2026-12-29T10:00:00.000Z", pages: 18 });
  expect(shape({ ...row, copy: null } as never).copy).toBeNull();
  const run = { ...newRun("r1", { url: SHOP, mode: "blind", task: "", devices: "mixed", personas: [], copy: { id: "c1", at: "2026-12-29T10:00:00.000Z", pages: 18 } } as unknown as Setup) } as Run;
  expect(summaryOf(run)).toMatchObject({ saved_copy: "Tested on a saved copy of shop.example from 29 December 2026: 18 pages. Cart, checkout, search and sign-in weren’t part of it." });
  expect(summaryOf({ ...run, setup: { ...run.setup, copy: undefined } })).not.toHaveProperty("saved_copy");
});
