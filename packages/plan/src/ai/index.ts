// @climbos/plan/ai: optional AI layer on top of buildPlan. Numbers always come
// from code; every model output is checked by code before anyone sees it.

export { createModel, modelIdFor, DEFAULT_MODELS, type Provider, type ModelTier, type CreateModelOptions, type LanguageModel } from "./models";
export {
  explainPlan,
  applyExplanation,
  explainInput,
  explanationSchema,
  MAX_INTRO_CHARS,
  MAX_INTRO_SENTENCES,
  MAX_WHY_CHARS,
  type Explanation,
  type ExplainResult,
  type ExplainOptions,
} from "./explain";
export { howToDo, applyHowTo, howToInput, howToSchema, MAX_HOWTO_STEPS, MIN_HOWTO_STEPS, MAX_HOWTO_STEP_CHARS, type HowToItem, type HowToResult } from "./howto";
export { summariseWithModel, type SummariseOptions, type SummariseResult } from "./summarise";
export {
  buildBrief,
  writeNarrative,
  applyNarrative,
  renderPoint,
  weekOf,
  narrativeSchema,
  MAX_BRIEF_POINTS,
  MAX_BRIEF_POINT_CHARS,
  MAX_FACTS_PER_POINT,
  type NarrativeChoice,
  type Brief,
  type BriefAction,
  type BriefFact,
  type BriefInput,
  type BriefModule,
  type BriefPoint,
  type NarrativeResult,
} from "./brief";
export {
  checkRewrite,
  numbersIn,
  quantitiesIn,
  inventedQuantities,
  actionSafety,
  actionProblems,
  injectionEcho,
  sentences,
  itemWords,
  APPROVAL_NOTE,
  type RewriteCheck,
  type SafetyContext,
  type SafetyResult,
  type Quantity,
  type Unit,
} from "./check";
export { fenceData, looksLikeInjection, screenUntrusted, usageOf, addUsage, type TokenUsage } from "./data";
export { runAiWith, type AiKeyChoice, type AiRunMessages, type AiRunPorts, type RunOutcome as AiRunOutcome, type RunResult as AiRunResult } from "./run";
export { NO_CLOUD_MESSAGE } from "./run";
export * from "./local";
export * from "./cloud";
export * from "./prices";
