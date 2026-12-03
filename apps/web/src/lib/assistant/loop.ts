// The assistant's agent loop, in the window (both bundles). It asks the cloud
// model for one step at a time (through a transport to wherever the keys are),
// runs the tools it asks for as the person, and stops at a confirmation card
// before anything that sends, spends, deletes or merges, or changes a
// setting. Nothing in those four classes ever runs without the person
// pressing Confirm in the card: the loop pauses until decide() is called.
//
// Everything sent to the model is masked first (emails and phones become
// placeholders, filled back in only when a tool runs here). Tool results go
// back as data; the step endpoint fences and screens them.

import { z } from "zod";
import { CONFIRM_LABEL, Masker, roleAllows, type AssistantRole, type ConfirmClass, type StepAnswer, type StepRequest, type WireMessage } from "@climbos/plan/assistant";
import { confirmClassOf, roleRefusal, toolSpecs, type AssistantTool, type Confirmation, type Registry, type ToolCtx, type ToolOutcome, type ToolProgress, type UndoPlan } from "./registry";
import { pageText, type PageContext } from "./page-context";

/** Steps one question may take before the loop stops and says so. */
export const MAX_STEPS = 8;

export interface StepTransport {
  /** Runs one model step; streams text to `onText`. Never throws: failures come back as `{ ok: false, error }`. */
  step(workspaceId: string, request: StepRequest, onText: (delta: string) => void, signal?: AbortSignal): Promise<StepAnswer>;
}

export type DisplayMessage =
  | { id: string; kind: "user"; text: string; at: string }
  | { id: string; kind: "assistant"; text: string; at: string; streaming?: boolean }
  | { id: string; kind: "action"; at: string; tool: string; status: "done" | "failed" | "cancelled" | "refused" | "undone"; summary: string; link?: { href: string; label: string } | null }
  | { id: string; kind: "confirm"; at: string; tool: string; cls: Exclude<ConfirmClass, "none">; card: Confirmation; state: "waiting" | "confirmed" | "cancelled" }
  | { id: string; kind: "notice"; at: string; tone: "info" | "error"; text: string };

export type SessionSnapshot = {
  conversationId: string;
  messages: DisplayMessage[];
  busy: boolean;
  /** A wait shown as a bar, with what is happening and what is slow. */
  progress: ToolProgress | null;
  /** The card waiting for an answer, if any. */
  pending: { messageId: string } | null;
  /** The last action that can be undone. */
  undo: { label: string; messageId: string } | null;
  costUsd: number;
  steps: number;
};

export interface HistoryPort {
  /** Saves (or replaces) one display message of a conversation. Never throws. */
  save(conversationId: string, message: DisplayMessage, meta: { costUsd: number; title: string }): Promise<void>;
}

export type AuditPort = (entry: { tool: string; summary: string; detail: Record<string, unknown> }) => Promise<void>;

export type SessionDeps = {
  registry: Registry;
  transport: StepTransport;
  /** The tool context for the page now (route, selection, role…). */
  context: () => ToolCtx;
  history?: HistoryPort;
  audit?: AuditPort;
  now?: () => Date;
  id?: () => string;
  /** How long a model step may be quiet before the bar says it's slow. */
  slowAfterMs?: number;
};

type PendingCall = { messageId: string; tool: AssistantTool; input: unknown; callId: string; rest: { id: string; name: string; input: unknown }[]; results: { id: string; name: string; output: string }[] };

const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export class AssistantSession {
  readonly conversationId: string;
  private masker = new Masker();
  private wire: WireMessage[] = [];
  private messages: DisplayMessage[] = [];
  private busy = false;
  private progress: ToolProgress | null = null;
  private pending: PendingCall | null = null;
  private lastUndo: { plan: UndoPlan; messageId: string; tool: string } | null = null;
  private costUsd = 0;
  private steps = 0;
  private stepsThisTurn = 0;
  private listeners = new Set<(s: SessionSnapshot) => void>();
  private abort: AbortController | null = null;
  private title = "";

  constructor(
    private deps: SessionDeps,
    restore?: { conversationId: string; messages: DisplayMessage[]; costUsd?: number },
  ) {
    this.conversationId = restore?.conversationId ?? (deps.id ?? uuid)();
    if (restore) {
      // Earlier turns come back as text only: what was said and what was done. Cards that waited are closed.
      this.messages = restore.messages.map((m) => (m.kind === "confirm" && m.state === "waiting" ? { ...m, state: "cancelled" as const } : m));
      this.costUsd = restore.costUsd ?? 0;
      this.title = restore.messages.find((m) => m.kind === "user")?.text.slice(0, 80) ?? "";
      for (const m of this.messages) {
        if (m.kind === "user") this.wire.push({ role: "user", text: this.masker.maskText(m.text) });
        else if (m.kind === "assistant" && m.text) this.wire.push({ role: "assistant", text: this.masker.maskText(m.text) });
        else if (m.kind === "action") this.wire.push({ role: "assistant", text: this.masker.maskText(`[Earlier action ${m.tool}: ${m.status}. ${m.summary}]`) });
      }
      // A conversation must alternate cleanly: merge runs of assistant text.
      this.wire = mergeRuns(this.wire);
    }
  }

  subscribe(fn: (s: SessionSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => this.listeners.delete(fn);
  }

  snapshot(): SessionSnapshot {
    return {
      conversationId: this.conversationId,
      messages: this.messages,
      busy: this.busy,
      progress: this.progress,
      pending: this.pending ? { messageId: this.pending.messageId } : null,
      undo: this.lastUndo ? { label: this.lastUndo.plan.label, messageId: this.lastUndo.messageId } : null,
      costUsd: this.costUsd,
      steps: this.steps,
    };
  }

  private emit() {
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }

  private now() {
    return (this.deps.now ?? (() => new Date()))().toISOString();
  }

  private push(m: DisplayMessage, save = true) {
    this.messages = [...this.messages, m];
    this.emit();
    if (save) void this.deps.history?.save(this.conversationId, m, { costUsd: this.costUsd, title: this.title });
  }

  private replace(id: string, patch: (m: DisplayMessage) => DisplayMessage, save = true) {
    let changed: DisplayMessage | null = null;
    this.messages = this.messages.map((m) => (m.id === id ? (changed = patch(m)) : m));
    this.emit();
    if (save && changed) void this.deps.history?.save(this.conversationId, changed, { costUsd: this.costUsd, title: this.title });
  }

  private notice(text: string, tone: "info" | "error" = "error") {
    this.push({ id: (this.deps.id ?? uuid)(), kind: "notice", at: this.now(), tone, text });
  }

  /** Stops a running step (the person pressed Stop or closed the conversation). */
  stop(): void {
    this.abort?.abort();
  }

  /** The person's message: starts a turn. Refused while a card waits for an answer. */
  async send(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean || this.busy) return;
    if (this.pending) {
      this.notice("Answer the card above first: Confirm or Cancel.", "info");
      return;
    }
    if (!this.title) this.title = clean.slice(0, 80);
    this.push({ id: (this.deps.id ?? uuid)(), kind: "user", text: clean, at: this.now() });
    this.wire.push({ role: "user", text: this.masker.maskText(clean) });
    this.stepsThisTurn = 0;
    await this.run();
  }

  /** The person's answer to the waiting card. Only this runs a send, spend, delete or merge, or settings change. */
  async decide(confirmed: boolean): Promise<void> {
    const p = this.pending;
    if (!p || this.busy) return;
    this.pending = null;
    this.replace(p.messageId, (m) => (m.kind === "confirm" ? { ...m, state: confirmed ? "confirmed" : "cancelled" } : m));
    if (confirmed) {
      this.busy = true;
      this.emit();
      const out = await this.execute(p.tool, p.input);
      p.results.push(this.resultFor(p.callId, p.tool.name, out));
    } else {
      this.push({ id: (this.deps.id ?? uuid)(), kind: "action", at: this.now(), tool: p.tool.name, status: "cancelled", summary: "Cancelled. Nothing was changed." });
      p.results.push({ id: p.callId, name: p.tool.name, output: JSON.stringify({ ok: false, cancelled: true, message: "The person pressed Cancel. Nothing was done. Don't try again unless they ask." }) });
    }
    // The rest of that step's tool calls, then the next step.
    const paused = await this.callTools(p.rest, p.results);
    if (paused) return;
    this.wire.push({ role: "tool", results: p.results });
    await this.run();
  }

  /** Takes the last undoable action back. */
  async undoLast(): Promise<void> {
    const u = this.lastUndo;
    if (!u || this.busy) return;
    this.lastUndo = null;
    this.busy = true;
    this.progress = { label: u.plan.label, detail: null, percent: null };
    this.emit();
    const ctx = this.deps.context();
    let out: { ok: true; summary: string } | { ok: false; error: string };
    try {
      out = await u.plan.run(ctx);
    } catch (e) {
      out = { ok: false, error: e instanceof Error ? e.message : "The undo didn't work." };
    }
    this.busy = false;
    this.progress = null;
    if (out.ok) {
      ctx.refresh?.();
      this.replace(u.messageId, (m) => (m.kind === "action" ? { ...m, status: "undone" } : m));
      this.push({ id: (this.deps.id ?? uuid)(), kind: "action", at: this.now(), tool: u.tool, status: "undone", summary: out.summary });
      this.wire.push({ role: "user", text: this.masker.maskText(`[I pressed Undo on the last action (${u.tool}). ${out.summary}]`) });
      await this.audit(u.tool, `Undo: ${out.summary}`, { undo: true });
    } else {
      this.notice(out.error);
    }
    this.emit();
  }

  private request(): StepRequest {
    const ctx = this.deps.context();
    return {
      messages: this.wire,
      tools: toolSpecs(this.deps.registry, ctx.role, ctx.desktop),
      page: this.masker.maskText(pageText(ctx.page)),
      role: ctx.role,
    };
  }

  /** Steps until the model answers without tools, a card waits, the step limit, or a failure. */
  private async run(): Promise<void> {
    const ctx = this.deps.context();
    this.busy = true;
    this.emit();
    try {
      while (true) {
        if (this.stepsThisTurn >= MAX_STEPS) {
          this.notice(`I stopped after ${MAX_STEPS} steps so this doesn't run on. Ask me to carry on if you'd like.`, "info");
          break;
        }
        this.stepsThisTurn++;
        this.steps++;
        const answerId = (this.deps.id ?? uuid)();
        let streamed = "";
        let shown = false;
        this.abort = new AbortController();
        this.progress = { label: "Thinking", detail: "Asking the cloud model (the cheapest one available)", percent: null };
        this.emit();
        const slow = setTimeout(() => {
          if (this.progress?.label === "Thinking") {
            this.progress = { ...this.progress, slow: "The cloud model is slow to answer." };
            this.emit();
          }
        }, this.deps.slowAfterMs ?? 8000);
        const answer = await this.deps.transport.step(
          ctx.workspaceId,
          this.request(),
          (delta) => {
            streamed += delta;
            const text = this.masker.unmaskText(streamed);
            if (!shown) {
              shown = true;
              this.progress = null;
              this.push({ id: answerId, kind: "assistant", text, at: this.now(), streaming: true }, false);
            } else {
              this.replace(answerId, (m) => (m.kind === "assistant" ? { ...m, text } : m), false);
            }
          },
          this.abort.signal,
        );
        clearTimeout(slow);
        this.abort = null;
        this.progress = null;
        if (!answer.ok) {
          if (shown) this.replace(answerId, (m) => (m.kind === "assistant" ? { ...m, streaming: false } : m));
          this.notice(answer.error);
          // The person's message stays; a retry sends it again.
          break;
        }
        const r = answer.result;
        this.costUsd += r.costUsd;
        const text = this.masker.unmaskText(r.text);
        if (text.trim()) {
          if (shown) this.replace(answerId, (m) => (m.kind === "assistant" ? { ...m, text, streaming: false } : m));
          else this.push({ id: answerId, kind: "assistant", text, at: this.now() });
        } else if (shown) {
          this.messages = this.messages.filter((m) => m.id !== answerId);
        }
        // The replay goes back exactly as it came (Gemini refuses a follow-up whose function calls lost their signatures).
        const replay = r.replay ? { replay: r.replay } : {};
        this.wire.push(r.toolCalls.length ? { role: "assistant", text: r.text, toolCalls: r.toolCalls, ...replay } : { role: "assistant", text: r.text, ...replay });
        if (!r.toolCalls.length) break;
        const results: { id: string; name: string; output: string }[] = [];
        const paused = await this.callTools(r.toolCalls, results);
        if (paused) return;
        this.wire.push({ role: "tool", results });
      }
    } finally {
      if (!this.pending) {
        this.busy = false;
        this.progress = null;
        this.emit();
      }
    }
  }

  /**
   * Runs a step's tool calls in order. Returns true when one needs the person's answer: the loop pauses there with
   * the rest of the calls kept for after decide().
   */
  private async callTools(calls: { id: string; name: string; input: unknown }[], results: { id: string; name: string; output: string }[]): Promise<boolean> {
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i]!;
      const ctx = this.deps.context();
      const tool = this.deps.registry.get(call.name);
      if (!tool || (tool.desktopOnly && !ctx.desktop)) {
        results.push(this.resultFor(call.id, call.name, { ok: false, error: tool ? "That only works in the Mac app." : `There is no tool called ${call.name}.` }));
        continue;
      }
      if (!roleAllows(ctx.role, tool.role)) {
        const error = roleRefusal(tool, ctx.role);
        this.push({ id: (this.deps.id ?? uuid)(), kind: "action", at: this.now(), tool: tool.name, status: "refused", summary: error });
        results.push(this.resultFor(call.id, call.name, { ok: false, error }));
        continue;
      }
      // Placeholders back to real values, here in the window, then the tool's own schema.
      const unknown = this.masker.unknownPlaceholders(call.input);
      if (unknown.length) {
        results.push(this.resultFor(call.id, call.name, { ok: false, error: `${unknown.join(", ")} isn't a value from this conversation. Use only placeholders that appeared in results.` }));
        continue;
      }
      const parsed = tool.input.safeParse(this.masker.unmask(call.input));
      if (!parsed.success) {
        results.push(this.resultFor(call.id, call.name, { ok: false, error: `The input didn't fit: ${z.prettifyError(parsed.error).slice(0, 400)}` }));
        continue;
      }
      const cls = confirmClassOf(tool, parsed.data);
      if (cls !== "none") {
        let card: Confirmation;
        try {
          card = tool.describe ? await tool.describe(parsed.data, ctx) : { title: `Run ${tool.name}`, lines: [JSON.stringify(parsed.data).slice(0, 300)] };
        } catch (e) {
          results.push(this.resultFor(call.id, call.name, { ok: false, error: e instanceof Error ? e.message : "Couldn't prepare that." }));
          continue;
        }
        const messageId = (this.deps.id ?? uuid)();
        this.pending = { messageId, tool, input: parsed.data, callId: call.id, rest: calls.slice(i + 1), results };
        this.busy = false;
        this.progress = null;
        this.push({ id: messageId, kind: "confirm", at: this.now(), tool: tool.name, cls, card, state: "waiting" });
        return true;
      }
      const out = await this.execute(tool, parsed.data);
      results.push(this.resultFor(call.id, call.name, out));
    }
    return false;
  }

  /** Runs one tool as the person: progress, the action line, the undo, the audit entry. */
  private async execute(tool: AssistantTool, input: unknown): Promise<ToolOutcome> {
    const ctx = this.deps.context();
    this.busy = true;
    this.progress = { label: labelFor(tool.name), detail: null, percent: null };
    this.emit();
    const withProgress: ToolCtx = {
      ...ctx,
      progress: (p) => {
        this.progress = p;
        this.emit();
      },
    };
    let out: ToolOutcome;
    try {
      out = await tool.run(input as never, withProgress);
    } catch (e) {
      out = { ok: false, error: e instanceof Error && e.message ? e.message : "That didn't work. Nothing was changed." };
    }
    this.progress = null;
    if (tool.kind === "act" || !out.ok) {
      const messageId = (this.deps.id ?? uuid)();
      this.push({ id: messageId, kind: "action", at: this.now(), tool: tool.name, status: out.ok ? "done" : "failed", summary: out.ok ? out.summary : out.error, link: out.ok ? (out.link ?? null) : null });
      if (out.ok && out.undo) this.lastUndo = { plan: out.undo, messageId, tool: tool.name };
      else if (out.ok && tool.kind === "act") this.lastUndo = null;
    }
    if (tool.kind === "act" && out.ok) {
      // What the tool changed shows on the open page at once (docs/action-results.md).
      ctx.refresh?.();
      await this.audit(tool.name, out.summary, { input: summariseInput(input) });
    }
    this.emit();
    return out;
  }

  private async audit(tool: string, summary: string, detail: Record<string, unknown>) {
    try {
      await this.deps.audit?.({ tool, summary, detail });
    } catch {
      // The action happened; a missing audit line is logged by the port, never shown as a failure.
    }
  }

  /** A tool's outcome as the model gets it: masked here, fenced and screened by the step endpoint. */
  private resultFor(id: string, name: string, out: ToolOutcome): { id: string; name: string; output: string } {
    const value = out.ok ? { ok: true, summary: out.summary, ...(out.data !== undefined ? { data: out.data } : {}), ...(out.undo ? { undoable: true } : {}) } : { ok: false, error: out.error };
    return { id, name, output: JSON.stringify(this.masker.mask(value)) };
  }
}

/** Consecutive assistant texts become one message (restored history has no tool calls); a merged message no longer
 * matches its replays, so it carries none. */
function mergeRuns(wire: WireMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  for (const m of wire) {
    const last = out[out.length - 1];
    if (last && last.role === "assistant" && m.role === "assistant" && !last.toolCalls && !m.toolCalls) out[out.length - 1] = { role: "assistant", text: `${last.text}\n${m.text}` };
    else if (last && last.role === "user" && m.role === "user") out[out.length - 1] = { role: "user", text: `${last.text}\n${m.text}` };
    else out.push(m);
  }
  return out;
}

/** What the bar says while a tool runs ("search_leads" → "Searching your leads"). */
export function labelFor(tool: string): string {
  const known: Record<string, string> = {
    search_directory: "Searching the Directory",
    search_leads: "Searching your leads",
    add_to_leads: "Adding to your leads",
    add_to_list: "Adding to the list",
    create_list: "Making the list",
    merge_duplicates: "Merging",
    bulk_merge_directory: "Merging duplicate pairs",
    enrich: "Enriching",
    check_intent: "Checking buying intent",
    explain_record: "Reading the record",
    draft_reply: "Saving the draft",
    create_campaign_draft: "Making the campaign draft",
    request_campaign_approval: "Asking for approval",
    update_business_field: "Saving the business profile",
    update_monitoring_rules: "Saving the monitoring rules",
    toggle_data_source: "Switching the data source",
    set_limits: "Saving the limits",
    sync_status: "Checking sync",
  };
  return known[tool] ?? "Working";
}

/** The tool input for the audit log: ids and short values, never long text. */
function summariseInput(input: unknown): unknown {
  if (typeof input === "string") return input.length > 120 ? `${input.slice(0, 120)}…` : input;
  if (Array.isArray(input)) return input.length > 20 ? { count: input.length, first: input.slice(0, 20).map(summariseInput) } : input.map(summariseInput);
  if (input && typeof input === "object") return Object.fromEntries(Object.entries(input as Record<string, unknown>).map(([k, v]) => [k, summariseInput(v)]));
  return input;
}

export { CONFIRM_LABEL };
export type { AssistantRole };
