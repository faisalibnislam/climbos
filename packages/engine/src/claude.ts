// What the engine needs from Claude, and the models it may use. Sending is up to the caller.
import shared from "../shared/engine.json" with { type: "json" };
import type { Json, Schema } from "./schema.ts";

export type Model = { id: string; title: string; /** Dollars per million tokens. */ input: number; output: number; cacheRead: number; /** For whoever chooses: what it is good at here. */ note?: string; speed?: string };
export const models = shared.models as Model[];
const OPUS = models.find((m) => m.id === "claude-opus-5-5")!;
/** The jobs Claude does. Each can have its own model. */
export type Job = "people" | "prepare" | "situations" | "visitors" | "report" | "check" | "questions" | "translate";
export type ModelUse = Record<Job, string>;
export const jobs = shared.jobs as { id: Job; title: string; note: string; /** For whoever chooses. */ suits: string }[];
/** A chat app plays the visitors on its own plan, so climbOS counts no cost. */
export const chatApp = (id: string) => (id.startsWith("chat/") ? id.slice(5) : null);
/** An unknown model (such as a fallback) is priced as Opus, so the spend meter errs high. */
export const model = (id: string): Model => models.find((m) => m.id === id) ?? (chatApp(id) ? { id, title: chatApp(id)!, input: 0, output: 0, cacheRead: 0 } : OPUS);

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; /** Web searches, which are billed apart from tokens. */ searches?: number };
/** Dollars for one web search. What it finds is read as input and paid as tokens. */
const SEARCH = 0.01;
export function dollars(id: string, u: Usage) {
  const m = model(id), times = m.id === "claude-haiku-5-5" && u.input + u.cacheRead + u.cacheWrite > 100_000 ? 5 : 1;
  return (times * (u.input * m.input + u.output * m.output + u.cacheRead * m.cacheRead + u.cacheWrite * m.input * 1.25)) / 1_000_000 + (u.searches ?? 0) * SEARCH;
}
/** How long a visit is expected to be, for a planning figure. `likelyVisit` gives it for a setup's kind. */
export type LikelyVisit = { steps: number };
/** The actions of a usual visit to a website, with its interview. Measured in the real tests until 2026-12-24: 5 to 25 visitors took 7 to 8 requests each, everything counted. */
export const USUAL_VISIT = 7;
/** A planning figure per visitor, from a usual visit unless `visit` says otherwise. Real visits vary a lot. */
export function perVisitor(id: string, visit?: LikelyVisit) {
  const m = model(id), steps = visit?.steps ?? USUAL_VISIT, fresh = 2000, reply = 450, history = (fresh * steps * (steps - 1)) / 2;
  return (steps * fresh * m.input * 1.25 + history * m.cacheRead + steps * reply * m.output) / 1_000_000;
}
/** A rough cost in dollars of one job. Creating visitors is for a set of ten, questions for one, and a translation for one report. */
export function estimateJob(job: Job, use: ModelUse, visitors: number, visit?: LikelyVisit) {
  const m = model(use[job]), cost = (input: number, output: number) => (input * m.input + output * m.output) / 1_000_000;
  switch (job) {
    case "people": return cost(2000, 5000);
    case "prepare": return cost(11_000, 1500);
    case "situations": return cost(500 + visitors * 60, visitors * 130);
    case "visitors": return visitors * perVisitor(m.id, visit);
    case "report": return cost(visitors * 2500 + 8000, 9000);
    case "check": return cost(4000 + visitors * 1500, 2000); // up to three screens for each finding
    case "questions": return cost(5000, 300);
    case "translate": return cost(9000, 12_000);
  }
}
/** The jobs that make up a test. The others happen before or after it. */
export const inTest: Job[] = ["prepare", "situations", "visitors", "report", "check"];
export const estimate = (use: ModelUse, visitors: number, visit?: LikelyVisit) => inTest.reduce((n, j) => n + estimateJob(j, use, visitors, visit), 0);
/** A rough cost in dollars of a second group of three: their reasons, their visits, their own report and the comparison. */
export const estimateConfirm = (use: ModelUse, visit?: LikelyVisit) => (["situations", "visitors", "report", "check"] as const).reduce((n, j) => n + estimateJob(j, use, 3, visit), 0);

export type Block = { type: string; [key: string]: Json | undefined };
export type Message = { role: "user" | "assistant"; content: Json };
export type Request = { model: string; system: Block[]; messages: Message[]; tools: Schema[]; schema: Schema | null; effort: "low" | "medium" | "high"; maxTokens: number; /** The report may pass the test's spending limit. */ pastLimit?: boolean; /** For the books. Claude never sees it. */ job?: Job; /** Lets Claude search the web, at most this often, as someone in this country (two letters). */ search?: { most: number; country?: string } };
export type Reply = { content: Block[]; stopReason: string; usage: Usage; model: string; /** Dollars charged for it, when that isn't Anthropic's price. */ cost?: number };
/** Whoever answers for the visitors and the analyst. */
export interface Brain { send(request: Request, signal: AbortSignal): Promise<Reply> }

export const replyText = (r: Reply) => r.content.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("");

/** More credit, a higher limit for the test, or a higher monthly limit at climbOS. */
export type Waits = "credit" | "limit" | "month";
/** `stopsRun`: every other visitor would hit this too. `needs`: the run waits for the person instead of failing. `busy`: Claude can't answer now and may in a while, so the run tries again before it waits. */
export class ClaudeError extends Error {
  stopsRun: boolean; needs: Waits | null; busy: boolean;
  constructor(message: string, how: { stopsRun?: boolean; needs?: Waits; busy?: boolean } = {}) { super(message); this.name = "ClaudeError"; this.stopsRun = how.stopsRun ?? false; this.needs = how.needs ?? null; this.busy = how.busy ?? false; }
}
export const declined = () => new ClaudeError("Claude declined this request.");
export const cutOff = () => new ClaudeError("Claude’s answer was cut off.");
/** What an admin has to do before the assistant can be asked, and why a chat app can't. */
export const SEARCH_OFF = "Web search is turned off for climbOS’s Claude account, so the assistant can’t be asked. An admin can turn it on in the Claude Console.";
export const NOT_BY_CHAT = "An AI answer test asks Claude on climbOS’s own connection, so a chat app can’t play it. Run it on climbOS servers or on this Mac.";
export const unreadable = () => new ClaudeError("Claude’s answer couldn’t be read.");

/** Every text without half an emoji, which a page can hold and Claude refuses the whole request for. */
const whole = (v: Json): Json => (typeof v === "string" ? v.toWellFormed() : Array.isArray(v) ? v.map(whole) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, whole(x)])) : v);
/** The body of a Messages API request. Both gateways send exactly this. */
export function body(r: Request): Record<string, Json> {
  const output: Record<string, Json> = { effort: r.effort };
  if (r.schema) output.format = { type: "json_schema", schema: r.schema };
  const web: Json[] = r.search ? [{ type: "web_search_20250305", name: "web_search", max_uses: r.search.most, ...(r.search.country ? { user_location: { type: "approximate", country: r.search.country } } : {}) }] : [];
  return whole({
    model: r.model, max_tokens: r.maxTokens, stream: true, ...(r.search && !r.system.length ? {} : { system: r.system as Json }), messages: r.messages as Json, output_config: output, cache_control: { type: "ephemeral" },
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
