// A chat app plays everyone of a reading test in one conversation: each part is given once, each question names one person, and nobody hears of another.
import { afterAll, describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, interview = example.visits.find((v) => v.interview)!.interview!;
const words = E.text.act.input_schema.properties, all = new AbortController().signal;
const props = { action: { type: "string", enum: ["go_on", "leave"], description: "go_on or leave" }, comment: words.comment, issue: words.issue, leave_reason: words.leave_reason, mood: words.mood };
const turn = { ...E.text.act, description: "Say what this person thinks of it.", input_schema: { ...E.text.act.input_schema, required: Object.keys(props), properties: props } } as unknown as typeof E.text.act;
const recall = { ...turn, description: "What is left of it?", input_schema: { type: "object", additionalProperties: false, required: ["comment", "mood", "kept"], properties: { comment: words.comment, mood: words.mood, kept: { type: "string", description: "RECALL what stuck" } } } } as unknown as typeof E.text.act;
const tale = { ...E.KINDS.onePager!, type: "tale", noun: "tale", plural: "tales", place: "book", as: undefined, closing: undefined, recalls: false, parts: undefined, scene: undefined, steps: undefined, timeUp: undefined, pace: 0.2, study: "STUDY RULES. Use the act tool once each time.",
  opening: (_: E.Setup, situation: string) => `${situation} A friend lent you this book.`, reads: { steps: 45, turn, first: "Which of these would you pick up?", turns: { recall }, notes: { kept: "What stuck" } } } as unknown as E.Kind;
const kinds = E.KINDS as Record<string, E.Kind>;
kinds.tale = tale;
kinds.quiet = { ...tale, type: "quiet", reads: { ...tale.reads!, late: true } } as unknown as E.Kind;
afterAll(() => { delete kinds.tale; delete kinds.quiet; });

const NAMES = ["Ada Quist", "Bo Renner", "Cy Falk", "Di Marsh", "Ed Torr", "Fay Olsen", "Gus Pike"];
const people = (n: number): E.Visit[] => NAMES.slice(0, n).map((name, i) => E.newVisit(`V0${i + 1}`, { ...example.visits[0]!.persona, id: `p${i}`, name, english: "native", language: "English", patience: 60, attention: 60, curiosity: 60, frustrationTolerance: 60, need: "none", life: undefined }, "phone"));
const work = (n: number, more: (i: number) => Partial<E.WorkPiece> = () => ({})): E.Material => E.readMaterial({ v: 1, unit: "words", length: n * 100, pieces: Array.from({ length: n }, (_, i) => ({ title: `Chapter ${i + 1}`, from: i * 100, to: (i + 1) * 100, text: `SECRET${i + 1} happened.`, ...more(i) })) });
const setup = (visits: E.Visit[], type = "tale"): E.Setup => ({ ...example.setup, mode: "blind", ownLanguage: false, condition: undefined, goal: undefined, remembers: undefined, visitorModel: "chat/Claude Desktop", personas: visits.map((v) => v.persona), subject: { type: type as never, title: "The tale", files: [], fields: {} } });

type Heard = { text: string; images: string[]; n: number; who: string; over: boolean };
/** A chat app that answers everything. `say` can change an answer, give none with null, or do something with the brain before it, such as beginning a new chat. */
async function chat(visits: E.Visit[], material: E.Material, o: { type?: string; say?: (h: Heard, brain: E.ChatBrain) => object | undefined | void | null; brain?: E.ChatBrain; signal?: AbortSignal; stopAt?: number } = {}) {
  const brain = o.brain ?? new E.ChatBrain(), heard: Heard[] = [], kept = new Map(visits.map((v) => [v.id, structuredClone(v)])), stop = new AbortController();
  let done = false;
  const played = E.readTogether(visits, { setup: setup(visits, o.type), brain, signal: AbortSignal.any([o.signal ?? all, stop.signal]), material, picture: async (name) => new TextEncoder().encode(`picture ${name}`), atOnce: 1, oneChat: true, update: () => {}, kept: async (v) => { kept.set(v.id, v); } }).finally(() => { done = true; });
  while (!done) {
    await new Promise((go) => setTimeout(go, 1));
    const page = brain.hand();
    if (!page) continue;
    const q = brain.question!, h: Heard = { text: page.text, images: page.images, n: q.number, who: NAMES.find((x) => page.text.includes(x.toUpperCase())) ?? "", over: page.text.includes("The visit is over.") };
    heard.push(h);
    if (o.stopAt === heard.length) { stop.abort(new Error("away")); break; }
    const usual = h.over ? { ...interview } : h.text.includes("pick up?") ? { comment: "That one", mood: "interested", place: 1 } : h.text.includes("What is left of it?") ? { comment: "Hm", mood: "neutral", kept: "A colour" } : { comment: `MUTTER ${h.who}`, mood: "neutral", action: "go_on", issue: "", leave_reason: "not_leaving" };
    const said = o.say?.(h, brain);
    if (said !== null) brain.answer("answer", { question: q.number, answer: said ?? usual });
  }
  const { fatal } = await played;
  return { heard, fatal, kept: visits.map((v) => kept.get(v.id)!), brain };
}
const has = (heard: Heard[], text: string) => heard.flatMap((h, i) => (h.text.includes(text) ? [i] : []));

describe("one conversation for everyone", () => {
  it("gives each part once, when the first person reaches it", async () => {
    const { heard, fatal } = await chat(people(3), work(3));
    expect(fatal).toBeNull();
    // Three parts for each of three, then the closing questions of each.
    expect(heard).toHaveLength(12);
    for (const [n, at] of [[1, 0], [2, 3], [3, 6]] as const) expect(has(heard, `SECRET${n} `)).toEqual([at]);
    expect(has(heard, "STUDY RULES")).toEqual([0]);
    expect(heard.map((h) => h.who)).toEqual([...NAMES.slice(0, 3), ...NAMES.slice(0, 3), ...NAMES.slice(0, 3), ...NAMES.slice(0, 3)]);
  });
  it("tells each person's question who they are, what they know and their own notes, and never what another said", async () => {
    const { heard } = await chat(people(3), work(2));
    for (const h of heard) for (const other of NAMES.filter((x) => x !== h.who)) { expect(h.text).not.toContain(other); expect(h.text).not.toContain(`MUTTER ${other}`); }
    expect(heard[1]!.text).toContain("NOW ANSWER AS VISITOR 2 OF 3, BO RENNER.");
    expect(heard[1]!.text).toContain("They know nothing of what anybody else in this chat thought, said or felt");
    expect(heard[4]!.text).toContain("“MUTTER Bo Renner”");
    expect(heard[4]!.text).toContain("parts 1 to 2 and nothing after");
  });
  it("asks for the answer tool alone, with the form written out once", async () => {
    const { heard } = await chat(people(2), work(2));
    for (const h of heard) expect(h.text).not.toMatch(/\b(act|interview|pick) tool\b/);
    expect(has(heard, '"additionalProperties"')).toEqual([0, 4]);
    expect(heard[1]!.text).toContain("in the same form as question 1: action, comment, issue, leave_reason, mood");
  });
  it("refuses an answer that doesn't fit, or comes with the wrong tool, and says why", async () => {
    let tried = 0;
    const { kept } = await chat(people(1), work(1), { say: (h, brain) => {
      if (h.over || tried++) return;
      expect(() => brain.answer("act", { question: h.n, comment: "x", mood: "neutral", action: "leave" })).toThrow("needs the answer tool");
      expect(() => brain.answer("answer", { question: h.n, answer: { comment: "x" } })).toThrow(E.WrongAnswer);
    } });
    expect(kept[0]!.status).toEqual({ finished: {} });
    expect(kept[0]!.steps[0]!.act.comment).toBe("MUTTER Ada Quist");
  });
});

describe("a chat that lost the earlier parts", () => {
  it("gets the question again with all parts so far when it asks for it a second time, and after that nothing twice", async () => {
    let again: { text: string } | null = null;
    const { heard } = await chat(people(2), work(4), { say: (h, brain) => { if (h.n === 5) again = brain.hand(); } });
    expect(heard[4]!.text).not.toContain("SECRET1 ");
    expect(heard[4]!.text).toContain("call next");
    for (const n of [1, 2, 3]) expect(again!.text).toContain(`SECRET${n} `);
    expect(again!.text).toContain("STUDY RULES");
    expect(again!.text).not.toContain("SECRET4 ");
    expect(has(heard, "SECRET3 ")).toEqual([4]);
    expect(has(heard, "SECRET1 ")).toEqual([0]);
  });
  it("gets them with the next question when a new chat began", async () => {
    let asked = 0;
    const { heard } = await chat(people(2), work(4), { say: (h, brain) => { if (h.n === 5 && asked++ === 0) { brain.forget(); return null; } } });
    // The open question came again whole, and only that one.
    expect(has(heard, "SECRET1 ")).toEqual([0, 5]);
    expect(heard[5]!.n).toBe(5);
    expect(has(heard, "SECRET2 ")).toEqual([2, 5]);
  });
  it("goes on at the same part in a new helper, with the parts so far once more", async () => {
    const first = await chat(people(2), work(4), { stopAt: 6 });
    expect(first.kept.map((v) => v.steps.length)).toEqual([3, 2]);
    const { heard, kept } = await chat(first.kept, work(4));
    expect(heard[0]!.who).toBe("Bo Renner");
    for (const n of [1, 2, 3]) expect(has(heard, `SECRET${n} `)).toEqual([0]);
    expect(has(heard, "SECRET4 ")).toEqual([1]);
    expect(kept.every((v) => v.steps.length === 4 && "finished" in v.status)).toBe(true);
  });
  it("hands over what is too long for one answer in pieces, and takes no answer before the last", async () => {
    const long = work(4, (i) => ({ text: `SECRET${i + 1} ${"A line of the book.\n\n".repeat(1300)}END${i + 1}` })), pages: string[] = [];
    const { heard } = await chat(people(2), long, { say: (h, brain) => {
      if (h.n !== 7) return;
      for (let p = brain.hand(); p; p = pages.length < 9 && /Call next for the rest/.test(p.text) ? brain.hand() : null) {
        pages.push(p.text);
        if (pages.length === 1) expect(() => brain.answer("answer", { question: 7, answer: {} })).toThrow("Call next");
      }
    } });
    expect(heard.at(-1)!.over).toBe(true);
    expect(pages.length).toBeGreaterThan(2);
    for (const p of pages) expect(new TextEncoder().encode(p).length).toBeLessThan(60_000);
    for (const n of [1, 2, 3, 4]) expect(pages.join("").split(`END${n}`)).toHaveLength(2);
    expect(pages.at(-1)).toContain("ADA QUIST");
  });
});

describe("what mustn't mix in one chat", () => {
  const film = work(3, (i) => ({ heard: `NOISE${i + 1}`, silent: `ONLY SEEN ${i + 1}` }));
  it("plays those without sound through the whole film before anybody hears it", async () => {
    const visits = people(4); visits[1]!.soundOff = true; visits[3]!.soundOff = true;
    const { heard } = await chat(visits, film), muted = ["Bo Renner", "Di Marsh"];
    expect(heard.slice(0, 8).every((h) => muted.includes(h.who))).toBe(true);
    expect(heard.slice(8).some((h) => muted.includes(h.who))).toBe(false);
    expect(Math.min(...has(heard, "NOISE1"), ...has(heard, "SECRET1 "))).toBe(8);
    expect(has(heard, "ONLY SEEN 1")).toEqual([0]);
  });
  it("asks questions that would tell what matters only when everyone is through", async () => {
    const leaves = (h: Heard) => (!h.over && h.who === "Ada Quist" ? { comment: "Bye", mood: "bored", action: "leave", issue: "", leave_reason: "bored" } : undefined);
    const late = await chat(people(3), work(3), { type: "quiet", say: leaves }), usual = await chat(people(3), work(3), { say: leaves });
    expect(late.heard.map((h) => h.over)).toEqual([...Array<boolean>(7).fill(false), true, true, true]);
    expect(late.heard.findIndex((h) => h.text.includes("one_change"))).toBe(7);
    // She left at part 1. What the others read since isn't hers.
    expect(late.heard[7]!.text).toContain("Of the work they know part 1 and nothing after");
    expect(usual.heard.findIndex((h) => h.over)).toBe(3);
  });
  it("sends what differs from person to person with each of their questions", async () => {
    const shelf = work(2, (i) => (i ? {} : { byPlace: [{ stills: ["one.jpg"], note: "ORDER ONE" }, { stills: ["two.jpg"], note: "ORDER TWO" }] }));
    const { heard } = await chat(people(3), shelf);
    for (const h of heard) {
      const two = h.who === "Bo Renner";
      expect([h.text.includes("ORDER ONE"), h.text.includes("ORDER TWO")]).toEqual([!two, two]);
      expect(h.images.map((x) => atob(x))).toEqual([`picture ${two ? "two" : "one"}.jpg`]);
      expect(h.text).toContain("[Picture 1]");
    }
  });
  it("shows a look that comes once with each person's own question, and says after that it is gone", async () => {
    const look = work(3, (i) => (i === 0 ? { once: true, stills: ["logo.jpg"] } : i === 2 ? { ask: "recall", text: "" } : {}));
    const { heard } = await chat(people(2), look);
    expect(heard.map((h) => h.images.length)).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
    expect(has(heard, "SECRET1 ")).toEqual([0, 1]);
    for (const h of heard.slice(2)) expect(h.text).toMatch(/Part 1 is gone/);
    expect(has(heard, "RECALL")[0]).toBe(4);
  });
  it("puts the first look among others before everything, with the picture each of them gets", async () => {
    const m = { ...work(1), first: { orders: [{ picture: "a.jpg", place: 1 }, { picture: "b.jpg", place: 2 }] } } as E.Material;
    const { heard, kept } = await chat(people(2), m);
    expect(heard.slice(0, 2).map((h) => h.images.map((x) => atob(x)))).toEqual([["picture a.jpg"], ["picture b.jpg"]]);
    expect(kept.map((v) => v.picked)).toEqual([true, false]);
    expect(has(heard, "SECRET1 ")).toEqual([2]);
  });
});

it("leaves the requests of a paid test as they were", async () => {
  const asked: E.Request[] = [], visits = people(2);
  const brain: E.Brain = { send: async (r) => { asked.push(r); const over = JSON.stringify(r.messages).includes("The visit is over."); return { content: [{ type: "tool_use", id: "t", name: over ? "interview" : "act", input: over ? { ...interview } : { comment: "x", mood: "neutral", action: "go_on", issue: "", leave_reason: "not_leaving" } }] as unknown as E.Block[], stopReason: "tool_use", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1 }, model: r.model }; } };
  await E.readTogether(visits, { setup: setup(visits), brain, signal: all, material: work(2), picture: async (name) => ({ url: name }), atOnce: 2, update: () => {}, kept: async () => {} });
  expect(asked).toHaveLength(6);
  for (const r of asked) expect(r).not.toHaveProperty("reader");
});
