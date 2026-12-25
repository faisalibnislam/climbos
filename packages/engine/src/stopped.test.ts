// What the study does itself is never held against the website: a final button it stopped, and a picture taken while the page was still moving. Both came from the first real test on dbed534a, 2026-12-25.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, signal = new AbortController().signal, one = run.visits.find((v) => v.interview && v.steps.length)!;
const act = { action: "click", comment: "Send it", count: 1, issue: "", leave_reason: "not_leaving", mood: "interested", target: "Send", text: "", x: 5, y: 5 }, leave = { ...act, action: "leave", leave_reason: "task_done" };

/** Plays one visit and gives what the interview was asked with. `stops` is the button the study stops at each step. */
async function asked(...stops: (string | null)[]) {
  let n = 0, last = "";
  const brain: E.Brain = { send: async (r) => {
    const end = JSON.stringify(r.messages.at(-1)), over = end.includes("The visit is over.");
    if (over) last = end;
    return { content: [{ type: "tool_use", id: `t${++n}`, name: over ? "interview" : "act", input: over ? one.interview : n > stops.length ? leave : act }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  let k = 0;
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.example/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), scroll: async () => {}, click: async () => null, hover: async () => {}, options: async () => [],
    settle: async () => 0, takeEvents: () => ({ stopped: stops[k++] ?? null, dialog: null, loadError: null }), close: async () => {},
  }) as unknown as E.Browser;
  await E.playVisit({ ...one, persona: { ...one.persona, need: "none" }, steps: [] }, { setup: { ...run.setup, ownLanguage: false, condition: undefined, goal: undefined }, brain, browsers, signal, save: async () => {}, update: () => {} });
  return last;
}

describe("a final button that the study stopped", () => {
  it("is explained again before the questions, so nobody complains that nothing came after it", async () => {
    const told = await asked("Make it happen", null);
    expect(told).toContain("The study itself stopped “Make it happen”");
    expect(told).toContain("Leave that out of your answers");
  });
  it("names each button once", async () => {
    const told = await asked("Send", "Pay now", "Send");
    expect(told).toContain("stopped “Send” and “Pay now”, so");
  });
  it("isn't mentioned when nothing was stopped", async () => { expect(await asked(null)).not.toContain("The study itself stopped"); });
});

describe("a picture that was taken too early", () => {
  const step = (index: number, o: Partial<E.Step> = {}): E.Step => ({ ...one.steps[0]!, index, url: "https://a.example/#solutions", screenshot: `V01-0${index}.jpg`, nothingHappened: false, stoppedAt: undefined, scrolled: 400, act: { ...act, target: `Button ${index}` } as unknown as E.Act, ...o });
  const look = async (area: E.FindingArea, next: Partial<E.Step>) => {
    const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); throw new Error("recorded"); } };
    const visits = [{ ...one, id: "V01", steps: [step(0), step(1, next)] }], finding = { ...run.analysis!.findings[0]!, id: "F1", area, visitors: ["V01"], evidence: [{ visitor: "V01", step: 0 }] };
    const pictures: string[] = [];
    await new E.Analyst(brain, "m", signal).secondLook({ ...run, visits }, { ...run.analysis!, findings: [finding] }, async (name) => { pictures.push(name); return new Uint8Array([1]); }).catch(() => {});
    return { pictures, rules: JSON.stringify(asked[0]!.system), material: JSON.stringify(asked[0]!.messages) };
  };
  it("is checked against the next picture of the same place, and the action between them is told", async () => {
    const { pictures, rules, material } = await look("visual", {});
    expect(pictures).toEqual(["V01-00.jpg", "V01-01.jpg"]);
    expect(material).toContain("The same place one step later, after they did this: click “Button 0”");
    expect(rules).toContain("still moving");
  });
  it.each([["another page", { url: "https://a.example/about" }], ["another place on the page", { scrolled: 900 }]])("isn't compared with %s", async (_, next) => {
    const { pictures, rules } = await look("visual", next);
    expect(pictures).toEqual(["V01-00.jpg"]);
    expect(rules).not.toContain("still moving");
  });
  it("costs no second picture for a problem that isn't about how the page looks", async () => { expect((await look("pricing", {})).pictures).toEqual(["V01-00.jpg"]); });
});
