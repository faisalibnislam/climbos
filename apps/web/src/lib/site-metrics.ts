import "server-only";
// Real visitors' Core Web Vitals (Chrome UX Report) and Common Crawl's link
// rank for the SEO pages (plan stage 2c, items 6 and 7). The checks
// themselves are in @climbos/seo; this reads the switches and the Google key,
// and keeps each day's answers in public.site_metrics (the day's cache and
// the trend history) through the service role, like the worker does.

import { checkSite, sharedRankStore, SITE_METRIC_SETTINGS, siteDomain, type CruxRow, type RankRow, type RankStatus, type SiteCheck, type SiteMetricFlags } from "@climbos/seo";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { platformKey } from "@/lib/platform-keys";
import { readSiteMetrics, staleSources, today, type SiteMetricsRow } from "./site-metrics-read";

export { keyPagesFrom, readSiteMetrics, staleSources, type SiteMetricsRow } from "./site-metrics-read";


/** The switches: CrUX, the archived copy and link ranks are on unless set false (ranks also need the rank file on this computer). */
export async function siteMetricFlags(admin: SupabaseClient | null = createAdminClient()): Promise<SiteMetricFlags> {
  if (!admin) return { crux: true, commonCrawl: true, ranks: false };
  const { data } = await admin.from("platform_settings").select("key, value").in("key", [SITE_METRIC_SETTINGS.crux, SITE_METRIC_SETTINGS.commonCrawl, SITE_METRIC_SETTINGS.ranks]);
  const value = new Map((data ?? []).map((r) => [r.key as string, r.value as unknown]));
  return { crux: value.get(SITE_METRIC_SETTINGS.crux) !== false, commonCrawl: value.get(SITE_METRIC_SETTINGS.commonCrawl) !== false, ranks: value.get(SITE_METRIC_SETTINGS.ranks) !== false };
}

/** The Google key for CrUX: Admin › API keys "crux", else "pagespeed", else CRUX_API_KEY or PAGESPEED_API_KEY. */
export async function cruxKey(admin: SupabaseClient | null = createAdminClient()): Promise<string | null> {
  return (await platformKey("crux", admin)) ?? (await platformKey("pagespeed", admin)) ?? (process.env.CRUX_API_KEY?.trim() || process.env.PAGESPEED_API_KEY?.trim() || null);
}

/** What the SEO pages can show here: CrUX needs a key; ranks need the switch on and the rank file already downloaded on this computer. */
export async function siteMetricsAvailability(admin = createAdminClient()): Promise<{ crux: boolean; rank: boolean; flags: SiteMetricFlags }> {
  const flags = await siteMetricFlags(admin);
  const store = sharedRankStore();
  const rank = flags.ranks && store.enabled && (await store.status()).state === "ready";
  return { crux: flags.crux && !!(await cruxKey(admin)), rank, flags };
}

export function rankStatus(): Promise<RankStatus> {
  return sharedRankStore().status();
}

/**
 * Reads the sites that weren't read today and saves the answers. At most
 * three sites at a time (PageSpeed's copy of CrUX takes up to a minute a site).
 */
export async function refreshSites(workspaceId: string, sites: { site: string; keyUrls?: string[] }[], opts: { force?: boolean } = {}): Promise<{ checks: SiteCheck[] }> {
  const admin = createAdminClient();
  if (!admin) return { checks: [] };
  const avail = await siteMetricsAvailability(admin);
  const key = avail.crux ? await cruxKey(admin) : null;
  const domains = sites.map((s) => siteDomain(s.site)).filter((d): d is string => !!d);
  const { latest } = await readSiteMetrics(admin, workspaceId, domains);
  const store = avail.rank ? sharedRankStore() : null;
  const checks: SiteCheck[] = [];
  const queue = [...sites];
  const work = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const domain = siteDomain(s.site);
      if (!domain) continue;
      const stale = opts.force ? { crux: avail.crux, rank: avail.rank } : staleSources(latest.get(domain), avail);
      if (!stale.crux && !stale.rank) continue;
      const check = await checkSite(s.site, { flags: avail.flags, cruxKey: key, rankStore: store, keyUrls: s.keyUrls, skip: { crux: !stale.crux, rank: !stale.rank } });
      await saveCheck(admin, workspaceId, check);
      checks.push(check);
    }
  };
  await Promise.all([work(), work(), work()]);
  return { checks };
}

async function saveCheck(admin: SupabaseClient, workspaceId: string, check: SiteCheck): Promise<void> {
  const rows: { workspace_id: string; domain: string; source: string; day: string; data: CruxRow | RankRow; checked_at: string }[] = [];
  const at = new Date().toISOString();
  if (check.crux?.ok) rows.push({ workspace_id: workspaceId, domain: check.domain, source: "crux", day: today(), data: check.crux.row, checked_at: at });
  if (check.rank) rows.push({ workspace_id: workspaceId, domain: check.domain, source: "commoncrawl", day: today(), data: check.rank.row, checked_at: at });
  if (rows.length) await admin.from("site_metrics").upsert(rows, { onConflict: "workspace_id,domain,source,day" });
}
