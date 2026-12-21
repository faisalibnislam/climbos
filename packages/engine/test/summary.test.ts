import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run;

describe("the five-line summary", () => {
  test("names the grade, the top three problems, the best thing and what to do first, with links to the problems", () => {
    const x = E.executive(run)!, card = E.scorecard(run)!;
    expect(x.grade!.letter).toBe(card.letter);
    expect(x.problems.map((p) => p.id)).toEqual(run.analysis!.findings.slice(0, 3).map((f) => f.id));
    expect(x.best!.title).toBe(run.analysis!.strengths[0]!.title);
    expect(run.analysis!.findings.map((f) => f.id)).toContain(x.first!.id);
    const html = E.executiveHtml(run);
    for (const p of x.problems) expect(html).toContain(`href="#${p.id}"`);
    expect(E.overview(run)).toContain("In five lines");
  });
  test("prefers a serious problem with a small fix", () => {
    const f = (id: string, severity: E.Severity, effort: E.Effort, visitors: string[]) => ({ id, title: id, area: "clarity", severity, effort, detail: "", recommendation: `fix ${id}`, visitors, evidence: [] }) as E.Finding;
    const r = { ...run, analysis: { ...run.analysis!, findings: [f("big", "critical", "large", ["V01"]), f("cheap", "high", "small", ["V01", "V02"]), f("minor", "low", "small", ["V01"])] } };
    expect(E.doFirst(r)!.id).toBe("cheap");
  });
  test("a test made harder on purpose has no grade line, and text from the test is escaped", () => {
    const r = { ...run, setup: { ...run.setup, condition: "slow" as const }, analysis: { ...run.analysis!, strengths: [{ title: "<b>x</b>", detail: "", visitors: [] }] } };
    expect(E.executive(r)!.grade).toBeNull();
    expect(E.executiveHtml(r)).not.toContain("<b>x</b>");
  });
});

describe("what moved the grade", () => {
  test("the parts' losses add up to what the grade lost, biggest first", () => {
    const parts = E.breakdown(run), card = E.scorecard(run)!;
    expect(parts.reduce((t, p) => t + p.lost, 0)).toBeCloseTo(100 - card.overall, 6);
    expect(parts.reduce((t, p) => t + p.share, 0)).toBeCloseTo(1, 6);
    for (let i = 1; i < parts.length; i++) expect(parts[i - 1]!.lost).toBeGreaterThanOrEqual(parts[i]!.lost);
  });
  test("each part links to the problems of its kind", () => {
    for (const p of E.breakdown(run)) for (const f of p.causes) expect(E.CAUSES[p.id]).toContain(f.area);
    const nav = run.analysis!.findings.find((f) => f.area === "navigation")!;
    expect(E.breakdownHtml(run)).toContain(`href="#${nav.id}"`);
  });
});

describe("the path to a goal", () => {
  test("says who stopped between stages and why", () => {
    const visits = E.completed(run), r: E.Run = { ...run, setup: { ...run.setup, mode: "task", task: "Find the price", goal: { page: "/pricing" } }, visits: run.visits.map((v, i) => (i === 0 ? { ...v, reachedAt: 1 } : v)) };
    const path = E.goalPath(r)!, drops = E.dropOffs(path);
    expect(drops[0]).toBeNull();
    const found = path.stages.findIndex((s) => s.title === "Found the right page");
    const lost = drops[found]!;
    expect(lost.lost.length).toBe(path.stages[found - 1]!.who.length - 1);
    expect(lost.reasons.reduce((t, x) => t + x.count, 0)).toBe(lost.lost.length);
    expect(E.overview(r)).toContain("stopped before this");
    expect(visits.length).toBeGreaterThan(1);
  });
});

describe("where attention gathers", () => {
  test("clicks and pauses near each other form one group with their count", () => {
    const m = E.pageMaps(run)[0]!;
    const groups = E.attention(m);
    expect(groups.reduce((t, g) => t + g.n, 0)).toBe(m.spots.filter((s) => s.step.point).length);
    for (const g of groups) expect(g.clicks + g.pauses + g.trouble).toBe(g.n);
    expect(E.overview(run, undefined, () => "x.jpg")).toContain("value=heat");
  });
});

describe("benchmarks", () => {
  test("ranks a grade among the team's other sites", () => {
    const b = E.benchmark(70, [{ host: "a", grade: 80 }, { host: "b", grade: 60 }, { host: "c", grade: 50 }]);
    expect([b.rank, b.above, b.below, b.median]).toEqual([2, 1, 2, 60]);
    expect(E.benchmark(70, []).median).toBeNull();
  });
});

describe("three or more competitors", () => {
  const rival = (host: string): E.Run => ({ ...structuredClone(run), setup: { ...run.setup, url: `https://${host}/` } });
  test("lines up every site, and the same visitors on each", () => {
    const all = [run, rival("one.example"), rival("two.example"), rival("three.example")], v = E.versusMany(all)!;
    expect(v.names).toEqual([E.hostOf(run.setup.url), "one.example", "two.example", "three.example"]);
    expect(v.close).toBe(true);
    expect(v.people).toHaveLength(E.completed(run).length);
    expect(v.rows[0]!.values).toHaveLength(4);
    const html = E.versusHtml(all[0]!, all[1]!, "competitor", { more: all.slice(2) });
    expect(html).toContain("three.example");
    expect(html).toContain("Too close to call");
  });
  test("addresses can't break out of the page", () => { expect(E.versusManyFigures([run, rival("a.example/<x>"), rival("b.example")])).not.toContain("<x>"); });
});
