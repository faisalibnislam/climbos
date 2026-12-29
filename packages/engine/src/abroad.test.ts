// A test whose report is wanted in another language: when it is translated, what is translated, and what a failure costs. No Claude here.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, area = example.analysis!.findings[0]!.area;
const brand = { company: "Airly", color: "#112233", website: "airly.io", footer: "Audits by Airly" }, reportIn = { language: "de", model: "claude-sonnet-5-5", brand };
const draft = { headline: "People can’t find the price", summary: "Nobody saw it.", understood: [], features: [], findings: [{ title: "Price is hidden", area, severity: "high", detail: "It is.", recommendation: "Show it first.", effort: "small", visitors: [example.visits[0]!.id], evidence: [{ visitor: example.visits[0]!.id, step: 0 }] }], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
const wanted = (r: E.Request) => JSON.parse((r.messages[0]!.content as string).split("\n\n")[1]!) as string[];
/** Answers as a report's writer, and as a translator who puts "DE " before everything. */
const brainOf = (broken: () => unknown = () => undefined) => {
  const asked: E.Request[] = [];
  return { asked, async send(r: E.Request): Promise<E.Reply> {
    asked.push(structuredClone(r));
    if (r.job === "translate") broken();
    const said = r.job === "translate" ? { items: wanted(r).map((t) => `DE ${t}`) } : r.job === "prepare" ? example.site : draft;
    return { content: [{ type: "text", text: JSON.stringify(said) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model, cost: r.job === "translate" ? 0.01 : 0 };
  } };
};
/** Everyone has visited; the report is still to come. `audited`: the site was looked at already. */
const waiting = (more: Partial<E.Setup> = {}, audited = true): E.Run => ({ ...structuredClone(example), spent: 0, analysis: undefined, status: "running", setup: { ...structuredClone(example.setup), quick: true, mode: "blind", ...more }, ...(audited ? {} : { audit: undefined, site: undefined }) });
function play(run: E.Run, brain: E.Brain, keeps = true) {
  const log: string[] = [], kept = new Map<string, Record<string, string>>();
  const engine = new E.RunEngine(run, { brain, browsers: (async () => { throw new Error("nobody visits"); }) as never, audit: async () => ({ audit: structuredClone(example.audit!) }), busy: { most: 0, waits: [1] },
    store: { run: async (r) => { log.push(r.status === "finished" ? "finished" : r.audit ? "audited" : "saved"); }, visit: async () => {}, image: async () => {}, ...(keeps ? { words: async (key: string, words: Record<string, string>) => { log.push(key); kept.set(key, words); } } : {}) } });
  return { engine, log, kept };
}

describe("a report in another language", () => {
  it("is translated whole before the test counts as finished, with the team's name as it is", async () => {
    const brain = brainOf(), { engine, log, kept } = play(waiting({ reportIn }), brain), run = await engine.play(), words = kept.get("language:de")!;
    expect(run.status).toBe("finished");
    expect(log.indexOf("language:de")).toBeLessThan(log.indexOf("finished"));
    // Every text of the page people get, as a link and as a file.
    for (const pdf of [true, false]) {
      const page = E.reportHtml(run, { brand, timeZone: "UTC", picture: () => "", pdf });
      const names = [...run.setup.personas.flatMap((p) => [p.name, p.name.split(" ")[0]!]), run.site?.name ?? "", "Airly", "climbOS"];
      expect(E.phrases(page, names).filter((t) => !Object.hasOwn(words, t))).toEqual([]);
    }
    // And what the website that asked is told of it.
    for (const t of ["People can’t find the price", "Price is hidden", "Show it first.", E.SIMULATED]) expect(words[t]).toBe(`DE ${t}`);
    expect(words).not.toHaveProperty("Airly");
  });
  it("counts what the translation cost, asks the chosen model and may pass the limit as the report does", async () => {
    const brain = brainOf(), run = await play(waiting({ reportIn }), brain).engine.play(), asked = brain.asked.filter((r) => r.job === "translate");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((r) => r.model === reportIn.model && r.pastLimit)).toBe(true);
    expect(run.spent).toBeCloseTo(asked.length * 0.01);
  });
  it("has its failed checks first, before the checks are saved, and asks for none of them again", async () => {
    const brain = brainOf(), { engine, log, kept } = play(waiting({ reportIn }, false), brain);
    expect((await engine.play()).failure).toBeUndefined();
    const failed = example.audit!.checks.filter((c) => c.result === "fail" || c.result === "warning"), early = kept.get("checks:de")!;
    expect(failed.length).toBeGreaterThan(0);
    for (const c of failed) expect(early[c.title]).toBe(`DE ${c.title}`);
    expect(log.indexOf("checks:de")).toBeLessThan(log.indexOf("audited"));
    const all = brain.asked.filter((r) => r.job === "translate").flatMap(wanted);
    expect(new Set(all).size).toBe(all.length);
    for (const c of failed) expect(kept.get("language:de")![c.title]).toBe(`DE ${c.title}`);
  });
  it("stays in English when the translation fails, and the test finishes all the same", async () => {
    for (const broken of [() => { throw new E.ClaudeError("No credit.", { needs: "credit" }); }, () => { throw new Error("away"); }]) {
      const { engine, kept } = play(waiting({ reportIn }), brainOf(broken)), run = await engine.play();
      expect([run.status, run.analysis?.headline, engine.pause, kept.size]).toEqual(["finished", draft.headline, null, 0]);
    }
  });
  it("costs nothing where nobody asked for one, or nobody can keep it", async () => {
    for (const [setup, keeps] of [[{}, true], [{ reportIn }, false]] as const) { const brain = brainOf(); await play(waiting(setup), brain, keeps).engine.play(); expect(brain.asked.some((r) => r.job === "translate")).toBe(false); }
  });
  it("has a price that can be set aside before anything runs", () => {
    expect(E.estimateReportIn("claude-sonnet-5-5")).toBeGreaterThan(E.estimateTranslation(E.reportTexts(example), "claude-sonnet-5-5"));
    expect(E.estimateReportIn("claude-sonnet-5-5")).toBeLessThan(0.5);
  });
});
