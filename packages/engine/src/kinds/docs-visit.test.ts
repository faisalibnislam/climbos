// How long people last in a document, and whether a job post was ever on their screen.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, signal = new AbortController().signal, one = run.visits.find((v) => v.interview)!;
const subject = (type: E.Subject["type"]): E.Subject => ({ type, title: "Larkfield", files: [], fields: {} });
const leave = { action: "leave", comment: "Enough", count: 1, issue: "", leave_reason: "satisfied", mood: "neutral", target: "", text: "", x: 0, y: 0 }, down = { ...leave, action: "scroll_down", leave_reason: "not_leaving" };

/** Plays one person who does `acts`, then leaves. `seen` is what the screen answers each time it is asked. */
const played = async (type: E.Subject["type"], persona: E.Persona, acts: object[], seen?: (boolean | null)[]) => {
  const looked: string[] = [];
  let n = 0;
  const brain: E.Brain = { send: async (r) => {
    const over = JSON.stringify(r.messages.at(-1)).includes("The visit is over."), act = acts[n++] ?? leave;
    return { content: [{ type: "tool_use", id: `t${n}`, name: over ? "interview" : "act", input: over ? { ...one.interview, noticed: false } : act }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://scene.climbos.invalid/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), scroll: async () => {},
    settle: async () => 0, takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {}, ...(seen ? { sees: async (part: string) => { looked.push(part); return seen.shift()!; } } : {}),
  }) as unknown as E.Browser;
  const visit = await E.playVisit({ ...one, persona, steps: [] }, { setup: { ...run.setup, ownLanguage: false, condition: undefined, goal: undefined, subject: subject(type) }, brain, browsers, signal, save: async () => {}, update: () => {} });
  return { visit, looked };
};

/** How many actions someone takes in a neutral mood before they have had enough. */
const lasts = (p: E.Persona, pace?: number) => { const patience = new E.Patience(p, pace); let n = 0; while (!patience.isGone) { patience.spend("neutral", false, 0); n++; } return n; };
const middle = (all: number[]) => all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)]!;

describe("how long someone lasts in a document", () => {
  it("a person of middling patience gets past 30 slides or pages and can still go back", async () => {
    expect(middle(E.personas.map((p) => lasts(p)))).toBeLessThan(20);
    for (const type of ["deck", "proposal"] as const) {
      const k = E.KINDS[type]!, usual = middle(E.personas.map((p) => lasts(p, k.pace)));
      expect(usual).toBeGreaterThan(33);
      expect(k.steps!).toBeGreaterThan(33);
      const { visit } = await played(type, E.personas.find((p) => lasts(p, k.pace) === usual)!, Array.from({ length: 33 }, () => down));
      expect([type, visit.steps.length, visit.leaveReason]).toEqual([type, 34, "satisfied"]);
    }
  });
  it("the least patient still give up on a long one", () => {
    const k = E.KINDS.deck!;
    expect(Math.min(...E.personas.map((p) => lasts(p, k.pace)))).toBeLessThan(30);
  });
  it("only the price of a step changes: what annoys someone costs the same, and nothing changes without a pace", () => {
    const p = E.personas[0]!, cost = (pace: number | undefined, dead: boolean) => { const x = new E.Patience(p, pace); x.spend("neutral", dead, 0); return 100 - x.left; };
    expect(cost(0.35, false)).toBeCloseTo(cost(undefined, false) * 0.35);
    expect(cost(0.35, true) - cost(0.35, false)).toBeCloseTo(cost(undefined, true) - cost(undefined, false));
    expect(cost(1, true)).toBe(cost(undefined, true));
  });
});

describe("whether a job post was ever on someone's screen", () => {
  const own = '.row:has(a[href$="/job/own"]),a[href$="/job/own"]';
  it("is looked for on every screen until it was there", async () => {
    const { visit, looked } = await played("jobPost", one.persona, [down, down], [false, true]);
    expect([visit.onScreen, looked]).toEqual([true, [own, own]]);
    expect((await played("deck", one.persona, [], [true])).looked).toEqual([]);
  });
  it("someone who left before it was there doesn't count as passing over it", async () => {
    const { visit } = await played("jobPost", one.persona, [down], [false, false]);
    expect([visit.onScreen, E.neverReached(visit), E.noticedAd(visit)]).toEqual([false, true, false]);
    expect((await played("jobPost", one.persona, [down], [false, null])).visit.onScreen).toBeUndefined();
  });
  it("a feed keeps its own mark, and an article has one too", () => {
    expect(E.KINDS.banner!.own).toBe(E.OWN_BANNER);
    expect([E.KINDS.socialAd!.own, E.KINDS.socialPost!.own, E.KINDS.jobPost!.own]).toEqual([E.OWN_POST, E.OWN_POST, own]);
    for (const [type, k] of Object.entries(E.KINDS)) if (!["socialAd", "socialPost", "jobPost", "banner"].includes(type)) expect([type, k.own]).toEqual([type, k.scene === "shelf" ? `a[href$="${E.SHELF.own}"]` : undefined]);
  });
});
