// On 25 December 2026 a real test lost 5 of its 10 visitors because climbOS's own machine was too busy to take a picture in time. Such a visit is played again.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, interview = example.visits.find((v) => v.interview)!.interview!;
const leave = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
const draft = { headline: "h", summary: "s", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
/** Plays three visitors. `fail` says what goes wrong as the nth browser opens its page. */
async function play(fail: (opened: number) => Error | null, crash: (opened: number) => boolean = () => false, over?: (engine: E.RunEngine) => void) {
  let opened = 0, id = 0, told = 0;
  const run: E.Run = { ...structuredClone(example), analysis: undefined, visits: structuredClone(example.visits).slice(0, 3).map((v) => ({ ...E.newVisit(v.id, v.persona, v.device), situation: "You need a tent." })) };
  run.setup.parallelVisitors = 1;
  const brain: E.Brain = { async send(r) {
    const over = JSON.stringify(r.messages.at(-1)).includes("closed the");
    const content = r.job !== "visitors" ? [{ type: "text", text: JSON.stringify(draft) }] : [{ type: "tool_use", id: `t${++id}`, name: over ? "interview" : "act", input: over ? interview : leave }];
    return { content: content as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const browsers = (async (device: E.Device) => { const n = ++opened; return {
    device, crashed: crash(n), open: async () => 1, picture: async () => { const e = crash(n) ? new Error("Target crashed") : fail(n); if (e) throw e; return { jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }; },
    state: async () => ({ url: "https://a.com/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {}, settle: async () => 0, click: async () => null, options: async () => [], takeEvents: () => ({ stopped: null, dialog: null, loadError: null }),
  }; }) as unknown as E.Browsers;
  const engine = new E.RunEngine(run, { brain, browsers, ours: () => { told++; }, audit: async () => { throw new Error("already checked"); }, store: { run: async () => {}, visit: async () => {}, image: async () => {} } });
  const done = await engine.play();
  if (over) over(engine);
  return { opened, told, ends: done.visits.map((v) => ("failed" in v.status ? v.status.failed._0 : Object.keys(v.status)[0])), order: done.visits.map((v) => v.id) };
}

describe("a visit climbOS's own machine cut short", () => {
  it("is played again after the others, and counts like any other", async () => {
    const r = await play((n) => (n === 1 ? new E.OwnFault("climbOS’s server was too busy.") : null));
    expect(r).toEqual({ opened: 4, told: 1, ends: ["finished", "finished", "finished"], order: ["V01", "V02", "V03"] });
  });
  it("is played again only once", async () => {
    const r = await play((n) => (n === 1 || n === 4 ? new E.OwnFault("climbOS’s server was too busy.") : null));
    expect(r).toEqual({ opened: 4, told: 2, ends: ["climbOS’s server was too busy.", "finished", "finished"], order: ["V01", "V02", "V03"] });
  });
  it("a page that crashes is played again too: more often than not the machine ran out of memory", async () => {
    expect(await play(() => null, (n) => n === 1)).toEqual({ opened: 4, told: 1, ends: ["finished", "finished", "finished"], order: ["V01", "V02", "V03"] });
  });
  it("a page that crashes twice is the page's own doing", async () => {
    const r = await play(() => null, (n) => n === 1 || n === 4);
    expect([r.opened, r.told, r.ends[0]]).toEqual([4, 1, "The page crashed as it opened."]);
  });
  it("any other failure isn't, since it would end the same way", async () => {
    const r = await play((n) => (n === 1 ? new Error("The website didn’t open.") : null));
    expect([r.opened, r.told, r.ends[0]]).toEqual([3, 0, "The website didn’t open."]);
  });
  it("ends the test as climbOS's own fault only when that is why nobody got through", async () => {
    const said: [boolean, string | undefined][] = [], note = (e: E.RunEngine) => { said.push([e.ownFault, e.run.failure?.slice(0, 26)]); };
    await play(() => new E.OwnFault("climbOS’s server was too busy."), () => false, note);
    await play(() => new Error("The website didn’t open."), () => false, note);
    await play((n) => (n === 1 ? new E.OwnFault("climbOS’s server was too busy.") : null), () => false, note);
    expect(said).toEqual([[true, "No visitor finished, so th"], [false, "No visitor finished, so th"], [false, undefined]]);
  });
});
