// @climbos/plan/ai: optional AI layer on top of buildPlan. Numbers always come
// from code; every model output is checked by code before anyone sees it.

export { createModel, modelIdFor, DEFAULT_MODELS, type Provider, type ModelTier, type CreateModelOptions, type LanguageModel } from "./models";
export {
  explainPlan,
  applyExplanation,
  explanationSchema,
  MAX_INTRO_CHARS,
  MAX_INTRO_SENTENCES,
  MAX_WHY_CHARS,
  type Explanation,
  type ExplainResult,
  type ExplainOptions,
} from "./explain";
export { howToDo, applyHowTo, howToSchema, MAX_HOWTO_STEPS, MIN_HOWTO_STEPS, MAX_HOWTO_STEP_CHARS, type HowToItem, type HowToResult } from "./howto";
export { summariseWithModel, type SummariseOptions, type SummariseResult } from "./summarise";
export {
  buildBrief,
  writeNarrative,
  applyNarrative,
  weekOf,
  narrativeSchema,
  MAX_BRIEF_POINTS,
  MAX_BRIEF_POINT_CHARS,
  type Brief,
  type BriefAction,
  type BriefFact,
  type BriefInput,
  type BriefModule,
  type BriefPoint,
  type NarrativeResult,
} from "./brief";
export { checkRewrite, numbersIn, type RewriteCheck } from "./check";
export { fenceData, usageOf, addUsage, type TokenUsage } from "./data";
