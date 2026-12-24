// Every answer here was written by ClimbOSKit (SharedTests.swift). The two engines must agree. They used people as they were until December 2026.
import { describe as group, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import then from "./people-then.json" with { type: "json" };
import faces from "../shared/faces.json" with { type: "json" };
import * as E from "../src/index.ts";
import { asBefore } from "./since4.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const x = raw as any;
const run = x.run as E.Run, old = x.previous as E.Run, signal = new AbortController().signal;
const near = (a: unknown, b: unknown) => expect(round(a)).toEqual(round(b));
const round = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, n: unknown) => (typeof n === "number" ? Math.round(n * 1e6) / 1e6 : n)));

group("visitors", () => {
  test("prompts", () => { for (const p of x.person) expect(E.person((then as E.Persona[]).find((q) => q.id === p.id)!, p.device)).toBe(p.text); });
  test("openings", () => {
    expect([run, old].map((r) => E.opening(r.setup, r.visits[0]!.situation))).toEqual(x.opening.slice(0, 2));
    expect(E.opening({ ...run.setup, mode: "blind" }, "")).toBe(x.opening[2]);
  });
  test("patience", () => {
    const moods = [...E.ids<E.Mood>("mood"), ...E.ids<E.Mood>("mood")];
    for (const p of x.patience) {
      const t = new E.Patience((then as E.Persona[]).find((q) => q.id === p.id)!);
      near(moods.map((m, n) => { t.spend(m, n % 3 === 1, n); return { left: t.left, words: t.words }; }), p.left);
    }
  });
  test("scroll position", () => { for (const p of x.position) expect(E.position(p)).toBe(p.text); });
  test("addresses", () => { for (const u of x.url) expect([u.in, E.webAddress(u.in)]).toEqual([u.in, u.out]); });
});

group("numbers", () => {
  test("costs", () => {
    for (const c of x.cost) expect(E.dollars(c.model, c)).toBeCloseTo(c.dollars, 8);
    for (const c of x.estimate) {
      const use: E.ModelUse = { people: c.model, prepare: c.model, situations: c.model, visitors: c.model, report: c.model, check: c.model, questions: c.model, translate: c.model };
      expect(E.estimateJob("visitors", use, 10)).toBeCloseTo(10 * E.perVisitor(c.model), 8);
      expect(E.estimateJob("people", use, 10)).toBeCloseTo(c.people, 8);
    }
  });
  test("grades", () => { near(E.scorecard(run), x.score); expect(E.technical(run.audit!)).toBeCloseTo(x.technical, 8); });
  test("counts", () => { const { leaveReasons: _, ...s } = E.stats(run); near(s, x.stats); });
  test("groups", () => { for (const [k, rows] of Object.entries(x.groups)) near(E.groupRows(k as E.GroupKind, run), rows); });
  test("comparison", () => { const { previousDate, ...c } = E.compare(run, old)!; expect(previousDate).toBe(old.date); near(c, x.comparison); });
});

group("checks", () => {
  test("judgement", () => near(E.judge(x.checks.desktop, x.checks.phone, { tested: x.checks.tested, broken: x.checks.broken, unclear: x.checks.unclear }, x.checks.errors), x.checks.out));
  test("pages to visit", () => expect(E.pagesToVisit(x.pages.links, x.pages.home, 3)).toEqual(x.pages.out));
});

group("analyst", () => {
  const recorder = (reply: unknown) => {
    const asked: unknown[] = [];
    const brain: E.Brain = { send: async (r) => { asked.push({ system: r.system, messages: r.messages, schema: r.schema, effort: r.effort, maxTokens: r.maxTokens }); return { content: [{ type: "text", text: JSON.stringify(reply) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    return { asked, analyst: new E.Analyst(brain, "claude-opus-5-5", signal) };
  };
  const bytes = (s: string) => new TextEncoder().encode(s);
  test("asks the same", async () => {
    const site = recorder({ name: "", purpose: "", audience: "", features: [] });
    await site.analyst.profile(run.audit!, bytes("a"), bytes("b"), E.KINDS.website!);
    expect(site.asked[0]).toEqual(x.asked.profile);
    const why = recorder({ items: [] });
    await why.analyst.situations(run.visits, run.site!, E.KINDS.website!);
    expect(asBefore(why.asked[0])).toEqual(x.asked.situations);
    const who = recorder({ people: [] });
    await who.analyst.people("Nurses in Spain", 7, () => "");
    // Since the second set of people, Claude also gets each person's numbers. The rest is as it was.
    const { system, messages, ...same } = who.asked[0] as E.Request, { system: wasSystem, messages: wasMessages, ...was } = x.asked.people;
    expect(same).toEqual(was);
    expect(JSON.stringify(messages)).toContain(JSON.stringify(wasMessages[0].content[0].text).slice(1, -1));
    const added = " You get the numbers for each person. Use them, and write habits that fit them, the extreme ones most of all. Change a number only when the audience description rules it out.";
    expect(JSON.parse(JSON.stringify(system).replace(added, ""))).toEqual(wasSystem);
  });
  test("keeps only real references", async () => {
    const r = recorder(x.reply), { analysis: _, ...bare } = run;
    expect(await r.analyst.analyse(bare as E.Run, run.site!, run.audit!, old.analysis)).toEqual(run.analysis);
    expect(asBefore(r.asked[0], run.site!.features.filter((f) => f.primary).map((f) => f.name))).toEqual(x.asked.analyse);
  });
});

group("report", () => {
  const html = E.reportHtml(run, { previous: old }), brand = { company: "Acme & Co", color: "#112233", website: "acme.example", footer: "" };
  test("is one safe file", () => {
    for (const page of [html, E.overviewPage(run)]) { expect(page).not.toMatch(/<script|javascript:|https?:\/\/[^"]*\.(js|css)/); expect(page).not.toContain("undefined"); expect(page).not.toContain("NaN"); }
    const nasty = JSON.parse(JSON.stringify(run).replaceAll(run.analysis!.headline, "<img src=x onerror=1>").replaceAll(run.visits[0]!.persona.name, "<b>x")) as E.Run;
    expect(E.reportHtml(nasty)).not.toMatch(/<img src=x|<b>x/);
  });
  test("says nothing about who made a branded one", () => {
    const page = E.reportHtml(run, { previous: old, pdf: true, brand }).replaceAll("Claude declined this request.", "");
    for (const word of ["climbOS", "Claude", "Space Cherries"]) expect(page).not.toContain(word);
    expect(page).toContain("Acme &amp; Co"); expect(page).toContain(brand.color);
  });
  test("never names a model", () => expect(html).not.toMatch(/Opus|Sonnet|Haiku|Fable/));
  test("links lead somewhere", () => { const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])); for (const [, to] of html.matchAll(/href="#([^"]+)"/g)) expect(ids, to).toContain(to); });
  test("copes with little and with a lot", () => {
    const { analysis: _a, audit: _b, ...bare } = run, done = E.completed(run)[0]!;
    expect(E.reportHtml(bare as E.Run)).toContain("How this was made");
    const crowd = { ...run, visits: Array.from({ length: 50 }, (_, i) => ({ ...done, id: `V${String(i + 1).padStart(2, "0")}` })) };
    expect(E.reportHtml(crowd)).toContain("38 more visits");
  });
  test("steps in words", () => expect(run.visits.flatMap((v) => v.steps).map((s) => E.describe(s.act))).toEqual(x.described));
});

test("every visitor has a picture of their own", () => {
  const blank = E.personas.map(({ face: _, ...p }) => p as E.Persona), given = E.withFaces(blank), kind = (f: string): string => Object.entries(faces).find(([, l]) => ((l.match(/.{3}/g) ?? []) as string[]).includes(parseInt(f, 10).toString(36).padStart(3, "0")))![0];
  expect(new Set(given.map((p) => p.face)).size).toBe(50);
  expect(new Set(E.personas.map((p) => p.face)).size).toBe(50);
  expect(E.withFaces(blank)).toEqual(given);
  for (const p of given) {
    if (p.gender !== "Non-binary") expect(kind(p.face)[0]).toBe(p.gender === "Woman" ? "w" : "m");
    expect(Math.abs(Number(kind(p.face).slice(1, 3)) - p.age)).toBeLessThan(21);
  }
  expect(E.withFaces(E.personas)).toEqual(E.personas);
  const priya = blank.find((p) => p.country === "India")!, first = E.chooseFace(priya), second = E.chooseFace(priya, [], "south_asian", 1);
  expect(E.lookOf(first)).toBe("south_asian");
  expect(second).not.toBe(first);
  // Two of the same age, gender and country never share a picture, even when the right ones run out.
  const many = E.withFaces(Array.from({ length: 80 }, (_, i) => ({ ...priya, id: `x${i}`, age: 70 })));
  expect(new Set(many.map((p) => p.face)).size).toBe(80);
  // Ten thousand backgrounds, no two the same.
  expect(new Set(Array.from({ length: 10000 }, (_, i) => JSON.stringify(E.background(String(i + 1).padStart(5, "0"))))).size).toBe(10000);
});

test("how someone looks never reaches the visitor", () => {
  for (const p of E.personas) expect(E.person({ ...p, face: "01234" }, "phone")).toBe(E.person({ ...p, face: "09999" }, "phone"));
});
