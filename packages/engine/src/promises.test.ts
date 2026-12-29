// Promise against reality: at the first screen of a website people say what they expect, and at the end whether it was so.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, signal = new AbortController().signal, one = base.visits.find((v) => v.interview)!;
const act = { action: "scroll_down", comment: "Hm", count: 1, issue: "", leave_reason: "not_leaving", mood: "neutral", target: "", text: "", x: 0, y: 0 };
const interview = { ...one.interview!, for_them: true, objections: [{ what: "No price", page: "Home" }], kept_promise: { answer: "broken", different: " It costs $20 ", page: " Pricing " } };

/** One visit with these actions, then the closing questions. Gives the visit and every request. */
async function visit(acts: object[], o: { setup?: Partial<E.Setup>; persona?: Partial<E.Persona>; interview?: object } = {}) {
  const asked: E.Request[] = [];
  const brain: E.Brain = { send: async (r) => {
    const n = asked.push(structuredClone(r)) - 1, input = acts[n] ?? o.interview ?? interview;
    return { content: [{ type: "tool_use", id: `t${n}`, name: n < acts.length ? "act" : "interview", input: input as never }], stopReason: "tool_use", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  let y = 0;
  const browsers: E.Browsers = async (device) => ({ device, crashed: false, open: async () => 1, settle: async () => 0, scroll: async () => { y += 10; }, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array([y]) }), state: async () => ({ url: "https://a.com/", title: "A", y, height: 100, view: 10, textLength: 1 }), takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {} }) as unknown as E.Browser;
  const v = await E.playVisit({ ...one, persona: { ...one.persona, ...o.persona }, steps: [] }, { setup: { ...base.setup, ...o.setup }, brain, browsers, signal, save: async () => {}, update: () => {} });
  return { v, asked };
}
const leave = { ...act, action: "leave", leave_reason: "satisfied" };
const said = (r: E.Request) => JSON.stringify(r.messages.at(-1)), tools = (r: E.Request) => r.tools as unknown as { name: string; input_schema: { properties: Record<string, unknown>; required: string[] } }[];

describe("a visitor to a website", () => {
  it("says at the first screen what they expect, and only there", async () => {
    const { v, asked } = await visit([{ ...act, expects: " Pots at a glance " }, { ...act, expects: "Something else" }, leave]);
    expect(v.steps.map((s) => s.act.expects)).toEqual(["Pots at a glance", undefined, undefined]);
    expect(said(asked[0]!)).toContain("With your first action");
    // Never required, so nobody has to fill it in again. The tools stay the same all along, which keeps the conversation in the cache.
    expect(tools(asked[0]!)[0]!.input_schema.properties).toHaveProperty("expects");
    expect(tools(asked[0]!)[0]!.input_schema.required).not.toContain("expects");
    expect(asked[3]!.tools).toEqual(asked[0]!.tools);
    expect(said(asked[1]!)).not.toContain("expect");
  });
  it("isn't asked twice when they expected nothing", async () => {
    const { v, asked } = await visit([leave]);
    expect(asked.length).toBe(2);
    expect(v.steps[0]!.act).not.toHaveProperty("expects");
    expect(said(asked[1]!)).toContain("You didn't say what you expected");
  });
  it("is told at the end what they expected, that every answer is normal, and what an objection isn't", async () => {
    const { v, asked } = await visit([{ ...leave, expects: "Pots at\na glance" }]), end = said(asked[1]!);
    expect(end).toContain("“Pots at a glance”");
    expect(end).toMatch(/never_checked is a normal answer/);
    expect(end).toMatch(/An empty list is a normal answer/);
    expect(end).toMatch(/isn't for someone like them/);
    expect(v.interview).toMatchObject({ for_them: true, objections: [{ what: "No price", page: "Home" }], kept_promise: { answer: "broken", different: "It costs $20", page: "Pricing" } });
  });
  it("isn't lost when a chat app leaves these answers out, and is asked again when they can't be read", async () => {
    const { v, asked } = await visit([leave], { interview: one.interview! });
    expect([asked.length, v.interview]).toEqual([2, one.interview]);
    await expect(visit([leave], { interview: { ...interview, objections: "none" } })).rejects.toThrow("couldn’t be read");
  });
  it("hears no such thing before the end", async () => {
    const { asked } = await visit([{ ...act, expects: "Pots" }, leave]);
    for (const r of asked.slice(0, 2)) expect(JSON.stringify([r.system, r.messages, (r.tools as unknown[]).map((t) => (t as { description: string }).description)])).not.toMatch(/objection|kept_promise|buying/);
  });
  it("is asked the same when a screen reader reads the page out", () => {
    const heard = E.heardAct(E.KINDS.website!.act).input_schema.properties;
    expect(heard).toHaveProperty("expects");
    expect(E.heardStudy(E.KINDS.website!.opening({ ...base.setup, mode: "blind" }, ""))).not.toMatch(/screen/i);
  });
});
it("nobody else is asked", async () => {
  // A portfolio is a website somebody visits, so it is asked as one.
  for (const [type, kind] of Object.entries(E.KINDS)) if (type !== "website" && type !== "portfolio") expect([type, JSON.stringify([kind!.act, kind!.interview, kind!.reads ?? null]).match(/"(expects|for_them|objections|kept_promise)"/)]).toEqual([type, null]);
  const battle: E.Battle = { goal: "Pots", sites: [{ id: "a", name: "A", url: "https://a.com", own: true }, { id: "b", name: "B", url: "https://b.com", own: false }] };
  expect(JSON.stringify([E.kindOf({ battle }).act, E.kindOf({ battle }).interview])).not.toMatch(/"(expects|for_them|objections|kept_promise)"/);
  const { v, asked } = await visit([{ ...leave, expects: "x" }], { setup: { subject: { type: "page", title: "T", text: "x", files: [], fields: {} } }, interview: one.interview! });
  expect(v.steps[0]!.act).not.toHaveProperty("expects");
  expect(JSON.stringify(asked)).not.toMatch(/what you expected|objections/);
});

/** The example test with what people expected and found. */
type Told = { expects?: string; answer?: E.KeptPromise["answer"]; different?: string; page?: string } | null;
function told(all: Told[], found_at?: { visitor: string; step: number }[]): E.Run {
  const run = structuredClone(base);
  run.visits = E.completed(run).slice(0, all.length);
  run.visits.forEach((v, n) => { const t = all[n]; if (!t) return; if (t.expects) v.steps[0]!.act.expects = t.expects; v.interview = { ...v.interview!, for_them: true, objections: [], ...(t.answer ? { kept_promise: { answer: t.answer, different: t.different ?? "", page: t.page ?? "" } } : {}) }; });
  return { ...run, analysis: { ...run.analysis!, stops: { wants: "buying", groups: [], ...(found_at ? { foundAt: found_at } : {}) } } };
}
describe("what became of it", () => {
  const ids = E.completed(base).map((v) => v.id);
  it("says who found what they expected and who didn't, broken ones first", () => {
    const run = told([{ expects: "A shop", answer: "kept" }, { expects: "Free", answer: "partly", different: "Free for a week" }, { expects: "Same day", answer: "broken", different: "Three weeks", page: "Delivery" }, { expects: "Help", answer: "never_checked" }, { answer: "broken" }, null], [{ visitor: ids[2]!, step: 1 }, { visitor: ids[1]!, step: 99 }]);
    expect(E.promises(run)).toEqual([
      { visitor: ids[2], expected: "Same day", found: "Three weeks", page: "Delivery", how: "broken", kept: false, first: 0, broke: 1 },
      { visitor: ids[1], expected: "Free", found: "Free for a week", page: "", how: "partly", kept: false, first: 0, broke: null },
      { visitor: ids[0], expected: "A shop", found: "", page: "", how: "kept", kept: true, first: 0, broke: null },
      { visitor: ids[3], expected: "Help", found: "", page: "", how: "never_checked", kept: false, first: 0, broke: null },
    ]);
    expect(E.promises(base)).toEqual([]);
  });
  it("finds the screen by the page's name when the writer named none, and never guesses", () => {
    const run = told([{ expects: "Free", answer: "broken", different: "It costs", page: "Plans and pricing" }, { expects: "Free", answer: "broken", different: "It costs", page: "Somewhere" }]);
    run.visits[0]!.steps[1]!.pageTitle = "Plans and pricing | Pots";
    expect(E.promises(run).map((p) => p.broke)).toEqual([1, null]);
  });
  it("gives the writer the broken ones, and takes only steps that exist", async () => {
    const run = told([{ expects: "Free", answer: "broken", different: "It\ncosts", page: "Pricing" }, { expects: "A shop", answer: "kept" }]);
    let read = "";
    const brain: E.Brain = { send: async (r) => { read = JSON.stringify(r); return { content: [{ type: "text", text: JSON.stringify({ headline: "", summary: "", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [], stops: { wants: "buying", reasons: [], study: [], found_at: [{ visitor: ids[0], step: 1 }, { visitor: ids[0], step: 0 }, { visitor: ids[1], step: 1 }, { visitor: ids[0], step: 500 }] } }) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    const got = await new E.Analyst(brain, "m", signal).analyse(run, run.site!, run.audit!);
    expect(read).toContain(`- ${ids[0]} expected “Free”. Not so, on “Pricing”: “It costs”`);
    expect(read).not.toContain("expected “A shop”");
    expect(got.stops!.foundAt).toEqual([{ visitor: ids[0], step: 1 }]);
  });
});
