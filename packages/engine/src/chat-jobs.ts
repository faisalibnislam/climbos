// AI work outside a test, done by a chat app on the person's own plan: writing visitors, questions to visitors, search,
// matching and the assistant. The same code as on the API path asks the same questions; only who answers changes.
// The web server runs that code with `replay`: answers already given come back at once, and the first request without one
// becomes the job's open question. The chat app's answer is checked with the request's own schema before it counts.
import type { Block, Brain, Reply, Request } from "./claude.ts";
import { WrongAnswer } from "./chat.ts";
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
 * takes the answer given at the same turn, if that answer was for the same schema.
 */
export async function replay<T>(answers: Answers, work: (brain: Brain, signal: AbortSignal) => Promise<T>): Promise<{ done: true; value: T } | { done: false; request: Request; key: string }> {
  const open: { request: Request; key: string }[] = [];
  let stuck!: (o: { request: Request; key: string }) => void;
  const waiting = new Promise<{ request: Request; key: string }>((go) => { stuck = go; });
  const order = Object.keys(answers), used = new Set<string>();
  let turn = 0;
  const brain: Brain = {
    send: async (request) => {
      const key = requestKey(request), at = order[turn++];
      const found = answers[key] && !used.has(key) ? key : at && !used.has(at) && !answers[key] && answers[at]!.schemaKey === schemaKey(request) ? at : null;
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
      else if (b.type === "image") { const data = (b.source as Value | undefined)?.data; if (typeof data === "string") images.push(data); }
      else if (b.type === "tool_use") text.push(`${who || "YOU"} USED THE TOOL ${String(b.name)} WITH ${JSON.stringify(b.input ?? {})}`);
      else if (b.type === "tool_result") take(typeof b.content === "string" ? `THE TOOL ANSWERED: ${b.content}` : b.content, who);
    }
  };
  take(r.system, "");
  if (r.messages.length > 1) text.push("THE CONVERSATION SO FAR:");
  for (const m of r.messages) take(m.content, m.role === "user" ? "THE PERSON" : "YOU");
  const tools = (r.tools as unknown as { name: string; description: string; input_schema: Schema }[]).map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
  if (r.schema) text.push(`Answer with submit_job: set answer to a JSON object that follows this schema exactly:\n${JSON.stringify(r.schema)}`);
  else if (tools.length) text.push(`Answer with submit_job. To reply in words, set answer to {"text": "..."}. To use a tool, set answer to {"tool": "<name>", "input": {...}}, and optionally "text" for words before it. One tool at a time; its result comes back as the next question. The tools:\n${JSON.stringify(tools)}`);
  else text.push(`Answer with submit_job: set answer to {"text": "..."}.`);
  return { key: requestKey(r), text: text.join("\n\n"), images, schema: r.schema, tools };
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
