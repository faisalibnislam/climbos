// The AI features the Mac app's engine runs for the desktop window
// (POST /__climbos/ai/run, apps/mac/src/engine/desktop-api/ai.ts).
//
// The window can't hold the AI keys, so a desktop action gathers its input
// with the signed-in person's own client (row-level security, as the server
// action does), sends it here by feature name, and gets the checked output
// back. Each feature's `call` is the same model call and the same checks as
// the server action's closure in ai-actions.ts, advisor-actions.ts and
// lib/runs.ts (aiFiller); the accounting (key choice, credits, caps,
// refunds) is runAiWith in @climbos/plan/ai, as on the web and the worker.
//
// No `@/` imports and nothing server-only: the engine bundles this file from
// its own path, and the window imports its types.

import type { BusinessProfile, Plan } from "@climbos/plan";
import { explainPlan, howToDo, summariseWithModel, writeNarrative, type AiRunOutcome, type Brief, type BriefPoint, type HowToItem, type LanguageModel } from "@climbos/plan/ai";
import { adviseOwner, type AdvisorAnswer, type AdvisorInput } from "@climbos/plan/advisor";
import { summaryPrompt, summaryStats, type SummaryContext, type Theme } from "@climbos/insights";
import { recipeFor, type PlanData, type PlanFacts } from "@climbos/runs";
import { fillPlan } from "@climbos/runs/ai";
import { AI_FEATURES, failureMessage, providerFailed, type AiFeature } from "./ai-features";

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

/** What each feature takes from the window and gives back. */
export type AiEngineFeatures = {
  /** "Explain this plan": friendlier wording for the plan's intro and each item's why. */
  plan_explain: { input: { plan: Plan; profile: BusinessProfile }; output: { summary: string | null; items: Record<string, string> } };
  /** "How do I do this?" for one plan item. */
  plan_howto: { input: { item: HowToItem; profile: BusinessProfile }; output: { steps: string[] } };
  /** "Summarise themes" on Customer insights: the themes analyseFeedback found and their numbers. */
  insights_themes: { input: { themes: Theme[]; context: SummaryContext }; output: { text: string } };
  /** The strategist's weekly brief: buildBrief's facts; the model writes cited points. */
  strategist_brief: { input: { brief: Brief; business: string | null; goal: string | null }; output: { brief: Brief; points: BriefPoint[] } };
  /** Ask climbOS: a new question. */
  advisor_ask: { input: AdvisorInput; output: { answer: AdvisorAnswer } };
  /** Ask climbOS: answers to its follow-up questions. */
  advisor_refine: { input: AdvisorInput; output: { answer: AdvisorAnswer } };
  /** Make it happen's planner: fills a recipe's planner settings from the workspace's facts. */
  playbook_plan: { input: { recipe: string; defaults: unknown; facts: PlanFacts }; output: { answer: unknown } };
};

export type AiEngineFeature = keyof AiEngineFeatures;

/** POST /__climbos/ai/run */
export type AiRunRequest<F extends AiEngineFeature = AiEngineFeature> = {
  feature: F;
  workspaceId: string;
  /** What the run is about (an audit, a plan item, a week, a hash), as the server action records it; null for none. */
  target: string | null;
  input: AiEngineFeatures[F]["input"];
};

/** Its answer (always HTTP 200 once the request is valid; `error` is in the owner's words). */
export type AiRunResponse<F extends AiEngineFeature = AiEngineFeature> = { ok: true; output: AiEngineFeatures[F]["output"]; runId: string } | { ok: false; error: string };

/** GET /__climbos/ai/status?ws=<workspace id>: what lib/ai's aiStatus answers on the server. */
export type AiEngineStatus = {
  access:
    | { kind: "own"; provider: "anthropic" | "openai"; connectionId: string; last4: string | null; label: string }
    | { kind: "included"; provider: "anthropic" | "openai" | "gateway" }
    | { kind: "off" };
  usedToday: number;
  cap: number;
  balance: number;
};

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

type Calls = { [F in AiEngineFeature]: (input: AiEngineFeatures[F]["input"], model: LanguageModel) => Promise<AiRunOutcome<AiEngineFeatures[F]["output"]>> };

async function advise(input: AdvisorInput, model: LanguageModel): Promise<AiRunOutcome<{ answer: AdvisorAnswer }>> {
  const answer = await adviseOwner(input, model);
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
  async insights_themes({ themes, context }, model) {
    // Only the theme statistics are trusted numbers; quotes are customer words.
    const r = await summariseWithModel(model, { prompt: summaryPrompt(themes, context), allowedSource: summaryStats(themes, context), maxChars: 900, maxSentences: 5 });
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

export const isAiEngineFeature = (f: unknown): f is AiEngineFeature => typeof f === "string" && Object.hasOwn(AI_ENGINE_CALLS, f);
