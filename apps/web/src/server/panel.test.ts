// A website's panel: who is on it, what a test with it starts from, and what an export says changed. Nothing here reaches the cloud, Claude or the internet.
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Persona, Run, Setup } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test",
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { audiencesOf, prepare, retest, startAudiences, startTest } = await import("./tests");
const { createPanel, panelRemembers } = await import("./panel");
const { exportHtml, textsOf } = await import("./report");
const { cloud, CloudError } = await import("./cloud");
const { earlierOf } = await import("@climbos/cloud/same");
const { builtIn, estimate } = await import("@climbos/engine");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run; previous: Run };

const MODEL = "claude-haiku-5-5", ALONE = "A panel test uses the panel alone.", NO_PANELS = "This Mac can’t play panel tests yet. Update climbOS, or run the test on climbOS servers.";
const who = { token: "t", team: "team1" as never }, start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const calls: { name: string; args: Record<string, unknown> }[] = [], called = (name: string) => calls.filter((c) => c.name === name);
/** Six people in an order of their own, saved with their pictures. */
const six = builtIn[0]!.people.slice(0, 6).reverse().map((p, n) => ({ ...p, face: `1000${n}` }));
let panel: { host: string; name: string; people: string; remembers: Record<string, string[]> }, viewer = false, sets: object[] = [], runs: Record<string, object> = {}, earlier: string | null = null;
beforeEach(() => {
  calls.length = 0; viewer = false; sets = []; runs = {}; earlier = null;
  panel = { host: "larkfield.example", name: "Regulars", people: JSON.stringify(six), remembers: {} };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return sets;
    if (name === "panels.start") return panel;
    if (name === "panels.create") { if (viewer) throw new CloudError("forbidden", "Viewers can’t do this."); return "p1"; }
    if (name === "panels.previous") return earlier;
    if (name === "keys.touch") return null;
    if (name === "keys.scopes") return ["runs:write"];
    if (name === "credits.balance") return { balance: 5 * DOLLAR, held: 0 };
    if (name === "models.ofTeam") return { team: "team1", use: start.use };
    if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
    if (name === "runs.get") return runs[String(args.uuid)];
    if (["runs.previous", "shares.brand", "afterwards.text"].includes(name)) return null;
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
const url = "https://www.larkfield.example/pots", go = (more: object = {}, w: object = {}) => startTest({ ...who, source: "web", ...w } as never, { url, panel: "p1", ...more }, start);
const setupSent = () => (JSON.parse(String(called("runs.create")[0]!.args.body)) as Run).setup;

describe("making a panel", () => {
  const make = (more: object = {}) => createPanel(who, { host: "larkfield.example", name: "Regulars", set: "built-in", size: 20, ...more });
  test("keeps the people a test of that group and size would get, each once, whole and with a picture", async () => {
    expect(await make()).toBe("p1");
    const sent = called("panels.create")[0]!.args, people = JSON.parse(String(sent.people)) as Persona[];
    expect(sent).toMatchObject({ host: "larkfield.example", name: "Regulars", team: "team1" });
    expect(new Set(people.map((p) => p.id)).size).toBe(20);
    expect(people).toEqual((await prepare(who, { url, set: "built-in", count: 20 }, start)).setup.personas);
    expect(people.every((p) => /^\d{5}$/.test(p.face!) && p.gender && p.income)).toBe(true);
  });
  test("takes 5 to 30 people, and no more than the group has", async () => {
    for (const size of [4, 31, 5.5, Number.NaN]) expect(await failure(make({ size })), String(size)).toBe("A panel has 5 to 30 people.");
    sets = [{ id: "mine", name: "Gardeners", about: "", people: JSON.stringify(six), count: 6 }];
    expect(await failure(make({ set: "mine", size: 7 }))).toBe("Gardeners has 6 people. Choose fewer, or a bigger group.");
    expect(await failure(make({ set: "gone" }))).toBe("That group of visitors doesn’t exist.");
    expect(called("panels.create")).toEqual([]);
    expect(await make({ set: "mine", size: 6 })).toBe("p1");
  });
  test("is refused for a viewer", async () => {
    viewer = true;
    expect(await failure(make())).toBe("Viewers can’t do this.");
  });
  test("says how many of its people remember an earlier test", async () => {
    expect(await panelRemembers(who, "p1")).toBe(0);
    panel.remembers = { [six[0]!.id]: ["On 2 December 2026 you saw it."], [six[2]!.id]: ["a", "b"] };
    expect(await panelRemembers(who, "p1")).toBe(2);
  });
});

describe("starting a test with the panel", () => {
  test("plays its people in their order, with what they remember, and tells the backend whose test it is", async () => {
    panel.remembers = { [six[0]!.id]: ["On 2 December 2026 you saw the website larkfield.example."] };
    await go({ set: "built-in-2", count: 2 });
    const sent = called("runs.create")[0]!.args, setup = setupSent();
    expect(sent).toMatchObject({ panel: "p1", host: "larkfield.example", visitors: 6, audience: { set: "panel:p1", name: "Regulars" } });
    expect(setup.personas).toEqual(six);
    expect(setup.remembers).toEqual(panel.remembers);
    expect(setup.quick).toBeUndefined();
    expect(called("runs.sets")).toEqual([]);
    expect(estimate(start.use, setup.personas.length)).toBeGreaterThan(estimate(start.use, 2));
  });
  test("the first test remembers nothing, and a test without a panel says nothing of one", async () => {
    await go();
    expect(setupSent().remembers).toEqual({});
    calls.length = 0;
    await go({ panel: undefined });
    expect(setupSent()).not.toHaveProperty("remembers");
    expect(called("runs.create")[0]!.args).not.toHaveProperty("panel");
    expect(called("panels.start")).toEqual([]);
  });
  test("a new panel of the website is another audience, so its tests don’t follow the old one’s", async () => {
    await go(); await go({ panel: "p2" });
    const [old, fresh] = called("runs.create").map((c) => c.args.audience as { set: string });
    expect([old!.set, fresh!.set]).toEqual(["panel:p1", "panel:p2"]);
    const run = (uuid: string, date: number, audience: { set: string }) => ({ uuid, date, audience, host: "larkfield.example", status: "finished" });
    expect(earlierOf(run("c", 3, fresh!), [run("b", 2, old!), run("a", 1, fresh!)])?.uuid).toBe("a");
    expect(earlierOf(run("c", 3, fresh!), [run("b", 2, old!)])).toBeUndefined();
  });
  test("a page for the website is played by it too", async () => {
    await go({ subject: { type: "page", title: "Spring sale", text: "Hello", files: [], fields: {} } });
    expect(called("runs.create")[0]!.args).toMatchObject({ panel: "p1" });
    expect(setupSent()).toMatchObject({ subject: { type: "page" }, remembers: {} });
  });
  test("uses the panel alone, and asks for its people only once the rest is fine", async () => {
    const version = { type: "socialAd", title: "B", text: "B", files: [], fields: {} };
    for (const more of [{ sets: ["built-in", "built-in-2"] }, { sets: ["built-in"] }, { confirm: true }, { landing: true }, { versions: [version] }, { other: { url: "https://b.example", relation: "competitor" } }]) expect(await failure(go(more)), JSON.stringify(more)).toBe(ALONE);
    expect(await failure(go({ quick: true }))).toBe("A panel test uses everyone on the panel. Turn off Quick check.");
    expect(await failure(go({}, { place: "mac" }))).toBe(NO_PANELS);
    expect(await failure(go({}, { place: "mac", chat: "Claude Desktop" }))).toBe(NO_PANELS);
    expect(await failure((async () => audiencesOf({ url, panel: "p1", sets: ["built-in", "built-in-2"] }))())).toBe(ALONE);
    expect(await failure(startAudiences({ ...who, source: "web" }, { url, panel: "p1" }, start, ["built-in", "built-in-2"]))).toBe(ALONE);
    expect(called("panels.start")).toEqual([]);
    await go({}, { place: "mac", macPanels: true });
    expect(called("runs.create")[0]!.args).toMatchObject({ place: "mac", panel: "p1" });
  });
  test("another website’s panel is refused, and so is one whose people can’t be read", async () => {
    expect(await failure(go({ url: "https://other.example" }))).toBe("This panel belongs to another website.");
    panel.people = "[]";
    expect(await failure(go())).toBe("This panel’s people can’t be read. Retire it and make a new one.");
    expect(called("runs.create")).toEqual([]);
  });
});

describe("the API and the connected chat apps", () => {
  const NO = "Panel tests start in climbOS, not here. Leave panel out.", post = (path: string, body: object) => new Request(`https://climbos.test${path}`, { method: "POST", headers: { authorization: `Bearer cos_live_${"a".repeat(43)}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
  test("refuse a panel instead of testing with a group", async () => {
    const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");
    const answer = await v1.POST(post("/api/v1/tests", { url, panel: "p1" }), { params: Promise.resolve({ path: ["tests"] }) });
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain(NO);
    const said = await (await mcp.POST(post("/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_test", arguments: { url, panel: "p1" } } }))).text();
    expect(said).toContain(NO);
    expect(called("runs.create")).toEqual([]);
  });
});

describe("after a panel test", () => {
  const stored = (uuid: string, run: Run, remembers?: Setup["remembers"]) => ({ uuid, status: "finished", host: "larkfield.example", place: "cloud", limit: 5 * DOLLAR, date: 2, relation: null, subject: null, body: JSON.stringify({ ...run, id: uuid, setup: { ...run.setup, ...(remembers ? { remembers } : {}) } }), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
  test("a retest of one problem is played by people who remember nothing, since it isn’t the panel’s test", async () => {
    runs = { r1: stored("r1", example.run, { [example.run.visits[0]!.persona.id]: ["An earlier visit."] }) };
    await retest({ ...who, source: "web" }, "r1", example.run.analysis!.findings[0]!.id);
    expect(setupSent()).not.toHaveProperty("remembers");
    expect(called("runs.create")[0]!.args).not.toHaveProperty("panel");
  });
  test("a retest sends the same people with the sound they had, so a sound that still plays is still noticed", async () => {
    const finding = example.run.analysis!.findings[0]!, [a, b] = finding.visitors, quiet = example.run.visits.find((v) => v.id === (b ?? a))!;
    runs = { r1: stored("r1", { ...example.run, visits: example.run.visits.map((v) => (v === quiet ? { ...v, soundOff: true } : v)) }) };
    await retest({ ...who, source: "web" }, "r1", finding.id);
    expect(setupSent().soundOff).toEqual([quiet.persona.id]);
  });
  test("the export and its translation say what changed since the panel’s last test, and nothing without one", async () => {
    runs = { new: stored("new", example.run, {}), old: stored("old", example.previous), plain: stored("plain", example.run) };
    earlier = "old";
    expect((await exportHtml(who, "new", { pdf: false })).html).toContain("Since last time");
    expect((await exportHtml(who, "new", { pdf: false })).html).toContain(".rf-table{");
    expect((await textsOf(who, "new", "de")).missing).toContain("Since last time");
    calls.length = 0;
    expect((await exportHtml(who, "plain", { pdf: false })).html).not.toContain("Since last time");
    expect(called("panels.previous")).toEqual([]);
    // A key belongs to a team and names none.
    expect((await exportHtml({ token: "k", team: null }, "new", { pdf: false })).html).toContain("Since last time");
    expect(called("panels.previous")[0]!.args).toMatchObject({ team: "team1" });
    earlier = null;
    expect((await exportHtml(who, "new", { pdf: false })).html).not.toContain("Since last time");
  });
});

describe("people who use a screen reader, on a Mac", () => {
  const NO = "This Mac’s climbOS app can’t play people who use a screen reader yet. Update it, or run the test on climbOS servers.";
  const heard = six.map((p, n) => (n === 2 ? { ...p, need: "screenReader" as const } : p)), mine = { id: "mine", name: "Gardeners", about: "", people: JSON.stringify(heard), count: 6 };
  test("an older Mac app is never given them, and climbOS servers and a newer one are", async () => {
    sets = [mine];
    const at = (w: object, more: object = {}) => startTest({ ...who, source: "web", ...w } as never, { url, set: "mine", count: 6, ...more }, start);
    expect(await failure(at({ place: "mac" }))).toBe(NO);
    expect(await failure(at({ place: "mac", chat: "Claude Desktop" }))).toBe(NO);
    expect(called("runs.create")).toEqual([]);
    await at({}); await at({ place: "mac", macScreenReader: true });
    expect(called("runs.create")).toHaveLength(2);
    await at({ place: "mac" }, { set: "built-in" });
    expect(called("runs.create")).toHaveLength(3);
  });
  test("nor in a panel, one of several audiences, or a retest", async () => {
    panel.people = JSON.stringify(heard);
    expect(await failure(go({}, { place: "mac", macPanels: true }))).toBe(NO);
    sets = [mine];
    expect(await failure(startAudiences({ ...who, source: "chat", place: "mac", chat: "Claude Desktop" }, { url, count: 6 }, start, ["built-in", "mine"]))).toBe(NO);
    const run = structuredClone(example.run), finding = run.analysis!.findings[0]!;
    for (const v of run.visits) if (finding.visitors.includes(v.id)) v.persona.need = "screenReader";
    const { visits, ...rest } = run;
    runs.r1 = { uuid: "r1", status: "finished", place: "mac", host: "larkfield.example", limit: 1, body: JSON.stringify(rest), visits: visits.map((v) => ({ body: JSON.stringify(v) })) };
    const again = (by: object = {}) => retest({ ...who, source: "web" }, "r1", finding.id, by);
    expect(await failure(again())).toBe(NO);
    await again({ macScreenReader: true });
    expect(called("runs.create")).toHaveLength(1);
  });
});
