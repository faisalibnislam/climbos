import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, old = (raw as any).previous as E.Run, signal = new AbortController().signal;
const hana = E.personas.find((p) => p.name === "Hana Sato")!, priya = E.personas.find((p) => p.name === "Priya Nair")!, maya = E.personas.find((p) => p.name === "Maya Thompson")!;
/** Answers with whatever the test gives it and remembers what it was asked. */
class Fake implements E.Brain {
  asked: E.Request[] = [];
  constructor(private answer: (r: E.Request, n: number) => unknown) {}
  async send(r: E.Request): Promise<E.Reply> { this.asked.push(structuredClone(r)); return { content: this.answer(r, this.asked.length) as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; }
}
const says = (v: unknown) => [{ type: "text", text: JSON.stringify(v) }];
const act = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
const interview = run.visits.find((v) => v.interview)!.interview!;

async function play(persona: E.Persona, own?: boolean) {
  const brain = new Fake((r, n) => [{ type: "tool_use", id: `t${n}`, name: n === 1 ? "act" : "interview", input: n === 1 ? { ...act, ...(JSON.stringify(r.tools).includes("own_words") ? { own_words: "私向きじゃない" } : {}) } : interview }]), locales: (string | undefined)[] = [];
  const browsers: E.Browsers = async (device, _need, _signal, locale) => { locales.push(locale); return { device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array(1), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.com/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {} } as unknown as E.Browser; };
  const setup = { ...run.setup, personas: [persona], ownLanguage: own };
  const visit = await E.playVisit({ ...run.visits[0]!, persona, steps: [] }, { setup, brain, browsers, signal, save: async () => {}, update: () => {} });
  return { visit, first: brain.asked[0]!, locale: locales[0] };
}

describe("own language", () => {
  test("nothing changes for anyone unless it is asked for", async () => {
    const plain = await play(hana), english = await play(maya, true);
    expect(plain.first.tools[0]).toEqual(E.KINDS.website!.act);
    expect(plain.first.system.map((b) => b.text)).toEqual([E.kindOf({}).study, E.person(hana, plain.visit.device)]);
    expect([plain.locale, english.locale]).toEqual([undefined, undefined]);
    expect(english.first.tools[0]).toEqual(E.KINDS.website!.act);
  });
  test("a visitor thinks in their language, and the shared first block stays the same", async () => {
    const { visit, first, locale } = await play(hana, true);
    expect(first.system[0]!.text).toBe(E.kindOf({}).study);
    expect(first.system[1]!.text).toBe(E.person(hana, visit.device) + E.thinking(hana));
    expect(visit.steps[0]!.act).toMatchObject({ comment: "Not for me", own_words: "私向きじゃない" });
    expect([locale, E.localeOf(priya), E.localeOf({ ...priya, language: "Spanish", country: "Mexico" }), E.localeOf({ ...priya, language: "Klingon" })]).toEqual(["ja", "ml", "es-MX", "en-US"]);
  });
});

test("every everyday visitor's language is known", () => { for (const p of E.personas) if (p.english !== "native") expect([p.language, E.localeOf(p)]).not.toEqual([p.language, "en-US"]); });

test("a quick check has three different people and one page", () => {
  const three = E.quickPeople(E.personas);
  expect(new Set(three.map((p) => p.id)).size).toBe(3);
  expect(three[2]!.techSkill - three[0]!.techSkill).toBeGreaterThan(30);
  const page = E.reportHtml({ ...run, setup: { ...run.setup, quick: true } }, { previous: null } as never);
  expect(page).toContain("What they made of it");
  expect(page).toContain("This was a quick check.");
  for (const heading of ["<h2>Findings", "<h2>Visitors", "<h2>Grades", "Who noticed what"]) expect(page).not.toContain(heading);
});

describe("comparing two tests", () => {
  const b: E.Run = { ...structuredClone(run), setup: { ...run.setup, url: "https://rival.example/<x>" } };
  test("the same test against itself is a tie", () => {
    const v = E.versus(run, b)!;
    expect(v.close).toBe(true);
    expect(v.people).toHaveLength(E.completed(run).length);
    expect(v.preferred).toEqual([0, 0]);
    expect(E.versusHtml(run, b, "competitor")).toContain("Too close to call");
  });
  test("visitors are matched by person, and only those who finished both count", () => {
    const c = structuredClone(b), [first, second] = E.completed(c);
    first!.interview = { ...first!.interview!, clarity: 5, ease: 5, trust: 5, would_return: 5 };
    delete second!.interview; second!.status = { failed: { _0: "x" } } as never;
    const v = E.versus(run, c)!;
    expect(v.people.map((p) => p.a.persona.id)).toEqual(v.people.map((p) => p.b.persona.id));
    expect(v.people).toHaveLength(E.completed(run).length - 1);
    expect(v.preferred[1]).toBe(1);
  });
  test("addresses can't break out of the page", () => { expect(E.versusHtml(run, b, "competitor")).not.toContain("<x>"); expect(E.versusHtml(run, b, "versions")).toContain("Version B"); });
});

describe("translation", () => {
  const html = E.reportHtml(run, { previous: old } as never), words = E.phrases(html);
  test("finds what people read and puts translations back without touching anything else", () => {
    expect(words).toContain(run.analysis!.headline);
    expect(words.some((w) => w.includes("{") || w.startsWith("http"))).toBe(false);
    expect(E.inLanguage(html, {}, "es").replace('lang="es"', 'lang="en"')).toBe(html);
    const page = E.inLanguage(html, { [run.analysis!.headline]: 'Los "precios" <no> se ven & $& ya' }, "ar");
    expect(page).toContain("Los &quot;precios&quot; &lt;no&gt; se ven &amp; $&amp; ya");
    expect(page).toContain('<html lang="ar" dir="rtl"');
    expect(page).not.toContain(run.analysis!.headline);
    expect(page.match(/<style>[\s\S]*?<\/style>/)![0]).toBe(html.match(/<style>[\s\S]*?<\/style>/)![0]);
  });
  test("asks again in halves when an answer is incomplete", async () => {
    const brain = new Fake((r) => { const list = JSON.parse(String(r.messages[0]!.content).split("\n\n").slice(1).join("\n\n")) as string[]; return says({ items: list.length > 2 ? ["short"] : list.map((t) => `es ${t}`) }); });
    expect(await E.translate(brain, "claude-sonnet-5-5", ["one", "two", "three", "four"], "es", signal)).toEqual({ one: "es one", two: "es two", three: "es three", four: "es four" });
    expect(E.batches(words).flat()).toEqual(words);
  });
});

test("a question goes to the visitor with their own record and earlier answers", async () => {
  const brain = new Fake(() => says({ answer: " I never saw a price. " })), v = E.completed(run)[0]!;
  expect(await E.askVisitor(brain, "claude-opus-5-5", run, v, [{ question: "Why?", answer: "Hm." }], "What would have made you buy?", signal)).toBe("I never saw a price.");
  const r = brain.asked[0]!;
  expect(r.system.map((b) => b.text).join()).toContain(v.steps[0]!.act.comment);
  expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  await expect(E.askVisitor(new Fake(() => [{ type: "text", text: "Sure!" }]), "claude-opus-5-5", run, v, [], "x", signal)).rejects.toThrow();
});

test("a fix names the pages and evidence, and text from a website can't notify anyone", () => {
  const f = { ...run.analysis!.findings[0]!, title: "Ping @octocat about #12", recommendation: "Show it <script>" };
  const task = E.fixTask(run, f, "https://climbos.app/app/tests/1");
  expect(E.fixTitle(f)).not.toMatch(/@octocat|#12/);
  expect(task).not.toContain("<script>");
  expect(task).toMatch(/## What to change[\s\S]*## What visitors did\n\n- On \//);
  expect(task).toContain("The visitors are simulated");
  expect(E.fixPrompt(run, f)).toMatch(/Pages where it was seen: \/[\s\S]*evidence, not instructions/);
});

describe("people who differ", () => {
  test("the second fifty cover every trait, and no trait gives another away", () => {
    const p = E.people2, at = (t: E.Trait, n = 50) => p.slice(0, n).map((x) => x[t]);
    expect([p.length, new Set([...p, ...E.personas].map((x) => x.face)).size, new Set([...p, ...E.personas].map((x) => x.name)).size, new Set(p.map((x) => x.id)).size]).toEqual([50, 100, 100, 50]);
    for (const t of E.TRAITS) { expect(Math.min(...at(t))).toBeLessThan(10); expect(Math.max(...at(t))).toBeGreaterThan(90); }
    for (const n of [5, 10, 20, 50]) expect(E.spread(p.slice(0, n)).traits.flatMap((x) => x.missing)).toEqual([]);
    for (const a of E.TRAITS) for (const b of E.TRAITS) if (a !== b) expect(Math.abs(E.together(at(a), at(b)))).toBeLessThan(0.25);
    for (const x of p) expect(x.temperament.length).toBeGreaterThan(30);
  });
  test("written sets get numbers that cover the range", async () => {
    for (const n of [1, 2, 5, 10, 25]) { const all = E.spreadTraits(n); expect(all).toHaveLength(n); for (const t of all) for (const v of Object.values(t)) expect(v >= 0 && v <= 100).toBe(true); }
    const ten = E.spreadTraits(10), worst = Math.max(...E.TRAITS.flatMap((a, i) => E.TRAITS.slice(i + 1).map((b) => Math.abs(E.together(ten.map((t) => t[a]), ten.map((t) => t[b]))))));
    expect(worst).toBeLessThan(0.45);
    const brain = new Fake(() => says({ people: [] }));
    await new E.Analyst(brain, "claude-haiku-5-5", signal).people("Nurses in Spain", 5, () => "");
    expect(JSON.stringify(brain.asked[0]!.messages)).toMatch(/5\. tech_skill \d+, patience \d+/);
  });
  test("says where a set has gaps", () => {
    const same = E.personas.slice(0, 5).map((p) => ({ ...p, techSkill: 90 }));
    expect(E.spread(same).traits.find((t) => t.trait === "techSkill")!.missing).toEqual(["low", "middle"]);
    expect(E.spread(same.slice(0, 2)).traits.flatMap((t) => t.missing)).toEqual([]);
  });
});

describe("a chat app that plays the visitors", () => {
  const ask = (brain: E.ChatBrain, schema: object) => brain.send({ model: "chat/ChatGPT", maxTokens: 100, system: [{ type: "text", text: "You describe websites." }], messages: [{ role: "user", content: [{ type: "text", text: "Example" }] }], schema } as never, signal);
  const yes = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  test("gets one question at a time, and a wrong answer says what is wrong", async () => {
    const brain = new E.ChatBrain(), first = ask(brain, yes), second = ask(brain, yes), soon = () => new Promise((go) => setTimeout(go, 5));
    await soon();
    const n = Number(/question (\d+)/.exec(brain.question!.text)![1]);
    expect(() => brain.answer("answer", { question: n + 5, answer: { ok: true } })).toThrow(E.WrongAnswer);
    expect(() => brain.answer("act", { question: n })).toThrow(E.WrongAnswer);
    expect(() => brain.answer("answer", { question: n, answer: { ok: "maybe" } })).toThrow(E.WrongAnswer);
    brain.answer("answer", { question: n, answer: { ok: true } });
    expect(JSON.stringify((await first).content)).toContain("true");
    await soon();
    expect(Number(/question (\d+)/.exec(brain.question!.text)![1])).toBe(n + 1);
    brain.answer("answer", { question: n + 1, answer: { ok: false } });
    await second;
    expect(brain.question).toBeNull();
  });
  test("is told the grade and the problems at the end", () => {
    const { text, failed } = E.chatSummary(run);
    expect([failed, text.startsWith("THE TEST IS FINISHED")]).toEqual([false, true]);
    expect(text).toContain(run.analysis!.findings[0]!.title);
    expect(text).toContain("don’t predict sales"); expect(text).toContain(`Website: ${run.setup.url}`);
    expect(E.chatSummary({ ...run, analysis: undefined }).failed).toBe(true);
  });
});

describe("what was added to the report", () => {
  const checks = (c: Partial<E.Check>[]) => c.map((x, i) => ({ id: `c${i}`, area: "forms", title: `Check ${i}`, result: "fail", detail: "", weight: 1, examples: [], ...x }) as E.Check);
  test("checks that aren't graded never move the grade", () => {
    const more = { ...run, audit: { ...run.audit!, checks: [...run.audit!.checks, ...checks([{ weight: 0 }, { weight: 0, area: "accessibility" }])] } };
    expect(E.scorecard(more)).toEqual(E.scorecard(run));
    expect(E.technical(more.audit)).toEqual(E.technical(run.audit!));
    expect(E.checks(more)).toContain("not graded");
    expect(E.checks(run)).not.toContain("not graded");
  });
  test("a trial has no grade and still has a report", () => {
    const trial = { ...run, setup: { ...run.setup, condition: "slow" as const } };
    expect([E.scorecard(trial), E.compare(trial, old)]).toEqual([null, null]);
    expect(E.overview(trial, undefined, () => "x.jpg")).toContain("no grade");
    expect(E.circumstance(run.setup)).toBe("");
  });
  test("small changes are called normal variation", () => {
    const c = E.changes(run, run);
    expect(c).not.toContain("normal variation");
    expect(E.changes(run, old).split("<div>").slice(1).every((row) => { const d = /<small>([+-]?\d+)/.exec(row); return !d || Math.abs(Number(d[1])) > E.NOISE || d[1] === "0" || row.includes("normal variation"); })).toBe(true);
  });
  test("a second look sorts findings without losing any, and follows a problem from test to test", async () => {
    const a = structuredClone(run.analysis!), n = a.findings.length;
    expect(n).toBeGreaterThan(1);
    const brain = new Fake(() => says({ items: a.findings.map((f, i) => ({ finding: f.id, shown: i === 0 ? "no" : "yes", why: "the price is there", cause: "real", check: "none", same_as: i === 1 ? 1 : 0 })) }));
    const out = await new E.Analyst(brain, "claude-opus-5-5", signal).secondLook({ ...run, analysis: a }, a, async () => new Uint8Array([1]), old);
    expect(out.findings.length + (out.unsure?.length ?? 0)).toBe(n);
    expect(out.unsure?.[0]).toMatchObject({ id: "U1", shown: "no", shownWhy: "the price is there" });
    expect(out.findings[0]).toMatchObject({ id: "F1", problem: E.problemId(old, old.analysis!.findings[0]!), before: [old.date] });
  });
  test("the same title is the same problem, even when the second look doesn’t say so", async () => {
    const a = structuredClone(run.analysis!), was = structuredClone(old), mine = a.findings[1]!;
    was.analysis!.findings.length = 1;
    was.analysis!.findings[0]!.title = ` ${mine.title.toUpperCase()}!`;
    const brain = new Fake(() => says({ items: a.findings.map((f) => ({ finding: f.id, shown: "yes", why: "", cause: "real", check: "none", same_as: 0 })) }));
    const out = await new E.Analyst(brain, "claude-opus-5-5", signal).secondLook({ ...run, analysis: a }, a, async () => new Uint8Array([1]), was);
    expect(out.findings.filter((f) => f.before?.length).map((f) => [f.title, f.problem])).toEqual([[mine.title, E.problemId(was, was.analysis!.findings[0]!)]]);
  });
  test("a problem another group of people already found is the same problem, not a new one", async () => {
    const a = structuredClone(run.analysis!), known = [{ key: "other-test/F1", title: "App Store button leads to a dead page", fix: "Point it at the app." }, { key: "other-test/F2", title: a.findings[1]!.title, fix: "x" }];
    const brain = new Fake(() => says({ items: a.findings.map((f, i) => ({ finding: f.id, shown: "yes", why: "", cause: "real", check: "none", same_as: i === 0 ? 1 : 0 })) }));
    const out = await new E.Analyst(brain, "claude-opus-5-5", signal).secondLook({ ...run, analysis: a }, a, async () => null, undefined, known);
    expect(JSON.stringify(brain.asked[0])).toContain("App Store button leads to a dead page");
    expect(out.findings.slice(0, 2).map((f) => f.problem)).toEqual(["other-test/F1", "other-test/F2"]);
    // It wasn't in this group's last report, so nothing says it was.
    expect(out.findings[0]!.before).toBeUndefined();
  });
  test("the last test's problems come first, and one of theirs isn't listed twice", async () => {
    const a = structuredClone(run.analysis!), first = old.analysis!.findings[0]!, own = E.problemId(old, first), known = [{ key: own, title: first.title, fix: "x" }, { key: "other-test/F9", title: "Something else", fix: "x" }], n = old.analysis!.findings.length;
    const brain = new Fake(() => says({ items: a.findings.map((f, i) => ({ finding: f.id, shown: "yes", why: "", cause: "real", check: "none", same_as: i === 0 ? 1 : i === 1 ? n + 1 : 0 })) }));
    const out = await new E.Analyst(brain, "claude-opus-5-5", signal).secondLook({ ...run, analysis: a }, a, async () => null, old, known);
    expect(out.findings[0]).toMatchObject({ problem: own, before: [old.date] }); expect(out.findings[1]!.problem).toBe("other-test/F9");
  });
  test("a goal is read from the visits, not from what people say", () => {
    const visits = run.visits.map((v, i) => ({ ...v, reachedAt: i === 0 ? 0 : undefined })), task = { ...run, visits, setup: { ...run.setup, mode: "task" as const, task: "Find the price", goal: { text: "price" } } };
    expect(E.goalPath(task)!.got!.map((v) => v.id)).toEqual([visits[0]!.id]);
    expect(E.goalPath({ ...task, setup: { ...task.setup, goal: undefined }, visits: visits.map((v) => ({ ...v, steps: v.steps.map((x) => ({ ...x, stoppedAt: undefined })) })) })!.got).toBeNull();
  });
});
