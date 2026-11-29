import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, EmptyState, ErrorText, Pill } from "@/components/ui";
import { IconGlobe } from "@/components/icons";
import { googleConfigured } from "@/lib/google";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { SourcePicker } from "./source-picker";

export const metadata: Metadata = { title: "Measure" };
export const maxDuration = 60;

const ERRORS: Record<string, string> = {
  "not-configured": "Connecting Google is coming soon.",
  expired: "That took too long. Please connect again.",
  cancelled: "Google connection was cancelled.",
  permission: "Only owners and editors can connect services.",
  "no-refresh": "Google didn't grant ongoing access. Please connect again and tick every box.",
  google: "Google connection failed. Please try again.",
};

export default function Measure(props: { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; connected?: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <MeasureContent {...props} />
    </Suspense>
  );
}

type FactRow = { date: string; metric: string; value: number };
const TILES = [
  { metric: "search_clicks", label: "Search clicks", sum: true },
  { metric: "search_impressions", label: "Search impressions", sum: true },
  { metric: "sessions", label: "Website visits", sum: true },
  { metric: "conversions", label: "Conversions", sum: true },
  { metric: "revenue", label: "Revenue", sum: true, money: true },
  { metric: "search_position", label: "Average place in Google", sum: false },
];

function spark(values: number[]) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - (v / max) * 28}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full" aria-hidden="true">
      <polyline points={`0,30 ${pts} 100,30`} fill="var(--lime-soft)" stroke="none" />
      <polyline points={pts} fill="none" stroke="var(--leaf)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** YYYY-MM-DD for n days before now (request time; the page is dynamic). */
function isoDaysAgo(n: number) {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

async function MeasureContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; connected?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const since = isoDaysAgo(60);
  const [{ data: conns }, { data: facts }] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, settings, status, last_synced_at, last_error").eq("workspace_id", ws.id),
    supabase.from("daily_facts").select("date, metric, value").eq("workspace_id", ws.id).eq("dimension", "").gte("date", since).order("date"),
  ]);
  const google = conns?.find((c) => c.provider === "google");
  const rows = (facts ?? []) as FactRow[];
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const last = dates.slice(-28);
  const prev = dates.slice(-56, -28);
  const canEdit = ws.role !== "viewer";
  const googleReady = googleConfigured();

  return (
    <>
      <PageHeader title="Measure" subtitle="How people find and use your website: search clicks, visits and sales, day by day." />
      <div className="flex flex-col gap-6 p-6">
        <ErrorText>{sp.error ? ERRORS[sp.error] ?? "Something went wrong." : null}</ErrorText>

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-md border border-line bg-surface-2"><IconGlobe /></span>
            <div className="min-w-0 flex-1 basis-48">
              <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                Google Search Console and Analytics
                {google ? <Pill tone={google.status === "connected" ? "good" : "bad"}>{google.status === "connected" ? "Connected" : "Needs attention"}</Pill> : null}
                {!google && !googleReady ? <Pill>Coming soon</Pill> : null}
              </p>
              <p className="text-xs text-fg-3 [overflow-wrap:anywhere]">
                {google
                  ? `${google.account_label} · ${google.last_synced_at ? `synced ${formatDateTime(google.last_synced_at)}` : "not synced yet"}`
                  : googleReady
                    ? "Read-only. climbOS never changes anything in your Google accounts."
                    : "Soon you'll connect your Google search and website stats in one click."}
              </p>
            </div>
            {canEdit && googleReady ? (
              <ButtonLink href={`/api/connections/google/start?ws=${slug}`} variant={google ? "secondary" : "primary"}>{google ? "Reconnect" : "Connect Google"}</ButtonLink>
            ) : null}
          </div>
          {google && canEdit ? <SourcePicker slug={slug} conn={{ id: google.id, settings: google.settings as Record<string, unknown> }} /> : null}
        </Card>

        {!rows.length ? (
          <EmptyState
            icon={<IconGlobe />}
            title="No numbers yet"
            body={googleReady || google ? "Connect Google, choose your website and Analytics property, then sync. climbOS reads the last 90 days." : "Your website numbers will show here once connecting Google is available."}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {TILES.map((t) => {
              const byDate = (ds: string[]) => ds.map((d) => rows.filter((r) => r.date === d && r.metric === t.metric).reduce((n, r) => n + Number(r.value), 0));
              const cur = byDate(last);
              const pre = byDate(prev);
              if (!cur.some((v) => v)) return null;
              const agg = (v: number[]) => (t.sum ? v.reduce((a, b) => a + b, 0) : v.filter(Boolean).reduce((a, b) => a + b, 0) / Math.max(1, v.filter(Boolean).length));
              const a = agg(cur);
              const b = agg(pre);
              const change = b ? (a - b) / b : null;
              const isPosition = t.metric === "search_position";
              // For search position a smaller number is better: 1 is the top result.
              const good = change == null ? null : isPosition ? change < 0 : change > 0;
              const placesMoved = isPosition && b ? b - a : null;
              const shown = t.money
                ? new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(a)
                : t.sum ? Math.round(a).toLocaleString("en-GB") : a.toFixed(1);
              return (
                <Card key={t.metric} interactive className="flex flex-col gap-2 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-fg-3">{t.label} · 28 days</span>
                    {placesMoved != null && Math.abs(placesMoved) >= 0.05 ? (
                      <Pill tone={placesMoved > 0 ? "good" : "bad"}>{placesMoved > 0 ? "Up" : "Down"} {Math.abs(placesMoved).toFixed(1)}</Pill>
                    ) : change != null && !isPosition ? (
                      <Pill tone={good ? "good" : "bad"}>{change > 0 ? "+" : ""}{Math.round(change * 100)}%</Pill>
                    ) : null}
                  </div>
                  <span className="figure text-[28px] leading-none">{shown}</span>
                  {isPosition ? <span className="text-xs text-fg-3">Lower is better. 1 is the top result.</span> : null}
                  {spark(cur)}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
