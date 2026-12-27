// Asks an AI assistant one buyer's question, the way the buyer would: nothing about the study, web search on. What comes back holds text
// from the open web. It is kept as plain words with the names of its sources, and no address in it is ever opened.
import { chatApp, ClaudeError, MOST_SEARCHES, NOT_BY_CHAT, type Block, type Brain, type Message, type Request } from "./claude.ts";
import type { Json } from "./schema.ts";
import { MOST_ANSWER } from "./more.ts";
import { cutText } from "./post.ts";
import type { Asked } from "./types.ts";

/** The most times a turn that paused is sent back to go on, sources kept, and characters of a source's title. */
const MOST_PAUSES = 3, MOST_SOURCES = 8, MOST_TITLE = 120;
/** Without control characters and the marks that turn text around. Line breaks and tabs stay. */
const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u202A-\u202E\u2066-\u2069]|[^\P{Cc}\n\t]/gu, "");

/** The text of an answer. A search stands between what was said before it and after it, so those are two paragraphs. */
function wordsOf(blocks: Block[]): string {
  let out = "", apart = false;
  for (const b of blocks) {
    if (b.type !== "text") { apart ||= b.type !== "thinking"; continue; }
    const t = String(b.text ?? "");
    if (!t) continue;
    out += (apart && out.trim() ? "\n\n" : "") + t;
    apart = false;
  }
  return plain(out).trim();
}
/** Whose pages the answer cites, each once, in order. Only the host and the title are kept. */
function sourcesOf(blocks: Block[]): Asked["sources"] {
  const found = new Map<string, string>();
  for (const b of blocks) for (const c of b.type === "text" && Array.isArray(b.citations) ? (b.citations as Block[]) : []) {
    const url = typeof c?.url === "string" && URL.canParse(c.url) ? new URL(c.url) : null;
    if (!url?.hostname || !/^https?:$/.test(url.protocol) || found.has(url.hostname) || found.size >= MOST_SOURCES) continue;
    found.set(url.hostname, cutText(plain(String(c.title ?? "")).replace(/\s+/g, " ").trim(), MOST_TITLE));
  }
  return [...found].map(([host, title]) => ({ host, title }));
}

/** The assistant was asked twice and gave no answer either time. Only the person who asked is left out, so this never means that asking doesn't work. */
export class NoAnswer extends ClaudeError {
  constructor(why: string) { super(`The assistant was asked twice and ${why}.`); this.name = "NoAnswer"; }
}
const REFUSED = "declined to answer", EMPTY = "its answer came back empty", CUT = "its answer was cut off before it began";
/** The tokens for one answer, thinking included, and for the second try. */
const TOKENS = 2500, MORE_TOKENS = 5000;
/** Whether anything was said after the last search. Before it, the assistant only says that it will look. */
const saidSince = (blocks: Block[]) => wordsOf(blocks.slice(blocks.findLastIndex((b) => b.type !== "text" && b.type !== "thinking") + 1)) !== "";

/** Asks one question, and once more with twice the tokens when nothing comes of it: a refusal, no words, or a cut before the answer began. An answer cut off by its length is kept. */
export async function askAssistant(brain: Brain, model: string, question: string, o: { country?: string; signal: AbortSignal }): Promise<Asked> {
  if (chatApp(model)) throw new ClaudeError(NOT_BY_CHAT, { stopsRun: true });
  const first = await oneTry(brain, model, question, TOKENS, o), given = typeof first === "string" ? await oneTry(brain, model, question, MORE_TOKENS, o) : first;
  if (typeof given === "string") throw new NoAnswer(given);
  return given;
}
/** One try: the answer, or why there is none. Searches add up over the pauses. */
async function oneTry(brain: Brain, model: string, question: string, maxTokens: number, o: { country?: string; signal: AbortSignal }): Promise<Asked | string> {
  const request: Omit<Request, "messages"> = { model, system: [], tools: [], schema: null, search: { most: MOST_SEARCHES, ...(o.country ? { country: o.country } : {}) }, effort: "medium", maxTokens, job: "prepare" };
  const messages: Message[] = [{ role: "user", content: question }], blocks: Block[] = [];
  let searches = 0;
  for (let pauses = 0; ; pauses++) {
    const r = await brain.send({ ...request, messages: [...messages] }, o.signal);
    searches += r.usage.searches ?? 0;
    blocks.push(...r.content);
    if (r.stopReason === "refusal") return REFUSED;
    if (r.stopReason === "pause_turn") {
      if (pauses === MOST_PAUSES) return CUT;
      messages.push({ role: "assistant", content: r.content as Json });
      continue;
    }
    const said = wordsOf(blocks), short = r.stopReason === "max_tokens";
    if (short && !saidSince(blocks)) return CUT;
    if (!said) return EMPTY;
    return { question, answer: short ? `${cutText(said, MOST_ANSWER - 2)} …` : cutText(said, MOST_ANSWER), sources: sourcesOf(blocks), searches, at: new Date().toISOString(), model: r.model || model };
  }
}
