import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { forecast, MIN_POINTS, type Forecast, type MethodName } from "@climbos/forecast";
import { Banner, ButtonLink, Card, EmptyState, LinkTabs, PageBody, PageHeader, PageSkeleton, Pill, Section, SegmentedLinks, Stat, StatGrid } from "@/components/ui";
import { IconTrend } from "@/components/icons";
import { CHART, ChartLegend, ForecastChart } from "@/components/charts";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { workspaceBySlug } from "@/lib/workspaces";
import { dailyTotals, forecastHistoryDays, formatChange, formatMoney, isCommerceProvider, isoDay, loadFacts, preferCommerce, shiftDay, sumFact, type CommerceSettings } from "@/lib/money";
import { commerceAvailability } from "@/lib/commerce-connect";
import { ScenarioPanel, type ScenarioInputs } from "./scenario-panel";
import { hasPipeline, PipelineForecast } from "./pipeline-forecast";
import type { RevenueReport } from "@/lib/revenue";

// The Mac app connects no store (owner, 2026-12-07): revenue comes from the pipeline, so no store prompts here.
const IN_MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: "Forecast" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ metric?: string; h?: string }> };

export default function ForecastPage(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={2} rows={0} tabs title="Forecast" label="Loading your forecast" />}>
      <ForecastContent {...props} />
    </Suspense>
  );
}

// `up`: whether more is good news for the business (ad spend going up isn't, by itself).
const CHOICES = [
  { id: "revenue", label: "Revenue", money: true, up: true },
  { id: "orders", label: "Orders", up: true },
  { id: "sessions", label: "Website visits", up: true },
  { id: "conversions", label: "Conversions", up: true },
  { id: "leads", label: "Leads", up: true },
  { id: "new_customers", label: "New customers", up: true },
  { id: "search_clicks", label: "Search clicks", up: true },
  { id: "ad_spend", label: "Ad spend", money: true, up: null },
] as const;
const HORIZONS = [30, 90, 180] as const;
const SHOWN_HISTORY = 120;

const METHOD_LABELS: Record<MethodName, { name: string; about: string }> = {
  seasonal_naive: { name: "Seasonal naive", about: "repeats the most recent week" },
  drift: { name: "Drift", about: "extends the straight-line trend from first to last day" },
  ets: { name: "Exponential smoothing", about: "weights recent days more, with trend and weekly pattern when present" },
  theta: { name: "Theta", about: "blends a long-run trend with smoothed recent levels" },
};

/**
 * The backtested forecast is the slow part and only changes when the
 * numbers do, so it is cached for days, keyed on the history and horizon.
 */
async function cachedForecast(history: { date: string; value: number }[], horizon: number): Promise<{ result: Forecast } | { error: string }> {
  "use cache";
  cacheLife("days");
  try {
    return { result: forecast(history, horizon, { countMetric: true }) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

async function ForecastContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();

  const today = isoDay(new Date());
  const storeAvail = commerceAvailability();
  const storeReady = !IN_MAC_APP && (storeAvail.shopify || storeAvail.woocommerce || storeAvail.stripe);
  const supabase = await createClient();
  const horizon = HORIZONS.find((h) => String(h) === sp.h) ?? 90;
  // As much history as the model uses for this horizon (its backtest covers up to a
  // third of the series), not always a year.
  const [connsRes, rawFacts, revenueRes] = await Promise.all([
    supabase.from("connections").select("provider, settings").eq("workspace_id", ws.id),
    loadFacts(supabase, ws.id, shiftDay(today, -forecastHistoryDays(horizon, SHOWN_HISTORY))),
    // Won deals and the open pipeline (migration 20261228700100); left out on a database without it.
    supabase.rpc("revenue_report", { ws: ws.id, months: 12 }),
  ]);
  const revenue = (revenueRes.error ? null : revenueRes.data) as RevenueReport | null;
  const pipeline = hasPipeline(revenue) ? <PipelineForecast slug={slug} report={revenue} /> : null;
  // Today's numbers are still arriving, so they'd drag every forecast down.
  const facts = preferCommerce(rawFacts).facts.filter((f) => f.date < today);
  const currency = (must(connsRes, "connections") ?? []).filter((c) => isCommerceProvider(c.provider)).map((c) => (c.settings as CommerceSettings).currency).find(Boolean) ?? null;

  const available = CHOICES.filter((c) => facts.some((f) => f.metric === c.id));
  // By default, the first number with enough history to forecast.
  const enough = (id: string) => new Set(facts.filter((f) => f.metric === id).map((f) => f.date)).size >= MIN_POINTS;
  const choice = available.find((c) => c.id === sp.metric) ?? available.find((c) => enough(c.id)) ?? available[0] ?? CHOICES[0];
  const money = "money" in choice && choice.money;
  const fmt = (v: number) => (money ? formatMoney(v, currency, true) : Math.round(v).toLocaleString("en-GB", Math.abs(v) >= 10_000 ? { notation: "compact" } : undefined));
  const history = dailyTotals(facts, choice.id);
  const href = (m: string, h: number) => `/app/${slug}/forecast?metric=${m}&h=${h}`;

  let result: Forecast | null = null;
  let failed = false;
  if (history.length >= MIN_POINTS) {
    const r = await cachedForecast(history, horizon);
    if ("result" in r) result = r.result;
    else {
      console.error("[forecast] failed", choice.id, r.error);
      failed = true;
    }
  }

  const lastDay = history[history.length - 1]?.date ?? today;
  const base = scenarioBase(facts, lastDay);

  return (
    <>
      <PageHeader
        title="Forecast"
        description="Where your numbers are heading, with honest ranges."
        actions={
          available.length ? (
            <SegmentedLinks aria-label="How far ahead" items={HORIZONS.map((h) => ({ href: href(choice.id, h), label: `${h} days`, active: h === horizon }))} />
          ) : null
        }
        tabs={available.length ? <LinkTabs aria-label="Number to forecast" items={available.map((c) => ({ href: href(c.id, horizon), label: c.label, active: c.id === choice.id }))} /> : undefined}
      />
      <PageBody width="dashboard">
        {pipeline}
        {!available.length ? (
          pipeline ? null : (
          <>
            <Card>
              <EmptyState
                icon={<IconTrend />}
                title="Nothing to forecast yet"
                body={storeReady ? "Forecasts use your daily numbers. Connect your store or payments on Money, or Google on Measure." : IN_MAC_APP ? "Forecasts use your won deals and daily numbers. Win a deal in Pipeline, or connect Google on Measure." : "Forecasts use your daily numbers. Connect Google on Measure and your visits show up here."}
                action={storeReady ? <ButtonLink href={`/app/${slug}/money`}>Connect on Money</ButtonLink> : <ButtonLink href={`/app/${slug}/measure`}>Connect on Measure</ButtonLink>}
              />
            </Card>
          </>
          )
        ) : (
          <>
            {result ? (
              <ForecastResult result={result} history={history} horizon={horizon} label={choice.label} up={choice.up} fmt={fmt} />
            ) : (
              <Card>
                <EmptyState
                  icon={<IconTrend />}
                  title={failed ? "We couldn't forecast this one" : `Not enough history for ${choice.label.toLowerCase()} yet`}
                  body={failed ? "Something in this history tripped the forecast. Try another number or sync again." : `Forecasts need at least ${MIN_POINTS} days of numbers, and this has ${history.length}. Keep your sources synced and check back soon.`}
                />
              </Card>
            )}

            {base.orders && base.revenue ? (
              <ScenarioPanel base={base} currency={currency} />
            ) : storeReady ? (
              <Banner tone="neutral">Try what-if changes once your store has orders in the last {base.days} days.</Banner>
            ) : null}
          </>
        )}
      </PageBody>
    </>
  );
}

function ForecastResult({
  result,
  history,
  horizon,
  label,
  up,
  fmt,
}: {
  result: Forecast;
  history: { date: string; value: number }[];
  horizon: number;
  label: string;
  up: boolean | null;
  fmt: (v: number) => string;
}) {
  const total = result.points.reduce((n, p) => n + p.mean, 0);
  const recent = history.slice(-horizon);
  const recentTotal = recent.reduce((n, p) => n + p.value, 0);
  const change = recentTotal > 0 && recent.length === horizon ? (total - recentTotal) / recentTotal : null;
  const method = METHOD_LABELS[result.method];
  const mase = result.backtest.mase;
  const last = result.points[result.points.length - 1]!;
  const tone = change === null || up === null || Math.abs(change) < 0.005 ? "neutral" : (change > 0) === up ? "good" : "bad";
  return (
    <>
      <StatGrid count={2}>
        <Stat
          label={`Expected ${label.toLowerCase()}, next ${horizon} days`}
          value={fmt(total)}
          delta={change === null ? undefined : { label: `${formatChange(change)} on the last ${horizon} days`, tone }}
        />
        <Stat label={`Likely range on day ${horizon}`} value={`${fmt(last.low80)} to ${fmt(last.high80)}`} />
      </StatGrid>
      <Section
        card
        title={`${label}: history and forecast`}
        actions={
          <ChartLegend
            items={[
              { label: "Actual", colour: CHART.actual },
              { label: "Forecast", colour: CHART.line, kind: "dashed" },
              { label: "80% range", colour: CHART.band80, kind: "box" },
              { label: "95% range", colour: CHART.band95, kind: "box" },
            ]}
          />
        }
      >
        <ForecastChart history={history.slice(-SHOWN_HISTORY)} forecast={result.points} format={fmt} integer label={`${label}: history and forecast`} />
        <div className="flex flex-col gap-1 border-t border-line pt-3">
          <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
            How reliable
            {mase === null ? <Pill>Not tested yet</Pill> : mase < 1 ? <Pill tone="good">Good guide</Pill> : <Pill tone="warn">Rough guide</Pill>}
          </p>
          <p className="max-w-prose text-meta text-fg-2">
            climbOS tried four ways of forecasting on your own past numbers and picked the one that guessed best. This one {method.about}.
            {mase !== null && mase >= 1 ? " It only just beats repeating the past, so treat it as rough." : ""} Based on {history.length} days
            {result.seasonality ? `, with a ${result.seasonality}-day pattern` : ""}. Small businesses have bumpy numbers, so the ranges are wide on purpose.
          </p>
        </div>
      </Section>
    </>
  );
}

/** The last 30 days, as the starting point for what-if scenarios. */
function scenarioBase(facts: Parameters<typeof sumFact>[0], to: string): ScenarioInputs {
  const from = shiftDay(to, -29);
  return {
    days: 30,
    visitors: sumFact(facts, "sessions", from, to),
    orders: sumFact(facts, "orders", from, to),
    revenue: sumFact(facts, "revenue", from, to),
    cogs: sumFact(facts, "cogs", from, to),
    adSpend: sumFact(facts, "ad_spend", from, to),
  };
}
