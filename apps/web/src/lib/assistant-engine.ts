// The assistant's model step for the Mac app's engine
// (apps/mac/src/engine/desktop-api/assistant.ts), which bundles this file from
// its own path, as it does lib/ai-engine-features.ts. No `@/` imports.
export {
  ASSISTANT_OFF_MESSAGE,
  ASSISTANT_TIER,
  assistantCall,
  assistantLimitMessage,
  parseStepRequest,
  watchedBudget,
  type StepAnswer,
  type StepRequest,
  type StepResult,
} from "@climbos/plan/assistant";
export { cloudBudget, type CloudBudget } from "@climbos/plan/ai";
