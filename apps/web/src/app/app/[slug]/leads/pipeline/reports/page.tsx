import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageBody, Section, Stat, StatGrid } from "@/components/ui";
import { must } from "@/lib/must";
import { param, type SearchParams } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { LinkMenu } from "../../toolbar";
import { lostReasonLabel, money } from "../stages";

export const metadata: Metadata = { title: "Pipeline reports" };

// Pipeline › Reports (docs/gaps-2026-12.md G13): win rate, how far deals get, time in each stage, won value by month,
// source and campaign, the weighted forecast and why deals are lost. All from public.pipeline_report.

type Money = { currency: string; value_cents: number };
type Report = {
  win_rate: { won: number; lost: number };
  created: number;
  stages: { key: string; name: string; probability: number; now: number; reached: number; avg_days: number | null }[];
  won_by_month: (Money & { month: string; deals: number })[];
  won_by_source: (Money & { source: string; deals: number })[];
  by_campaign: (Money & { campaign_id: string; name: string; deals: number; won: number })[];
  forecast: (Money & { deals: number; weighted_cents: number })[];
  lost_reasons: { reason: string; deals: number }[];
};

const PERIODS = [
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
  { days: 365, label: "Last 12 months" },
];

const SOURCE: Record<string, string> = { outreach: "Outreach", manual: "Added by hand", import: "Import", api: "API", unibox: "Unibox" };

const sum = (rows: Money[], pick: (r: Money) => number = (r) => Number(r.value_cents)) => {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.currency, (by.get(r.currency) ?? 0) + pick(r));
  return [...by].map(([cur, cents]) => money(cents, cur)).join(" + ") || money(0, rows[0]?.currency ?? "GBP");
};
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

export default function PipelineReports({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={4} rows={4} header={false} label="Loading pipeline reports" />}>
      <ReportsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ReportsContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const days = PERIODS.find((p) => String(p.days) === param(sp, "days"))?.days ?? 90;
  const supabase = await createClient();
  const r = must(await supabase.rpc("pipeline_report", { ws: ws.id, days }), "the pipeline reports") as Report;
  const base = `/app/${slug}/leads/pipeline`;
  const closed = r.win_rate.won + r.win_rate.lost;
  const period = PERIODS.find((p) => p.days === days)!;
  const lostTotal = r.lost_reasons.reduce((s, x) => s + x.deals, 0);

  return (
    <PageBody>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={base} className="text-ui text-sage hover:underline">
            Pipeline
          </Link>
          <span className="text-fg-3">/</span>
          <h1 className="text-body font-semibold">Reports</h1>
        </div>
        <LinkMenu label={period.label} items={PERIODS.map((p) => ({ label: p.label, href: `${base}/reports?days=${p.days}`, active: p.days === days }))} />
      </div>

      <StatGrid count={4}>
        <Stat label="Win rate" value={pct(r.win_rate.won, closed)} />
        <Stat label="Won" value={sum(r.won_by_source)} />
        <Stat label="Open pipeline" value={sum(r.forecast)} />
        <Stat label="Weighted forecast" value={sum(r.forecast, (f) => Number((f as Report["forecast"][number]).weighted_cents))} />
      </StatGrid>
      <p className="text-meta text-fg-2">
        {r.win_rate.won} won and {r.win_rate.lost} lost in this period. The forecast weights each open deal by its chance of winning (its stage&apos;s, unless the deal has its own).
      </p>

      <Section title="Stages" card flush>
        <table className="w-full text-ui">
          <thead className="text-left text-meta text-fg-2">
            <tr>
              <th className="px-4 py-2 font-medium">Stage</th>
              <th className="px-4 py-2 text-right font-medium">Reached</th>
              <th className="px-4 py-2 text-right font-medium">Of new deals</th>
              <th className="px-4 py-2 text-right font-medium">Average days in it</th>
              <th className="px-4 py-2 text-right font-medium">There now</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {r.stages.map((s) => (
              <tr key={s.key} className="border-t border-line">
                <td className="px-4 py-2">
                  {s.name} <span className="text-meta text-fg-2">{s.probability}%</span>
                </td>
                <td className="px-4 py-2 text-right">{s.reached}</td>
                <td className="px-4 py-2 text-right">{pct(s.reached, r.created)}</td>
                <td className="px-4 py-2 text-right">{s.avg_days === null ? "–" : s.avg_days}</td>
                <td className="px-4 py-2 text-right">{s.now}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="border-t border-line px-4 py-2 text-meta text-fg-2">Of the {r.created} deals added in this period, how many were ever in each stage.</p>
      </Section>

      <div className="grid gap-section lg:grid-cols-2">
        <Section title="Won by month" card flush>
          <Rows empty="Nothing won in the last 12 months." rows={r.won_by_month.map((m) => ({ key: `${m.month}${m.currency}`, label: monthLabel(m.month), value: money(Number(m.value_cents), m.currency), meta: `${m.deals} ${m.deals === 1 ? "deal" : "deals"}` }))} />
        </Section>
        <Section title="Won by source" card flush>
          <Rows empty="Nothing won in this period." rows={r.won_by_source.map((m) => ({ key: `${m.source}${m.currency}`, label: SOURCE[m.source] ?? m.source, value: money(Number(m.value_cents), m.currency), meta: `${m.deals} ${m.deals === 1 ? "deal" : "deals"}` }))} />
        </Section>
        <Section title="By campaign" card flush>
          <Rows
            empty="No deals with people from a campaign in this period."
            rows={r.by_campaign.map((m) => ({
              key: `${m.campaign_id}${m.currency}`,
              label: (
                <Link href={`/app/${slug}/outreach/campaigns/${m.campaign_id}`} className="text-sage hover:underline">
                  {m.name}
                </Link>
              ),
              value: money(Number(m.value_cents), m.currency),
              meta: `${m.deals} ${m.deals === 1 ? "deal" : "deals"}, ${m.won} won`,
            }))}
          />
        </Section>
        <Section title="Why deals were lost" card flush>
          <Rows empty="No deals lost in this period." rows={r.lost_reasons.map((x) => ({ key: x.reason, label: lostReasonLabel(x.reason), value: String(x.deals), meta: pct(x.deals, lostTotal) }))} />
        </Section>
      </div>
    </PageBody>
  );
}

function Rows({ rows, empty }: { rows: { key: string; label: React.ReactNode; value: string; meta: string }[]; empty: string }) {
  if (!rows.length) return <p className="px-4 py-4 text-ui text-fg-2">{empty}</p>;
  return (
    <ul>
      {rows.map((x, i) => (
        <li key={x.key} className={`flex items-baseline justify-between gap-3 px-4 py-2 text-ui ${i ? "border-t border-line" : ""}`}>
          <span className="min-w-0 truncate">{x.label}</span>
          <span className="tnum flex shrink-0 items-baseline gap-2">
            <span className="text-meta text-fg-2">{x.meta}</span>
            <span className="font-medium">{x.value}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
