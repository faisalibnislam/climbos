// The accessibility report: checks by WCAG rule, what people with access needs ran into, and what nobody looked at.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

const base = (raw as unknown as { run: E.Run }).run;
const check = (id: string, result: E.CheckResult, more: Partial<E.Check> = {}): E.Check => ({ id, area: "accessibility", title: `Check ${id}`, result, detail: `Detail ${id}.`, examples: [], weight: 1, ...more });
const rule = (id: string, criteria: string[], more: Partial<E.AccessRule> = {}): E.AccessRule => ({ id, help: `Help ${id}`, impact: "serious", criteria, places: 2, pages: 1, examples: [], ...more });
const HOST = new URL(base.setup.url).origin;
/** The examples run with these checks and rules, and with the first people's needs set. Nobody else has one. */
function runWith(o: { checks?: E.Check[]; access?: E.AccessRule[] | null; needs?: E.Persona["need"][]; steps?: Partial<E.Step>[]; findings?: Partial<E.Finding>[] } = {}): E.Run {
  const run = structuredClone(base), done = E.completed(run);
  done.forEach((v, n) => { v.persona = { ...v.persona, need: o.needs?.[n] ?? "none" }; });
  if (o.steps) done[0]!.steps = o.steps.map((s, index) => ({ ...structuredClone(done[0]!.steps[0]!), index, url: `${HOST}/shop`, pageTitle: "Shop", ...s }));
  const { access: _, ...audit } = run.audit!;
  run.audit = { ...audit, checks: o.checks ?? [], ...(o.access === null ? {} : { access: o.access ?? [] }) };
  run.analysis!.findings = (o.findings ?? []).map((f, n) => ({ ...structuredClone(base.analysis!.findings[0]!), id: `F${n + 1}`, area: "accessibility", evidence: [], ...f }));
  return run;
}
const ids = (run: E.Run) => E.completed(run).map((v) => v.id);
const text = (html: string) => html.replace(/<style>.*?<\/style>/s, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("criteria", () => {
  test("come from axe's tags, and only real ones", () => {
    expect(E.criteriaOf(["wcag2aa", "wcag143", "best-practice", "wcag1410"])).toEqual(["1.4.3", "1.4.10"]);
    expect(E.criteriaOf(["wcag2411", "wcag411", "wcag146", "wcag21aa", "wcag143", "wcag143"])).toEqual(["2.4.11", "1.4.3"]);
  });
  test("are WCAG 2.2's 31 at level A and 24 at level AA", () => {
    const all = Object.entries(E.CRITERIA);
    expect(all).toHaveLength(55);
    expect(all.filter(([, c]) => c.level === "A")).toHaveLength(31);
    expect(E.CRITERIA).not.toHaveProperty(["4.1.1"]);
    expect(E.CRITERIA["1.1.1"]).toEqual({ name: "Non-text Content", level: "A" });
    for (const id of Object.values(E.OWN).flat()) expect(E.CRITERIA).toHaveProperty([id]);
  });
});

describe("accessOf", () => {
  const extra = (n: number, snippet: string): E.Extra => ({ facts: [], rules: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, impact: "serious", help: "Help", places: 5, pages: 2, tags: ["wcag412"], examples: Array.from({ length: 5 }, () => ({ page: "https://a.example/", selector: "a", snippet })) })) });
  const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
  test("keeps 60 rules and 40 KB, and drops the least serious examples first", () => {
    for (const s of ["x".repeat(2000), "é".repeat(2000), "👩‍👩‍👧".repeat(400)]) {
      const kept = E.accessOf(extra(200, s));
      expect(kept).toHaveLength(60);
      expect(bytes(kept)).toBeLessThanOrEqual(40_000);
      expect(kept[0]!.examples).toHaveLength(3);
      expect(kept.at(-1)!.examples).toEqual([]);
    }
  });
  test("names the criteria and cuts what a page wrote", () => {
    const [r] = E.accessOf(extra(1, "x".repeat(2000)));
    expect(r).toMatchObject({ id: "r0", criteria: ["4.1.2"], places: 5, pages: 2 });
    expect(r!.examples[0]!.snippet).toHaveLength(300);
    expect(E.accessOf({ facts: [] })).toEqual([]);
  });
});

describe("what the checks found", () => {
  test("goes under its criterion, in number order", () => {
    const r = E.accessReport(runWith({ checks: [check("contrast", "fail"), check("lang", "pass")], access: [rule("aria", ["4.1.2"]), rule("reflow", ["1.4.10"], { impact: "minor" })] }))!;
    expect(r.criteria.map((c) => [c.id, c.result])).toEqual([["1.4.3", "problem"], ["1.4.10", "warning"], ["4.1.2", "problem"]]);
    expect(r.passed).toEqual(["3.1.1"]);
    expect(r.full).toBe(true);
  });
  test("a rule with anything against it hasn't passed", () => {
    const r = E.accessReport(runWith({ checks: [check("labels", "pass"), check("order", "warning"), check("names", "pass"), check("alt", "notChecked")], access: [rule("aria", ["4.1.2"])] }))!;
    expect(r.passed).toEqual(["2.4.4", "3.3.2"]);
  });
  test("a focus nobody can see isn't called a keyboard trap", () => {
    const of = (more: Partial<E.Check>) => E.accessReport(runWith({ checks: [check("keys", "fail", more)] }))!.criteria.map((c) => c.id);
    expect(of({ examples: ["No visible focus: Buy"] })).toEqual(["2.4.7"]);
    expect(of({ detail: "After 9 presses of Tab the focus went around in one part of the page and never left it." })).toEqual(["2.1.2"]);
  });
  test("buttons without a name aren't a problem with links", () => {
    const of = (examples: string[]) => Object.fromEntries(E.accessReport(runWith({ checks: [check("names", "fail", { examples })] }))!.criteria.map((c) => [c.id, c.items[0]!.examples]));
    expect(of(['<button class="x">'])).toEqual({ "4.1.2": ['<button class="x">'] });
    expect(of(["<button>", '<a href="/x">'])).toEqual({ "2.4.4": ['<a href="/x">'], "4.1.2": ["<button>", '<a href="/x">'] });
    expect(E.accessReport(runWith({ checks: [check("names", "fail", { examples: ["<button>"] })] }))!.passed).toEqual([]);
  });
  test("a check names its page where that is known", () => {
    const of = (pages: number, c: E.Check) => { const run = runWith({ checks: [c] }); run.audit!.pages = [0, 1].slice(0, pages).map((n) => ({ url: `${HOST}/p${n}`, title: `P${n}`, text: "", loadSeconds: 1 })); return E.accessReport(run)!.criteria[0]!.items[0]!.detail; };
    expect(of(2, check("keys", "fail"))).toBe(`Detail keys. On the home page, ${HOST}/p0.`);
    expect(of(2, check("zoom", "warning"))).toContain(`${HOST}/p0`);
    expect(of(1, check("contrast", "fail"))).toBe(`Detail contrast. On ${HOST}/p0, the only page checked.`);
    expect(of(2, check("contrast", "fail"))).toBe("Detail contrast.");
    expect(of(1, check("contrast", "fail", { places: [{ page: HOST, selector: "p", snippet: "<p>" }] }))).toBe("Detail contrast.");
  });
  test("there is none for anything but a website, or without checks", () => {
    const run = runWith();
    expect(E.accessReport({ ...run, audit: undefined })).toBeNull();
    const page = { ...run, setup: { ...run.setup, subject: { type: "page" as const, title: "P", files: [], fields: {} } } };
    expect(E.accessReport(page)).toBeNull();
    expect(E.accessHtml(page)).toBe("");
  });
  test("an older test says its list is short", () => {
    const run = runWith({ access: null });
    expect(E.accessReport(run)!.full).toBe(false);
    expect(text(E.accessHtml(run))).toContain("This test was made before climbOS kept the full list of rules. Run a new test for it.");
    expect(text(E.accessHtml(runWith()))).not.toContain("full list of rules");
    // The rules couldn't be tried on this one. It isn't old, and running it again may not help.
    run.audit!.accessMissed = true;
    expect(text(E.accessHtml(run))).not.toContain("made before");
    expect(text(E.accessHtml(run))).toContain("The full list of rules couldn’t be tried on this website");
  });
});

describe("what a screen reader visit finds about the page", () => {
  const heard = E.heardText("Shop", E.heardOf('- heading "Pots" [level=1] [ref=e1]\n- button [ref=e2]\n- img [ref=e3]\n- link "button, no name" [ref=e4]'), 0);
  test("a control out of the keyboard's reach: what it was and where, once", () => {
    const step = { outOfReach: true, pressed: "button “Add to basket”" }, run = runWith({ needs: ["screenReader"], checks: [check("keys", "pass")], steps: [step, step, { outOfReach: true }] }), r = E.accessReport(run)!;
    const c = r.criteria.find((x) => x.id === "2.1.1")!;
    expect(c.result).toBe("problem");
    expect(c.items[0]!.examples).toEqual(["button “Add to basket”, on “Shop” (/shop)", "A control whose name wasn’t kept, on “Shop” (/shop)"]);
    expect(r.passed).toEqual(["2.1.2", "2.4.7"]);
  });
  test("a card that may do more than the link in it is only something to check", () => {
    const r = E.accessReport(runWith({ needs: ["screenReader"], checks: [check("keys", "pass")], steps: [{ maybeOutOfReach: true, pressed: "picture “Pot”, clickable" }] }))!, c = r.criteria[0]!;
    expect([c.id, c.result, c.items[0]!.examples]).toEqual(["2.1.1", "warning", ["picture “Pot”, clickable, on “Shop” (/shop)"]]);
    expect(c.items[0]!.detail).toContain("may not do the same");
    expect(c.items[0]!.detail).not.toContain("can’t press");
  });
  test("another website they went on to isn't held against this one", () => {
    expect(E.accessReport(runWith({ needs: ["screenReader"], steps: [{ outOfReach: true, pressed: "button “Pay”", url: "https://pay.example/x", heard }] }))!.criteria).toEqual([]);
  });
  test("things read without a name, told apart from a page that writes those words", () => {
    const r = E.accessReport(runWith({ needs: ["screenReader"], steps: [{ heard }, { heard }] }))!;
    expect(r.criteria.map((c) => [c.id, c.result, c.items[0]!.examples])).toEqual([
      ["1.1.1", "warning", ["picture, after button, no name, on “Shop” (/shop)"]],
      ["4.1.2", "warning", ["button, after heading level 1 “Pots”, on “Shop” (/shop)"]],
    ]);
  });
  test("a page that goes on is under Not checked, with the kinds of element nobody could press", () => {
    const long = E.heardText("Shop", E.heardOf(Array.from({ length: E.MOST_HEARD + 5 }, (_, i) => `- text: Line ${i}`).join("\n")), 0);
    const said = E.accessReport(runWith({ needs: ["screenReader"], steps: [{ heard: E.cutText(long, E.MOST_HEARD_KEPT) }] }))!.notChecked.join(" ");
    expect(said).toContain("reads only the start of a very long page");
    expect(said).toContain("“Shop” (/shop)");
    expect(said).toContain("look like plain text");
    expect(E.accessReport(runWith({ needs: ["screenReader"], steps: [{ heard }] }))!.notChecked.join(" ")).not.toContain("very long page");
    expect(E.accessReport(runWith({ needs: ["lowVision"] }))!.notChecked.join(" ")).toContain("Nobody in this test used a screen reader");
  });
});

describe("areas and brands", () => {
  test("a problem that another audience filed under accessibility is in the file", () => {
    const [a] = ids(base), run = runWith({ needs: ["screenReader"], findings: [{ area: "trust", areas: ["trust", "accessibility"], visitors: [a!] }] });
    expect(E.accessReport(run)!.people).toHaveLength(1);
  });
  test("a branded file leaves the page's own words alone", () => {
    const name = "climbOS Shop", heard = `Page: “${name}”. ${E.MOST_HEARD} items or more; you are hearing 1 to 40.\n1 button “Ask climbOS”\nclimbOS reads no further than this. The page goes on.`, [a] = ids(base);
    const run = runWith({ needs: ["screenReader"], checks: [check("alt", "fail", { detail: "climbOS saw it.", places: [{ page: HOST, selector: "#climbOS", snippet: "<img title=climbOS>" }] })], steps: [{ outOfReach: true, pressed: "button “Ask climbOS”", pageTitle: name, heard }], findings: [{ visitors: [a!], evidence: [{ visitor: a!, step: 0 }] }] });
    const said = E.accessHtml(run, { company: "Lark", color: "#123456", website: "", footer: "" });
    for (const kept of ["#climbOS", "&lt;img title=climbOS&gt;", "button “Ask climbOS”, on “climbOS Shop” (/shop)", "Page: “climbOS Shop”", "1 button “Ask climbOS”", "Lark saw it.", "\nLark reads no further", "Lark reads only the start of a very long page"]) expect(said).toContain(kept);
    // Outside the page's words it is never named.
    expect(said.replaceAll(name, "").replaceAll("Ask climbOS", "").replaceAll("#climbOS", "").replaceAll("title=climbOS", "")).not.toContain("climbOS");
  });
});

describe("a saved copy's own name for a link that leads nowhere", () => {
  const copied = (snippet: string, more: object = {}) => { const run = runWith({ checks: [check("names", "fail", { examples: [snippet], places: [{ page: HOST, selector: 'a[href="#climbos-nothing-here"]', snippet }] })], access: [rule("link-name", ["2.4.4"], { examples: [{ page: HOST, selector: "a", snippet }] })] }); return { ...run, setup: { ...run.setup, ...more } }; };
  const copy = { copy: { id: "c1", at: "2026-12-29T10:00:00Z", pages: 5 } }, lark = { company: "Lark", color: "#123456", website: "", footer: "" };
  test("is in no report, whole or cut off", () => {
    for (const snippet of ['<a href="#climbos-nothing-here"></a>', '<a class="x" href="#climbos-noth', '<a class="x" href="#climbos-noth…']) for (const html of [E.accessHtml(copied(snippet, copy), lark), E.reportHtml(copied(snippet, copy), { brand: lark })]) expect(html).not.toMatch(/climbos/i);
    expect(E.accessHtml(copied('<a href="#climbos-nothing-here"></a>', copy), lark)).toContain("&lt;a href=&quot;#&quot;&gt;");
  });
  test("stays on a website that uses it", () => { const run = copied('<a href="#climbos-nothing-here"></a>'); expect(E.withoutOldName(run)).toBe(run); });
});

describe("what people ran into", () => {
  const needs: E.Persona["need"][] = ["screenReader", "lowVision", "none"];
  test("counts only people with an access need", () => {
    const [a, b, c] = ids(base), run = runWith({ needs, findings: [{ title: "Both", visitors: [a!, c!] }, { title: "Nobody with a need", visitors: [c!] }, { title: "Other area", area: "trust", visitors: [a!, b!] }] }), r = E.accessReport(run)!;
    expect(r.people.map((p) => [p.finding.title, p.needs, p.hit])).toEqual([["Both", ["Screen reader"], 1]]);
    expect(r.took).toEqual([{ need: "Screen reader", count: 1 }, { need: "Low vision", count: 1 }]);
    const said = text(E.accessHtml(run));
    expect(said).toContain("1 of 2 simulated people with an access need: Screen reader");
    expect(said).not.toContain("Nobody with a need");
  });
  test("someone who didn't finish counts nowhere", () => {
    const run = runWith({ needs }), [a] = ids(run);
    run.analysis!.findings = [{ ...structuredClone(base.analysis!.findings[0]!), area: "accessibility", visitors: [a!] }];
    run.visits.find((v) => v.id === a)!.status = { failed: { _0: "Stopped" } };
    const r = E.accessReport(run)!;
    expect([r.people, r.took]).toEqual([[], [{ need: "Low vision", count: 1 }]]);
  });
  test("a quote brings what the screen reader read, and only from people with a need", () => {
    const [a, , c] = ids(base), run = runWith({ needs, steps: [{ heard: "Page: “Shop”.", act: { ...base.visits[0]!.steps[0]!.act, comment: "Which button is this?" } }], findings: [{ visitors: [a!, c!], evidence: [{ visitor: c!, step: 0 }, { visitor: a!, step: 0 }] }] });
    const html = E.accessHtml(run);
    expect(html.match(/<blockquote>/g)).toHaveLength(1);
    expect(text(html)).toContain("“Which button is this?”");
    expect(text(html)).toContain("What the screen reader read Page: “Shop”.");
  });
});

describe("several audiences", () => {
  const needs: E.Persona["need"][] = ["none", "screenReader"];
  test("each quote names its audience, and so does the top of the file", () => {
    const [, b] = ids(base), run = runWith({ needs, findings: [{ visitors: [b!], evidence: [{ visitor: b!, step: 0 }] }] });
    run.visits.forEach((v, n) => { v.audience = n === 1 ? "Busy parents" : "Students"; });
    const said = text(E.accessHtml(run));
    expect(said).toContain("Audiences: Students, Busy parents");
    expect(said).toMatch(/Screen reader, Busy parents, on /);
    expect(said).not.toContain("Nobody in this test used a screen reader");
  });
  test("one audience's own file says whose it is, without repeating it at each quote", () => {
    const [, b] = ids(base), run = runWith({ needs, findings: [{ visitors: [b!], evidence: [{ visitor: b!, step: 0 }] }] });
    run.setup.audience = { set: "s", name: "Busy parents" };
    expect(text(E.accessHtml(run)).match(/Busy parents/g)).toHaveLength(1);
  });
});

describe("the page", () => {
  const evil = "<script>alert(1)</script>";
  test("escapes what a site wrote, and runs and loads nothing", () => {
    const html = E.accessHtml(runWith({ needs: ["screenReader"], access: [rule("x", ["4.1.2"], { help: evil, examples: [{ page: evil, selector: evil, snippet: evil }] })], checks: [check("alt", "fail", { examples: [evil], detail: evil })], steps: [{ outOfReach: true, pressed: evil, pageTitle: evil, heard: `Page: “${evil}”.` }] }));
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"`);
  });
  test("always says what it can't prove, and claims nothing", () => {
    for (const run of [runWith(), runWith({ access: null }), runWith({ checks: [check("contrast", "pass")] })]) {
      const said = text(E.accessHtml(run));
      expect(said).toContain("Automated checks and simulated people find some barriers, not all. This report is not a statement of conformance. A full audit by a person, with real assistive technology, is still needed for that.");
      expect(said).toContain("don’t replace a test with people who use a screen reader");
      expect(said).not.toMatch(/\b(compliant|conforms|accessible website|ADA|certified)\b/);
    }
  });
  test("with a team's brand never names climbOS", () => {
    const long = `Page: “Shop”. ${E.MOST_HEARD} items or more; you are hearing 1 to 40.\nclimbOS reads no further than this.`, [a] = ids(base);
    const run = runWith({ needs: ["screenReader"], access: null, checks: [check("alt", "fail", { detail: "climbOS saw it." })], steps: [{ heard: long }], findings: [{ visitors: [a!], evidence: [{ visitor: a!, step: 0 }], detail: "climbOS says" }] });
    expect(E.accessHtml(run)).toContain("climbOS");
    for (const company of ["Lark & Co", ""]) expect(E.accessHtml(run, { company, color: "#123456", website: "lark.example", footer: "" })).not.toMatch(/climbos/i);
    expect(E.accessHtml(run, { company: "Lark & Co", color: "#123456", website: "", footer: "" })).toContain("Lark &amp; Co");
  });
});
