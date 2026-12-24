// Confirmed findings: a second group of three plays the same test inside the run, and findings both groups hit are marked “Hit by both groups”.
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
      return reply(r, [{ type: "tool_use", id: `t${this.asked.length}`, name: first ? "act" : "interview", input: first ? act : { ...interview, ...(JSON.stringify(r.tools).includes('"noticed"') ? { noticed: true } : {}) } }]);
    }
    const answer = r.job === "situations" ? { items: ["C01", "C02", "C03"].map((visitor) => ({ visitor, situation: `You are ${visitor}.` })) }
      : r.job === "check" ? { seen: [{ finding: "F1", same_as: "S1" }] }
      : said(r).includes("C01 ") ? draft([finding("Second saw it", "C01", 0), { ...finding("No step named", "C02", 0), evidence: [] }])
      : draft([finding("Hard to find", "V02", 1, "critical"), finding("Small text", "V03", 2, "low")]);
    // Kinds whose findings name a part of the email or ad get the first one they allow.
    const parts = (r.schema as { properties?: { findings?: { items?: { properties?: { part?: { enum?: string[] } } } } } } | undefined)?.properties?.findings?.items?.properties?.part?.enum;
    if (parts && "findings" in answer) answer.findings = (answer.findings as object[]).map((f) => ({ ...f, part: parts[0] }));
    return reply(r, [{ type: "text", text: JSON.stringify(answer) }]);
  }
}

const others = E.confirmPeople(E.builtIn[0]!.people, run.setup.personas);
/** Plays the example run again from its finished visits, with or without a second group. */
async function play(confirm: boolean, brain: E.Brain = new Fake(), watch?: (engine: E.RunEngine) => void, from: Partial<E.Run> = {}) {
  const images: string[] = [], stored: string[] = [], details: string[] = [];
  const setup: E.Setup = { ...run.setup, ...(confirm ? { confirm: { personas: others } } : {}) };
  const engine = new E.RunEngine({ ...structuredClone(run), setup, analysis: undefined, engine: undefined, ...structuredClone(from) }, {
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

  it("is told what the test couldn't show, though never which checks failed", async () => {
    const check = (id: string, title: string, detail: string, weight = 0) => ({ id, area: "layout", title, result: "warning", detail, examples: [], weight }) as unknown as E.Check;
    const checks = [check("cut", "How much was shown", "Only the first 30 of 44 were shown."), check("trimmed", "Long pages", "Some pages hold more than a test can show, so they were shortened or left empty."), check("pictures", "Pictures", "2 pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out."), check("size", "Small words", "The words are TINY.", 1)];
    const subject: E.Subject = { type: "deck", title: "Larkfield", files: [], fields: {} };
    const brain = new Fake(), { played } = await play(true, brain, undefined, { audit: { ...run.audit!, checks }, setup: { ...run.setup, subject, confirm: { personas: others } } });
    expect(played.confirm!.failed).toBeUndefined();
    const reports = brain.asked.filter((r) => r.job === "report").map((r) => JSON.stringify(r));
    expect(reports).toHaveLength(2);
    for (const r of reports) for (const c of checks.slice(0, 3)) expect(r).toContain(c.detail);
    expect(reports.map((r) => r.includes("TINY"))).toEqual([true, false]);
    expect(played.audit!.checks).toEqual(checks);
  });

  it("the analyst is told the ad each person of the second group saw, not the first searcher's", async () => {
    const subject: E.Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: Array.from({ length: 15 }, (_, n) => `Headline ${n + 1}`).join("\n"), descriptions: "One\nTwo\nThree\nFour", business: "Larkfield Plumbing", finalUrl: "https://larkfield.example/", seed: "s" } };
    const brain = new Fake(), { played } = await play(true, brain, undefined, { setup: { ...run.setup, devices: "mixed", subject, confirm: { personas: others } } });
    expect(played.confirm!.failed).toBeUndefined();
    const second = played.confirm!.visits, asked = brain.asked.filter((r) => r.job === "report" && said(r).includes("C01 "));
    expect(second.map((v) => v.id)).toEqual(["C01", "C02", "C03"]);
    expect(asked).toHaveLength(1);
    const text = (asked[0]!.messages[0]!.content as { text?: string }[]).map((b) => b.text ?? "").join("\n");
    const heads = second.map((v) => {
      const line = text.slice(text.indexOf(`${v.id} ${v.persona.name}`)).split("\n").find((l) => l.startsWith("  saw: "))!, shown = E.adShown(played.setup, v.persona.id, v.device);
      expect(line.match(/Headline \d+/g), v.id).toEqual(shown.headlines);
      expect(line, v.id).toContain(`place ${shown.position} of 4`);
      return shown.headlines.join();
    });
    expect(new Set(heads).size).toBe(3);
  });

  it("every other kind's request about the second group is the one a test without a second group would send", async () => {
    for (const type of [undefined, "page", "newsletter", "coldEmail"] as const) {
      const setup: E.Setup = { ...run.setup, ...(type ? { subject: { type, title: "Hi", files: [], fields: {} } } : {}) };
      const brain = new Fake(), { played } = await play(true, brain, undefined, { setup: { ...setup, confirm: { personas: others } } }), alone = new Fake();
      const audit = { ...run.audit!, checks: run.audit!.checks.filter((c) => c.result !== "fail" && c.result !== "warning") };
      await new E.Analyst(alone, run.setup.reportModel, signal).analyse({ ...played, visits: played.confirm!.visits, setup: { ...setup, quick: true } }, run.site!, audit);
      const now = brain.asked.filter((r) => r.job === "report" && said(r).includes("C01 "));
      expect(now, type).toHaveLength(1);
      // The visits' words are cut once the test is over, so everything but the visits themselves is compared.
      const rest = (r: E.Request) => ({ ...r, messages: said(r).replace(/C01 [\s\S]*$/, "") });
      expect(rest(now[0]!), type).toEqual(rest(alone.asked[0]!));
    }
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
    // Only findings that name a step of a second-group visit count as theirs.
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
    // The second group's findings are S1, S2… in the question, so F1 is never matched to F1 by its label alone.
    expect(JSON.stringify(match.schema)).toContain('"enum":["F1","F2"]');
    expect(JSON.stringify(match.schema)).toContain('"enum":["S1"]');
    expect(said(match)).toContain("S1: Second saw it.");
    expect(said(match)).not.toContain("No step named");
    expect(E.seenNote(played)).toBe("1 of 2 findings was also hit by a second group of 3 simulated people.");
  });

  it("a finished report keeps the second group's visits without each step's long text", async () => {
    const { played } = await play(true);
    const c = played.confirm!;
    expect(c.visits.map((v) => [v.id, v.persona.id, Object.keys(v.status)[0], Boolean(v.interview)])).toEqual(others.map((p, n) => [`C0${n + 1}`, p.id, "finished", true]));
    for (const v of c.visits) for (const s of v.steps) {
      expect(s.act).toMatchObject({ comment: "", issue: "", target: "", text: "", action: "leave", mood: "bored", leave_reason: "not_for_me" });
      expect(s.act.own_words).toBeUndefined();
      expect(s.screenshot).toMatch(/^C0\d-00\.jpg$/);
    }
    expect(c.findings.map((f) => f.id)).toEqual(["F1"]);
    expect(E.seenNote(played)).toBe("1 of 2 findings was also hit by a second group of 3 simulated people.");
    // The first group's visits are untouched.
    expect(played.visits.flatMap((v) => v.steps).some((s) => s.act.comment)).toBe(true);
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

describe("the comparison is fair and keeps to the limit", () => {
  const reports = (b: Fake) => b.asked.filter((r) => r.job === "report");
  const measured = (r: E.Request) => said(r).split("MEASURED PROBLEMS\\n")[1]!.split("\\n\\nEARLIER PROBLEMS")[0];

  it("the second group's report doesn't see the measured problems, so a failed check can't confirm itself", async () => {
    const brain = new Fake();
    await play(true, brain);
    const [main, second] = reports(brain);
    expect(measured(main!)).not.toBe("None");
    expect(measured(second!)).toBe("None");
  });

  it("the second group's report is told which pages nobody could see, as the first group's is", async () => {
    const brain = new Fake(), about = (id: string, detail: string): E.Check => ({ id, area: "layout", title: id, result: "warning", detail, examples: [], weight: 0 });
    const cut = "Only the first 30 of 44 slides were shown.", unread = "Slide 7 couldn’t be read, so people saw it empty.", trimmed = "Some pages were shortened.";
    const audit = { ...run.audit!, checks: [...run.audit!.checks, about("cut", cut), about("unread", unread), about("trimmed", trimmed)] };
    await play(true, brain, undefined, { audit, setup: { ...run.setup, devices: "mixed", subject: { type: "deck", title: "Plan", files: [], fields: {} }, confirm: { personas: others } } });
    const all = reports(brain).map((r) => JSON.stringify(r));
    expect(all).toHaveLength(2);
    for (const r of all) expect(r).toContain(`${cut} ${unread} ${trimmed} Nobody could see the rest, so never report that it is missing.`);
  });

  it("the second group's report and the matching call keep to the spending limit", async () => {
    const brain = new Fake();
    await play(true, brain);
    expect(reports(brain)[0]!.pastLimit).toBe(true);
    for (const r of [reports(brain)[1]!, brain.asked.find((r) => r.job === "check")!]) expect(r.pastLimit ?? false).toBe(false);
  });

  it("a limit reached while comparing leaves the findings unmarked instead of pausing", async () => {
    const pauses: (E.Pause | null)[] = [];
    let engine: E.RunEngine | undefined;
    const brain = new Fake((r) => {
      if (r.job === "check") { setTimeout(() => { if (engine!.pause) { pauses.push(engine!.pause); engine!.resume(); } }, 5); throw new E.ClaudeError("The test reached its spending limit.", { needs: "limit" }); }
    });
    const { played } = await play(true, brain, (e) => { engine = e; });
    await new Promise((go) => setTimeout(go, 10));
    expect(pauses).toEqual([]);
    expect(played.status).toBe("finished");
    expect(played.analysis!.findings.every((f) => f.seen === undefined)).toBe(true);
    expect(played.confirm!.failed).toBe("The limit was reached before the groups could be compared.");
  });

  it("a test finished early while the second group plays isn't compared", async () => {
    let engine: E.RunEngine | undefined;
    const brain = new Fake((r) => { if (r.job === "visitors") engine!.finishNow(); });
    const { played } = await play(true, brain, (e) => { engine = e; });
    expect(played.status).toBe("finished");
    expect(brain.asked.filter((r) => r.job === "check")).toEqual([]);
    expect(reports(brain)).toHaveLength(1);
    expect(played.analysis!.findings.every((f) => f.seen === undefined)).toBe(true);
    expect(played.confirm!.failed).toBe("The test was finished before the groups could be compared.");
  });

  it("Finish just before the second group's reasons to read asks for none", async () => {
    let engine: E.RunEngine | undefined;
    const brain = new Fake(), { played } = await play(true, brain, (e) => {
      engine = e;
      const store = (e as unknown as { tools: { store: E.Store } }).tools.store, saved = store.run;
      store.run = async (r, pause, progress) => { if (progress?.detail === "A second group of 3 checks the findings") engine!.finishNow(); await saved(r, pause, progress); };
    });
    expect(brain.asked.filter((r) => r.job === "situations" || r.job === "visitors")).toEqual([]);
    expect(played.status).toBe("finished");
    expect(played.confirm!.failed).toBe("The test was finished before the groups could be compared.");
  });

  it("Finish during the second group's reasons to read stops that call, and nobody in it plays", async () => {
    let engine: E.RunEngine | undefined;
    const fake = new Fake(), brain: E.Brain = {
      send: async (r, signal) => {
        if (r.job === "situations") { engine!.finishNow(); signal?.throwIfAborted(); }
        return await fake.send(r);
      },
    };
    const { played } = await play(true, brain, (e) => { engine = e; });
    expect(fake.asked.filter((r) => r.job === "situations" || r.job === "visitors")).toEqual([]);
    expect(played.confirm!.visits.every((v) => !v.situation)).toBe(true);
    expect(played.status).toBe("finished");
    expect(played.confirm!.failed).toBe("The test was finished before the groups could be compared.");
  });

  it("each finding of the second group confirms at most one of the first", async () => {
    const brain = new Fake((r) => (r.job === "check" ? { seen: [{ finding: "F1", same_as: "S1" }, { finding: "F2", same_as: "S1" }] } : undefined));
    const { played } = await play(true, brain);
    expect(played.analysis!.findings.map((f) => [f.id, f.seen])).toEqual([["F1", 2], ["F2", 1]]);
    expect(said(brain.asked.find((r) => r.job === "check")!)).toContain("Each finding of the second group matches at most one finding of the first group.");
  });

  it("a second group that played after an earlier failure is compared", async () => {
    const first = (await play(true)).played;
    const { played } = await play(true, new Fake(), undefined, { confirm: { ...first.confirm!, findings: [], failed: "Claude is busy." } });
    expect(played.confirm!.failed).toBeUndefined();
    expect(played.analysis!.findings.map((f) => f.seen)).toEqual([2, 1]);
  });
});

describe("who checks, and what it costs", () => {
  it("picks three people who aren't in the first group", () => {
    const all = E.builtIn[0]!.people, quick = E.quickPeople(all), picked = E.confirmPeople(all, quick);
    expect(picked).toHaveLength(3);
    expect(picked.filter((p) => quick.some((q) => q.id === p.id))).toEqual([]);
    expect(picked).toEqual(E.quickPeople(all.filter((p) => !quick.some((q) => q.id === p.id))));
  });
  it("picks nobody when fewer than three others are left, rather than anyone from the first group", () => {
    const all = E.builtIn[0]!.people.slice(0, 4);
    expect(E.confirmPeople(all, all.slice(0, 2))).toEqual([]);
    expect(E.confirmPeople(all, all.slice(0, 1))).toHaveLength(3);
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
    expect(E.seenNote(marked([2, 2, 1, 2, 2, 1]))).toBe("4 of 6 findings were also hit by a second group of 3 simulated people.");
    expect(E.seenNote(marked([2]))).toBe("1 of 1 finding was also hit by a second group of 3 simulated people.");
  });
  it("says when the groups couldn't be compared", () => {
    expect(E.seenNote(marked([], "No"))).toBe("The second group couldn’t be compared, so findings aren’t marked.");
  });
  it("says nothing without a second group", () => {
    expect(E.seenNote(run)).toBeNull();
  });
});
