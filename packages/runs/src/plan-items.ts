// "Make it happen" on growth plan items (the website check's plan, plan_items): which playbook's recipe does each
// item. Items with their own recipe run it; every other item gets fix-what-the-site-check-found, which writes the
// exact changes, page by page, for the owner's web person. No item is left without a run.
//
// The plan's keys come from packages/plan/src (groups.ts ISSUE_GROUPS and build.ts): seo-*, content-*, cro-*,
// local-* and issue-<code> for problems the plan doesn't know yet.

import type { PlanItemFacts } from "./types";

/** The fix brief for everything without a recipe of its own. */
export const BRIEF_PLAYBOOK = "fix-what-the-site-check-found";

/** Plan item key -> the playbook whose recipe does it. Anything not listed gets BRIEF_PLAYBOOK. */
export const PLAN_ITEM_PLAYBOOKS: Readonly<Record<string, string>> = {
  // Broken pages and links: the broken-link list with replacements, contact details and climbOS landing pages.
  "seo-broken-pages": "fix-broken-links-and-contact-details",
  // Titles and descriptions: new titles written for each page (and climbOS landing pages as drafts).
  "seo-titles-descriptions": "rewrite-titles-for-searchers",
  // Speed and layout shift: the slowest page measured on a phone, with the PageSpeed fixes (layout shift included).
  "cro-page-speed": "fix-slowest-mobile-page",
  "cro-layout-shift": "fix-slowest-mobile-page",
  // Google Business Profile: the LocalBusiness structured data, ready to paste, from the confirmed details.
  "local-google-business-profile": "local-search-basics",
};

/** One line under the button: what Make it happen does for an item, by playbook. */
export const PLAYBOOK_PROMISE: Readonly<Record<string, string>> = {
  "fix-broken-links-and-contact-details": "climbOS lists each broken link with a working page to point it to and checks your contact details.",
  "rewrite-titles-for-searchers": "climbOS writes a new title and description for each page, ready to paste.",
  "fix-slowest-mobile-page": "climbOS measures your slowest page on a phone and lists the exact fixes.",
  "local-search-basics": "climbOS builds your business details for Google, ready to paste into your site.",
  [BRIEF_PLAYBOOK]: "climbOS writes the exact change for each page, ready for your web person.",
};

/** The one line for a plan item's button. */
export const planItemPromise = (key: string) => PLAYBOOK_PROMISE[planItemPlaybook(key).playbook] ?? PLAYBOOK_PROMISE[BRIEF_PLAYBOOK]!;

/** What a plan item needs for the mapping: its key, its evidence and its steps. */
export type PlanItemRow = {
  id: string;
  key: string;
  title: string;
  steps?: unknown;
  evidence?: unknown;
};

/** The playbook for a plan item, and whether that is the item's own recipe or the fix brief. */
export function planItemPlaybook(key: string): { playbook: string; kind: "recipe" | "brief" } {
  const own = PLAN_ITEM_PLAYBOOKS[key];
  return own ? { playbook: own, kind: "recipe" } : { playbook: BRIEF_PLAYBOOK, kind: "brief" };
}

const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, max) : []);

/** The facts a plan item gives the planner: the problem codes and pages its evidence names, and its own steps. */
export function planItemFacts(item: PlanItemRow): PlanItemFacts {
  const evidence = Array.isArray(item.evidence) ? (item.evidence as { kind?: unknown; ref?: unknown; pages?: unknown }[]) : [];
  const codes: string[] = [];
  const pages: string[] = [];
  for (const e of evidence) {
    if (e?.kind !== "issue" || typeof e.ref !== "string" || !e.ref) continue;
    if (!codes.includes(e.ref)) codes.push(e.ref);
    for (const p of strings(e.pages, 60)) if (!pages.includes(p)) pages.push(p);
  }
  // An item's evidence lists every page with the problem, except product pages (only those pages): keep the pages
  // only when the item is about some pages, so a newer check still briefs every page with the problem.
  const scoped = item.key === "cro-product-pages";
  return { id: item.id, key: item.key, title: item.title, codes: codes.slice(0, 12), pages: scoped ? pages.slice(0, 60) : [], steps: strings(item.steps, 6) };
}
