// @climbos/plan/assistant: the parts of the climbOS assistant every runtime
// shares (the window's loop, the Mac engine's and the web app's step
// endpoints): masking, the prompt, one model step, the types and the cost.

export { Masker, maskOneWay, holdsContactDetails, looksLikePhone, PLACEHOLDER, type MaskKind } from "./mask";
export { ASSISTANT_SYSTEM, REMOVED_INSTRUCTION, systemPrompt, screenDeep, toolResultText } from "./prompt";
export { ASSISTANT_OFF_MESSAGE, LIMIT_WHO, STEP_LIMITS, assistantCall, assistantLimitMessage, modelIdentity, parseStepRequest, runAssistantStep, toModelMessages, watchedBudget } from "./step";
export { stepCostUsd, formatUsd } from "./cost";
export {
  CONFIRM_CLASSES,
  CONFIRM_LABEL,
  roleAllows,
  type AssistantRole,
  type ConfirmClass,
  type StepAnswer,
  type StepReplay,
  type StepRequest,
  type StepResult,
  type ToolCallWire,
  type ToolSpecWire,
  type WireMessage,
} from "./types";

/** The model tier the assistant always uses: the cheapest (Haiku, GPT mini, Gemini Flash-Lite). */
export const ASSISTANT_TIER = "rewrite" as const;
