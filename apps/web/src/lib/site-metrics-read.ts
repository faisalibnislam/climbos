// The parts of site-metrics.ts that only read: the day's rows, whether a site needs reading again, and a site's key
// pages. No service role and no Node, so the Mac app's window uses them too (site-metrics.desktop.ts).

import { siteDomain } from "@climbos/seo";
import type { SupabaseClient } from "@supabase/supabase-js";

export type SiteMetricsRow = { domain: string; source: "crux" | "commoncrawl"; day: string; data: unknown; checked_at: string };

export const today = () => new Date().toISOString().slice(0, 10);

/** The newest row per site and source, plus up to 120 days of CrUX rows for the trend. */
export async function readSiteMetrics(supabase: SupabaseClient, workspaceId: string, domains: string[]): Promise<{ latest: Map<string, { crux: SiteMetricsRow | null; rank: SiteMetricsRow | null }>; history: SiteMetricsRow[] }> {
  const latest = new Map<string, { crux: SiteMetricsRow | null; rank: SiteMetricsRow | null }>();
  if (!domains.length) return { latest, history: [] };
  const since = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  const { data } = await supabase
    .from("site_metrics")
    .select("domain, source, day, data, checked_at")
    .eq("workspace_id", workspaceId)
    .in("domain", domains)
    .gte("day", since)
    .order("day", { ascending: false })
    .limit(1000);
  const rows = (data ?? []) as SiteMetricsRow[];
  for (const d of domains) latest.set(d, { crux: null, rank: null });
  for (const r of rows) {
    const slot = latest.get(r.domain);
    if (!slot) continue;
    if (r.source === "crux" && !slot.crux) slot.crux = r;
    if (r.source === "commoncrawl" && !slot.rank) slot.rank = r;
  }
  // An older rank (the index is updated a few times a year) still counts when there's none in the window.
  const noRank = domains.filter((d) => !latest.get(d)!.rank);
  if (noRank.length) {
    const { data: older } = await supabase.from("site_metrics").select("domain, source, day, data, checked_at").eq("workspace_id", workspaceId).eq("source", "commoncrawl").in("domain", noRank).order("day", { ascending: false }).limit(noRank.length * 2);
    for (const r of (older ?? []) as SiteMetricsRow[]) if (!latest.get(r.domain)!.rank) latest.get(r.domain)!.rank = r;
  }
  return { latest, history: rows.filter((r) => r.source === "crux") };
}

/** Whether a site needs reading again today, per source. */
export function staleSources(slot: { crux: SiteMetricsRow | null; rank: SiteMetricsRow | null } | undefined, avail: { crux: boolean; rank: boolean }): { crux: boolean; rank: boolean } {
  return { crux: avail.crux && slot?.crux?.day !== today(), rank: avail.rank && slot?.rank?.day !== today() };
}

/** Up to three of the site's own key pages (pricing, contact, services…) among the pages the audit looked at. */
export function keyPagesFrom(urls: readonly string[], home: string): string[] {
  const homeHost = siteDomain(home);
  const KEY = /^\/(pricing|prices|plans|contact(-us)?|services?|products?|shop|book(ing)?|about(-us)?)\/?$/i;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    try {
      const u = new URL(raw);
      if (siteDomain(u.href) !== homeHost || !KEY.test(u.pathname)) continue;
      const k = u.pathname.replace(/\/$/, "").toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(`${u.origin}${u.pathname}`);
    } catch {
      // Not an address: skip it.
    }
    if (out.length >= 3) break;
  }
  return out;
}
