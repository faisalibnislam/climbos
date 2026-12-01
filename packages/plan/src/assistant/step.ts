// One model step of the assistant, run where the AI keys are (the Mac
// engine's /__climbos/ai/assistant/* endpoints, the web app's
// /api/assistant/step route). The window runs the loop and the tools; this
// only asks the model what to say or which tool to call next, streaming the
// text as it comes. Tools are declared without code (no `execute`), so the
// model's tool calls come back to the window, which checks the person's role
// and asks for confirmation before anything runs.

import { jsonSchema, streamText, tool, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { usageOf, type TokenUsage } from "../ai/data";
import type { RunOutcome as AiRunOutcome } from "../ai/run";
import { CloudLimitError, type CloudBudget } from "../ai/cloud";
import { stepCostUsd } from "./cost";
import { maskOneWay } from "./mask";
import { systemPrompt, toolResultText } from "./prompt";
import type { AssistantRole, StepRequest, StepResult, ToolSpecWire, WireMessage } from "./types";

/** Limits on one step's request, so a window can't send a novel to the cloud. */
export const STEP_LIMITS = { messages: 80, chars: 80_000, tools: 48, toolChars: 24_000, outputTokens: 900 } as const;

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;
const ROLES: readonly AssistantRole[] = ["owner", "admin", "member"];

/** Checks and normalises a step request from the window; an error in plain words when it can't be used. */
export function parseStepRequest(body: unknown): StepRequest | { error: string } {
  const b = (body ?? {}) as Partial<StepRequest>;
  if (!Array.isArray(b.messages) || b.messages.length === 0) return { error: "Nothing to answer." };
  if (b.messages.length > STEP_LIMITS.messages) return { error: "This conversation is too long. Start a new one." };
  const messages: WireMessage[] = [];
  let chars = 0;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  for (const m of b.messages as WireMessage[]) {
    if (!m || typeof m !== "object") return { error: "That message can't be read." };
    if (m.role === "user") {
      const t = text(m.text);
      chars += t.length;
      messages.push({ role: "user", text: t });
    } else if (m.role === "assistant") {
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls.filter((c) => c && typeof c.id === "string" && TOOL_NAME.test(String(c.name))) : [];
      const t = text(m.text);
      chars += t.length + JSON.stringify(calls).length;
      messages.push(calls.length ? { role: "assistant", text: t, toolCalls: calls.map((c) => ({ id: c.id.slice(0, 80), name: c.name, input: c.input ?? {} })) } : { role: "assistant", text: t });
    } else if (m.role === "tool") {
      const results = Array.isArray(m.results) ? m.results.filter((r) => r && typeof r.id === "string" && TOOL_NAME.test(String(r.name))) : [];
      for (const r of results) chars += text(r.output).length;
      messages.push({ role: "tool", results: results.map((r) => ({ id: r.id.slice(0, 80), name: r.name, output: text(r.output) })) });
    } else {
      return { error: "That message can't be read." };
    }
  }
  if (chars > STEP_LIMITS.chars) return { error: "This conversation is too long. Start a new one." };
  if (messages[0]?.role !== "user") return { error: "A conversation starts with the person's message." };
  const tools: ToolSpecWire[] = [];
  if (Array.isArray(b.tools)) {
    let toolChars = 0;
    for (const t of b.tools.slice(0, STEP_LIMITS.tools)) {
      if (!t || !TOOL_NAME.test(String(t.name)) || typeof t.description !== "string" || !t.parameters || typeof t.parameters !== "object") continue;
      toolChars += t.description.length + JSON.stringify(t.parameters).length;
      tools.push({ name: t.name, description: t.description.slice(0, 1200), parameters: t.parameters });
    }
    if (toolChars > STEP_LIMITS.toolChars) return { error: "Too many tools for one step." };
  }
  const role = ROLES.includes(b.role as AssistantRole) ? (b.role as AssistantRole) : null;
  return { messages, tools, page: typeof b.page === "string" ? b.page.slice(0, 6000) : null, role };
}

/** A tool output from the window as the model gets it: parsed when it is JSON, then screened and fenced. */
function fencedOutput(output: string): string {
  let value: unknown = output;
  try {
    value = JSON.parse(output);
  } catch {
    // Plain text stays text.
  }
  return toolResultText(value);
}

/** The wire conversation as AI SDK messages. */
export function toModelMessages(messages: WireMessage[]): ModelMessage[] {
  return messages.map((m): ModelMessage => {
    if (m.role === "user") return { role: "user", content: m.text };
    if (m.role === "assistant") {
      if (!m.toolCalls?.length) return { role: "assistant", content: m.text };
      return {
        role: "assistant",
        content: [...(m.text ? [{ type: "text" as const, text: m.text }] : []), ...m.toolCalls.map((c) => ({ type: "tool-call" as const, toolCallId: c.id, toolName: c.name, input: c.input }))],
      };
    }
    return { role: "tool", content: m.results.map((r) => ({ type: "tool-result" as const, toolCallId: r.id, toolName: r.name, output: { type: "text" as const, value: fencedOutput(r.output) } })) };
  });
}

function toolSet(tools: ToolSpecWire[]): ToolSet {
  const set: ToolSet = {};
  for (const t of tools) set[t.name] = tool({ description: t.description, inputSchema: jsonSchema(t.parameters as Parameters<typeof jsonSchema>[0]) });
  return set;
}

/**
 * Runs one step: streams text to `onText` and returns the text, the tool calls the model asked for, the usage and
 * the cost. Whatever the window sent is masked again one way first (emails and phone numbers that slipped through
 * become placeholders the server can't reverse).
 */
export async function runAssistantStep(
  model: LanguageModel,
  request: StepRequest,
  opts: { provider: string; modelId: string; onText?: (delta: string) => void; abortSignal?: AbortSignal },
): Promise<AiRunOutcome<StepResult>> {
  const safe = maskOneWay({ messages: request.messages, page: request.page ?? null });
  let text = "";
  const toolCalls: StepResult["toolCalls"] = [];
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let finishReason = "stop";
  let failure: unknown = null;
  try {
    const result = streamText({
      model,
      system: systemPrompt({ page: safe.page, role: request.role ?? null }),
      messages: toModelMessages(safe.messages),
      ...(request.tools.length ? { tools: toolSet(request.tools) } : {}),
      maxOutputTokens: STEP_LIMITS.outputTokens,
      maxRetries: 1,
      ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
    });
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        text += part.text;
        opts.onText?.(part.text);
      } else if (part.type === "tool-call") {
        toolCalls.push({ id: part.toolCallId, name: part.toolName, input: part.input ?? {} });
      } else if (part.type === "finish") {
        usage = usageOf(part.totalUsage);
        finishReason = String(part.finishReason ?? "stop");
      } else if (part.type === "error") {
        failure = part.error;
      }
    }
  } catch (e) {
    failure = e;
  }
  if (failure) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    return { ok: false, reason: `call failed: ${reason}`, usage, failure: "provider_error" };
  }
  const costUsd = stepCostUsd(opts.provider, opts.modelId, usage);
  return { ok: true, usage, output: { text, toolCalls, finishReason, usage, costUsd, provider: opts.provider, model: opts.modelId } };
}

/** The provider family and model id of an AI SDK model ("anthropic.messages" → "anthropic"), for the cost. */
export function modelIdentity(model: LanguageModel): { provider: string; modelId: string } {
  if (typeof model === "string") return { provider: model.includes("/") ? "gateway" : "unknown", modelId: model };
  const m = model as { provider?: string; modelId?: string };
  const p = String(m.provider ?? "unknown").split(".")[0]!;
  return { provider: p === "google" || p === "google-generative-ai" ? "google" : p, modelId: String(m.modelId ?? "unknown") };
}

/** The `call` an accounted run (runAiWith, runAi) gives the model: one assistant step. */
export function assistantCall(request: StepRequest, opts: { onText?: (delta: string) => void; abortSignal?: AbortSignal } = {}) {
  return (model: LanguageModel) => runAssistantStep(model, request, { ...modelIdentity(model), ...opts });
}

/** What the person is told when there is no cloud AI for the assistant (no key, AI off, or no credits). */
export const ASSISTANT_OFF_MESSAGE =
  "The assistant needs cloud AI, and none is available for this workspace yet. An Owner or Admin can add an AI key in Admin › API keys (keys are always entered by a person, never by the assistant).";

/** Who can raise a spending limit, added to the router's own limit message. */
export const LIMIT_WHO = "Only the team's Owner or an Admin can raise it, in Admin › Local AI models.";

/**
 * The team's cloud budget for assistant steps, watched: a step stopped by the monthly or daily spending limit (or by
 * having no budget to hold from) says so plainly, with who can raise it, instead of a generic failure.
 */
export function watchedBudget(inner: CloudBudget | null): { budget: CloudBudget | null; limit: () => CloudLimitError | null } {
  let hit: CloudLimitError | null = null;
  if (!inner) return { budget: null, limit: () => null };
  return {
    budget: {
      async reserve(provider, usd) {
        try {
          return await inner.reserve(provider, usd);
        } catch (e) {
          // A provider's own limit only moves the chain on; the team's limits stop the step.
          if (e instanceof CloudLimitError && e.scope !== "provider") hit = e;
          throw e;
        }
      },
      settle: (h, usd) => inner.settle(h, usd),
      release: (h) => inner.release(h),
    },
    limit: () => hit,
  };
}

const RAISE_IT = "Raise it in Admin › Local AI models.";

/** The panel's words when a team spending limit stopped the step. */
export function assistantLimitMessage(e: CloudLimitError): string {
  if (e.scope === "no_budget") return `${e.message} The assistant needs cloud AI, so it can't answer until then.`;
  const said = e.message.endsWith(RAISE_IT) ? e.message.slice(0, -RAISE_IT.length).trim() : e.message;
  return `${said} The assistant uses cloud AI, so it can't answer until the limit resets or is raised. ${LIMIT_WHO}`;
}
