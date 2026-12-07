import Link from "next/link";
import { ChartLegend, CHART, StackedBarChart } from "@/components/charts";
import { Section, Stat, StatGrid } from "@/components/ui";
import { mainCurrency, MIN_TYPICAL_MONTHS, pipelineForecast, wonByMonth, type RevenueReport } from "@/lib/revenue";
import { money } from "../leads/pipeline/stages";

// Forecast › Revenue from the pipeline (docs/gaps-2026-12.md G32): the same won-by-month series as Money › Revenue,
// plus the open deals weighted by their chance of winning (the deal's own, else its stage's). lib/revenue.ts
// pipelineForecast does the sums.

const HORIZON = 3;
const SHOWN_PAST = 6;

/** Whether the report has anything to forecast from. */
export function hasPipeline(r: RevenueReport | null): r is RevenueReport {
  return !!r && (r.by_month.length > 0 || r.open.length > 0);
}

export function PipelineForecast({ slug, report, now = new Date() }: { slug: string; report: RevenueReport; now?: Date }) {
  const cur = mainCurrency(report);
  const f = pipelineForecast(report, cur, now, HORIZON);
  const past = wonByMonth(report, cur, now).slice(0, -1).slice(-SHOWN_PAST);
  const periods = [...past.map((p) => `${p.month}-01`), ...f.months.map((m) => `${m.month}-01`)];
  const won = [...past.map((p) => p.value_cents / 100), ...f.months.map((m) => m.won_cents / 100)];
  const pipeline = [...past.map(() => 0), ...f.months.map((m) => m.pipeline_cents / 100)];
  const topUp = [...past.map(() => 0), ...f.months.map((m) => Math.max(0, m.expected_cents - m.won_cents - m.pipeline_cents) / 100)];
  const fmt = (v: number) => money(v * 100, cur);
  return (
    <Section
      title="Revenue from your pipeline"
      description={`The next ${HORIZON} months, from deals you've won and the ones still open.`}
      actions={
        <Link href={`/app/${slug}/leads/pipeline`} className="text-ui text-sage hover:underline">
          Open Pipeline
        </Link>
      }
    >
      <StatGrid count={3}>
        <Stat label={`Expected, next ${HORIZON} months`} value={money(f.expected_cents, cur)} />
        <Stat label="A typical month" value={f.typical_cents === null ? "–" : money(f.typical_cents, cur)} />
        <Stat label="Open pipeline, weighted" value={money(f.weighted_cents, cur)} />
      </StatGrid>
      <p className="text-meta text-fg-2">
        {f.typical_cents === null
          ? `A typical month needs ${MIN_TYPICAL_MONTHS} full months since your first win, so for now this counts open deals only.`
          : `A typical month averages your last ${f.typical_months} full months of wins.`}{" "}
        Each month expects the larger of a typical month and the open deals due then, weighted by their chance of winning.
      </p>
      <Section
        card
        title="Won and expected by month"
        actions={
          <ChartLegend
            items={[
              { label: "Won", colour: CHART.line, kind: "box" },
              { label: "Open deals, weighted", colour: CHART.band80, kind: "box" },
              { label: "Typical month", colour: CHART.neutral, kind: "box" },
            ]}
          />
        }
      >
        <StackedBarChart
          periods={periods}
          series={[
            { name: "Won", colour: CHART.line, values: won },
            { name: "Open deals, weighted", colour: CHART.band80, values: pipeline },
            { name: "Typical month", colour: CHART.neutral, values: topUp },
          ]}
          format={fmt}
          label={`Won revenue by month and the next ${HORIZON} months expected`}
          totalName="Expected"
          empty="Nothing won or open yet."
        />
      </Section>
      {f.unscheduled_cents > 0 ? (
        <p className="text-meta text-fg-2">
          {money(f.unscheduled_cents, cur)} of the weighted pipeline has no expected close date, so it&apos;s spread evenly. Add close dates on each deal for a sharper forecast.
        </p>
      ) : null}
    </Section>
  );
}
