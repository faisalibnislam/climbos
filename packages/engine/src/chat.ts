// Lets a chat app such as ChatGPT or Claude Desktop answer for the visitors and the analyst. The run's rules stay in the engine: this only swaps who replies.
import shared from "../shared/engine.json" with { type: "json" };
import { noGrade, unnoticed } from "./ad.ts";
import { ClaudeError, NOT_BY_CHAT, type Brain, type Reply, type Request } from "./claude.ts";
import { plural } from "./figures.ts";
import { problem, type Schema } from "./schema.ts";
import { scorecard } from "./scoring.ts";
import { completed, title, type Run } from "./types.ts";

type Value = Record<string, unknown>;
export type Question = { number: number; text: string; /** JPEG, base64. */ images: string[]; /** Set when the reply is a JSON object rather than a visitor's action. */ schema: Schema | null };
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
    this.question = read(++this.count, r);
    this.since = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined, stop = () => {};
    try {
      return await new Promise<Reply>((done, fail) => {
        this.answered = (reply) => done({ ...reply, model: r.model });
        timer = setTimeout(() => fail(new ClaudeError("The chat app stopped answering.", { stopsRun: true })), this.idle);
        stop = () => fail(signal.reason as Error);
        signal.addEventListener("abort", stop, { once: true });
      });
    } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); this.question = null; this.answered = null; this.since = null; }
  }

  /** Takes an answer, or says what is wrong with it so the chat app can try again. */
  answer(tool: string, given: Value) {
    const q = this.question;
    if (!q || !this.answered) throw new WrongAnswer("No question is open. Call next.");
    if (given.question !== q.number) throw new WrongAnswer(`That isn’t the open question. Call next to see question ${q.number}.`);
    let block: Value, stopReason = "tool_use";
    if (q.schema) {
      if (tool !== "answer") throw new WrongAnswer(`Question ${q.number} needs the answer tool.`);
      let value = given.answer;
      if (typeof value === "string") try { value = JSON.parse(value) as unknown; } catch { /* the check below says what is wrong */ }
      const wrong = problem(value, q.schema, "answer");
      if (wrong) throw new WrongAnswer(wrong);
      block = { type: "text", text: JSON.stringify(value) };
      stopReason = "end_turn";
    } else {
      if (tool !== "act" && tool !== "interview") throw new WrongAnswer(`Question ${q.number} needs the act tool, or interview when the visit is over.`);
      const { question: _, ...said } = given, input = tool === "act" ? { ...shared.actDefaults, ...said } : said;
      const wrong = problem(input, shared[tool].input_schema as unknown as Schema, tool);
      if (wrong) throw new WrongAnswer(wrong);
      block = { type: "tool_use", id: `chat_${q.number}`, name: tool, input };
    }
    this.answered({ content: [block as Reply["content"][number]], stopReason, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: "" });
    this.question = null;
    this.answered = null;
    this.since = null;
  }
}

/** The chat app already has the earlier messages, so only the newest one is passed on. A new conversation starts with its rules. */
function read(number: number, r: Request): Question {
  const text: string[] = [], images: string[] = [];
  const take = (v: unknown): void => {
    if (typeof v === "string") text.push(v);
    else if (Array.isArray(v)) for (const b of v as Value[]) {
      if (b.type === "text") text.push(String(b.text ?? ""));
      else if (b.type === "image") { const data = (b.source as Value | undefined)?.data; if (typeof data === "string") images.push(data); }
      else if (b.type === "tool_result") take(b.content);
    }
  };
  if (r.messages.length === 1) {
    text.push(r.schema ? "THE VISITORS ARE NOT NEEDED FOR THIS ONE. Answer as the researcher." : "A NEW VISITOR ARRIVES. Become this person and set aside everything earlier visitors saw, said or thought.");
    take(r.system);
  }
  take(r.messages.at(-1)?.content);
  text.push(r.schema ? `Call the answer tool with question ${number}, and answer set to a JSON object that follows this schema:\n${JSON.stringify(r.schema)}` : `This is question ${number}.`);
  return { number, text: text.join("\n\n"), images, schema: r.schema };
}

/** What the chat app tells the person once the test is over. */
export function chatSummary(run: Run): { text: string; failed: boolean } {
  const a = run.analysis;
  if (!a) return { text: `The test ended without a report. ${run.failure ?? "It was stopped in climbOS."}`, failed: true };
  const card = scorecard(run);
  return { failed: false, text: [
    "THE TEST IS FINISHED. Call next_job once: climbOS may have more work waiting, such as the next audience. When nothing is waiting, tell the person the result in a few plain sentences. The full report, with every step, is open in climbOS.",
    `Website: ${run.setup.url}`, `From ${plural(completed(run).length, "simulated visitor")}`, a.headline, a.summary,
    ...(card ? [`Grade: ${card.letter} (${Math.round(card.overall)} of 100). ${card.scores.map((s) => `${s.title} ${s.letter}`).join(", ")}`] : []),
    ...(noGrade(run) ? [noGrade(run)!] : []), ...(unnoticed(run) ? [`What to try: ${unnoticed(run)!.advice}`] : []),
    ...a.findings.slice(0, 8).map((f) => `- ${f.title} (${title("severity", f.severity)}). ${f.recommendation}`),
    "Simulated visitors point to problems. They don’t predict sales, and a few visitors can’t show how common a problem is.",
  ].join("\n") };
}
