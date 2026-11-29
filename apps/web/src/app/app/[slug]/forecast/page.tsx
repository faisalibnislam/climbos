import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { forecast, MIN_POINTS, type Forecast, type MethodName } from "@climbos/forecast";
import { ButtonLink, Card, EmptyState, Eyebrow, Pill } from "@/components/ui";
import { IconTrend } from "@/components/icons";
import { ForecastChart } from "@/components/charts";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { dailyTotals, forecastHistoryDays, formatMoney, isCommerceProvider, isoDay, loadFacts, preferCommerce, shiftDay, sumFact, type CommerceSettings } from "@/lib/money";
import { commerceAvailability } from "@/lib/commerce-connect";
import { StoreComingSoon } from "@/components/store-coming-soon";
import { PageHeader, PageSkeleton } from "../page-header";
import { ScenarioPanel, type ScenarioInputs } from "./scenario-panel";

export const metadata: Metadata = { title: "Forecast" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ metric?: string; h?: string }> };

export default function ForecastPage(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ForecastContent {...props} />
    </Suspense>
  );
}

const CHOICES = [
  { id: "revenue", label: "Revenue", money: true },
  { id: "orders", label: "Orders" },
  { id: "sessions", label: "Website visits" },
  { id: "conversions", label: "Conversions" },
  { id: "leads", label: "Leads" },
  { id: "new_customers", label: "New customers" },
  { id: "search_clicks", label: "Search clicks" },
  { id: "ad_spend", label: "Ad spend", money: true },
] as const;
const HORIZONS = [30, 90, 180] as const;
const SHOWN_HISTORY = 120;

const METHOD_LABELS: Record<MethodName, { name: string; about: string }> = {
  seasonal_naive: { name: "Seasonal naive", about: "repeats the most recent week" },
  drift: { name: "Drift", about: "extends the straight-line trend from first to last day" },
  ets: { name: "Exponential smoothing", about: "weights recent days more, with trend and weekly pattern when present" },
  theta: { name: "Theta", about: "blends a long-run trend with smoothed recent levels" },
};

async function ForecastContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();

  const today = isoDay(new Date());
  const storeAvail = commerceAvailability();
  const storeReady = storeAvail.shopify || storeAvail.woocommerce || storeAvail.stripe;
  const supabase = await createClient();
  const horizon = HORIZONS.find((h) => String(h) === sp.h) ?? 90;
  // As much history as the model uses for this horizon (its backtest covers up to a
  // third of the series), not always a year.
  const [{ data: conns }, rawFacts] = await Promise.all([
    supabase.from("connections").select("provider, settings").eq("workspace_id", ws.id),
    loadFacts(supabase, ws.id, shiftDay(today, -forecastHistoryDays(horizon, SHOWN_HISTORY))),
  ]);
  // Today's numbers are still arriving, so they'd drag every forecast down.
  const facts = preferCommerce(rawFacts).facts.filter((f) => f.date < today);
  const currency = (conns ?? []).filter((c) => isCommerceProvider(c.provider)).map((c) => (c.settings as CommerceSettings).currency).find(Boolean) ?? null;

  const available = CHOICES.filter((c) => facts.some((f) => f.metric === c.id));
  const choice = available.find((c) => c.id === sp.metric) ?? available[0] ?? CHOICES[0];
  const money = "money" in choice && choice.money;
  const fmt = (v: number) => (money ? formatMoney(v, currency, true) : Math.round(v).toLocaleString("en-GB", Math.abs(v) >= 10_000 ? { notation: "compact" } : undefined));
  const history = dailyTotals(facts, choice.id);
  const href = (m: string, h: number) => `/app/${slug}/forecast?metric=${m}&h=${h}`;

  let result: Forecast | null = null;
  let failed = false;
  if (history.length >= MIN_POINTS) {
    try {
      result = forecast(history, horizon, { countMetric: true });
    } catch (e) {
      console.error("[forecast] failed", choice.id, e instanceof Error ? e.message : e);
      failed = true;
    }
  }

  const lastDay = history[history.length - 1]?.date ?? today;
  const base = scenarioBase(facts, lastDay);

  return (
    <>
      <PageHeader title="Forecast" subtitle="Where your numbers are heading, with honest ranges, and what changes if you move the levers." />
      <div className="flex flex-col gap-6 p-6">
        {!available.length ? (
          storeReady ? (
            <EmptyState
              icon={<IconTrend />}
              title="Nothing to forecast yet"
              body="Forecasts use your daily numbers. Connect your store or payments on Money, or your website stats on Measure, and sync."
              action={<ButtonLink href={`/app/${slug}/money`}>Go to Money</ButtonLink>}
            />
          ) : (
            <>
              <StoreComingSoon />
              <EmptyState
                icon={<IconTrend />}
                title="Nothing to forecast yet"
                body="Forecasts use your daily numbers. Once your website visits come in on Measure, forecasts for them show up here."
                action={<ButtonLink href={`/app/${slug}/measure`} variant="secondary">Go to Measure</ButtonLink>}
              />
            </>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <nav aria-label="Metric" className="flex flex-wrap gap-1">
                {available.map((c) => (
                  <Link
                    key={c.id}
                    href={href(c.id, horizon)}
                    aria-current={c.id === choice.id ? "page" : undefined}
                    className={`flex h-7 items-center rounded-md border px-2.5 text-[13px] font-medium ${c.id === choice.id ? "border-line-3 bg-surface text-fg shadow-xs" : "border-transparent text-fg-2 hover:bg-hover hover:text-fg"}`}
                  >
                    {c.label}
                  </Link>
                ))}
              </nav>
              <nav aria-label="Horizon" className="flex gap-0.5 rounded-md border border-line-2 bg-surface-2 p-0.5">
                {HORIZONS.map((h) => (
                  <Link
                    key={h}
                    href={href(choice.id, h)}
                    aria-current={h === horizon ? "page" : undefined}
                    className={`flex h-7 items-center rounded-[5px] px-2.5 text-[13px] font-medium ${h === horizon ? "bg-surface text-fg shadow-xs" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
                  >
                    {h} days
                  </Link>
                ))}
              </nav>
            </div>

            {result ? (
              <ForecastCard result={result} history={history} horizon={horizon} label={choice.label} fmt={fmt} />
            ) : (
              <Card>
                <EmptyState
                  icon={<IconTrend />}
                  title={failed ? "We couldn't forecast this one" : `Not enough history for ${choice.label.toLowerCase()} yet`}
                  body={
                    failed
                      ? "Something in this history tripped the forecast. Try another metric or sync again."
                      : `Forecasts need at least ${MIN_POINTS} days of numbers; this has ${history.length}. Keep your sources synced and check back soon.`
                  }
                />
              </Card>
            )}

            <ScenarioPanel base={base} currency={currency} storeReady={storeReady} />
          </>
        )}
      </div>
    </>
  );
}

function ForecastCard({ result, history, horizon, label, fmt }: { result: Forecast; history: { date: string; value: number }[]; horizon: number; label: string; fmt: (v: number) => string }) {
  const total = result.points.reduce((n, p) => n + p.mean, 0);
  const recent = history.slice(-horizon);
  const recentTotal = recent.reduce((n, p) => n + p.value, 0);
  const change = recentTotal > 0 && recent.length === horizon ? (total - recentTotal) / recentTotal : null;
  const method = METHOD_LABELS[result.method];
  const mase = result.backtest.mase;
  const last = result.points[result.points.length - 1]!;
  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Eyebrow>Expected {label.toLowerCase()}, next {horizon} days</Eyebrow>
          <span className="figure text-[26px] leading-none">{fmt(total)}</span>
          {change !== null ? <span className="text-xs text-fg-3">{change >= 0 ? "Up" : "Down"} {Math.abs(Math.round(change * 100))}% on the last {horizon} days ({fmt(recentTotal)})</span> : null}
        </div>
        <div className="flex flex-col gap-1">
          <Eyebrow>Day {horizon} range</Eyebrow>
          <span className="figure text-[15px]">{fmt(last.low80)} – {fmt(last.high80)}</span>
          <span className="text-xs text-fg-3">80% likely. 95%: {fmt(last.low95)} – {fmt(last.high95)}</span>
        </div>
        <div className="flex flex-col gap-1">
          <Eyebrow>How reliable</Eyebrow>
          <span className="flex items-center gap-2 text-[13px] font-medium">
            {mase === null ? <Pill>Not tested yet</Pill> : mase < 1 ? <Pill tone="good">Good guide</Pill> : <Pill tone="warn">Rough guide</Pill>}
          </span>
          <span className="text-xs text-fg-3">
            climbOS tried four ways of forecasting on your own past numbers and picked the one that guessed best. This one {method.about}.
            {mase !== null && mase >= 1 ? " It only just beats repeating the past, so treat it as rough." : ""}
          </span>
        </div>
      </div>
      <ForecastChart history={history.slice(-SHOWN_HISTORY)} forecast={result.points} format={fmt} label={`${label} history and forecast`} />
      <div className="flex flex-wrap items-center gap-4 text-xs text-fg-3">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-fg-2" />Actual</span>
        <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-leaf" />Forecast</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-lime/60" />80% range</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-lime-soft" />95% range</span>
        <span>Based on {history.length} days{result.seasonality ? `, with a ${result.seasonality}-day pattern` : ""}. Small businesses have bumpy numbers, so ranges are wide on purpose.</span>
      </div>
    </Card>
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
