// Time limits for a site audit that runs inline, in the web function, when the
// worker is off (app/audit-actions.ts). The function that runs it (the plan
// pages' server action) may run for INLINE_AUDIT_MAX_DURATION_S, so every
// step must give up in time to record "failed" instead of being killed and
// leaving the audit "running" with a spinner (code audit A34; the owner chose
// capping PageSpeed over a longer function, O7). The crawl and PageSpeed run
// side by side; what's left covers building and saving the plan.

/** Must match `maxDuration` in app/app/[slug]/plan/page.tsx and plan/[itemId]/page.tsx. */
export const INLINE_AUDIT_MAX_DURATION_S = 60;
/** The crawl stops starting new pages after this. */
export const INLINE_CRAWL_BUDGET_MS = 40_000;
/** PageSpeed gives up after this inline; the audit then goes on without speed numbers. The worker allows 90 s. */
export const INLINE_PAGESPEED_TIMEOUT_MS = 15_000;
