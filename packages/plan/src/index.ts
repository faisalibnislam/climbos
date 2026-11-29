// @climbos/plan: turns a site audit and business profile into climbOS's
// first growth plan. Numbers come from deterministic code; the optional AI
// layer (@climbos/plan/ai) only rewrites wording and is checked afterwards.

export type {
  Severity,
  Issue,
  SiteAudit,
  PageSpeed,
  BusinessModel,
  BusinessProfile,
  Effort,
  Confidence,
  PlanModule,
  Evidence,
  Impact,
  PlanItem,
  Plan,
  BuildPlanInput,
} from "./types";
export { buildPlan } from "./build";
export { validatePlan, type ValidationContext } from "./validate";
export {
  IMPACT,
  CONFIDENCE_WEIGHT,
  EFFORT_WEIGHT,
  EFFORT_PAGE_LIMITS,
  CREDITS_PER_PAGE,
  PAGESPEED_LIMITS,
  MIN_COVERAGE,
  coverageFactor,
  scoreOf,
} from "./constants";
