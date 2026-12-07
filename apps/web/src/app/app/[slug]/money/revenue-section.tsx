import Link from "next/link";
import { ButtonLink, Card, EmptyState, Section, Stat, StatGrid } from "@/components/ui";
import { CHART, StackedBarChart } from "@/components/charts";
import { IconCoins } from "@/components/icons";
import { formatChange } from "@/lib/money";
import { change, currencies, mainCurrency, totalsFor, wonByMonth, type RevenueReport } from "@/lib/revenue";
import { money } from "../leads/pipeline/stages";

// Money › Revenue (docs/gaps-2026-12.md G32): the pipeline is the source of truth for revenue. Won deals per month,
// the average deal, how long deals take to close, and where won revenue came from (deal source and the person's
// latest outreach campaign, as Pipeline › Reports counts them). From public.revenue_report.

const SOURCE: Record<string, string> = { outreach: "Outreach", manual: "Added by hand", import: "Import", api: "API", unibox: "Unibox" };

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

const deals = (k: number) => `${k} ${k === 1 ? "deal" : "deals"}`;

export function RevenueSection({ slug, report, now = new Date() }: { slug: string; report: RevenueReport; now?: Date }) {
  const cur = mainCurrency(report);
  const t = totalsFor(report, cur);
  const open = report.open.find((o) => o.currency === cur);
  const others = currencies(report).filter((c) => c !== cur);
  const months = report.months;
  const span = months === 12 ? "12 months" : `${months} months`;

  if (!t.deals && !t.prev_deals && !open) {
    return (
      <Card>
        <EmptyState
          icon={<IconCoins />}
          title="No revenue yet"
          body="Revenue comes from the deals you win in Pipeline. Win one and it shows here."
          action={<ButtonLink href={`/app/${slug}/leads/pipeline`}>Open Pipeline</ButtonLink>}
        />
      </Card>
    );
  }

  const series = wonByMonth(report, cur, now);
  const delta = change(t.value_cents, t.prev_value_cents);
  const fmt = (v: number) => money(v * 100, cur);
  return (
    <Section
      title="Revenue"
      description={`Won deals in the last ${span}, against the ${span} before.`}
      actions={
        <Link href={`/app/${slug}/leads/pipeline/reports`} className="text-ui text-sage hover:underline">
          Pipeline reports
        </Link>
      }
    >
      <StatGrid count={4}>
        <Stat label="Won" value={money(t.value_cents, cur)} delta={delta === null ? undefined : { label: formatChange(delta), tone: Math.abs(delta) < 0.005 ? "neutral" : delta > 0 ? "good" : "bad" }} />
        <Stat label="Average deal" value={t.avg_cents === null ? "–" : money(t.avg_cents, cur)} />
        <Stat label="Time to close" value={t.avg_days === null ? "–" : `${Math.round(t.avg_days)} ${Math.round(t.avg_days) === 1 ? "day" : "days"}`} />
        <Stat label="Open pipeline, weighted" value={open ? money(Number(open.weighted_cents), cur) : "–"} />
      </StatGrid>
      <p className="text-meta text-fg-2">
        {deals(t.deals)} won{t.prev_deals ? `, against ${t.prev_deals} before` : ""}. Time to close runs from adding a deal to winning it.
        {open ? ` ${deals(Number(open.deals))} open, worth ${money(Number(open.value_cents), cur)} in all.` : ""}
      </p>

      <Section card title="Won by month">
        <StackedBarChart
          periods={series.map((p) => `${p.month}-01`)}
          series={[{ name: "Won", colour: CHART.line, values: series.map((p) => p.value_cents / 100) }]}
          format={fmt}
          label={`Won revenue by month, last ${span}`}
          totalName="Total"
          empty="Nothing won in this span yet."
        />
      </Section>

      <div className="grid gap-section lg:grid-cols-2">
        <Section title="By source" card flush>
          <Rows
            empty="Nothing won in this span yet."
            rows={report.by_source.filter((r) => r.currency === cur).map((r) => ({ key: r.source, label: SOURCE[r.source] ?? r.source, value: money(Number(r.value_cents), cur), meta: deals(Number(r.deals)) }))}
          />
        </Section>
        <Section title="By campaign" card flush>
          <Rows
            empty="No won deals with people from a campaign in this span."
            rows={report.by_campaign
              .filter((r) => r.currency === cur)
              .map((r) => ({
                key: r.campaign_id,
                label: (
                  <Link href={`/app/${slug}/outreach/campaigns/${r.campaign_id}`} className="text-sage hover:underline">
                    {r.name}
                  </Link>
                ),
                value: money(Number(r.value_cents), cur),
                meta: deals(Number(r.deals)),
              }))}
          />
        </Section>
      </div>
      {others.length ? (
        <p className="text-meta text-fg-2">
          Also won in other currencies, not converted:{" "}
          {others
            .map((c) => totalsFor(report, c))
            .map((x, i) => `${money(x.value_cents, others[i]!)} (${deals(x.deals)})`)
            .join(", ")}
          .
        </p>
      ) : null}
    </Section>
  );
}
