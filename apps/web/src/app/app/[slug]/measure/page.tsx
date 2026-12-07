import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, ButtonLink, Card, ComingSoon, EmptyState, InfoTip, PageBody, PageHeader, PageSkeleton, Section, Stat, StatGrid } from "@/components/ui";
import { Sparkline, shortDate } from "@/components/charts";
import { IconGlobe } from "@/components/icons";
import { googleConfigured } from "@/lib/google";
import { formatDateTime } from "@/lib/format";
import { formatMoney, isCommerceProvider, isoDay, loadFacts, shiftDay, type CommerceSettings } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { workspaceBySlug } from "@/lib/workspaces";
import { GoogleSourceRow, type GoogleSource } from "./source-row";
import { GoogleBreakdowns, type GoogleReport } from "./breakdowns";
import { measureTiles, TILE_GROUPS, WINDOW_DAYS, type Tile } from "./tiles";

export const metadata: Metadata = { title: "Measure" };
export const maxDuration = 60;

const ERRORS: Record<string, string> = {
  "not-configured": "Connecting Google is coming soon.",
  expired: "That took too long. Connect again.",
  cancelled: "Connecting Google was cancelled.",
  permission: "Only people on the team can connect services.",
  "no-refresh": "Google didn't give ongoing access. Connect again and tick every box.",
  google: "Connecting Google didn't work. Try again.",
};

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; connected?: string }> };

export default function Measure(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={3} rows={0} title="Measure" label="Loading your traffic and search numbers" />}>
      <MeasureContent {...props} />
    </Suspense>
  );
}

type GoogleSettings = {
  searchConsoleSites?: string[];
  analyticsProperties?: { id: string; name: string }[];
  searchConsoleSite?: string | null;
  analyticsProperty?: string | null;
  sync?: { partial?: boolean; error?: { kind?: string } | null };
};

async function MeasureContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  // Two 28-day windows plus the two-day lag Google reports with. fact_totals returns
  // them as one value, so a busy workspace isn't cut at the API's 1,000 rows.
  const since = shiftDay(isoDay(new Date()), -(2 * WINDOW_DAYS + 7));
  const [connsRes, facts, reportRes] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, settings, status, last_synced_at, last_error").eq("workspace_id", ws.id),
    loadFacts(supabase, ws.id, since),
    // The searches, pages and sources Google's sync pulls (migration 20261228700000). A database without the
    // function yet shows the totals alone.
    supabase.rpc("google_report", { ws: ws.id, days: WINDOW_DAYS }),
  ]);
  const report = (reportRes.error ? null : reportRes.data) as GoogleReport | null;
  const conns = must(connsRes, "connections") ?? [];
  const google = conns.find((c) => c.provider === "google") ?? null;
  // Revenue in the store's currency when one is connected (its numbers win over Analytics).
  const currency = conns.filter((c) => isCommerceProvider(c.provider)).map((c) => (c.settings as CommerceSettings | null)?.currency).find(Boolean) ?? "GBP";
  const { tiles, to } = measureTiles(facts);
  const canEdit = ws.role !== "viewer";
  const googleReady = googleConfigured();
  const startHref = googleReady && canEdit ? `/api/connections/google/start?ws=${encodeURIComponent(slug)}` : null;
  const notice = sp.error ? (ERRORS[sp.error] ?? "Something went wrong. Try again.") : null;

  const settings = (google?.settings ?? {}) as GoogleSettings;
  const source: GoogleSource | null = google
    ? {
        id: google.id,
        label: google.account_label,
        connected: google.status === "connected",
        syncedAt: google.last_synced_at ? formatDateTime(google.last_synced_at) : null,
        site: settings.searchConsoleSite ?? null,
        property: settings.analyticsProperty ?? null,
        sites: settings.searchConsoleSites ?? [],
        properties: settings.analyticsProperties ?? [],
        error: google.last_error ?? null,
        needsReconnect: google.status === "revoked" || (google.status === "error" && ["reconnect", "scope"].includes(settings.sync?.error?.kind ?? "")),
        partial: settings.sync?.partial === true,
      }
    : null;
  const row = source ? <GoogleSourceRow slug={slug} source={source} canEdit={canEdit} reconnectHref={startHref} /> : null;

  return (
    <>
      <PageHeader title="Measure" description="How people find and use your website, day by day." />
      <PageBody width="dashboard">
        {notice ? <Banner tone="bad">{notice}</Banner> : null}

        {tiles.length ? (
          <>
            <p className="-mb-3 text-meta text-fg-2">
              Last {WINDOW_DAYS} days to {shortDate(to!)}, against the {WINDOW_DAYS} days before.
            </p>
            {TILE_GROUPS.map((g) => {
              const list = g.tiles.map((d) => tiles.find((t) => t.metric === d.metric)).filter((t): t is Tile => !!t);
              return list.length ? (
                <Section key={g.title} title={g.title}>
                  <StatGrid count={list.length}>
                    {list.map((t) => (
                      <Stat
                        key={t.metric}
                        label={
                          t.kind === "position" ? (
                            <span className="flex items-center gap-1">
                              {t.label}
                              <InfoTip label="About this number">Lower is better: 1 is the top result.</InfoTip>
                            </span>
                          ) : (
                            t.label
                          )
                        }
                        value={t.kind === "money" ? formatMoney(t.value, currency, true) : t.kind === "position" ? t.value.toFixed(1) : Math.round(t.value).toLocaleString("en-GB")}
                        delta={t.delta ?? undefined}
                        sparkline={<Sparkline values={t.daily} />}
                      />
                    ))}
                  </StatGrid>
                </Section>
              ) : null;
            })}
            <GoogleBreakdowns report={report} />
            {row ? <Section title="Source">{row}</Section> : null}
          </>
        ) : source ? (
          <>
            {row}
            <Card>
              <EmptyState
                icon={<IconGlobe />}
                title="No numbers yet"
                body={source.syncedAt ? "Google hasn't reported anything for the last 60 days." : process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? "Choose your website above, then sync. climbOS reads the last 12 months, then keeps up once a day." : "Choose your website above, then sync. climbOS reads the last 90 days."}
              />
            </Card>
          </>
        ) : googleReady ? (
          <Card>
            <EmptyState
              icon={<IconGlobe />}
              title="See how people find your website"
              body="Connect Google to see search clicks, visits and sales here. climbOS only reads, and never changes anything in Google."
              action={startHref ? <ButtonLink href={startHref}>Connect Google</ButtonLink> : undefined}
            />
          </Card>
        ) : (
          <ComingSoon title="Connecting Google is coming soon" body="Soon you'll connect Google in one click and see search clicks, visits and sales here." />
        )}
      </PageBody>
    </>
  );
}
