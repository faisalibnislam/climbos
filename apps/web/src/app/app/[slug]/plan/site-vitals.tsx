// Real visitors' Core Web Vitals (Chrome UX Report) and Common Crawl's link
// rank for the workspace's site and its competitors, next to PageSpeed's lab
// numbers on the growth plan. Hidden when neither source can run here (no
// Google key, no data folder): staff see why in Admin, customers see nothing.

import { siteDomain, type CruxRow, type RankRow } from "@climbos/seo";
import { Section } from "@/components/ui";
import { readSiteMetrics, siteMetricsAvailability, staleSources, type SiteMetricsRow } from "@/lib/site-metrics";
import { createClient } from "@/lib/supabase/server";
import { SiteVitalsCard, type SiteVitalsRow, type TrendPoint } from "./site-vitals-card";

export async function SiteVitals({ slug, workspaceId, siteUrl, canEdit }: { slug: string; workspaceId: string; siteUrl: string; canEdit: boolean }) {
  const own = siteDomain(siteUrl);
  if (!own) return null;
  const avail = await siteMetricsAvailability();
  if (!avail.crux && !avail.rank) return null;
  const supabase = await createClient();
  const { data: comp } = await supabase.from("seo_competitors").select("domain").eq("workspace_id", workspaceId).order("created_at");
  const competitors = ((comp ?? []) as { domain: string }[]).map((c) => c.domain).filter((d) => d !== own);
  const domains = [own, ...competitors];
  const { latest, history } = await readSiteMetrics(supabase, workspaceId, domains);
  const rows: SiteVitalsRow[] = domains.map((domain, i) => {
    const slot = latest.get(domain);
    return {
      domain,
      own: i === 0,
      crux: (slot?.crux?.data as CruxRow | undefined) ?? null,
      rank: (slot?.rank?.data as RankRow | undefined) ?? null,
    };
  });
  const needsRefresh = domains.some((d) => {
    const s = staleSources(latest.get(d), avail);
    return s.crux || s.rank;
  });
  const ownCrux = rows[0]!.crux;
  return (
    <Section
      card
      title={avail.crux ? "Real visitors and links" : "Links"}
      description={avail.crux ? "How fast your site was for real Chrome visitors in the last 28 days, and how well linked it is." : "How well linked your site is next to your competitors."}
    >
      <SiteVitalsCard
        slug={slug}
        rows={rows}
        canEdit={canEdit}
        needsRefresh={needsRefresh}
        expectSlow={ownCrux?.via === "pagespeed"}
        showCrux={avail.crux}
        showRank={avail.rank}
        trend={{ phone: trendFor(ownCrux, history, own, "phone"), desktop: trendFor(ownCrux, history, own, "desktop") }}
      />
    </Section>
  );
}

/** LCP over time: CrUX's own 25-week history when there is one, else the readings climbOS saved each day. */
function trendFor(crux: CruxRow | null, history: SiteMetricsRow[], domain: string, ff: "phone" | "desktop"): TrendPoint[] {
  const t = crux?.trend?.[ff];
  if (t?.p75.lcp?.length) return t.periods.map((at, i) => ({ at, lcp: t.p75.lcp![i] ?? null })).filter((p) => p.at);
  return history
    .filter((r) => r.domain === domain)
    .map((r) => ({ at: r.day, lcp: (r.data as CruxRow).originRecords?.[ff]?.metrics.lcp?.p75 ?? null }))
    .reverse();
}
