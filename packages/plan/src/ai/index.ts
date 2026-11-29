// @climbos/plan/ai: optional wording layer on top of buildPlan.

export { createModel, DEFAULT_MODELS, type Provider, type CreateModelOptions } from "./models";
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
export { checkRewrite, numbersIn, type RewriteCheck } from "./check";
