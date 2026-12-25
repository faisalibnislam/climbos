// What the analyst is asked and told about documents, job posts and people with a screen reader.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, scene = "https://scene.climbos.invalid", signal = new AbortController().signal;
const file = (mime: string) => ({ files: [{ name: "a", mime, size: 1, asset: "a" }] });
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Night baker", text: "Bake bread", files: [], fields: { company: "Larkfield", seed: "s" }, ...over });
const analyst = async (work: (a: E.Analyst) => Promise<unknown>, answer?: unknown) => {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); if (!answer) throw new Error("recorded"); return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
  const result = await work(new E.Analyst(brain, "m", signal)).catch(() => null);
  return { asked: asked[0]!, result };
};
const as = (s: E.Subject | undefined, ...paths: string[]): E.Run => {
  const copy = structuredClone(run);
  copy.visits = copy.visits.map((v) => ({ ...v, steps: paths.map((p, index) => ({ ...(v.steps[0] ?? run.visits[0]!.steps[0]!), index, stoppedAt: undefined, url: scene + p })) }));
  return { ...copy, setup: { ...copy.setup, subject: s } };
};
const analyse = async (r: E.Run) => JSON.stringify((await analyst((a) => a.analyse(r, run.site!, run.audit!))).asked);
const wanted = "Gas certified, ten years in the trade";

describe("the writer of a document's report", () => {
  it("is told who the employer hopes to hear from, and where the post was", async () => {
    const s = subject("jobPost", { fields: { company: "Larkfield", seed: "s", wanted } }), r = as(s, "/", "/job/own"), told = await analyse(r);
    expect(told).toContain(`The employer hopes to hear from: “${wanted}”. In the group notes say whether the people who would apply look like that, and whether the others were right to pass. Judge by occupation and experience only.`);
    for (const v of E.completed(r)) expect(told).toContain(`place ${E.boardPlace(r.setup, v.persona.id)} of 8, opened it at step 0`);
    expect(told).toContain("Someone who didn't notice the post can't judge it.");
    expect(told).toContain("The study made the job site, the other posts and their order.");
    expect(await analyse(as(subject("jobPost"), "/"))).not.toContain("The employer hopes");
  });
  it("nobody who looks for a job is told that", async () => {
    const s = subject("jobPost", { fields: { company: "Larkfield", seed: "s", wanted } }), asked: E.Request[] = [], one = E.completed(run)[0]!;
    const leave = { action: "leave", comment: "Enough", count: 1, issue: "", leave_reason: "satisfied", mood: "neutral", target: "", text: "", x: 0, y: 0 };
    const brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); const n = asked.length; return { content: [{ type: "tool_use", id: `t${n}`, name: n === 1 ? "act" : "interview", input: n === 1 ? leave : { ...one.interview, noticed: true } }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    const browsers: E.Browsers = async (device) => ({ device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: `${scene}/`, title: "", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {} }) as unknown as E.Browser;
    await E.playVisit({ ...one, steps: [] }, { setup: { ...run.setup, ownLanguage: false, condition: undefined, goal: undefined, subject: s }, brain, browsers, signal, save: async () => {}, update: () => {} });
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(asked)).not.toContain(wanted);
    expect(JSON.stringify((await analyst((a) => a.situations(run.visits, run.site!, E.KINDS.jobPost!, s))).asked)).not.toContain(wanted);
  });
  it("is told what the study made, and only for these kinds", async () => {
    expect(await analyse(as(subject("deck", file(E.PPTX)), "/"))).toContain("Report nothing about how it looks");
    expect(await analyse(as(subject("deck", file(E.PDF)), "/"))).not.toContain("Report nothing about how it looks");
    expect(await analyse(as(subject("deck"), "/", "/s/2"))).toContain("in the deck: saw slides 1 and 2");
    for (const s of [undefined, subject("page"), subject("searchAd"), subject("socialPost")]) expect(await analyse(as(s, "/"))).not.toMatch(/The study made the (?:viewer|job site|inbox)|employer hopes|hoped people|screen reader and got|in the deck/);
  });
  it("is told what a one-pager should leave behind, which becomes the answer key", async () => {
    const s = subject("onePager", { fields: { points: "Saves a day a week\n- Costs nothing" } });
    expect(await analyse(as(s, "/"))).toContain("The writer hoped people would remember: “Saves a day a week”; “Costs nothing”. Say who did, and name only");
    const answer = { name: "N", purpose: "p", audience: "a", features: [{ name: "Other", primary: false }] };
    const key = async (x: E.Subject) => (await analyst((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), E.KINDS[x.type]!, x), answer)).result as E.Site;
    expect((await key(s)).features).toEqual([{ name: "Saves a day a week", primary: true }, { name: "Costs nothing", primary: true }]);
    expect((await key(subject("onePager"))).features).toEqual(answer.features);
    expect((await key(subject("deck", { fields: { points: "Ignored" } }))).features).toEqual(answer.features);
  });
  it("describes only the post under test", async () => {
    const { asked } = await analyst((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), E.KINDS.jobPost!, subject("jobPost")));
    expect(String(asked.system[0]!.text)).toContain("The post under test is “Night baker” at Larkfield. The other posts on the job site aren't part of it, so leave them out.");
  });
});

describe("people with a screen reader", () => {
  const reader = (r: E.Run) => { const v = E.completed(r)[0]!; v.persona = { ...v.persona, need: "screenReader" }; v.steps[0]!.heard = "Heading 1: “Fresh bread”"; return v; };
  it("are named to the writer, who doesn't mark them down for what was only visible", async () => {
    const r = structuredClone(run), v = reader(r);
    expect(await analyse(r)).toContain(`- ${v.id} used a screen reader and got no picture, only what it read out. Their problems are real for blind people even when the screen looks fine. Don't mark them down for missing what was only visible.`);
    expect(await analyse(run)).not.toContain("used a screen reader");
  });
  it("the second look reads what they heard, before the picture", async () => {
    const r = structuredClone(run), v = reader(r), look = async (x: E.Run) => (await analyst((a) => a.secondLook(x, { ...x.analysis!, findings: [{ ...x.analysis!.findings[0]!, evidence: [{ visitor: v.id, step: 0 }] }] }, async () => new Uint8Array([1])))).asked.messages[0]!.content as { type: string; text?: string }[];
    const blocks = await look(r), at = blocks.findIndex((b) => b.text === "What the screen reader read out at that step:\nHeading 1: “Fresh bread”");
    expect(at).toBeGreaterThan(0);
    expect(blocks[at + 1]!.type).toBe("image");
    expect(JSON.stringify(await look(structuredClone(run)))).not.toContain("screen reader read out");
  });
});

describe("money in a proposal is the company's", () => {
  const persona = raw.run.setup.personas[0] as unknown as E.Persona, device = raw.run.setup.devices?.[0] ?? { width: 1280, height: 800, isMobile: false };
  const line = (type: E.SubjectType | null, priceSensitivity: number) => E.person({ ...persona, priceSensitivity } as E.Persona, device as never, [], type ? E.KINDS[type]! : undefined).split("\n").find((l) => l.startsWith("- Price:"))!;
  it.each([0, 30, 60, 95])("a reader whose price sensitivity is %i weighs it for their company, not for themselves", (n) => {
    expect(line("proposal", n)).toContain("your company");
    expect(line("proposal", n)).not.toMatch(/free or cheap|matters to you/);
  });
  it("a website's visitor and a one-pager's reader still weigh it for themselves", () => {
    expect(line(null, 1)).toBe("- Price: Price hardly matters to you.");
    expect(line("onePager", 1)).toBe("- Price: Price hardly matters to you.");
  });
});
