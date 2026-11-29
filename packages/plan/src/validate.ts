// validatePlan: checks a plan before an owner sees it. Every item must cite
// evidence that really exists, ranges must make sense, and the order must
// match the scores. Used on buildPlan output and after any AI rewrite.

import type { BusinessProfile, PageSpeed, Plan, SiteAudit } from "./types";

const PAGESPEED_FIELDS = ["performance", "seo", "lcpMs", "cls", "inpMs"] as const;
const PROFILE_FIELDS = ["websiteUrl", "businessModel", "offerings", "customers", "locations", "channels", "goal"] as const;

export type ValidationContext = {
  /** When given, pagespeed evidence must point at a measured (non-null) field. */
  pageSpeed?: PageSpeed | null;
  /** When given, profile evidence must point at a field the owner filled in. */
  profile?: BusinessProfile | null;
};

export function validatePlan(
  plan: Plan,
  audit: SiteAudit,
  context: ValidationContext = {},
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const issuePages = new Map<string, Set<string>>();
  for (const issue of audit.issues) {
    const set = issuePages.get(issue.code) ?? new Set<string>();
    issue.pages.forEach((p) => set.add(p));
    issuePages.set(issue.code, set);
  }

  if (!plan.summary.trim()) problems.push("summary is empty");
  if (Number.isNaN(Date.parse(plan.generatedAt))) problems.push("generatedAt is not a date");

  const keys = new Set<string>();
  plan.items.forEach((item, index) => {
    const at = `item ${index} (${item.key})`;
    if (keys.has(item.key)) problems.push(`${at}: duplicate key`);
    keys.add(item.key);

    if (!item.title.trim()) problems.push(`${at}: empty title`);
    if (!item.why.trim()) problems.push(`${at}: empty why`);
    if (item.steps.length === 0) problems.push(`${at}: no steps`);

    const { low, high } = item.impact;
    if (!Number.isFinite(low) || !Number.isFinite(high)) problems.push(`${at}: impact is not a number`);
    if (low < 0) problems.push(`${at}: impact low is negative`);
    if (low > high) problems.push(`${at}: impact low ${low} is above high ${high}`);
    if (!Number.isFinite(item.score)) problems.push(`${at}: score is not a number`);
    if (!Number.isInteger(item.costCredits) || item.costCredits < 0) problems.push(`${at}: bad costCredits`);

    if (item.evidence.length === 0) problems.push(`${at}: cites no evidence`);
    for (const ev of item.evidence) {
      if (ev.kind === "issue") {
        const pages = issuePages.get(ev.ref);
        if (!pages) {
          problems.push(`${at}: evidence issue "${ev.ref}" is not in the audit`);
          continue;
        }
        for (const p of ev.pages ?? []) {
          if (!pages.has(p)) problems.push(`${at}: page ${p} is not listed for issue "${ev.ref}"`);
        }
      } else if (ev.kind === "pagespeed") {
        if (!(PAGESPEED_FIELDS as readonly string[]).includes(ev.ref)) {
          problems.push(`${at}: unknown PageSpeed field "${ev.ref}"`);
        } else if (context.pageSpeed !== undefined) {
          const value = context.pageSpeed?.[ev.ref as (typeof PAGESPEED_FIELDS)[number]];
          if (value == null) problems.push(`${at}: PageSpeed field "${ev.ref}" was not measured`);
        }
      } else if (ev.kind === "profile") {
        if (!(PROFILE_FIELDS as readonly string[]).includes(ev.ref)) {
          problems.push(`${at}: unknown profile field "${ev.ref}"`);
        } else if (context.profile !== undefined) {
          const value = context.profile?.[ev.ref as (typeof PROFILE_FIELDS)[number]];
          const filled = Array.isArray(value) ? value.length > 0 : value != null && String(value).trim() !== "";
          if (!filled) problems.push(`${at}: profile field "${ev.ref}" is empty`);
        }
      } else {
        problems.push(`${at}: unknown evidence kind`);
      }
    }

    const prev = plan.items[index - 1];
    if (prev && prev.score < item.score) problems.push(`${at}: not sorted by score`);
  });

  return { ok: problems.length === 0, problems };
}
