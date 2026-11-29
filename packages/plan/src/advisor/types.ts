// Ask climbOS: shared types for the advisor (a customer describes a business
// problem; climbOS answers with recommendations built from their own numbers
// and a library of playbooks).

import type { BusinessModel } from "../types";

/** Where in the customer's funnel the problem sits. */
export type FunnelStage = "traffic" | "conversion" | "retention" | "pricing" | "pipeline" | "reputation";

export const FUNNEL_STAGES: readonly FunnelStage[] = ["traffic", "conversion", "retention", "pricing", "pipeline", "reputation"];

export const STAGE_LABELS: Record<FunnelStage, string> = {
  traffic: "Getting found",
  conversion: "Turning visits into customers",
  retention: "Follow-up and repeat customers",
  pricing: "Prices and order value",
  pipeline: "Sales pipeline",
  reputation: "Reviews and reputation",
};

/** A climbOS area where the owner acts on a recommendation (path under /app/[slug]). */
export type AdvisorModule =
  | "plan"
  | "leads"
  | "journeys"
  | "pages"
  | "calendar"
  | "experiments"
  | "insights"
  | "measure"
  | "money"
  | "ads"
  | "partners"
  | "settings";

export const MODULE_PATHS: Record<AdvisorModule, { path: string; label: string }> = {
  plan: { path: "plan", label: "Growth plan" },
  leads: { path: "leads", label: "Leads" },
  journeys: { path: "journeys", label: "Journeys" },
  pages: { path: "pages", label: "Landing pages" },
  calendar: { path: "calendar", label: "Content" },
  experiments: { path: "experiments", label: "Experiments" },
  insights: { path: "insights", label: "Customer insights" },
  measure: { path: "measure", label: "Measure" },
  money: { path: "money", label: "Money" },
  ads: { path: "ads", label: "Ads" },
  partners: { path: "partners", label: "Partners" },
  settings: { path: "settings", label: "Business profile" },
};

export type Effort = "small" | "medium" | "large";
export type Impact = "high" | "medium" | "low";

/**
 * One tested how-to. Playbooks are written by the climbOS team (never by the
 * model) and are the only source of advice the model may draw on besides the
 * customer's own facts.
 */
export type Playbook = {
  /** Stable kebab-case id, e.g. "speed-up-mobile-booking-page". Never reuse or rename. */
  key: string;
  /** Short imperative title, under 70 characters. */
  title: string;
  stage: FunnelStage;
  /** Business models it suits; "other" means any kind of business. */
  industries: BusinessModel[];
  /** Words an owner might use when describing this problem (lowercase, no punctuation). */
  keywords: string[];
  /** One or two sentences: what to do and why it works. No statistics or promises. */
  summary: string;
  /** Three to six concrete steps, each starting with a verb, naming where in climbOS (or the tool) to do it. */
  steps: string[];
  /** Where in climbOS the owner acts. */
  module: AdvisorModule;
  effort: Effort;
  /** True when doing it sends messages to customers or spends money (climbOS then asks for approval first). */
  needsApproval: boolean;
  /** Metric names from daily facts that make this playbook relevant when they fall (e.g. "search_clicks", "orders"). */
  signals?: string[];
};
