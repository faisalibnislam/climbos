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
    expect(plain.first.tools[0]).toEqual(E.text.act);
    expect(plain.first.system.map((b) => b.text)).toEqual([E.study, E.person(hana, plain.visit.device)]);
    expect([plain.locale, english.locale]).toEqual([undefined, undefined]);
    expect(english.first.tools[0]).toEqual(E.text.act);
  });
  test("a visitor thinks in their language, and the shared first block stays the same", async () => {
    const { visit, first, locale } = await play(hana, true);
    expect(first.system[0]!.text).toBe(E.study);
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
