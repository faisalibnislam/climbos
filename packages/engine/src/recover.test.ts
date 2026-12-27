// What a test does when something goes wrong halfway: Claude is busy or answers badly, a page crashes, the runner restarts.
import { afterEach, describe, expect, it, vi } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { body } from "./claude.ts";
import { cutUnits, noHalves } from "./post.ts";
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, signal = new AbortController().signal;
const interview = example.visits.find((v) => v.interview)!.interview!, area = example.analysis!.findings[0]!.area;
const leave = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
const draft = { headline: "h", summary: "s", understood: [], features: [], findings: [{ title: "Hard to find", area, severity: "high", detail: "It is.", recommendation: "r", effort: "small", visitors: [example.visits[0]!.id], evidence: [{ visitor: example.visits[0]!.id, step: 0 }] }], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
const reply = (r: E.Request, content: unknown): E.Reply => ({ content: content as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model });
const page = (more: object = {}) => ({ crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.com/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {}, settle: async () => 0, click: async () => null, options: async () => [], takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), ...more });
const browsers = (more: object = {}): E.Browsers => (async (device: E.Device) => ({ device, ...page(more) })) as unknown as E.Browsers;

/** Answers as a visitor who leaves at once and an analyst with one finding, unless `change` answers or throws first. */
const brainOf = (change: (r: E.Request, n: number) => unknown = () => undefined) => {
  const asked: E.Request[] = [];
  let id = 0;
  return { asked, async send(r: E.Request): Promise<E.Reply> {
    asked.push(structuredClone(r));
    const other = change(r, asked.length);
    if (other !== undefined) return reply(r, other);
    if (r.job !== "visitors") return reply(r, [{ type: "text", text: JSON.stringify(draft) }]);
    const over = JSON.stringify(r.messages.at(-1)).includes("closed the");
    return reply(r, [{ type: "tool_use", id: `t${++id}`, name: over ? "interview" : "act", input: over ? { ...interview } : leave }]);
  } };
};
/** Everyone has their reason to visit already, and the first one is still to come. */
const unfinished = (): E.Run => ({ ...structuredClone(example), analysis: undefined, visits: structuredClone(example.visits).map((v, n) => (n ? v : { ...E.newVisit(v.id, v.persona, v.device), situation: "You need a tent." })) });
function engineOf(run: E.Run, brain: E.Brain, more: { busy?: { most: number; waits: number[] }; browsers?: E.Browsers } = {}) {
  const saves: { run: E.Run; pause: unknown; detail?: string }[] = [];
  const engine = new E.RunEngine(run, { brain, browsers: more.browsers ?? browsers(), busy: more.busy, audit: async () => { throw new Error("already checked"); },
    store: { run: async (r, pause, progress) => { saves.push({ run: structuredClone(r), pause, detail: progress?.detail }); }, visit: async () => {}, image: async () => {} } });
  return { engine, saves };
}
const until = async (ok: () => boolean) => { for (let n = 0; !ok(); n++) { if (n > 500) throw new Error("Waited too long"); await new Promise((go) => setTimeout(go, 5)); } };
const visit = (brain: E.Brain, b = browsers()) => E.playVisit(E.newVisit("V01", example.visits[0]!.persona, "desktop"), { setup: { ...example.setup, subject: undefined }, brain, browsers: b, signal, save: async () => {}, update: () => {} });
afterEach(() => vi.useRealTimers());

describe("finish now", () => {
  it("is kept with the test, so the next runner doesn't send the visitors out again", async () => {
    let engine: E.RunEngine | undefined;
    // The runner goes away while the report is written.
    const first = engineOf(unfinished(), brainOf((r) => { if (r.job === "report") engine!.abandon(); return undefined; }));
    engine = first.engine;
    await engine.finishNow();
    await engine.play().catch(() => {});
    const saved = first.saves.at(-1)!.run;
    expect(saved.ending).toBe(true);
    const brain = brainOf(), again = engineOf({ ...saved, visits: unfinished().visits }, brain), played = await again.engine.play();
    expect(brain.asked.filter((r) => r.job === "visitors")).toEqual([]);
    expect([played.status, played.visits[0]!.status, played.ending]).toEqual(["finished", { stopped: {} }, undefined]);
  });
  it("told twice does no harm, and a test nobody finished early says nothing of it", async () => {
    const twice = engineOf(unfinished(), brainOf());
    void twice.engine.finishNow(); void twice.engine.finishNow();
    expect((await twice.engine.play()).status).toBe("finished");
    const usual = engineOf(unfinished(), brainOf());
    await usual.engine.play();
    expect(usual.saves.some((s) => "ending" in s.run)).toBe(false);
  });
});

describe("a busy Claude", () => {
  const busy = () => new E.ClaudeError("Claude is busy.", { stopsRun: true, busy: true });
  it("is asked again for a while, and the test goes on by itself", async () => {
    const { engine, saves } = engineOf(unfinished(), brainOf((_r, n) => { if (n < 4) throw busy(); return undefined; }), { busy: { most: 1000, waits: [1, 2] } });
    expect((await engine.play()).status).toBe("finished");
    expect(saves.every((s) => s.pause === null)).toBe(true);
  });
  it("pauses the test after that, and a resume goes on where it was", async () => {
    let down = true;
    const brain = brainOf(() => { if (down) throw busy(); return undefined; }), { engine, saves } = engineOf(unfinished(), brain, { busy: { most: 30, waits: [5] } }), played = engine.play();
    await until(() => engine.pause !== null);
    expect(engine.pause).toBe("owner");
    await until(() => saves.at(-1)!.pause === "owner");
    expect(saves.at(-1)!.detail).toBe(E.BUSY_PAUSE);
    const asked = brain.asked.length;
    await new Promise((go) => setTimeout(go, 40));
    expect(brain.asked.length).toBe(asked);
    down = false;
    engine.resume();
    const run = await played;
    expect([run.status, run.failure, run.visits.every((v) => "finished" in v.status || "stopped" in v.status || "failed" in v.status)]).toEqual(["finished", undefined, true]);
    expect(run.visits[0]!.status).toEqual({ finished: {} });
  });
  it("still ends the test at once for a refused key", async () => {
    const brain = brainOf(() => { throw new E.ClaudeError("No key", { stopsRun: true }); }), { engine } = engineOf(unfinished(), brain, { busy: { most: 1000, waits: [1] } });
    expect((await engine.play()).status).not.toBe("finished");
    expect(brain.asked).toHaveLength(1);
  });
  it("can be stopped while it waits", async () => {
    const { engine } = engineOf(unfinished(), brainOf(() => { throw busy(); }), { busy: { most: 60_000, waits: [30_000] } }), played = engine.play();
    await new Promise((go) => setTimeout(go, 20));
    engine.cancel();
    expect((await played).status).not.toBe("finished");
  });
});

describe("an answer that can't be read", () => {
  const bad = [{ type: "tool_use", id: "bad", name: "act", input: { action: "fly" } }];
  it("from a visitor is asked for again, twice at most", async () => {
    const twice = brainOf((_r, n) => (n <= 2 ? bad : undefined));
    expect((await visit(twice)).status).toEqual({ finished: {} });
    expect(JSON.stringify(twice.asked[1]!.messages.at(-1))).toContain('"is_error":true');
    const always = brainOf(() => bad);
    await expect(visit(always)).rejects.toThrow();
    expect(always.asked).toHaveLength(3);
  });
  it("from the analyst is asked for again, twice at most", async () => {
    const analyse = (b: E.Brain) => new E.Analyst(b, example.setup.reportModel, signal, true).analyse({ ...structuredClone(example), analysis: undefined }, example.site!, example.audit!);
    const twice = brainOf((_r, n) => (n === 1 ? [{ type: "text", text: "{\"headline\":" }] : n === 2 ? [{ type: "text", text: "{}" }] : undefined));
    expect((await analyse(twice)).headline).toBe("h");
    expect(twice.asked.map((r) => r.messages.length)).toEqual([1, 3, 5]);
    const always = brainOf(() => [{ type: "text", text: "{}" }]);
    await expect(analyse(always)).rejects.toThrow();
    expect(always.asked).toHaveLength(3);
  });
});

it("a page that crashes ends the visit as broken, with what they saw before", async () => {
  const b = { device: "desktop", ...page() } as unknown as { crashed: boolean; picture: () => Promise<unknown>; click: () => Promise<null> }, look = b.picture;
  b.click = async () => { b.crashed = true; return null; };
  b.picture = async () => { if (b.crashed) throw new Error("page.screenshot: Target crashed"); return await look(); };
  const done = await visit(brainOf((_r, n) => (n === 1 ? [{ type: "tool_use", id: "c", name: "act", input: { ...leave, action: "click", leave_reason: "not_leaving", target: "Buy", x: 5, y: 5 } }] : undefined)), (async () => b) as unknown as E.Browsers);
  expect([done.status, done.leaveReason, done.steps.length, done.steps[0]!.nothingHappened]).toEqual([{ finished: {} }, "broken", 1, false]);
});
it("a page that crashes halfway the first time is climbOS's to play again, and says nothing about the site", async () => {
  const b = { device: "desktop", ...page() } as unknown as { crashed: boolean; picture: () => Promise<unknown>; click: () => Promise<null> }, look = b.picture;
  b.click = async () => { b.crashed = true; return null; };
  b.picture = async () => { if (b.crashed) throw new Error("page.screenshot: Target crashed"); return await look(); };
  const click = brainOf((_r, n) => (n === 1 ? [{ type: "tool_use", id: "c", name: "act", input: { ...leave, action: "click", leave_reason: "not_leaving", target: "Buy", x: 5, y: 5 } }] : undefined));
  await expect(E.playVisit(E.newVisit("V01", example.visits[0]!.persona, "desktop"), { setup: { ...example.setup, subject: undefined }, brain: click, browsers: (async () => b) as unknown as E.Browsers, signal, save: async () => {}, update: () => {}, crashIsOurs: true })).rejects.toBeInstanceOf(E.OwnFault);
});

it("someone a robot check stopped is told to leave it out of their answers: a person wouldn't have met it", async () => {
  const ends = async (reason: string) => { const brain = brainOf((_r, n) => (n === 1 ? [{ type: "tool_use", id: "c", name: "act", input: { ...leave, leave_reason: reason } }] : undefined)); await visit(brain); return JSON.stringify(brain.asked.at(-1)!.messages.at(-1)); };
  expect(await ends("bot_check")).toMatch(/check for robots.*[Ll]eave that out of your answers and ratings/);
  expect(await ends("bored")).not.toContain("check for robots");
});

it("a test that goes on after a failure and is then stopped doesn't show the old failure", async () => {
  const { engine } = engineOf({ ...unfinished(), failure: "climbOS can’t reach Claude right now." }, brainOf(() => { engine.cancel(); return undefined; }));
  expect((await engine.play()).failure).toBeUndefined();
});

describe("half an emoji", () => {
  it("never reaches Claude, wherever a text was cut", () => {
    const half = "Pots \ud83d", sent = JSON.stringify(body({ model: "claude-opus-5-5", system: [{ type: "text", text: half }], messages: [{ role: "user", content: [{ type: "text", text: half }, { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: half }] }] }], tools: [], schema: null, effort: "low", maxTokens: 10 } as unknown as E.Request));
    expect(sent).not.toMatch(/\\ud83d/i);
  });
  it("isn't left by a cut", () => {
    expect([cutUnits("ab🪴", 3), cutUnits("ab🪴", 4), cutUnits("abc", 9)]).toEqual(["ab", "ab🪴", "abc"]);
    expect([noHalves("a\ud83d"), noHalves("\udeb4a🪴")]).toEqual(["a", "a🪴"]);
  });
});
