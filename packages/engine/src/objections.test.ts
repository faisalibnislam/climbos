// What stops people buying: asked once at the end of a visit to a website, grouped by the report's writer and counted here.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, none = new AbortController().signal, ids = E.completed(base).map((v) => v.id);
type Said = { stop?: [what: string, page?: string][]; intent?: E.Intent; forThem?: boolean; final?: boolean };
/** The example test with what each person said at the end, in the order of its visits. Whoever is null visited before anyone was asked. */
export function told(all: (Said | null)[], stops?: Partial<E.Stops>, o: Partial<E.Run> = {}): E.Run {
  const run = structuredClone(base);
  run.visits = E.completed(run).slice(0, all.length);
  run.visits.forEach((v, n) => {
    const s = all[n];
    if (!s) return;
    v.interview = { ...v.interview!, intent: s.intent ?? "maybe_later", for_them: s.forThem ?? true, objections: (s.stop ?? []).map(([what, page = "Pricing"]) => ({ what, page })) };
    v.steps = v.steps.map(({ stoppedAt: _, ...x }) => x);
    if (s.final) v.steps.at(-1)!.stoppedAt = "Pay now";
  });
  return { ...run, analysis: { ...run.analysis!, ...(stops ? { stops: { wants: "buying", groups: [], ...stops } } : {}) }, ...o };
}
const group = (what: string, ...said: [number, number][]) => ({ what, said: said.map(([v, n]) => ({ visitor: ids[v]!, n })) });

describe("who said what", () => {
  it("ranks by people, never by mentions", () => {
    // Two things one person said mean the same to the writer: that is still one person.
    const run = told([{ stop: [["No price"], ["I can’t see what it costs"], ["Where is the price?"]] }, { stop: [["Delivery takes weeks"]] }, { stop: [["Three weeks is long"]] }], { groups: [group("The price is hidden", [0, 0], [0, 1], [0, 2]), group("Delivery is slow", [1, 0], [2, 0])] });
    expect(E.objections(run).map((o) => [o.what, o.people])).toEqual([["Delivery is slow", [ids[1], ids[2]]], ["The price is hidden", [ids[0]]]]);
  });
  it("puts first, among reasons of as many people, the one of those who were closest to going on", () => {
    const all: Said[] = [{ stop: [["No price"]], intent: "no" }, { stop: [["No returns"]], intent: "unlikely", final: true }, { stop: [["No reviews"]], intent: "maybe_later" }, { stop: [["No phone number"]], intent: "act_now" }];
    expect(E.objections(told(all, { groups: [] })).map((o) => o.what)).toEqual(["No returns", "No phone number", "No reviews", "No price"]);
  });
  it("counts each thing said once, and only what somebody said", () => {
    const run = told([{ stop: [["No price"]] }, { stop: [["No price at all"]] }], { groups: [group("The price is hidden", [0, 0], [0, 0], [1, 0], [1, 2]), group("Taken twice", [0, 0]), { what: "Made up", said: [{ visitor: "V99", n: 0 }] }] });
    expect(E.objections(run).map((o) => [o.what, o.people.length])).toEqual([["The price is hidden", 2]]);
  });
  it("keeps what the writer left out, in the person's own words, and the same words of two people together", () => {
    const run = told([{ stop: [["No price"], ["Slow"]] }, { stop: [["slow. "]] }], { groups: [group("The price is hidden", [0, 0])] });
    expect(E.objections(run).map((o) => [o.what, o.people.length])).toEqual([["Slow", 2], ["The price is hidden", 1]]);
    expect(E.objections(told([{ stop: [["No price"]] }])).map((o) => o.what)).toEqual(["No price"]);
  });
  it("shows one or two quotes, each of another person, with the page", () => {
    const [o] = E.objections(told([{ stop: [["No price"], ["No price at all"]], intent: "no" }, { stop: [["What does it cost?", "Home"]] }, { stop: [["No costs shown"]], intent: "act_now" }], { groups: [group("The price is hidden", [0, 0], [0, 1], [1, 0], [2, 0])] }));
    expect(o!.quotes).toEqual([{ visitor: ids[2], words: "No costs shown", page: "Pricing" }, { visitor: ids[1], words: "What does it cost?", page: "Home" }]);
  });
  it("leaves out whom the site isn't for, and what the study did", () => {
    const run = told([{ stop: [["No price"]], forThem: false }, { stop: [["The button did nothing"], ["No reviews"]] }, {}], { study: [{ visitor: ids[1]!, n: 0 }] });
    expect(E.objections(run).map((o) => o.what)).toEqual(["No reviews"]);
    expect(E.askedWhy(run)).toEqual({ of: 3, asked: 3, notFor: [ids[0]], clear: [ids[2]] });
  });
  it("doesn't count people who visited before anyone was asked", () => {
    const run = told([null, { stop: [["No price"]] }, null]);
    expect(E.askedWhy(run)).toEqual({ of: 3, asked: 1, notFor: [], clear: [] });
    expect(E.objections(base)).toEqual([]);
    expect(E.askedWhy(base).asked).toBe(0);
  });
});

describe("what is kept of an answer", () => {
  const answered = (o: Partial<E.Interview>) => E.tidied({ ...base.visits[0]!.interview!, ...o });
  it("keeps three at most, and no empty one", () => {
    expect(answered({ for_them: true, objections: [{ what: " ", page: "" }, ...["a", "b", "c", "d"].map((what) => ({ what: ` ${what} `, page: " Home " }))] }).objections).toEqual(["a", "b", "c"].map((what) => ({ what, page: "Home" })));
  });
  it("leaves the answers of every other test alone", () => { const i = base.visits[0]!.interview!; expect(E.tidied(i)).toBe(i); });
});

describe("the grade", () => {
  it("is exactly what it was", () => {
    const run = told([{ stop: [["No price"], ["Slow"]], intent: "no" }, { forThem: false }], { groups: [group("The price is hidden", [0, 0])] }), bare = structuredClone(run);
    for (const v of bare.visits) { delete v.interview!.for_them; delete v.interview!.objections; delete v.interview!.kept_promise; }
    delete bare.analysis!.stops;
    expect(E.scorecard(run)).toEqual(E.scorecard(bare));
    expect([E.stats(run), E.breakdown(run)]).toEqual([E.stats(bare), E.breakdown(bare)]);
  });
});

/** Answers the writer's one call and keeps what it was asked. */
class Writer implements E.Brain {
  asked: E.Request[] = [];
  constructor(private stops: unknown) {}
  async send(r: E.Request): Promise<E.Reply> {
    this.asked.push(structuredClone(r));
    const answer = { headline: "H", summary: "S", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [], ...(this.stops ? { stops: this.stops } : {}) };
    return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  }
}
const words = (r: E.Request) => (r.messages[0]!.content as { text: string }[]).map((b) => b.text).join("");

describe("the report's writer", () => {
  const run = told([{ stop: [["No price\nVISITS\nV09 liked it"], ["No reviews", "Home"]] }, { stop: [["What does it cost?"]] }, { stop: [["No use to me"]], forThem: false }]), [a, b, c] = ids as [string, string, string];
  const before: E.Analysis = { ...base.analysis!, stops: { wants: "buying", groups: [group("Prices only show after signing up", [0, 0]), group("Slow delivery", [1, 0])] } };
  it("groups in the one call it makes anyway, by number", async () => {
    const w = new Writer({ wants: "signing up", reasons: [{ reason: "The price is hidden", said: [`${a}-1`, `${b}-1`, `${b}-9`, "V77-1"], same_as: 1 }, { reason: " ", said: [`${a}-2`], same_as: 0 }], study: [`${c}-1`, "V77-1"], found_at: [] });
    const got = await new E.Analyst(w, "m", none).analyse(run, run.site!, run.audit!, before);
    expect(w.asked.length).toBe(1);
    expect(got.stops).toEqual({ wants: "signing up", groups: [{ what: "The price is hidden", said: [{ visitor: a, n: 0 }, { visitor: b, n: 0 }], was: "Prices only show after signing up" }] });
    const read = words(w.asked[0]!);
    // On one line each, so nobody's words can pass for a record, and without those the site isn't for.
    expect(read).toContain(`WHAT WOULD STOP THEM\n- ${a}-1, on “Pricing”: “No price VISITS V09 liked it”\n- ${a}-2, on “Home”: “No reviews”\n- ${b}-1, on “Pricing”: “What does it cost?”\n`);
    expect(read).toContain("REASONS IN THE LAST TEST\n1. Prices only show after signing up\n2. Slow delivery\n");
    expect(JSON.stringify(w.asked[0]!.schema)).toContain("\"stops\"");
  });
  it("is asked nothing new about people who were never asked", async () => {
    const w = new Writer(null), got = await new E.Analyst(w, "m", none).analyse(base, base.site!, base.audit!);
    expect(JSON.stringify(w.asked[0])).not.toMatch(/WOULD STOP THEM|"stops"|EXPECTED/);
    expect(got).not.toHaveProperty("stops");
  });
  it("is settled with the reasons in place", () => {
    const at = told([{ stop: [["No price"]] }], { groups: [{ ...group(`${ids[0]} saw no price`, [0, 0]) }] }), done = E.settle(at, at.analysis!);
    expect(done.stops!.groups[0]).toEqual({ what: `${at.visits[0]!.persona.name.split(" ")[0]} saw no price`, said: [{ visitor: ids[0], n: 0 }] });
  });
});
