// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// One check of a website for the SEO pages and the company page: real
// visitors' Core Web Vitals (crux.ts) and its Common Crawl link rank
// (cc-ranks.ts), each behind its own platform switch (default on), each fact
// with its source and when it was read. The web app and the worker store the
// answers in public.site_metrics, one row per site, source and day, which is
// both the day's cache and the history the trends are drawn from.

import { CruxError, readCrux, type CruxCache } from "./crux";
import type { RankLookup, RankStore } from "./cc-ranks";
import type { CruxRow, RankRow } from "./vitals";

export type { CruxRow, RankRow } from "./vitals";

/**
 * Platform settings. crux and commonCrawl (the archived copy enrichment falls
 * back to) are on unless set false; ranks (Common Crawl's link rank file) is
 * off unless set true, by the Admin control that downloads the file.
 */
export const SITE_METRIC_SETTINGS = { crux: "source_chrome_ux_report", commonCrawl: "source_common_crawl", ranks: "source_common_crawl_ranks" } as const;
export type SiteMetricFlags = { crux: boolean; commonCrawl: boolean; ranks: boolean };


export type SiteCheck = {
  domain: string;
  /** Null when the source is off or has no key; an error line when it failed. */
  crux: { ok: true; row: CruxRow } | { ok: false; error: string } | null;
  /** The rank (or null for a site not in the graph) when the rank file is downloaded and switched on; null otherwise. */
  rank: { ok: true; row: RankRow } | null;
};

export type SiteCheckDeps = {
  flags: SiteMetricFlags;
  /** A Google API key for CrUX (the "crux" key, else the PageSpeed one); null leaves CrUX out. */
  cruxKey: string | null;
  rankStore: RankStore | null;
  cache?: CruxCache | null;
  fetch?: typeof fetch;
  /** More pages on the site for CrUX (the home page is always read). */
  keyUrls?: string[];
  /** Leave a source out (it was read today already). */
  skip?: { crux?: boolean; rank?: boolean };
  now?: () => number;
};

/** "acme.com" from a URL or a bare domain; null when it isn't one. */
export function siteDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  try {
    const host = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "").replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && host.length <= 253 ? host : null;
  } catch {
    return null;
  }
}

/** Both sources for one site, side by side. Never throws. */
export async function checkSite(site: string, deps: SiteCheckDeps): Promise<SiteCheck> {
  const domain = siteDomain(site);
  if (!domain) return { domain: site, crux: { ok: false, error: "That isn't a website address." }, rank: null };
  const now = deps.now ?? Date.now;
  const cruxRun: Promise<SiteCheck["crux"]> =
    deps.flags.crux && deps.cruxKey && !deps.skip?.crux
      ? readCrux(/^https?:\/\//i.test(site.trim()) ? site.trim() : domain, { apiKey: deps.cruxKey, cache: deps.cache ?? null, fetch: deps.fetch, keyUrls: deps.keyUrls, now })
          .then((row) => ({ ok: true as const, row }))
          .catch((e: unknown) => ({ ok: false as const, error: e instanceof CruxError || e instanceof Error ? e.message.slice(0, 200) : "The Chrome UX Report didn't answer." }))
      : Promise.resolve(null);
  const rankRun: Promise<SiteCheck["rank"]> =
    deps.flags.ranks && deps.rankStore?.enabled && !deps.skip?.rank
      ? deps.rankStore
          .lookup(domain)
          .then((r: RankLookup): SiteCheck["rank"] => {
            // Without the downloaded file there's simply no rank; a lookup never starts a download.
            if (r.state === "ready") return { ok: true, row: { source: "Common Crawl", release: r.rank?.release ?? "", level: r.rank?.level ?? deps.rankStore!.level, rank: r.rank, fetchedAt: new Date(now()).toISOString() } };
            return null;
          })
          .catch(() => null)
      : Promise.resolve(null);
  const [crux, rank] = await Promise.all([cruxRun, rankRun]);
  return { domain, crux, rank };
}

export { describeRank } from "./vitals";
