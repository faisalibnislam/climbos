// "Intelligence" on Overview: open opportunities, signals this week, scored
// companies, signals per week by category (12 weeks), intent bands and the
// top open opportunities. From real records only (public.intel_overview);
// with nothing recorded yet the card stays out of the way.

import { WhyLine } from "@/components/why-line";
import { whyForCompanies } from "@/lib/why-suggested";
import Link from "next/link";
import { ChartLegend, StackedBarChart } from "@/components/charts";
import { BAND_LABEL, CATEGORY_LABEL, isBand, isCategory, type Band } from "@/lib/intel";
import { BANDS } from "@climbos/leads/intel";
import { createClient } from "@/lib/supabase/server";
import { OverviewCard } from "./overview-cards";
import { StatusPill } from "./leads/intel/badges";

export type IntelOverview = {
  signals_week: number;
  signals_total: number;
  scored: number;
  open_opportunities: number;
  new_opportunities: number;
  weeks: { week: string; category: string; n: number }[];
  bands: Record<string, number>;
  statuses: Record<string, number>;
  top: { id: string; company_id: string; company_name: string; problem: string; score: number | null; status: string }[];
};

export async function IntelSummary({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("intel_overview", { ws: workspaceId });
  // The rest of Overview still loads if this read fails.
  if (error || !data) return null;
  const overview = data as IntelOverview;
  // Why each top opportunity is suggested (the business profile parts its company matches).
  const whys = overview.top?.length ? await whyForCompanies(supabase, workspaceId, overview.top.map((o) => o.company_id)).catch(() => new Map<string, string>()) : new Map<string, string>();
  return <IntelSummaryCard slug={slug} data={overview} whys={Object.fromEntries(whys)} />;
}

/** The Mondays (YYYY-MM-DD, UTC) of the 12 weeks up to and including this one. */
export function lastWeeks(now: Date, count = 12): string[] {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return Array.from({ length: count }, (_, i) => {
    const w = new Date(d);
    w.setUTCDate(d.getUTCDate() - 7 * (count - 1 - i));
    return w.toISOString().slice(0, 10);
  });
}

const COLOURS = ["var(--sage)", "var(--blue)", "var(--amber)", "var(--leaf)"];
const OTHER_COLOUR = "color-mix(in oklab, var(--fg-3) 45%, transparent)";
const BAND_COLOUR: Record<Band, string> = { very_high: "var(--sage)", high: "var(--leaf)", medium: "var(--amber)", low: "var(--fg-3)", very_low: "var(--line-3)" };

/** Signals per week: the four biggest categories and the rest as "Other"; weeks with none are 0. */
export function weeklySeries(weeks: IntelOverview["weeks"], periods: string[]) {
  const inRange = weeks.filter((w) => periods.includes(w.week));
  const totals = new Map<string, number>();
  for (const w of inRange) totals.set(w.category, (totals.get(w.category) ?? 0) + Number(w.n));
  const named = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, totals.size > 5 ? 4 : 5).map(([c]) => c);
  const label = (c: string) => (isCategory(c) ? CATEGORY_LABEL[c] : c);
  const series = named.map((c, i) => ({ name: label(c), colour: COLOURS[i] ?? OTHER_COLOUR, values: periods.map((p) => inRange.filter((w) => w.week === p && w.category === c).reduce((n, w) => n + Number(w.n), 0)) }));
  if (totals.size > named.length) {
    series.push({ name: "Other", colour: OTHER_COLOUR, values: periods.map((p) => inRange.filter((w) => w.week === p && !named.includes(w.category)).reduce((n, w) => n + Number(w.n), 0)) });
  }
  return series;
}

const n = (x: number) => Number(x).toLocaleString("en-GB");

function Figure({ label, value, href }: { label: string; value: number; href: string }) {
  return (
    <Link href={href} className="flex min-w-0 flex-col gap-0.5 rounded-control px-3 py-2 hover:bg-hover">
      <span className="figure tnum text-figure">{n(value)}</span>
      <span className="text-meta text-fg-2">{label}</span>
    </Link>
  );
}

export function IntelSummaryCard({ slug, data, now = new Date(), whys = {} }: { slug: string; data: IntelOverview; now?: Date; whys?: Record<string, string> }) {
  if (!Number(data.signals_total) && !Number(data.open_opportunities) && !data.top.length) return null;
  const base = `/app/${slug}/leads`;
  const periods = lastWeeks(now);
  const series = weeklySeries(data.weeks, periods);
  const bands = BANDS.map((b) => ({ band: b, count: Number(data.bands?.[b] ?? 0) })).filter((b) => b.count > 0);
  const bandTotal = bands.reduce((s, b) => s + b.count, 0);
  return (
    <OverviewCard
      id="intelligence"
      title="Intelligence"
      description="Buying signals, intent and opportunities from your companies' evidence."
      link={{ href: `${base}/opportunities`, label: "All opportunities" }}
    >
      <div className="flex flex-col gap-4 rounded-card border border-line bg-surface p-4">
        <div className="grid grid-cols-2 gap-1">
          <Figure label="Open opportunities" value={data.open_opportunities} href={`${base}/opportunities`} />
          <Figure label="New opportunities" value={data.new_opportunities} href={`${base}/opportunities?status=new`} />
          <Figure label="Signals this week" value={data.signals_week} href={`${base}/signals?since_days=7`} />
          <Figure label="Companies scored" value={data.scored} href={`${base}/signals?view=intent`} />
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-meta font-medium">Signals per week</h3>
          <StackedBarChart periods={periods} series={series} grain="week" label="Buying signals recorded per week, by category" empty="No signals in the last 12 weeks." />
          {series.length ? <ChartLegend items={series.map((s) => ({ label: s.name, colour: s.colour, kind: "box" }))} /> : null}
        </div>
        {bandTotal ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-meta font-medium">Intent bands</h3>
            <div className="flex h-2 overflow-hidden rounded-full bg-hover" role="img" aria-label={bands.map((b) => `${BAND_LABEL[b.band]} ${b.count}`).join(", ")}>
              {bands.map((b) => (
                <span key={b.band} className="block h-full" style={{ width: `${(b.count / bandTotal) * 100}%`, background: BAND_COLOUR[b.band] }} />
              ))}
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-fg-2">
              {bands.map((b) => (
                <li key={b.band}>
                  <Link href={`${base}/signals?view=intent&band=${b.band}`} className="hover:text-fg hover:underline">
                    {isBand(b.band) ? BAND_LABEL[b.band] : b.band} <span className="tnum">{n(b.count)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {data.top.length ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-meta font-medium">Top opportunities</h3>
            <ul className="-mx-1 flex flex-col">
              {data.top.map((o) => (
                <li key={o.id}>
                  <Link href={`${base}/opportunities/${o.id}`} className="flex items-center gap-2 rounded-chip px-1 py-1.5 hover:bg-hover">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-ui">
                        <span className="font-medium">{o.company_name}</span>
                        <span className="text-fg-2"> · {o.problem}</span>
                      </span>
                      <WhyLine text={whys[o.company_id]} />
                    </span>
                    {o.score !== null ? <span className="tnum shrink-0 text-meta text-fg-2">{o.score}</span> : null}
                    <StatusPill status={o.status} />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </OverviewCard>
  );
}
