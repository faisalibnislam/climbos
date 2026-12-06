// lib/site-metrics.ts in the Mac app's window (vite.desktop.config.ts SHIMS). The server version reads the switches
// and the Google key with the service role and the rank file with Node; here the engine answers
// (POST /__climbos/site-metrics/available and /refresh, api/endpoints/site_metrics.rs). Link ranks come from the rank
// file on this Mac; real visitors' numbers (CrUX) need Google's API, which only the web server reads, so they're off.

import type { SiteCheck, SiteMetricFlags } from "@climbos/seo";
import { engineApi } from "@/desktop/data/engine";

export { keyPagesFrom, readSiteMetrics, staleSources, type SiteMetricsRow } from "./site-metrics-read";

/** What the card can show on this Mac: ranks once the rank file is here, never CrUX. */
export async function siteMetricsAvailability(): Promise<{ crux: boolean; rank: boolean; flags: SiteMetricFlags }> {
  const r = await engineApi<{ rank: boolean }>("/__climbos/site-metrics/available", {}).catch(() => ({ rank: false }));
  return { crux: false, rank: r.rank, flags: { crux: false, commonCrawl: false, ranks: r.rank } };
}

/** The engine reads the sites (site-metrics-actions.desktop.ts); nothing in the window calls this. */
export async function refreshSites(): Promise<{ checks: SiteCheck[] }> {
  throw new Error("In the Mac app the engine reads sites (/__climbos/site-metrics/refresh).");
}
