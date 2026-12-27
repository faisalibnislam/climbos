// Lets a chat app such as ChatGPT or Claude Desktop answer for the visitors and the analyst. The run's rules stay in the engine: this only swaps who replies.
import shared from "../shared/engine.json" with { type: "json" };
import { noGrade, unnoticed } from "./ad.ts";
import { ClaudeError, NOT_BY_CHAT, type Block, type Brain, type ChatReader, type Reply, type Request } from "./claude.ts";
import { plural, reportWords } from "./figures.ts";
import { fnv1a } from "./hash.ts";
import { readingBlocks, STOPS } from "./reading.ts";
import { problem, type Schema } from "./schema.ts";
import { scorecard } from "./scoring.ts";
import { stopsLine } from "./stops.ts";
import { addressOf, completed, headName, title, type Run } from "./types.ts";

type Value = Record<string, unknown>;
/** One answer of the MCP server: words, and pictures as JPEG in base64. */
export type ChatPage = { text: string; images: string[] };
/** `text` and `images` are its first page. Nearly every question has only that one. */
export type Question = ChatPage & { number: number; /** Set when the reply is a JSON object rather than a visitor's action. */ schema: Schema | null; /** Whose answer it is, when the test says so. */ visit: string | null };
/** What was wrong with an answer, in words the chat app can act on. */
export class WrongAnswer extends Error {}

/** The tools a chat app sees, and how it should use them. */
export const chatTools = shared.mcp.tools as { name: string; inputSchema: Record<string, unknown> }[];

/** Holds each question until a chat app answers it over MCP, one at a time. */
export class ChatBrain implements Brain {
  question: Question | null = null;
  /** When the open question was asked, so climbOS can say how long it has waited for the chat app. */
  since: number | null = null;
  private answered: ((r: Reply) => void) | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private count = 0;
  private asked: Request | null = null;
  private pages: ChatPage[] = [];
  /** Pages of the open question that were handed over. */
  private handed = 0;
  /** What this conversation holds. */
  private held = new Held();
  /** The same with the open question, which counts once it was handed over. */
  private then = this.held;
  constructor(private idle = 15 * 60_000) {}

  send(r: Request, signal: AbortSignal): Promise<Reply> {
    // A chat app has no tool for this question, and climbOS never pays for its test.
    if (r.search) return Promise.reject(new ClaudeError(NOT_BY_CHAT, { stopsRun: true }));
    const turn = this.last.then(() => this.ask(r, signal));
    this.last = turn.catch(() => {});
    return turn;
  }
  private async ask(r: Request, signal: AbortSignal): Promise<Reply> {
    signal.throwIfAborted();
    this.asked = r; this.count++;
    this.put();
    this.since = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined, stop = () => {};
    try {
      return await new Promise<Reply>((done, fail) => {
        this.answered = (reply) => done({ ...reply, model: r.model });
        timer = setTimeout(() => fail(new ClaudeError("The chat app stopped answering.", { stopsRun: true })), this.idle);
        stop = () => fail(signal.reason as Error);
        signal.addEventListener("abort", stop, { once: true });
      });
    } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); this.question = this.asked = null; this.answered = null; this.since = null; }
  }
  /** Writes the open question out for what this conversation holds. */
  private put() {
    const r = this.asked!, n = this.count, { units, then } = r.reader ? readerQuestion(n, r, r.reader, this.held) : { units: plainQuestion(n, r), then: this.held };
    this.pages = paged(units, n); this.then = then; this.handed = 0;
    this.question = { number: n, ...this.pages[0]!, schema: r.schema ?? (r.reader ? (toolOf(r, r.reader).input_schema as Schema) : null), visit: r.reader?.visit ?? null };
  }
  /**
   * The open question, for the chat app: its next page when it is long. Asked for once more, it comes with all parts of the work so far, since whoever asks again has lost it,
   * or is a new chat. Null while nothing is asked.
   */
  hand(): ChatPage | null {
    if (!this.question) return null;
    if (this.handed === this.pages.length) this.forget();
    const page = this.pages[this.handed++]!;
    if (this.handed === this.pages.length) this.held = this.then;
    return page;
  }
  /** Another conversation goes on from here, and it holds nothing yet. */
  forget() { this.held = new Held(); if (this.question) this.put(); }

  /** Takes an answer, or says what is wrong with it so the chat app can try again. */
  answer(tool: string, given: Value) {
    const q = this.question;
    if (!q || !this.answered) throw new WrongAnswer("No question is open. Call next.");
    if (given.question !== q.number) throw new WrongAnswer(`That isn’t the open question. Call next to see question ${q.number}.`);
    if (this.handed && this.handed < this.pages.length) throw new WrongAnswer(`Question ${q.number} isn’t complete yet. Call next for the rest of it.`);
    const reader = this.asked?.reader;
    let block: Value, stopReason = "tool_use";
    if (q.schema) {
      if (tool !== "answer") throw new WrongAnswer(`Question ${q.number} needs the answer tool.`);
      let value = given.answer;
      if (typeof value === "string") try { value = JSON.parse(value) as unknown; } catch { /* the check below says what is wrong */ }
      const wrong = problem(value, q.schema, "answer");
      if (wrong) throw new WrongAnswer(wrong);
      if (reader) block = { type: "tool_use", id: `chat_${q.number}`, name: reader.tool, input: value };
      else { block = { type: "text", text: JSON.stringify(value) }; stopReason = "end_turn"; }
    } else {
      if (tool !== "act" && tool !== "interview") throw new WrongAnswer(`Question ${q.number} needs the act tool, or interview when the visit is over.`);
      const { question: _, ...said } = given, input = tool === "act" ? { ...shared.actDefaults, ...said } : said;
      const wrong = problem(input, shared[tool].input_schema as unknown as Schema, tool);
      if (wrong) throw new WrongAnswer(wrong);
      block = { type: "tool_use", id: `chat_${q.number}`, name: tool, input };
    }
    this.answered({ content: [block as Reply["content"][number]], stopReason, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: "" });
    this.held = this.then;
    this.question = this.asked = null;
    this.answered = null;
    this.since = null;
  }
}

/** Words, with the pictures that belong to them. */
type Unit = ChatPage;
/** The chat app already has the earlier messages, so only the newest one is passed on. A new conversation starts with its rules. */
function plainQuestion(number: number, r: Request): Unit[] {
  const units: Unit[] = [], say = (text: string) => { units.push({ text, images: [] }); };
  const take = (v: unknown): void => {
    if (typeof v === "string") say(v);
    else if (Array.isArray(v)) for (const b of v as Value[]) {
      if (b.type === "text") say(String(b.text ?? ""));
      else if (b.type === "image") { const data = pictureIn(b as Block); if (data) (units.at(-1) ?? (say(""), units[0]!)).images.push(data); }
      else if (b.type === "tool_result") take(b.content);
    }
  };
  if (r.messages.length === 1) {
    say(r.schema ? "THE VISITORS ARE NOT NEEDED FOR THIS ONE. Answer as the researcher." : "A NEW VISITOR ARRIVES. Become this person and set aside everything earlier visitors saw, said or thought.");
    take(r.system);
  }
  take(r.messages.at(-1)?.content);
  say(r.schema ? `Call the answer tool with question ${number}, and answer set to a JSON object that follows this schema:\n${JSON.stringify(r.schema)}` : `This is question ${number}.`);
  return units;
}
const pictureIn = (b: Block): string | null => { const data = (b.source as Value | undefined)?.data; return typeof data === "string" ? data : null; };

// A book, a film or an idea: everyone goes through it in one conversation

/** What a conversation was given of a test that is met part by part: the study's rules, the parts and the forms of answers by their marks, and who answered last. */
class Held {
  constructor(readonly parts: ReadonlySet<string> = new Set(), readonly forms: ReadonlyMap<string, number> = new Map(), readonly visit: string | null = null) {}
}
const markOf = (v: unknown) => fnv1a(JSON.stringify(v)).toString(36);
const toolOf = (r: Request, { tool }: ChatReader) => (r.tools as unknown as { name: string; input_schema: Schema }[]).find((t) => t.name === tool)!;
/** "part 1", "parts 1 to 4", "parts 1, 2 and 5". */
function partsNamed(all: number[]): string {
  const run = all.length > 2 && all.at(-1)! - all[0]! === all.length - 1;
  return all.length === 1 ? `part ${all[0]}` : `parts ${run || all.length === 2 && all[1] === all[0]! + 1 ? `${all[0]} to ${all.at(-1)}` : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`}`;
}
/** A part with its pictures named where they stand, since a tool's answer has them after its words. The number is set once it is known which come together. */
const unitOf = (blocks: Block[]): Unit => ({ text: blocks.map((b) => (b.type === "image" ? PICTURE : String(b.text ?? ""))).join("\n"), images: blocks.flatMap((b) => (b.type === "image" ? pictureIn(b) ?? [] : [])) });
const PICTURE = "\u0000";
const ONE_BY_ONE = `YOU PLAY EVERYONE IN THIS TEST, ONE PERSON AT A TIME. They all go through the same work: everybody part 1, then those who go on part 2, and so on. A part is given to you once, when the first of them gets there, so keep it in mind. Every question then names one person, with their own notes. Answer as that person alone. The rules of the study, which hold for each of them:`;

/**
 * One person's question in a conversation that plays them all. What everybody gets comes first, and only when this conversation doesn't hold it. Then who answers, what was shown
 * to them alone, their own notes and the question. Nothing in it comes from what another person said.
 */
function readerQuestion(number: number, r: Request, a: ChatReader, held: Held): { units: Unit[]; then: Held } {
  const units: Unit[] = [], parts = new Set(held.parts), say = (text: string) => { units.push({ text, images: [] }); };
  const once = (what: unknown, add: () => void) => { const mark = markOf(what); if (!parts.has(mark)) { parts.add(mark); add(); } };
  // The conversation has one tool for all of it.
  const names = new RegExp(`\\b(?:${(r.tools as unknown as { name: string }[]).map((t) => t.name).join("|")}) tool\\b`, "g"), plain = (text: string) => text.replace(names, "answer tool");
  const { person, notes, question } = readingBlocks(r)!, numbered = a.parts.map((p, i) => ({ ...p, n: i + 1 })), common = numbered.filter((p) => !p.own && !p.gone), fresh = common.filter((p) => !parts.has(markOf([a.intro.text, p.blocks])));
  once(r.system, () => { say(ONE_BY_ONE); for (const b of r.system) say(plain(String(b.text ?? ""))); });
  once(a.intro.text, () => say(String(a.intro.text ?? "")));
  for (const p of fresh) once([a.intro.text, p.blocks], () => units.push(unitOf(p.blocks)));
  if (fresh.length) say(STOPS.trim());
  const same = held.visit === a.visit, who = `VISITOR ${a.place} OF ${a.people}, ${a.name.toUpperCase()}.`;
  say(`${same ? `STILL ${who}` : `NOW ANSWER AS ${who}${held.visit === null ? "" : " This is another person than before."} They know nothing of what anybody else in this chat thought, said or felt, so use none of it, and don't make them different on purpose either.`}${a.part ? ` Of the work they know ${partsNamed(numbered.map((p) => p.n))} and nothing after ${a.part === 1 ? "it" : "that"}.` : ""}`);
  const earlier = common.filter((p) => !fresh.includes(p)).map((p) => p.n), gone = numbered.filter((p) => p.gone).map((p) => p.n), named = (all: number[]) => partsNamed(all).replace("p", "P");
  if (earlier.length) say(`${named(earlier)} ${earlier.length === 1 ? "is" : "are"} further up in this chat. If you can't see ${earlier.length === 1 ? "it" : "them"} there any more, call next, and all of it is given to you again.`);
  if (gone.length) say(`${named(gone)} ${gone.length === 1 ? "is" : "are"} gone. What this person still has of ${gone.length === 1 ? "it" : "them"} is in their notes.`);
  const own = numbered.filter((p) => p.own && !p.gone);
  if (own.length) { say(a.part ? "This is what stands in front of this person, and only of this person:" : "This is shown to this person:"); for (const p of own) units.push(unitOf(p.blocks)); }
  say(plain(person.startsWith(STOPS) ? person.slice(STOPS.length) : person)); say(notes); say(plain(question));
  const schema = toolOf(r, a).input_schema, form = markOf(schema), before = held.forms.get(form), forms = new Map(held.forms);
  if (before === undefined) forms.set(form, number);
  say(`This is question ${number}. Call the answer tool with question ${number}, and answer set to a JSON object ${before === undefined ? `that follows this schema:\n${JSON.stringify(schema)}` : `in the same form as question ${before}: ${Object.keys((schema as unknown as { properties: object }).properties).join(", ")}.`}`);
  return { units, then: new Held(parts, forms, a.visit) };
}

/** What one answer of the MCP server may hold: Claude Code cuts a tool's answer at 25,000 tokens. In bytes, because a Chinese character is a token or two. */
const PAGE = 50_000, PICTURES = 12;
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Cuts a text that is too long for one answer, at the end of a paragraph, a line or a word. */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (let rest = text; rest;) {
    if (bytes(rest) <= PAGE) { out.push(rest); break; }
    let end = Math.min(rest.length, PAGE);
    while (bytes(rest.slice(0, end)) > PAGE) end = Math.floor(end * 0.9);
    const at = ["\n\n", "\n", " "].map((x) => rest.lastIndexOf(x, end)).find((x) => x > end / 2) ?? end, cut = /[\ud800-\udbff]/.test(rest[at - 1] ?? "") ? at - 1 : at;
    out.push(rest.slice(0, cut)); rest = rest.slice(cut).trimStart();
  }
  return out;
}
/** The question in as many answers as it takes. */
function paged(units: Unit[], number: number): ChatPage[] {
  const pages: Unit[][] = [[]];
  let size = 0, pictures = 0;
  for (const u of units.flatMap((u) => { const [first = "", ...more] = pieces(u.text); return [{ text: first, images: u.images }, ...more.map((text) => ({ text, images: [] }))]; })) {
    if (pages.at(-1)!.length && (size + bytes(u.text) > PAGE || (u.images.length && pictures + u.images.length > PICTURES))) { pages.push([]); size = pictures = 0; }
    pages.at(-1)!.push(u); size += bytes(u.text); pictures += u.images.length;
  }
  return pages.map((page, i) => {
    let n = 0;
    const text = page.map((u) => u.text).join("\n\n").replaceAll(PICTURE, () => `[Picture ${++n}]`), images = page.flatMap((u) => u.images);
    return pages.length === 1 ? { text, images } : { text: `Question ${number}, piece ${i + 1} of ${pages.length}.\n\n${text}${i < pages.length - 1 ? "\n\nCall next for the rest of this question. Answer it only after the last piece." : ""}`, images };
  });
}

/** What the chat app tells the person once the test is over. */
export function chatSummary(run: Run): { text: string; failed: boolean } {
  const a = run.analysis;
  if (!a) return { text: `The test ended without a report. ${run.failure ?? "It was stopped in climbOS."}`, failed: true };
  const card = scorecard(run), w = reportWords(run), { battle } = run.setup;
  return { failed: false, text: [
    "THE TEST IS FINISHED. Call next_job once: climbOS may have more work waiting, such as the next audience. When nothing is waiting, tell the person the result in a few plain sentences. The full report, with every step, is open in climbOS.",
    battle ? `Competitor battle for ${battle.sites.find((s) => s.own)!.name.trim() || run.setup.url}` : run.setup.subject ? `${w.Thing}: ${headName(run)}${addressOf(run) ? ` (${addressOf(run)})` : ""}` : `Website: ${run.setup.url}`, `From ${plural(completed(run).length, w.simulated)}`, a.headline, a.summary,
    ...(card ? [`Grade: ${card.letter} (${Math.round(card.overall)} of 100). ${card.scores.map((s) => `${s.title} ${s.letter}`).join(", ")}`] : []),
    ...(noGrade(run) ? [noGrade(run)!] : []), ...(unnoticed(run) ? [`What to try: ${unnoticed(run)!.advice}`] : []),
    ...a.findings.slice(0, 8).map((f) => `- ${f.title} (${title("severity", f.severity)}). ${f.recommendation}`),
    ...(stopsLine(run) ? [stopsLine(run)!] : []),
    "Simulated visitors point to problems. They don’t predict sales, and a few visitors can’t show how common a problem is.",
  ].join("\n") };
}
