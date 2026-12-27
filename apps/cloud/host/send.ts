// The only place that talks to Claude. It sets money aside, sends the request, and charges what the call really used.
// The runner and a Convex action both use it, so nothing in this folder may need Node. Every call to Convex's HTTP address loads this file with it (convex/messages.ts),
// so it takes the engine's one file about Claude and not all of the engine.
import Anthropic from "@anthropic-ai/sdk";
import { body, ClaudeError, SEARCH_OFF, StreamReader, type Request, type Usage } from "@climbos/engine/claude";
import { CloudError, type cloud } from "../client";
import { MODELS } from "../convex/money";

export type Cloud = ReturnType<typeof cloud<"runner">>;
export type Payer = { lease: string } | { token: string; team: string; act?: { id: string; label: string; kind: string } };
export type Charge = { charged: number; total: number } | null;
/** The key comes from the backend with each call. `key` is only for tests, when the backend has none. */
export type Gateway = { cloud: Cloud; key?: string; baseURL?: string };

/** What an earlier search of the same turn found. Its tokens are in what a search is held for. */
const SEALED = new Set(["encrypted_content", "encrypted_index"]);
/** What one web search costs, in micro-dollars, and the tokens of what it finds, which Claude reads as input. */
const SEARCH = { cost: 10_000, tokens: 15_000 };
/** A picture Claude fetches itself. It costs as much as one sent whole, whatever its link's length. */
const linked = (v: object) => { const b = v as { type?: unknown; source?: { type?: unknown } | null }; return b.type === "image" && b.source?.type === "url"; };
/** A cautious guess at what a call costs, in micro-dollars before the markup. Cached text is counted at full price, unless the request says how much of it Claude is known to hold: that part is counted at one and a half times the cache's price. A test's own calls never write near their maximum; anyone else's are held for all they may write, or many at once could use more than the team has. */
export function estimate(r: Asked, ours = true): number {
  const p = MODELS[r.model]!, searches = r.search?.most ?? 0, { input, held } = weigh(r), times = p.long && input > p.long.over ? p.long.times : 1;
  return Math.ceil(times * ((input - held) * p.input * 1.25 + held * p.cacheRead * 1.5 + (ours ? Math.min(r.maxTokens, 8000) : r.maxTokens) * p.output) + searches * SEARCH.cost);
}
type Asked = Pick<Request, "model" | "system" | "messages" | "tools" | "schema" | "maxTokens" | "search" | "shared">;
/** What a call sends, in tokens as they are guessed here, and how much of that it says Claude holds. */
function weigh(r: Asked): { input: number; held: number } {
  let letters = 0, pictures = 0;
  const count = (v: unknown): void => {
    if (typeof v === "string") letters += v.length;
    else if (Array.isArray(v)) v.forEach(count);
    else if (v && typeof v === "object") { if ((v as { type?: string }).type === "base64") pictures++; else for (const [k, x] of Object.entries(v)) if (k === "source" && linked(v)) pictures++; else if (!SEALED.has(k)) count(x); }
  };
  count([r.system, r.messages, r.tools, r.schema]);
  // Never more than the request has: whoever says it may have counted differently.
  const part = (said: number | undefined, all: number) => Math.min(Math.max(said ?? 0, 0), all);
  return { input: letters / 2.5 + pictures * 2500 + (r.search?.most ?? 0) * SEARCH.tokens, held: part(r.shared?.letters, letters) / 2.5 + part(r.shared?.pictures, pictures) * 2500 };
}

const problems: Record<string, string> = {
  credit: "The team doesn’t have enough credits left.", month: "climbOS has reached its limit for this month.", limit: "This test reached its limit.",
  search: "Web search is turned off for the team’s own Claude account, so the assistant can’t be asked. Turn it on in the Claude Console.",
  key: "Anthropic didn’t accept the team’s own API key. Check it in Team settings.", service: "climbOS can’t reach Claude right now. Try again in a few minutes.",
};
/** Turns a failed call into words for the person, and says whether every other visitor would hit it too. */
function explain(e: unknown, own: boolean): ClaudeError {
  if (e instanceof ClaudeError) return e;
  if (e instanceof Anthropic.APIError) {
    if (e.status === 400 && /web.?search[^.]*\b(?:not|isn[’']t) (?:been )?enabled|web.?search[^.]*\bdisabled/i.test(e.message)) return new ClaudeError(own ? problems.search! : SEARCH_OFF, { stopsRun: true });
    const account = e.status === 401 || e.status === 403 || (e.status === 400 && /credit balance|billing/i.test(e.message));
    console.error("claude", e.status, e.type ?? "", e.requestID ?? "");
    if (account) return new ClaudeError(own ? problems.key! : problems.service!, { stopsRun: true });
    if (e.status === 404 || e.status === 413 || e.status === 400) return new ClaudeError("Claude couldn’t read the request.");
    if (e.status === 429) return new ClaudeError("Claude is busy. Try again in a few minutes.", { stopsRun: true, busy: true });
  }
  return new ClaudeError(problems.service!, { stopsRun: true, busy: true });
}

type Event = Parameters<StreamReader["read"]>[0];
/** Sends one request. `onEvent` gets each piece of the answer as it arrives. */
export async function send(g: Gateway, r: Request, by: Payer, run: string | null, signal: AbortSignal, onEvent?: (e: Event) => void): Promise<{ reader: StreamReader; charge: Charge }> {
  if (!Object.hasOwn(MODELS, r.model)) throw new ClaudeError("That model isn’t available.");
  for (let attempt = 0; ; attempt++) {
    const { ref, held } = await reserve(g, r, by, run, signal);
    if (!held.ok) throw new ClaudeError(problems[held.reason]!, { needs: held.reason });
    const key = held.key ?? g.key, reader = new StreamReader();
    if (!key) { await settle(g, ref, r.model, null); throw new ClaudeError("climbOS isn’t connected to Claude yet. An admin can add the key under Admin.", { stopsRun: true }); }
    let written = 0, heard = false, failure: unknown = null;
    try {
      const claude = new Anthropic({ apiKey: key, authToken: null, baseURL: g.baseURL, maxRetries: 5, timeout: 10 * 60_000 });
      const { stream: _, ...rest } = body(r);
      const events = (await claude.beta.messages.create({ ...rest, stream: true, betas: r.model === "claude-haiku-5-5" ? [] : ["server-side-fallback-2026-07-01"] } as never, { signal })) as unknown as AsyncIterable<Event>;
      for await (const e of events) {
        heard = true;
        reader.read(e);
        for (const t of [e.delta?.text, e.delta?.thinking, e.delta?.partial_json]) written += t?.length ?? 0;
        onEvent?.(e);
      }
      if (!reader.finished) throw new Error("The answer ended early");
    } catch (e) { failure = e; }
    // An answer that broke off is still billed by Anthropic for what it read and wrote.
    const u = reader.usage, read = u.input + u.cacheRead + u.cacheWrite, searches = reader.searched, usage: Usage | null = read ? { ...u, output: Math.max(u.output, failure ? Math.ceil(written / 3) : 0), ...(searches ? { searches } : {}) } : null;
    const charge = await settle(g, ref, reader.model || r.model, usage);
    // Claude 5.6 says itself when an answer doesn't have the shape that was asked for. That is rare, and asking again mostly helps.
    if (!failure && reader.stopReason === "schema_enforcement_failed" && attempt === 0 && !onEvent) continue;
    if (!failure) return { reader, charge };
    signal.throwIfAborted();
    // Anthropic doesn't take every country. The question is worth more than where it is asked from.
    if (r.search?.country && failure instanceof Anthropic.APIError && failure.status === 400 && /user_location|country/i.test(failure.message)) { r = { ...r, search: { most: r.search.most } }; continue; }
    // Broke off midway, or refused inside the answer before a word of it came. The SDK has retried everything else.
    const early = !heard && failure instanceof Anthropic.APIError && failure.status === undefined && !(failure instanceof Anthropic.APIConnectionError);
    const again = attempt < 2 && ((!onEvent && read > 0) || early);
    if (!again) throw explain(failure, held.own);
    await new Promise((go) => setTimeout(go, 2000 * (attempt + 1)));
  }
}
/**
 * Sets money aside for one call. The cloud may be away for a moment, and by now the visit has cost something. When it isn't known whether it was set aside,
 * that is given back first and a new ref is used, so nothing is held twice.
 */
async function reserve(g: Gateway, r: Request, by: Payer, run: string | null, signal: AbortSignal) {
  // A Mac says itself what Claude holds. So the books get what the call would take without that, and believe a Mac only as far as its test's last calls bear it out.
  const { input, held } = weigh(r), reads = "lease" in by && r.job === "visitors" ? { reads: { input, ...(held ? { held, whole: estimate({ ...r, shared: undefined }) } : {}) } } : {};
  for (let n = 0; ; n++) {
    const ref = crypto.randomUUID();
    try { return { ref, held: await g.cloud("credits.reserve", { by: by as never, run, ref, model: r.model, estimate: estimate(r, "lease" in by), pastLimit: r.pastLimit ?? false, job: r.job, ...reads }) }; }
    catch (e) {
      if (n === 4 || !(e instanceof CloudError) || !["offline", "server"].includes(e.code)) { if (n === 4) void settle(g, ref, r.model, null); throw e; }
      await new Promise((go) => setTimeout(go, 500 * 2 ** n));
      await settle(g, ref, r.model, null);
      signal.throwIfAborted();
    }
  }
}
async function settle(g: Gateway, ref: string, model: string, usage: Usage | null): Promise<Charge> {
  for (let n = 0; ; n++) {
    try { return await g.cloud("credits.settle", { ref, model, usage }); }
    catch (e) {
      if (n === 4) { console.error("UNSETTLED", ref, model, JSON.stringify(usage), e instanceof CloudError ? e.code : ""); return null; }
      await new Promise((go) => setTimeout(go, 500 * 3 ** n));
    }
  }
}
