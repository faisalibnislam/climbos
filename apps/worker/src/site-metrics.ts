// Real visitors' Core Web Vitals and Common Crawl on the worker (plan stage
// 2c, items 6 and 7): the two platform switches, the Google key for the
// Chrome UX Report, and public.site_metrics, where each day's reading of a
// site is kept (migration 20261201130000_site_metrics.sql).

import { COMMON_CRAWL_SETTING } from "@climbos/leads";
import { checkSite, sharedRankStore, SITE_METRIC_SETTINGS, siteDomain, type RankStore, type SiteCheck, type SiteMetricFlags } from "@climbos/seo";
import type { Queryable } from "./db";
import { platformSecret } from "./platform-keys";

/** Both switches (a false platform setting turns its source off; missing means on). */
export async function loadSiteMetricFlags(q: Queryable): Promise<SiteMetricFlags> {
  const keys = [SITE_METRIC_SETTINGS.crux, SITE_METRIC_SETTINGS.commonCrawl];
  const rows = (await q.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key = any($1::text[])", [keys])).rows;
  const off = new Set(rows.filter((r) => r.value === false).map((r) => r.key));
  return { crux: !off.has(SITE_METRIC_SETTINGS.crux), commonCrawl: !off.has(COMMON_CRAWL_SETTING) };
}

/** The Google key for CrUX: Admin › API keys "crux", else "pagespeed", else CRUX_API_KEY or PAGESPEED_API_KEY. */
export async function loadCruxKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "crux", env)) ?? (await platformSecret(q, "pagespeed", env)) ?? (env.CRUX_API_KEY?.trim() || env.PAGESPEED_API_KEY?.trim() || null);
}

/** Saves today's answers from a check (one row per source and day; a second check the same day replaces it). */
export async function saveSiteCheck(q: Queryable, workspaceId: string, check: SiteCheck): Promise<void> {
  const domain = siteDomain(check.domain);
  if (!domain) return;
  const rows: [string, unknown][] = [];
  if (check.crux?.ok) rows.push(["crux", check.crux.row]);
  if (check.rank?.ok) rows.push(["commoncrawl", check.rank.row]);
  for (const [source, data] of rows) {
    await q.query(
      `insert into public.site_metrics (workspace_id, domain, source, data) values ($1, $2, $3, $4::jsonb)
       on conflict (workspace_id, domain, source, day) do update set data = excluded.data, checked_at = now()`,
      [workspaceId, domain, source, JSON.stringify(data)],
    );
  }
}

/**
 * A company's Common Crawl rank after enrichment, from the index on this
 * computer (milliseconds; skipped while the index is still being prepared or
 * where there's no data folder). Never throws.
 */
export async function saveCompanyRank(q: Queryable, workspaceId: string, domain: string | null, opts: { store?: RankStore | null; flags?: SiteMetricFlags } = {}): Promise<SiteCheck["rank"]> {
  try {
    if (!domain) return null;
    const flags = opts.flags ?? (await loadSiteMetricFlags(q));
    const store = opts.store === undefined ? sharedRankStore() : opts.store;
    if (!flags.commonCrawl || !store?.enabled) return null;
    const check = await checkSite(domain, { flags: { crux: false, commonCrawl: true }, cruxKey: null, rankStore: store });
    await saveSiteCheck(q, workspaceId, check);
    return check.rank;
  } catch {
    return null;
  }
}
