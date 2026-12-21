// Confirmed findings: a second group of three plays the same test inside the run, and findings both groups hit are marked "seen twice".
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, signal = new AbortController().signal;
const interview = run.visits.find((v) => v.interview)!.interview!;
const act = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
const browsers: E.Browsers = async (device) => ({ device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.com/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {} }) as unknown as E.Browser;
const reply = (r: E.Request, content: unknown): E.Reply => ({ content: content as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model });
const said = (r: E.Request) => JSON.stringify(r.messages);
const area = run.analysis!.findings[0]!.area;
const finding = (title: string, visitor: string, step: number, severity = "high") => ({ title, area, severity, detail: `${title} happened.`, recommendation: "r", effort: "small", visitors: [visitor], evidence: [{ visitor, step }] });
const draft = (findings: unknown[]) => ({ headline: "h", summary: "s", understood: [], features: [], findings, strengths: [], group_notes: [], earlier: [], check_with_people: [] });

/** Answers every job of a run: visitors leave at once, the analyst finds two problems in the first group and one in the second. */
class Fake implements E.Brain {
  asked: E.Request[] = [];
  constructor(private change: (r: E.Request) => unknown = () => undefined) {}
  async send(r: E.Request): Promise<E.Reply> {
    this.asked.push(structuredClone(r));
    const changed = this.change(r);
    if (changed !== undefined) return reply(r, [{ type: "text", text: JSON.stringify(changed) }]);
    if (r.job === "visitors") {
      const first = r.messages.length === 1;
      return reply(r, [{ type: "tool_use", id: `t${this.asked.length}`, name: first ? "act" : "interview", input: first ? act : interview }]);
    }
    const answer = r.job === "situations" ? { items: ["C01", "C02", "C03"].map((visitor) => ({ visitor, situation: `You are ${visitor}.` })) }
      : r.job === "check" ? { seen: [{ finding: "F1", same_as: "F1" }] }
      : said(r).includes("C01 ") ? draft([finding("Second saw it", "C01", 0)])
      : draft([finding("Hard to find", "V02", 1, "critical"), finding("Small text", "V03", 2, "low")]);
    return reply(r, [{ type: "text", text: JSON.stringify(answer) }]);
  }
}

const others = E.confirmPeople(E.builtIn[0]!.people, run.setup.personas);
/** Plays the example run again from its finished visits, with or without a second group. */
async function play(confirm: boolean, brain: E.Brain = new Fake(), watch?: (engine: E.RunEngine) => void) {
  const images: string[] = [], stored: string[] = [], details: string[] = [];
  const setup: E.Setup = { ...run.setup, ...(confirm ? { confirm: { personas: others } } : {}) };
  const engine = new E.RunEngine({ ...structuredClone(run), setup, analysis: undefined, engine: undefined }, {
    brain, browsers,
    audit: async () => { throw new Error("already checked"); },
    store: { run: async (_r, _pause, progress) => { if (progress?.detail) details.push(progress.detail); }, visit: async (v) => { stored.push(v.id); }, image: async (name) => { images.push(name); } },
  });
  watch?.(engine);
  return { played: await engine.play(), images, stored, details };
}

describe("a second group of three checks the findings", () => {
  it("a run without it asks only what it always asked", async () => {
    const brain = new Fake(), { played, images, stored } = await play(false, brain);
    expect(brain.asked.map((r) => r.job)).toEqual(["report"]);
    const alone = new Fake();
    await new E.Analyst(alone, run.setup.reportModel, signal, true).analyse({ ...structuredClone(run), analysis: undefined, engine: undefined }, run.site!, run.audit!);
    expect(brain.asked).toEqual(alone.asked);
    expect(played.confirm).toBeUndefined();
    expect(played.analysis!.findings.every((f) => f.seen === undefined)).toBe(true);
    expect(images).toEqual([]);
    expect(stored).toEqual([]);
  });

  it("plays three more visits and keeps them out of every count", async () => {
    const brain = new Fake(), without = (await play(false)).played, { played, images, stored, details } = await play(true, brain);
    expect(played.status).toBe("finished");
    expect(played.confirm!.visits.map((v) => [v.id, v.persona.id, Object.keys(v.status)[0]])).toEqual(others.map((p, n) => [`C0${n + 1}`, p.id, "finished"]));
    expect(played.confirm!.visits.map((v) => v.situation)).toEqual(["You are C01.", "You are C02.", "You are C03."]);
    expect(images.sort()).toEqual(["C01-00.jpg", "C02-00.jpg", "C03-00.jpg"]);
    expect(stored).toEqual([]);
    expect(details).toContain("A second group of 3 checks the findings");
    expect(played.visits).toEqual(without.visits);
    expect(E.completed(played)).toEqual(E.completed(without));
    expect(E.scorecard(played)).toEqual(E.scorecard(without));
    expect(played.confirm!.findings.map((f) => [f.id, f.title, f.visitors])).toEqual([["F1", "Second saw it", ["C01"]]]);
    // The second group's own report is a quick check of its visits alone.
    const second = brain.asked.filter((r) => r.job === "report")[1]!;
    expect(said(second)).toContain("C01 ");
    expect(said(second)).not.toContain("V01 ");
  });

  it("marks the findings the second group saw too", async () => {
    const brain = new Fake(), { played } = await play(true, brain);
    expect(played.analysis!.findings.map((f) => [f.id, f.title, f.seen])).toEqual([["F1", "Hard to find", 2], ["F2", "Small text", 1]]);
    const match = brain.asked.find((r) => r.job === "check")!;
    expect(match.system[0]!.text).toBe("Two groups of simulated readers tried the same thing. For each finding of the first group, say which finding of the second group describes the same problem, if any.");
    expect(match.model).toBe(run.setup.checkModel ?? run.setup.reportModel);
    expect(JSON.stringify(match.schema)).toContain('"enum":["F1","F2"]');
    expect(JSON.stringify(match.schema)).toContain('"enum":["F1"]');
    expect(E.seenNote(played)).toBe("1 of 2 findings was seen by a second group of 3 people too.");
  });

  it("a comparison that fails leaves the findings unmarked and the report standing", async () => {
    const brain = new Fake((r) => { if (r.job === "check") throw new E.ClaudeError("Claude’s answer couldn’t be read."); });
    const { played } = await play(true, brain);
    expect(played.status).toBe("finished");
    expect(played.analysis!.findings.map((f) => f.title)).toEqual(["Hard to find", "Small text"]);
    expect(played.analysis!.findings.every((f) => f.seen === undefined)).toBe(true);
    expect(played.confirm!.failed).toBe("Claude’s answer couldn’t be read.");
    expect(E.seenNote(played)).toBe("The second group couldn’t be compared, so findings aren’t marked.");
  });

  it("the second group's visits keep to the spending limit and pause at it", async () => {
    let refused = false, engine: E.RunEngine | undefined;
    const pauses: (E.Pause | null)[] = [];
    const brain = new Fake((r) => {
      if (r.job === "visitors" && !refused) { refused = true; setTimeout(() => { pauses.push(engine!.pause); engine!.resume(); }, 5); throw new E.ClaudeError("The test reached its spending limit.", { needs: "limit" }); }
    });
    const { played } = await play(true, brain, (e) => { engine = e; });
    expect(pauses).toEqual(["limit"]);
    expect(played.confirm!.visits.every((v) => "finished" in v.status)).toBe(true);
    for (const r of brain.asked.filter((r) => r.job === "visitors" || r.job === "situations")) expect(r.pastLimit ?? false).toBe(false);
  });
});

describe("who checks, and what it costs", () => {
  it("picks three people who aren't in the first group", () => {
    const all = E.builtIn[0]!.people, quick = E.quickPeople(all), picked = E.confirmPeople(all, quick);
    expect(picked).toHaveLength(3);
    expect(picked.filter((p) => quick.some((q) => q.id === p.id))).toEqual([]);
    expect(picked).toEqual(E.quickPeople(all.filter((p) => !quick.some((q) => q.id === p.id))));
  });
  it("uses the whole group when fewer than three others are left", () => {
    const all = E.builtIn[0]!.people.slice(0, 4);
    expect(E.confirmPeople(all, all.slice(0, 2))).toEqual(E.quickPeople(all));
  });
  it("costs less than a quick check", () => {
    const use = Object.fromEntries(E.jobs.map((j) => [j.id, "claude-opus-5-5"])) as E.ModelUse;
    expect(E.estimateConfirm(use)).toBeGreaterThan(0);
    expect(E.estimateConfirm(use)).toBeLessThan(E.estimate(use, 3));
    expect(E.estimateConfirm(use)).toBeCloseTo(["situations", "visitors", "report", "check"].reduce((n, j) => n + E.estimateJob(j as E.Job, use, 3), 0));
  });
});

describe("the note on seen findings", () => {
  const marked = (seen: (1 | 2)[], failed?: string): E.Run => ({
    ...structuredClone(run),
    analysis: { ...structuredClone(run.analysis!), findings: seen.map((s, n) => ({ ...run.analysis!.findings[0]!, id: `F${n + 1}`, seen: s })) },
    confirm: { visits: run.visits.slice(0, 3).map((v, n) => ({ ...v, id: `C0${n + 1}` })), findings: [], ...(failed ? { failed } : {}) },
  });
  it("counts the findings both groups saw", () => {
    expect(E.seenNote(marked([2, 2, 1, 2, 2, 1]))).toBe("4 of 6 findings were seen by a second group of 3 people too.");
    expect(E.seenNote(marked([2]))).toBe("1 of 1 finding was seen by a second group of 3 people too.");
  });
  it("says when the groups couldn't be compared", () => {
    expect(E.seenNote(marked([], "No"))).toBe("The second group couldn’t be compared, so findings aren’t marked.");
  });
  it("says nothing without a second group", () => {
    expect(E.seenNote(run)).toBeNull();
  });
});
