// Real visitors' Core Web Vitals and Common Crawl on the worker (plan stage
// 2c, items 6 and 7): the two platform switches, the Google key for the
// Chrome UX Report, and public.site_metrics, where each day's reading of a
// site is kept (migration 20261201130000_site_metrics.sql).

import { COMMON_CRAWL_SETTING } from "@climbos/leads";
import { checkSite, sharedRankStore, SITE_METRIC_SETTINGS, siteDomain, type RankStore, type SiteCheck, type SiteMetricFlags } from "@climbos/seo";
import type { Queryable } from "./db";
import { platformSecret } from "./platform-keys";

/** The switches: CrUX and the archived copy are on unless set false; ranks are off unless set true (the Admin download turns them on). */
export async function loadSiteMetricFlags(q: Queryable): Promise<SiteMetricFlags> {
  const keys = [SITE_METRIC_SETTINGS.crux, COMMON_CRAWL_SETTING, SITE_METRIC_SETTINGS.ranks];
  const rows = (await q.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key = any($1::text[])", [keys])).rows;
  const value = new Map(rows.map((r) => [r.key, r.value]));
  return { crux: value.get(SITE_METRIC_SETTINGS.crux) !== false, commonCrawl: value.get(COMMON_CRAWL_SETTING) !== false, ranks: value.get(SITE_METRIC_SETTINGS.ranks) === true };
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
 * computer (milliseconds). Nothing when ranks are switched off, the file
 * isn't downloaded or there's no data folder; never starts a download, never
 * throws.
 */
export async function saveCompanyRank(q: Queryable, workspaceId: string, domain: string | null, opts: { store?: RankStore | null; flags?: SiteMetricFlags } = {}): Promise<SiteCheck["rank"]> {
  try {
    if (!domain) return null;
    const flags = opts.flags ?? (await loadSiteMetricFlags(q));
    const store = opts.store === undefined ? sharedRankStore() : opts.store;
    if (!flags.ranks || !store?.enabled) return null;
    const check = await checkSite(domain, { flags: { crux: false, commonCrawl: flags.commonCrawl, ranks: true }, cruxKey: null, rankStore: store });
    await saveSiteCheck(q, workspaceId, check);
    return check.rank;
  } catch {
    return null;
  }
}
