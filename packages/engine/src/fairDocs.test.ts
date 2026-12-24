// Documents, prototypes, job posts, brand voice and support: what climbOS did itself must never count against the thing under test. From the audit of 2026-12-24; the codes are its rows.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const base = (raw as Any).run as E.Run, one = E.completed(base)[0]!, host = "https://scene.climbos.invalid";
const file = (name: string, mime = "image/png"): E.SubjectFile => ({ name, mime, size: 10, asset: name });
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
const visit = (paths: string[], n = 0, over: Partial<E.Visit> = {}): E.Visit => ({ ...one, id: `V${String(n + 1).padStart(2, "0")}`, persona: { ...E.personas[n]!, need: "none" }, steps: paths.map((p, index) => ({ ...one.steps[0]!, index, url: host + p, pageTitle: `Page ${index + 1} of 3`, stoppedAt: undefined, nothingHappened: false, act: { ...one.steps[0]!.act, action: "click" as const } })), interview: { ...one.interview! }, ...over });
const run = (s: E.Subject, visits: E.Visit[], engine: number | null = 4, setup: Partial<E.Setup> = {}): E.Run => { const { engine: _, ...rest } = base; return { ...rest, ...(engine ? { engine: { version: engine, prompts: "", models: {} } } : {}), setup: { ...base.setup, url: `${host}/`, ...setup, subject: s, personas: visits.map((v) => v.persona) }, visits } as E.Run; };
const seen = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
async function told(r: E.Run): Promise<string> {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (q) => { asked.push(q); throw new Error("recorded"); } };
  await new E.Analyst(brain, "m", new AbortController().signal).analyse(r, base.site!, r.audit ?? { pages: [], checks: [] }).catch(() => {});
  return JSON.stringify(asked[0]);
}

describe("charts and drawings in a PowerPoint or Word file (D5)", () => {
  const deck = subject("deck", { files: [file("d.pptx", E.PPTX)] }), doc = { sheets: [{ title: "A", blocks: [{ t: "p", text: "Fresh words" }] }], total: 1, embedded: 1, hidden: 0 };
  const facts = (over: Partial<E.DocFacts>): E.DocFacts => ({ drawn: false, total: 1, shown: 1, scanned: false, embedded: 1, hidden: 0, sheets: [{ title: "A", words: 2, text: "Fresh words", smallest: null }], ...over });
  const check = (s: E.Subject, f: E.DocFacts) => E.docChecks(s, f).find((c) => c.id === "pictures")!;
  it("are counted when the file is read", () => {
    expect(E.fitDoc({ ...doc, lost: { charts: 2, drawings: 5 } })!.lost).toEqual({ charts: 2, drawings: 5 });
    for (const lost of [undefined, { charts: 0, drawings: 0 }, { charts: -1, drawings: "9" }, "x"]) expect(E.fitDoc({ ...doc, lost })).not.toHaveProperty("lost");
  });
  it("are said to be missing for the reason they are, with a way to show them", () => {
    expect(check(deck, facts({ lost: { charts: 2, drawings: 5 } }))).toMatchObject({ title: "Pictures, charts and drawings", result: "warning", detail: "2 charts and 5 drawings, such as arrows and shapes, were left out: climbOS reads only the words, tables and pictures of a PowerPoint file. Upload a PDF to show everything." });
    expect(check(subject("proposal", { files: [file("d.docx", E.DOCX)] }), facts({ lost: { charts: 1, drawings: 0 } })).detail).toBe("1 chart was left out: climbOS reads only the words, tables and pictures of a Word file. Upload a PDF to show everything.");
    expect(check(deck, facts({ hidden: 1, lost: { charts: 0, drawings: 1 } })).detail).toBe("1 picture is in a format climbOS can’t show, such as EMF or SVG, and was left out. 1 drawing, such as an arrow or a shape, was left out: climbOS reads only the words, tables and pictures of a PowerPoint file. Upload a PDF to show everything.");
    expect(check(deck, facts({}))).toMatchObject({ title: "Pictures", detail: "1 embedded file wasn’t opened." });
  });
  it("the writer never reports them as missing", async () => {
    const f = facts({ lost: { charts: 2, drawings: 0 } }), r = run(deck, [visit(["/"])]);
    expect(await told({ ...r, audit: { ...base.audit!, checks: E.docChecks(deck, f) } })).toMatch(/2 charts were left out.{0,200}never report that it is missing/);
  });
});

describe("uploaded prototype screens, where every click leads on (D6)", () => {
  const screens = subject("prototype", { files: [file("a.png"), file("b.png")] }), live = subject("prototype", { link: "https://www.figma.com/proto/x" });
  it("say nothing about clicks or tasks", () => {
    expect([E.anyClickLeadsOn({ subject: screens }), E.anyClickLeadsOn({ subject: live }), E.anyClickLeadsOn({}), E.anyClickLeadsOn({ subject: subject("banner") })]).toEqual([true, false, false, false]);
    const shown = (s: E.Subject, engine?: number) => seen(E.overview(run(s, [visit(["/", "/s/2"])], engine)));
    expect(shown(screens)).not.toContain("clicks seemed to do nothing");
    expect(shown(screens, 3)).toContain("clicks seemed to do nothing");
    expect(shown(live)).toContain("clicks seemed to do nothing");
  });
  it("and the writer doesn't call anything found or done", async () => { expect(await told(run(screens, [visit(["/", "/s/2"])]))).toContain("Every click on a screen opened the next one, wherever it landed, so never say that anyone found the right button or finished the task."); });
  it("a part of a shared prototype that isn't connected was expected to work, and isn't broken (D7)", async () => {
    const words = await told(run(live, [visit(["/"])]));
    expect(words).toContain("say that people expected this to work");
    expect(words).toContain("never call it broken");
  });
});

describe("what readers are told of how people behave (D9)", () => {
  it("holds no opinion the report could then find", () => {
    const opinions = /no pay|no place|long list|full of text|costs? or asks|price|vague|missing dates|tie them in|angry|clear and kind|passed along|believe it/i;
    for (const type of ["jobPost", "proposal", "deck", "support"] as const) expect([type, E.KINDS[type]!.study]).toEqual([type, expect.not.stringMatching(opinions)]);
  });
  it("and still says that they scan, skip and stop early", () => {
    expect(E.KINDS.jobPost!.study).toContain("They scan titles, companies, places and pay. Most posts are never opened.");
    expect(E.KINDS.deck!.study).toMatch(/They flip\.[\s\S]*skip[\s\S]*Few reach the last slide\./);
    expect(E.KINDS.proposal!.study).toMatch(/skim the rest[\s\S]*Many stop before the last page\./);
    expect(E.KINDS.support!.study).toMatch(/answer to their own question first[\s\S]*stop as soon as/);
  });
});

describe("whether a support reply solved it (D14)", () => {
  const s = subject("support", { text: "=== Exchange 1 ===\nWhere is it?\n--- reply ---\nOn its way." }), all = ["completed", "completed", "partly", "gave_up"] as const, visits = all.map((task_outcome, n) => visit(["/"], n, { interview: { ...one.interview!, task_outcome } }));
  it("is what customers thought", () => {
    expect(E.solvedRows(run(s, visits), E.supportSummary(run(s, visits))!.exchanges[0]!)).toEqual([["Thought this would solve it", 2], ["Thought it would solve part of it", 1], ["Thought it wouldn’t solve it", 1]]);
    const words = seen(E.moreFigures(run(s, visits)));
    expect(words).toContain("Thought this would solve it");
    expect(words).not.toMatch(/Solved their problem|Didn’t solve it/);
  });
  it("an older report keeps its rows", () => expect(seen(E.moreFigures(run(s, visits, 3)))).toContain("Solved their problem"));
});

describe("a job post that doesn't say where (D16)", () => {
  const place = (fields: Record<string, string>) => E.jobChecks(subject("jobPost", { title: "Baker", text: "Bake bread.", fields })).find((c) => c.id === "place")!.result;
  it("passes only on a place that job seekers can see", () => {
    expect([place({}), place({ where: "site" }), place({ where: "remote" }), place({ where: "hybrid" }), place({ place: "Leeds" }), place({ place: " " })]).toEqual(["warning", "warning", "pass", "pass", "pass", "warning"]);
  });
});

describe("a case study or a lead magnet (D17)", () => {
  const as = (form: string, clock = "none"): E.Subject => subject("onePager", { text: "Fresh words", fields: { form, sender: "Larkfield", points: "It saves a day", ...(clock ? { clock } : {}) } }), kind = (s: E.Subject) => E.kindOf({ subject: s });
  it("is read for as long as it holds someone, and a one-pager is skimmed", () => {
    for (const form of ["caseStudy", "leadMagnet"]) {
      const k = kind(as(form));
      expect([k.timeUp, k.steps, k.pace, E.byLimit(k)]).toEqual([undefined, E.DECK_STEPS, E.KINDS.deck!.pace, true]);
      expect(k.study + k.opening(base.setup, "")).not.toMatch(/half a minute|half-minute/i);
      expect(k.study).toContain("Many stop before the end.");
      expect(k.closing!(as(form))).toContain("answer from memory");
      expect(E.likelyVisit({ subject: as(form) })!.steps).toBeGreaterThan(30);
    }
    expect(kind(as("onePager", ""))).toBe(E.KINDS.onePager);
    expect(E.KINDS.onePager!.timeUp).toBe("Your half-minute is up, and you put it away.");
    expect([E.untimed("onePager"), E.untimed("caseStudy"), E.untimed("leadMagnet"), E.untimed(undefined)]).toEqual([{}, { clock: "none" }, { clock: "none" }, {}]);
  });
  it("its report says what stuck, without a clock", () => {
    const r = run(as("leadMagnet"), [visit(["/"]), visit(["/", "/p/2"], 1)]), words = seen(E.docFigures(r));
    expect(words).toContain("What stuck");
    expect(words).not.toMatch(/half a minute|ran out of time/);
    expect(E.sheetText(r)).toBeNull();
  });
  it("one that was tested with the clock stays as it was played", () => {
    const old = as("leadMagnet", "");
    expect(kind(old)).toBe(E.KINDS.onePager);
    expect(seen(E.docFigures(run(old, [visit(["/"], 0, { leaveReason: "time_up" })], 3)))).toMatch(/What stuck after half a minute .*1 of 1 ran out of time/);
  });
});

describe("the pieces of a brand voice test (D21)", () => {
  const text = "=== Home ===\nHello\n=== Terms ===\nWhereas\n=== Email ===\nHi", s = subject("brandVoice", { text, fields: { order: "each" } });
  it("stand in another order for each reader", () => {
    const order = (n: number, turn: number) => E.pieceOrder(n, turn).join("");
    expect(Array.from({ length: 6 }, (_, t) => order(3, t))).toEqual(["012", "120", "201", "210", "021", "102"]);
    expect(new Set(Array.from({ length: 10 }, (_, t) => order(5, t))).size).toBe(10);
    // Every piece comes first as often as the others.
    for (const n of [2, 3, 8]) expect(Array.from({ length: n }, (_, t) => E.pieceOrder(n, t)[0]).sort()).toEqual(Array.from({ length: n }, (_, i) => i));
    expect([order(3, 0), order(0, 4)]).toEqual(["012", ""]);
  });
  it("so a page number says nothing, and the writer reads the piece's title", async () => {
    const paged = visit(["/", "/p/2"]);
    paged.steps[0]!.pageTitle = "Page 1 of 3: Terms"; paged.steps[1]!.pageTitle = "Page 2 of 3: Email";
    const words = await told(run(s, [paged]));
    expect(words).toContain("[“Terms”]");
    expect(words).toContain("[“Email”]");
    expect(words).toContain("in another order for each reader");
    expect(E.kindOf({ subject: s }).rotates).toBe(true);
  });
  it("one played in a fixed order stays as it was", async () => {
    const old = subject("brandVoice", { text });
    expect(E.kindOf({ subject: old })).toBe(E.KINDS.brandVoice);
    expect(await told(run(old, [visit(["/p/2"])]))).toContain("[Page 2]");
  });
});

describe("what the helpers' figures need from the rest (D6, D17)", () => {
  const screens = subject("prototype", { files: [{ name: "1.png", mime: "image/png", size: 1, asset: "a" }] as never });
  it("uploaded screens have no task success and no share of clicks", () => {
    const r = run(screens, [visit(["/"])]);
    r.setup = { ...r.setup, mode: "task", task: "Book a table" };
    r.analysis = { ...r.analysis!, features: [{ name: "Pick a time", primary: true, visitors: r.visits.map((v) => v.id) }] };
    for (const v of r.visits) for (const s of v.steps) { s.act.action = "click"; s.nothingHappened = true; }
    expect(E.goalPath(r)).toBeNull();
    const nav = E.scorecard(r)!.scores.find((x) => x.id === "navigation")!;
    expect([nav.value, nav.basis]).toEqual([100, "Readers who found the main features."].map((x) => (typeof x === "string" ? expect.stringContaining("who found the main features.") : x)));
    expect(nav.basis).not.toContain("clicks");
  });
  it("what should be remembered of a case study reaches the writer", async () => {
    expect(await told(run(subject("onePager", { fields: { form: "caseStudy", clock: "none", points: "Saves a day a week" } }), [visit(["/"])]))).toContain("The writer hoped people would remember: “Saves a day a week”");
  });
});
