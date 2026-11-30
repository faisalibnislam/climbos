// Safe limits for one run. Every recipe's schema clamps to these, whatever the
// owner types or the model suggests.

export const LIMITS = {
  /** Businesses found by Find in one run. */
  found: 200,
  /** Results asked of one search (the worker's own cap). */
  perSearch: 60,
  /** Kinds of business, and places, per run. */
  kinds: 5,
  places: 5,
  /** Companies kept on a list. */
  keep: 100,
  /** Companies enriched. */
  enrich: 50,
  /** Pipeline cards added. */
  pipeline: 50,
  /** Emails drafted (one batch approval). */
  emails: 25,
  /** Stalled deals reviewed. */
  deals: 50,
  /** Clients checked in with. */
  clients: 25,
  /** Partners created. */
  partners: 15,
  /** Characters in a name the owner or model gives. */
  name: 80,
  /** Characters in an email angle. */
  angle: 300,
} as const;

/** Credits per AI-drafted email (ai_feature_cost('playbook_draft')). */
export const DRAFT_CREDITS = 1;
/** Credits to plan a run with AI (ai_feature_cost('playbook_plan')), charged when planning. */
export const PLAN_CREDITS = 1;

/** Rough seconds per unit, for the preview's time estimate. */
export const SECONDS = {
  search: 15,
  enrichEach: 25,
  enrichParallel: 3,
  draftEach: 6,
  draftParallel: 3,
  write: 2,
} as const;

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number.isFinite(n) ? n : min)));
