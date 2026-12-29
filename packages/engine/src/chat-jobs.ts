// AI work outside a test, done by a chat app on the person's own plan: writing visitors, questions to visitors, search,
// matching and the assistant. The same code as on the API path asks the same questions; only who answers changes.
// The web server runs that code with `replay`: answers already given come back at once, and the first request without one
// becomes the job's open question. The chat app's answer is checked with the request's own schema before it counts.
import type { Block, Brain, Reply, Request } from "./claude.ts";
import { WrongAnswer, type ChatPage } from "./chat.ts";
import { cutUnits } from "./post.ts";
import { problem, type Schema } from "./schema.ts";

type Value = Record<string, unknown>;
/** Answers given so far, by the request they answer, in the order they were given. */
export type Answers = Record<string, Reply & { schemaKey?: string }>;
/** What a chat app sees of one request. */
export type JobQuestion = { key: string; text: string; /** JPEG or PNG, base64. */ images: string[]; schema: Schema | null; tools: { name: string; description: string; input_schema: Schema }[] };

/** A short fingerprint of a request, so a replay finds its answer even if parallel requests come in another order. */
export function requestKey(r: Pick<Request, "system" | "messages" | "tools" | "schema">): string {
  const text = JSON.stringify([r.system, r.messages, (r.tools as unknown as { name?: string }[]).map((t) => t.name ?? ""), r.schema]);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let n = 0; n < text.length; n++) { const c = text.charCodeAt(n); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return "r" + (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Runs `work` with answers given so far. Either it finishes, or it stops at the first request nobody has answered yet.
 * It never calls Claude: a request without an answer waits, and the work is left there.
 * Some prompts hold a little chance (the spread of behaviour when writing visitors), so a request that comes back changed
 * takes the answer given at the same turn, if that answer was for the same schema. With `exact` it doesn't: work without chance in it asks the
 * same every time, and where several are asked in the same shape, such as critics, one's answer must never count as another's.
 */
export async function replay<T>(answers: Answers, work: (brain: Brain, signal: AbortSignal) => Promise<T>, o: { exact?: boolean } = {}): Promise<{ done: true; value: T } | { done: false; request: Request; key: string }> {
  const open: { request: Request; key: string }[] = [];
  let stuck!: (o: { request: Request; key: string }) => void;
  const waiting = new Promise<{ request: Request; key: string }>((go) => { stuck = go; });
  const order = Object.keys(answers), used = new Set<string>();
  let turn = 0;
  const brain: Brain = {
    send: async (request) => {
      const key = requestKey(request), at = order[turn++];
      const found = answers[key] && !used.has(key) ? key : !o.exact && at && !used.has(at) && !answers[key] && answers[at]!.schemaKey === schemaKey(request) ? at : null;
      if (found) { used.add(found); const { schemaKey: _, ...given } = answers[found]!; return { ...given, model: request.model }; }
      open.push({ request, key });
      // Other requests made at the same moment get in line first; the earliest is asked.
      setTimeout(() => stuck(open[0]!), 0);
      return await new Promise<Reply>(() => {});
    },
  };
  return await Promise.race([work(brain, new AbortController().signal).then((value) => ({ done: true as const, value })), waiting.then((o) => ({ done: false as const, ...o }))]);
}

/** Which shape of answer a request wants. */
export const schemaKey = (r: Pick<Request, "schema" | "tools">) => requestKey({ system: [], messages: [], tools: r.tools, schema: r.schema });

/** Everything a request says, written out for a chat app that starts from nothing. */
export function jobQuestion(r: Request): JobQuestion {
  const text: string[] = [], images: string[] = [];
  const take = (v: unknown, who: string): void => {
    if (typeof v === "string") { if (v.trim()) text.push(who ? `${who}:\n${v}` : v); return; }
    if (!Array.isArray(v)) return;
    for (const b of v as Value[]) {
      if (b.type === "text") take(String(b.text ?? ""), who);
      else if (b.type === "image") { const data = (b.source as Value | undefined)?.data; if (typeof data === "string") { images.push(data); /* The pictures come beside the words, so the words say where each stands. */ text.push(`[Picture ${images.length}]`); } }
      else if (b.type === "tool_use") text.push(`${who || "YOU"} USED THE TOOL ${String(b.name)} WITH ${JSON.stringify(b.input ?? {})}`);
      else if (b.type === "tool_result") take(typeof b.content === "string" ? `THE TOOL ANSWERED: ${b.content}` : b.content, who);
    }
  };
  take(r.system, "");
  if (r.messages.length > 1) text.push("THE CONVERSATION SO FAR:");
  for (const m of r.messages) take(m.content, m.role === "user" ? "THE PERSON" : "YOU");
  text.push(howTo(r));
  return { key: requestKey(r), text: text.join("\n\n"), images, schema: r.schema, tools: toolsOf(r) };
}
const toolsOf = (r: Pick<Request, "tools">): JobQuestion["tools"] => (r.tools as unknown as JobQuestion["tools"]).map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
/** The way to answer, which every question ends with. */
function howTo(r: Request): string {
  const tools = toolsOf(r);
  if (r.schema) return `Answer with submit_job: set answer to a JSON object that follows this schema exactly:\n${JSON.stringify(r.schema)}`;
  if (tools.length) return `Answer with submit_job. To reply in words, set answer to {"text": "..."}. To use a tool, set answer to {"tool": "<name>", "input": {...}}, and optionally "text" for words before it. One tool at a time; its result comes back as the next question. The tools:\n${JSON.stringify(tools)}`;
  return `Answer with submit_job: set answer to {"text": "..."}.`;
}
/**
 * The next question for whoever answered `before` a moment ago, when it goes on from that or is about the same material, as with one critic after the other: what is new in it, without the material and its pictures once more. Null when it is another question.
 * A chat app that no longer has the material gets everything from next_job.
 */
export function jobMore(r: Request, before: Request): string | null {
  const n = before.messages.length, same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same([r.system, r.schema, toolsOf(r)], [before.system, before.schema, toolsOf(before)])) return null;
  if (r.messages.length === 1) {
    const [now, was] = [r.messages[0]!.content, before.messages[0]!.content] as unknown as Value[][];
    if (!Array.isArray(now) || !Array.isArray(was)) return null;
    const from = now.findIndex((b, i) => !same(b, was[i])), rest = from < 1 ? [] : now.slice(from);
    return rest.length && rest.every((b) => b.type === "text") ? [`This is about the same material as the question before, with the same rules. ${ELSE}`, ...rest.map((b) => String(b.text)), howTo(r)].join("\n\n") : null;
  }
  if (r.messages.length <= n || !same(r.messages.slice(0, n), before.messages)) return null;
  const said = r.messages.slice(n).filter((m) => m.role === "user").map((m) => m.content);
  if (!said.length || !said.every((c) => typeof c === "string")) return null;
  return [...said, `It is about the same material as the question before. ${ELSE}`, howTo(r)].join("\n\n");
}
const ELSE = "If you don’t have that any more, call next_job for all of it.";

/** How much of a question goes out at once, in bytes of text, in pictures, and in letters of pictures. ChatGPT cuts the middle out of a tool's longer answer and Claude Code puts it in a file, so a chat app would answer without having read it. */
const PART = 30_000, PICTURES = 4, PICTURE_LETTERS = 3_000_000;
/** A question in parts that a chat app takes whole. The pictures come first, a few at a time, then the words, and the way to answer stands in the last. */
export function jobParts(q: Pick<JobQuestion, "text" | "images">): ChatPage[] {
  const words: string[] = [], shown: string[][] = [];
  for (let rest = q.text; rest; ) { const end = fits(rest); words.push(rest.slice(0, end.to)); rest = rest.slice(end.from); }
  for (const i of q.images) { const now = shown.at(-1); if (now && now.length < PICTURES && now.reduce((n, x) => n + x.length, i.length) <= PICTURE_LETTERS) now.push(i); else shown.push([i]); }
  if (words.length < 2 && shown.length < 2) return [{ text: q.text, images: q.images }];
  let n = 0;
  const pages = shown.map((images): ChatPage => { const from = n + 1; n += images.length; return { text: from === n ? `Picture ${n}.` : `Pictures ${from} to ${n}.`, images }; }), last = pages.pop(), [first = "", ...more] = words;
  return [...pages, last ? { text: `${last.text}\n\n${first}`, images: last.images } : { text: first, images: [] }, ...more.map((text) => ({ text, images: [] }))];
}
/** Where the first part of a text ends and the next begins: at the last line that fits, or within a line that is too long by itself. */
function fits(t: string): { to: number; from: number } {
  let bytes = 0, to = 0, line = 0;
  for (const c of t) { const code = c.codePointAt(0)!; bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4; if (bytes > PART - 100) return line ? { to: line, from: line + 1 } : { to, from: to }; if (c === "\n") line = to; to += c.length; }
  return { to: t.length, from: t.length };
}
/** The part a chat app asks for in place of answering, or null when it is an answer. */
export function jobPart(given: unknown, of: number): number | null {
  let v = given;
  if (typeof v === "string") try { v = JSON.parse(v) as unknown; } catch { return null; }
  if (of < 2 || !v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).join() !== "part") return null;
  const n = Number((v as Value).part);
  return Number.isInteger(n) && n >= 1 && n <= of ? n : null;
}

/** Checks a chat app's answer against what the request asked for, and turns it into a reply as Claude's would look. */
export function replyFor(r: Request, given: unknown): Reply & { schemaKey: string } {
  let value = given;
  if (typeof value === "string") try { value = JSON.parse(value) as unknown; } catch { value = { text: value }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WrongAnswer("answer must be a JSON object.");
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  if (r.schema) {
    const wrong = problem(value, r.schema, "answer");
    if (wrong) throw new WrongAnswer(wrong);
    return { content: [{ type: "text", text: JSON.stringify(value) }], stopReason: "end_turn", usage, model: r.model, schemaKey: schemaKey(r) };
  }
  const v = value as Value, words = typeof v.text === "string" ? v.text.trim() : "";
  const tools = r.tools as unknown as { name: string; input_schema: Schema }[];
  if (v.tool !== undefined) {
    const tool = tools.find((t) => t.name === v.tool);
    if (!tool) throw new WrongAnswer(tools.length ? `There is no tool called ${String(v.tool)}. Use one of: ${tools.map((t) => t.name).join(", ")}.` : "This question has no tools. Answer with {\"text\": \"...\"}.");
    const input = v.input ?? {}, wrong = problem(input, tool.input_schema, "input");
    if (wrong) throw new WrongAnswer(wrong);
    const content: Block[] = [...(words ? [{ type: "text", text: words }] : []), { type: "tool_use", id: `chat_${requestKey(r).slice(0, 12)}`, name: tool.name, input: input as never }];
    return { content, stopReason: "tool_use", usage, model: r.model, schemaKey: schemaKey(r) };
  }
  if (!words) throw new WrongAnswer("answer needs \"text\" with your reply.");
  return { content: [{ type: "text", text: cutUnits(words, 20_000) }], stopReason: "end_turn", usage, model: r.model, schemaKey: schemaKey(r) };
}
