// Copyright (c) 2026 the Climbos authors. Licensed under AGPL-3.0-or-later.

import type { Issue, Severity } from "./types";

/** Points one issue type costs at most, by severity. */
export const SEVERITY_WEIGHTS: Record<Severity, number> = {
  critical: 8,
  warning: 3,
  notice: 1,
};

/**
 * Site health score, 0 to 100.
 *
 *   score = clamp(0, 100, round(100 - sum over issue types of penalty))
 *   penalty = weight[severity] * (0.5 + 0.5 * share)
 *   share   = min(1, pages affected / pages crawled)
 *
 * Weights are critical 8, warning 3, notice 1. Each issue type found costs at
 * least half its weight (one broken page still matters on a 30-page crawl)
 * and its full weight when every crawled page has it. Issues counted per link
 * (broken links) use the number of distinct pages holding them, so one page
 * with many broken links does not outweigh many pages. An issue with no page
 * (or a crawl with no pages) counts as affecting the whole site.
 */
export function scoreSite(issues: Issue[], pagesCrawled: number): number {
  let penalty = 0;
  for (const issue of issues) {
    const share =
      pagesCrawled > 0 && issue.pages.length > 0
        ? Math.min(1, issue.pages.length / pagesCrawled)
        : 1;
    penalty += SEVERITY_WEIGHTS[issue.severity] * (0.5 + 0.5 * share);
  }
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}
