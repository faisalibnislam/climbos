// What the engine needs from Claude, and the models it may use. Sending is up to the caller.
import shared from "../shared/engine.json" with { type: "json" };
import type { Json, Schema } from "./schema.ts";

export type Model = { id: string; title: string; /** For whoever chooses: what it is good at here. */ note?: string; speed?: string };
export const models = shared.models as Model[];
/** The jobs Claude does. Each can have its own model. */
export type Job = "people" | "prepare" | "situations" | "visitors" | "report" | "check" | "questions" | "translate";
export type ModelUse = Record<Job, string>;
export const jobs = shared.jobs as { id: Job; title: string; note: string }[];
/** A chat app plays the visitors on its own plan, so climbOS counts no cost. */
export const chatApp = (id: string) => (id.startsWith("chat/") ? id.slice(5) : null);
/** An unknown model (such as a fallback) is named and priced as Opus, so the spend meter errs high. */
export const OPUS = "claude-opus-5-5";
export const model = (id: string): Model => models.find((m) => m.id === id) ?? (chatApp(id) ? { id, title: chatApp(id)! } : models.find((m) => m.id === OPUS)!);

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; /** Web searches, which are billed apart from tokens. */ searches?: number };
/** How long a visit is expected to be, for a planning figure. `likelyVisit` gives it for a setup's kind. */
export type LikelyVisit = { steps: number };
/** The actions of a usual visit to a website, with its interview. Measured in the real tests until 2026-12-24: 5 to 25 visitors took 7 to 8 requests each, everything counted. */
export const USUAL_VISIT = 7;
/** The jobs that make up a test. The others happen before or after it. */
export const inTest: Job[] = ["prepare", "situations", "visitors", "report", "check"];

export type Block = { type: string; [key: string]: Json | undefined };
export type Message = { role: "user" | "assistant"; content: Json };
export type Request = { model: string; system: Block[]; messages: Message[]; tools: Schema[]; schema: Schema | null; effort: "low" | "medium" | "high"; maxTokens: number; /** The report may pass the test's spending limit. */ pastLimit?: boolean; /** For the books. Claude never sees it. */ job?: Job; /** Lets Claude search the web, at most this often, as someone in this country (two letters). */ search?: { most: number; country?: string }; /** How much of the start of this request Claude is known to hold in its cache, for the credit set aside. Claude never sees it. */ shared?: { letters: number; pictures: number; /** When Claude may have let go of it, as a Date.now(). A request that couldn't be sent by then ends in `Waited`. */ until?: number }; /** Its blocks say themselves what Claude should keep in its cache. Without it the whole request is kept, for a conversation that goes on from there. */ marked?: true; /** Only for a chat app that plays everyone. Claude never sees it. */ reader?: ChatReader };
/**
 * The same question once more, in pieces: for a chat app, which plays everyone in one conversation (chat.ts) and mustn't be given a part of the work twice. `part` is how far
 * this person is, 0 at the first look. What is `own` differs from person to person, or is shown to each alone, so it goes with every question; what is `gone` was taken away.
 */
export type ChatReader = { visit: string; name: string; place: number; people: number; part: number; intro: Block; parts: { blocks: Block[]; own?: true; gone?: true }[]; tool: string };
/** The most web searches one answer may take. */
export const MOST_SEARCHES = 3;
export type Reply = { content: Block[]; stopReason: string; usage: Usage; model: string; /** Dollars charged for it, when that isn't Anthropic's price. */ cost?: number };
/** Whoever answers for the visitors and the analyst. */
export interface Brain { send(request: Request, signal: AbortSignal): Promise<Reply> }

/** Said when the service stayed busy. Here and not beside the engine that says it, since a page reads it too. */
export const BUSY_PAUSE = "The AI service is busy, so the test is paused. Resume it to try again.";
/** Said while nobody can listen to films and recordings. The test goes on by itself once somebody can. */
export const LISTEN_PAUSE = "climbOS can’t listen to anything right now, so the test waits. It goes on by itself.";
export const replyText = (r: Reply) => r.content.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("");

/** More credit, a higher limit for the test, or a higher monthly limit at climbOS. */
export type Waits = "credit" | "limit" | "month";
/** `stopsRun`: every other visitor would hit this too. `needs`: the run waits for the person instead of failing. `busy`: Claude can't answer now and may in a while, so the run tries again before it waits. */
export class ClaudeError extends Error {
  stopsRun: boolean; needs: Waits | null; busy: boolean;
  constructor(message: string, how: { stopsRun?: boolean; needs?: Waits; busy?: boolean } = {}) { super(message); this.name = "ClaudeError"; this.stopsRun = how.stopsRun ?? false; this.needs = how.needs ?? null; this.busy = how.busy ?? false; }
}
/** A request that said Claude holds its start had to wait, so that may no longer be true. Whoever sent it decides anew who goes first. */
export class Waited extends Error {}
/** No answer came within the time that whoever asked was ready to wait. */
export class Unanswered extends ClaudeError { constructor(message = "Claude took too long to answer. Try again in a minute.") { super(message); this.name = "Unanswered"; } }
export const declined = () => new ClaudeError("Claude declined this request.");
export const cutOff = () => new ClaudeError("Claude’s answer was cut off.");
/** What an admin has to do before the assistant can be asked, and why a chat app can't. */
export const SEARCH_OFF = "Web search is turned off for climbOS’s Claude account, so the assistant can’t be asked. An admin can turn it on in the Claude Console.";
export const NOT_BY_CHAT = "An AI answer test asks Claude on climbOS’s own connection, so a chat app can’t play it. Run it on climbOS servers or on this Mac.";
export const unreadable = () => new ClaudeError("Claude’s answer couldn’t be read.");

/** Every text without half an emoji, which a page can hold and Claude refuses the whole request for. */
const whole = (v: Json): Json => (typeof v === "string" ? v.toWellFormed() : Array.isArray(v) ? v.map(whole) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, whole(x)])) : v);
/** Jobs whose question is asked once. Keeping it for a next one would cost a quarter more, and there is none. */
const ONCE: ReadonlySet<Job> = new Set<Job>(["people", "prepare", "situations", "report", "check", "translate"]);
/** The body of a Messages API request. Both gateways send exactly this. */
export function body(r: Request): Record<string, Json> {
  const output: Record<string, Json> = { effort: r.effort };
  if (r.schema) output.format = { type: "json_schema", schema: r.schema };
  const web: Json[] = r.search ? [{ type: "web_search_20250305", name: "web_search", max_uses: r.search.most, ...(r.search.country ? { user_location: { type: "approximate", country: r.search.country } } : {}) }] : [];
  return whole({
    model: r.model, max_tokens: r.maxTokens, stream: true, ...(r.search && !r.system.length ? {} : { system: r.system as Json }), messages: r.messages as Json, output_config: output, ...(r.marked || (r.job && ONCE.has(r.job)) ? {} : { cache_control: { type: "ephemeral" } }),
    ...(r.tools.length ? { tools: [...(r.tools as Json[]), ...web] as Json, tool_choice: { type: "auto", disable_parallel_tool_use: true } } : web.length ? { tools: web } : {}),
    ...(r.model === "claude-haiku-5-5" ? {} : { fallbacks: "default" }),
  }) as Record<string, Json>;
}

type Event = { type: string; index?: number; message?: { model?: string; usage?: Tokens }; content_block?: Block; delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string; citation?: Json }; usage?: Tokens };
type Tokens = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number | null } | null };
/** Puts the streamed pieces of a reply back together, block by block. */
export class StreamReader {
  private blocks = new Map<number, Block>();
  private json = new Map<number, string>();
  private whole = new Set<number>();
  usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  stopReason = ""; model = ""; finished = false;
  get reply(): Reply { return { content: [...this.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b), stopReason: this.stopReason, usage: this.usage, model: this.model }; }
  /**
   * Web searches to pay for. The count comes last, so an answer that broke off is counted by the searches it had written out.
   * One that failed isn't billed. One whose result hasn't come may have run, so it counts.
   */
  get searched(): number {
    if (this.finished) return this.usage.searches ?? 0;
    const all = [...this.blocks], failed = new Set(all.flatMap(([, b]) => (b.type === "web_search_tool_result" && !Array.isArray(b.content) ? [b.tool_use_id] : [])));
    return all.filter(([n, b]) => b.type === "server_tool_use" && b.name === "web_search" && this.whole.has(n) && !failed.has(b.id)).length;
  }
  private add(u?: Tokens) {
    if (!u) return;
    const searches = u.server_tool_use?.web_search_requests || this.usage.searches;
    this.usage = { input: u.input_tokens ?? this.usage.input, output: u.output_tokens ?? this.usage.output, cacheRead: u.cache_read_input_tokens ?? this.usage.cacheRead, cacheWrite: u.cache_creation_input_tokens ?? this.usage.cacheWrite, ...(searches ? { searches } : {}) };
  }
  read(e: Event) {
    const n = e.index ?? 0;
    switch (e.type) {
      case "message_start": this.model = e.message?.model ?? ""; this.add(e.message?.usage); break;
      case "content_block_start": if (e.content_block) this.blocks.set(n, { ...e.content_block }); break;
      case "content_block_delta": {
        const d = e.delta ?? {}, b = this.blocks.get(n);
        if (d.type === "input_json_delta") this.json.set(n, (this.json.get(n) ?? "") + (d.partial_json ?? ""));
        else if (d.type === "citations_delta") { if (b && d.citation) b.citations = [...(Array.isArray(b.citations) ? b.citations : []), d.citation]; }
        else if (b) for (const [kind, key] of [["text_delta", "text"], ["thinking_delta", "thinking"], ["signature_delta", "signature"]] as const) if (d.type === kind) b[key] = String(b[key] ?? "") + (d[key] ?? "");
        break;
      }
      case "content_block_stop": {
        const t = this.json.get(n), b = this.blocks.get(n);
        this.whole.add(n);
        // Cut-off tool input isn't valid JSON; the caller sees the max_tokens stop reason instead.
        if (t && b) { try { b.input = JSON.parse(t) as Json; } catch { b.input = {}; } }
        break;
      }
      case "message_delta": this.stopReason = e.delta?.stop_reason ?? this.stopReason; this.add(e.usage); break;
      case "message_stop": this.finished = true;
    }
  }
}
