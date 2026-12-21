// What a searcher is told, and when: nothing gives the ad away before the visit is over.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, start = run.visits.find((v) => v.interview)!;
const ad: E.Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: { business: "Larkfield Plumbing", headlines: "Fast repairs\nOpen now\nCall today" } };
const leave = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };

/** Plays one visitor who does `acts` in turn, and returns every request. */
const played = async (setup: E.Setup, acts: object[], over: Partial<E.Browser> = {}) => {
  const asked: E.Request[] = [];
  const brain: E.Brain = { send: async (r) => {
    asked.push(structuredClone(r));
    const n = asked.length, act = acts[n - 1];
    return { content: [{ type: "tool_use", id: `t${n}`, name: act ? "act" : "interview", input: act ?? start.interview }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://scene.climbos.invalid/", title: "emergency plumber", y: 0, height: 1, view: 1, textLength: 1 }),
    settle: async () => 0, takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), press: async () => {}, close: async () => {}, ...over,
  }) as unknown as E.Browser;
  await E.playVisit({ ...start, situation: "Your sink is leaking", steps: [] }, { setup, brain, browsers, signal: new AbortController().signal, save: async () => {}, update: () => {} });
  return asked;
};
const words = (m: E.Message) => JSON.stringify(m.content);
const setupOf = (subject?: E.Subject): E.Setup => ({ ...run.setup, mode: "motivation", ownLanguage: false, condition: undefined, goal: undefined, subject });

describe("a searcher and the ad", () => {
  it("hears nothing of an ad under test until the visit is over, and is then asked about it by name", async () => {
    const asked = await played(setupOf(ad), [leave]);
    expect(asked).toHaveLength(2);
    expect(JSON.stringify([asked[0]!.messages, asked[0]!.tools])).not.toMatch(/\bads?\b|advert|Larkfield|Fast repairs/i);
    expect(JSON.stringify(asked[0]!.system)).not.toMatch(/advertis|Larkfield|Fast repairs|ad (?:is|being) tested/i);
    const last = words(asked[1]!.messages.at(-1)!);
    expect(last).toContain("You closed the results page. The visit is over.");
    expect(last).toContain("the ad from “Larkfield Plumbing”");
    expect(last).toContain("Not noticing it, skipping it and not clicking it are all normal.");
  });
  it("closes the results page when the page crashes", async () => {
    const crashed = await played(setupOf(ad), [{ ...leave, action: "escape", leave_reason: "not_leaving" }], { crashed: true });
    expect(words(crashed[1]!.messages.at(-1)!)).toContain("You closed the results page.");
  });
  it("every other kind ends as it always did", async () => {
    const end = async (subject?: E.Subject) => words((await played(setupOf(subject), [leave]))[1]!.messages.at(-1)!);
    for (const [type, noun] of [[undefined, "website"], ["page", "page"], ["newsletter", "newsletter"], ["coldEmail", "email"]] as const)
      expect(await end(type && { type, title: "Hi", files: [], fields: {} })).toContain(JSON.stringify(E.over(`You closed the ${noun}.`)));
  });
  it("the marks of the other kinds hold, and an ad's covers its closing questions", () => {
    const mark = (type: E.Subject["type"]) => E.promptsMark({ ...run.setup, subject: { type, title: "Hi", files: [], fields: {} } });
    expect([E.promptsMark(), mark("page"), mark("newsletter"), mark("coldEmail")]).toEqual(["1b556a5b8b6d6533", "7136afd0365bde2c", "97b5ef5a602ee94a", "ac038b97024b3893"]);
    const k = E.KINDS.searchAd!, before = mark("searchAd"), closing = k.closing;
    try { k.closing = () => "Something else"; expect(mark("searchAd")).not.toBe(before); } finally { k.closing = closing; }
  });
});
