// Every number the planner uses lives here, with the assumption behind it.
// Ranges are deliberately conservative: they are what a small site can
// expect if the fix is done well, not the best case from a case study.
// Until real traffic or sales data is connected every figure is an estimate.

import type { Confidence, Effort } from "./types";

/** A base impact range, as a percentage change, if the fix covered every page on the site. */
export type ImpactRange = { low: number; high: number };

/**
 * Base impact per action group, at full coverage (every crawled page affected).
 * The planner scales these down by the share of pages affected (see coverageFactor).
 */
export const IMPACT = {
  /** Pages that fail to load lose all their search visits and break links into them.
   *  Recovering them typically wins back a small share of total visits. */
  brokenPages: { low: 2, high: 8 },
  /** Rewritten titles and descriptions mainly lift click-through from search results.
   *  Published tests report 5–20% CTR gains on the pages changed; we assume 3–10%. */
  titles: { low: 3, high: 10 },
  /** Pages hidden from Google (noindex, conflicting canonicals) get no search visits.
   *  Often intentional, so the range is wide and confidence is low. */
  indexing: { low: 1, high: 10 },
  /** Headings help search engines and readers understand a page; the effect is small. */
  headings: { low: 0.5, high: 2 },
  /** Alt text adds a little image-search traffic and helps screen-reader users. */
  altText: { low: 0.5, high: 2 },
  /** Linking pages together helps search engines find and rank them. */
  internalLinks: { low: 1, high: 4 },
  /** Thin or duplicated pages rarely rank; adding useful, original text helps them compete. */
  content: { low: 2, high: 8 },
  /** Shorter redirect chains save load time and keep link value; the effect is small. */
  redirects: { low: 0.5, high: 2 },
  /** Faster pages convert better. Industry studies report about 1–8% more conversions
   *  per 0.1–1 s saved; we assume 1–4% for a site that fails the speed checks. */
  speed: { low: 1, high: 4 },
  /** Pages that jump while loading cause mis-taps and lost trust. */
  layoutShift: { low: 0.5, high: 2 },
  /** A complete Google Business Profile (hours, photos, services, categories) gets more
   *  calls and direction requests. Google's own claims are much higher; we assume 3–10%. */
  businessProfile: { low: 3, high: 10 },
  /** Better product pages (photos with descriptions, fuller text) lift add-to-cart rate. */
  productPages: { low: 1, high: 5 },
  /** Issue codes the planner doesn't know yet: small, low-confidence default. */
  unknown: { low: 0.5, high: 2 },
} as const satisfies Record<string, ImpactRange>;

/** Smallest coverage share used, so a fix on one page of a big site still shows a small effect. */
export const MIN_COVERAGE = 0.1;

/**
 * Share of the site an action touches, between MIN_COVERAGE and 1.
 * Linear on purpose: fixing 10% of pages is assumed to give about 10% of the full effect.
 */
export function coverageFactor(affectedPages: number, sitePages: number): number {
  const share = affectedPages / Math.max(sitePages, 1);
  return Math.min(1, Math.max(MIN_COVERAGE, share));
}

/** How much a range is trusted when ranking. Low confidence items need a much bigger impact to rank first. */
export const CONFIDENCE_WEIGHT: Record<Confidence, number> = { high: 1, medium: 0.7, low: 0.4 };

/** Rough relative cost of the work. A high-effort item has to be four times as valuable as a low one. */
export const EFFORT_WEIGHT: Record<Effort, number> = { low: 1, medium: 2, high: 4 };

/** Page-count thresholds for fixes done page by page: up to 5 pages is low effort, up to 20 medium. */
export const EFFORT_PAGE_LIMITS = { low: 5, medium: 20 } as const;

/**
 * Credits Climbos charges to draft the fix with AI, per affected page.
 * Zero means the owner does it by hand with our steps (no AI cost).
 */
export const CREDITS_PER_PAGE = {
  titles: 1,
  content: 3,
  altText: 1,
  productPages: 2,
} as const;

/** Core Web Vitals "good" thresholds (web.dev) and the Lighthouse score below which a site is called slow. */
export const PAGESPEED_LIMITS = {
  lcpMs: 2500,
  cls: 0.1,
  inpMs: 200,
  performance: 50,
} as const;

/** Paths that usually mean a product page on a store. */
export const PRODUCT_PATH = /\/(products?|shop|store|item|p)\/[^/]+/i;

/**
 * Ranking score. Profit-first: impact ranges are expressed as the change in
 * sales, enquiries or visits that lead to them, and the score favours sure,
 * cheap wins over big uncertain projects.
 *
 *   score = midpoint(low, high) × CONFIDENCE_WEIGHT ÷ EFFORT_WEIGHT
 *
 * Rounded to two decimals. Ties are broken by module (money-closest first:
 * cro, leads, local, seo, content) and then by key, so order is stable.
 */
export function scoreOf(low: number, high: number, confidence: Confidence, effort: Effort): number {
  const mid = (low + high) / 2;
  return round2((mid * CONFIDENCE_WEIGHT[confidence]) / EFFORT_WEIGHT[effort]);
}

export const MODULE_ORDER = ["cro", "leads", "local", "seo", "content"] as const;

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
