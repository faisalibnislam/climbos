// The AI tasks the Mac app's engine runs for the desktop window
// (POST /__climbos/ai/run, apps/mac/src/engine/desktop-api/ai.ts).
//
// The window can't hold the AI keys, so a desktop action gathers its input
// with the signed-in person's own client (row-level security, as the server
// action does) and sends it here by task name (the window side is
// lib/ai-run-desktop.ts, runAiTask). Each task's `call` is the same model call
// and the same checks as the server action's closure in ai-actions.ts,
// advisor-actions.ts and lib/runs.ts (aiFiller); the accounting (key choice,
// credits, caps, refunds) is runAiWith in @climbos/plan/ai, as on the web and
// the worker.
//
// No `@/` imports and nothing server-only: the engine bundles this file from
// its own path.

import type { BusinessProfile, Plan } from "@climbos/plan";
import { explainPlan, howToDo, summariseWithModel, writeNarrative, type AiRunOutcome, type Brief, type BriefPoint, type HowToItem, type LanguageModel } from "@climbos/plan/ai";
import { adviseOwner, type AdvisorAnswer, type AdvisorInput } from "@climbos/plan/advisor";
import { recipeFor, type PlanData, type PlanFacts } from "@climbos/runs";
import { fillPlan } from "@climbos/runs/ai";
import { AI_FEATURES, failureMessage, providerFailed, type AiFeature } from "./ai-features";

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

/** What each task takes from the window (`target` is what the run is about, as runAi's target) and gives back. */
export type AiEngineTasks = {
  /** "Explain this plan": friendlier wording for the plan's intro and each item's why. */
  plan_explain: { input: { target: string; plan: Plan; profile: BusinessProfile }; output: { summary: string | null; items: Record<string, string> } };
  /** "How do I do this?" for one plan item. */
  plan_howto: { input: { target: string; item: HowToItem; profile: BusinessProfile }; output: { steps: string[] } };
  /** "Summarise themes" on Customer insights: summaryPrompt's prompt and summaryStats' trusted numbers. */
  insights_themes: { input: { target: string; prompt: string; allowedSource: string; maxChars: number; maxSentences: number }; output: { text: string } };
  /** The strategist's weekly brief: buildBrief's facts; the model writes cited points. */
  strategist_brief: { input: { target: string; brief: Brief; business: string | null; goal: string | null }; output: { brief: Brief; points: BriefPoint[] } };
  /** Ask climbOS: a new question. Answers with runId (save_advisor_answer stores the answer against the run). */
  advisor_ask: { input: { target: string; advisor: AdvisorInput }; output: { answer: AdvisorAnswer } };
  /** Ask climbOS: answers to its follow-up questions. Answers with runId. */
  advisor_refine: { input: { target: string; advisor: AdvisorInput }; output: { answer: AdvisorAnswer } };
  /** Make it happen's planner: fills a recipe's planner settings from the workspace's facts. */
  playbook_plan: { input: { target: string; recipe: string; defaults: unknown; facts: PlanFacts }; output: { answer: unknown } };
};

export type AiEngineTask = keyof AiEngineTasks;

/** POST /__climbos/ai/run */
export type AiRunRequest<T extends AiEngineTask = AiEngineTask> = { workspaceId: string; task: T; input: AiEngineTasks[T]["input"] };

/** Its answer: the checked output and the recorded run's id, or `error` in the owner's words. */
export type AiRunResponse<T extends AiEngineTask = AiEngineTask> = { output: AiEngineTasks[T]["output"]; runId: string } | { error: string };

/** POST /__climbos/ai/status { workspaceId }: what lib/ai's aiStatus answers on the server, plus `available`. */
export type AiEngineStatus = {
  available: boolean;
  access:
    | { kind: "own"; provider: "anthropic" | "openai" | "google"; connectionId: string; last4: string | null; label: string }
    | { kind: "included"; provider: "anthropic" | "openai" | "gateway" }
    | { kind: "off" };
  usedToday: number;
  cap: number;
  balance: number;
  /** Features this Mac answers with a local model now (free; no key or credits needed). */
  localFeatures?: string[];
};

/** GET /__climbos/ai/status: whether this Mac has a platform AI key (a workspace's own key needs the POST form). */
export type AiEnginePlatformStatus = { available: boolean; access: { kind: "included"; provider: "anthropic" | "openai" | "gateway" } | { kind: "off" } };

// ---------------------------------------------------------------------------
// The messages lib/ai.ts shows (kept the same, word for word)
// ---------------------------------------------------------------------------

export const AI_OFF_MESSAGE = "AI features are coming soon for your workspace.";
export const AI_UNAVAILABLE_MESSAGE = "AI isn't available right now. Please try again later.";
export const AI_NOT_SAVED_MESSAGE = "Something went wrong while saving that AI run, so nothing changed. Please try again in a few minutes.";

/** start_ai_run's refusals (by the hint it raises), in the owner's words. */
export function startErrorMessage(error: { hint?: string | null; message: string } | null): string {
  if (error?.hint === "daily_cap") return "Today's AI limit for this workspace is used up. It resets at midnight UTC.";
  if (error?.hint === "failed_cap") return "Too many AI runs failed in this workspace today, so AI is paused until midnight UTC.";
  if (error?.hint === "insufficient_credits") return error.message;
  return "We couldn't start that. Please try again.";
}

export const messagesFor = (feature: AiFeature) => ({
  off: AI_OFF_MESSAGE,
  unavailable: AI_UNAVAILABLE_MESSAGE,
  notSaved: AI_NOT_SAVED_MESSAGE,
  failure: (ownKey: boolean, providerError: boolean, refunded: number) => failureMessage(ownKey, providerError, AI_FEATURES[feature].credits, refunded),
});

// ---------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------

type Usage = { inputTokens: number; outputTokens: number };
const failed = (reason: string, usage: Usage) => ({ ok: false as const, reason, usage, failure: providerFailed(reason) ? ("provider_error" as const) : ("rejected" as const) });

type Calls = { [T in AiEngineTask]: (input: AiEngineTasks[T]["input"], model: LanguageModel) => Promise<AiRunOutcome<AiEngineTasks[T]["output"]>> };

async function advise({ advisor }: { advisor: AdvisorInput }, model: LanguageModel): Promise<AiRunOutcome<{ answer: AdvisorAnswer }>> {
  const answer = await adviseOwner(advisor, model);
  if (!answer.usedAi) return failed(answer.rejected.map((r) => `${r.target}: ${r.reasons.join("; ")}`).join(" | ") || "no recommendation passed the checks", answer.usage);
  return { ok: true, usage: answer.usage, output: { answer } };
}

export const AI_ENGINE_CALLS: Calls = {
  async plan_explain({ plan, profile }, model) {
    const r = await explainPlan(plan, profile, model);
    if (!r.usedAi) return failed(r.rejected.map((x) => `${x.target}: ${x.reasons.join("; ")}`).join(" | ") || "no rewrites passed", r.usage);
    const accepted = new Set(r.accepted);
    return {
      ok: true,
      usage: r.usage,
      output: {
        summary: accepted.has("summary") ? r.plan.summary : null,
        items: Object.fromEntries(r.plan.items.filter((i) => accepted.has(i.key)).map((i) => [i.key, i.why])),
      },
    };
  },
  async plan_howto({ item, profile }, model) {
    const r = await howToDo(item, profile, model);
    if (r.usedAi) return { ok: true, output: { steps: r.steps }, usage: r.usage };
    return failed(r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no steps passed", r.usage);
  },
  async insights_themes({ prompt, allowedSource, maxChars, maxSentences }, model) {
    // Only the theme statistics (allowedSource) are trusted numbers; quotes are customer words. Limits never above the server's.
    const r = await summariseWithModel(model, { prompt, allowedSource, maxChars: Math.min(Number(maxChars) || 900, 900), maxSentences: Math.min(Number(maxSentences) || 5, 5) });
    if (r.text) return { ok: true, output: { text: r.text }, usage: r.usage };
    return failed(r.reasons.join("; "), r.usage);
  },
  async strategist_brief({ brief, business, goal }, model) {
    const r = await writeNarrative(brief, { business, goal }, model);
    if (r.points.length) return { ok: true, output: { brief, points: r.points }, usage: r.usage };
    return failed(r.rejected.map((x) => x.reasons.join("; ")).join(" | ") || "no points passed", r.usage);
  },
  advisor_ask: advise,
  advisor_refine: advise,
  async playbook_plan({ recipe, defaults, facts }, model) {
    // The recipe's planner spec (its schema can't travel as JSON) comes from the shared recipe list.
    const spec = recipeFor(recipe)?.planner;
    if (!spec) return failed("this recipe has no planner", { inputTokens: 0, outputTokens: 0 });
    // The planner's prompt reads only the facts (plannerFacts); the read-only lookups stay in the window.
    const r = await fillPlan(spec, defaults, { facts, data: {} as PlanData, now: new Date() }, model);
    if (r.answer === null) return failed(r.reason ?? "no answer", r.usage);
    return { ok: true, output: { answer: r.answer }, usage: r.usage };
  },
};

// For the engine, which bundles this file but doesn't depend on @climbos/plan itself.
export { runAiWith, type CreateModelOptions, type LanguageModel } from "@climbos/plan/ai";

export const isAiEngineTask = (t: unknown): t is AiEngineTask => typeof t === "string" && Object.hasOwn(AI_ENGINE_CALLS, t);
