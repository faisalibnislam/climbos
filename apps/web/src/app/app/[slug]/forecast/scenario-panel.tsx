"use client";

import { useState } from "react";
import { scenario, type ScenarioOutcome } from "@climbos/forecast";
import { Card, Eyebrow, inputClass } from "@/components/ui";
import { formatMoney } from "@/lib/money";

/** Totals over the base window; null where no source reports the number. */
export type ScenarioInputs = {
  days: number;
  visitors: number | null;
  orders: number | null;
  revenue: number | null;
  cogs: number | null;
  adSpend: number | null;
};

const DEFAULT_MARGIN = 50;

function Slider({ label, value, onChange, min, max, step, suffix, hint }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; suffix: string; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-center justify-between text-[13px] font-medium">
        {label}
        <span className="figure text-fg-2">{value > 0 && suffix === "%" ? "+" : ""}{value}{suffix === "%" ? "%" : ""}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="accent-[var(--leaf)]" />
      {hint ? <span className="text-xs text-fg-3">{hint}</span> : null}
    </label>
  );
}

export function ScenarioPanel({ base, currency, storeReady = true }: { base: ScenarioInputs; currency: string | null; storeReady?: boolean }) {
  const [visitorsPct, setVisitors] = useState(0);
  const [conversionRatePct, setConversion] = useState(0);
  const [aovPct, setAov] = useState(0);
  const [extraAds, setExtraAds] = useState(0);
  const knownMargin = base.revenue && base.cogs !== null ? Math.round((1 - base.cogs / base.revenue) * 100) : null;
  const [margin, setMargin] = useState(knownMargin ?? DEFAULT_MARGIN);

  if (!base.orders || !base.revenue) {
    return (
      <Card className="flex flex-col gap-1 p-4">
        <h2 className="text-[13px] font-medium">What if…</h2>
        <p className="text-xs text-fg-3">{storeReady
            ? `Try what-if changes once there are orders and sales from the last ${base.days} days. Connect your store or payments on Money and sync.`
            : "Try what-if changes once store connections arrive. They're coming soon."}</p>
      </Card>
    );
  }

  // Without visitor numbers, changes act on orders directly (visitors = orders, conversion = 100%).
  const hasVisitors = !!base.visitors && base.visitors >= base.orders;
  const visitors = hasVisitors ? base.visitors! : base.orders;
  const ads = base.adSpend ?? 0;
  const money = (v: number) => formatMoney(v, currency);
  let result: (ScenarioOutcome & { delta: ScenarioOutcome }) | null = null;
  let error: string | null = null;
  try {
    result = scenario(
      { visitors, conversionRate: base.orders / visitors, aov: base.revenue / base.orders, grossMargin: margin / 100, adSpend: ads },
      { visitorsPct, conversionRatePct: hasVisitors ? conversionRatePct : 0, aovPct, adSpend: extraAds },
    );
  } catch (e) {
    error = e instanceof Error && e.message.includes("above 100%") ? "That conversion change would mean more orders than visitors." : "Those numbers don't work together. Try smaller changes.";
  }
  const delta = (v: number, fmt: (n: number) => string) => (
    <span className={`text-xs ${Math.abs(v) < 0.005 ? "text-fg-3" : v > 0 ? "text-sage" : "text-red"}`}>{v > 0 ? "+" : v < 0 ? "−" : "±"}{fmt(Math.abs(v))}</span>
  );

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-[13px] font-medium">What if…</h2>
        <p className="text-xs text-fg-3">
          Starting from your last {base.days} days: {hasVisitors ? `${Math.round(visitors).toLocaleString("en-GB")} visits, ` : ""}{Math.round(base.orders).toLocaleString("en-GB")} orders, {money(base.revenue)} revenue
          {ads ? `, ${money(ads)} ad spend` : ""}. Orders = visitors × conversion; revenue = orders × order value; profit = revenue × margin − ad spend.
        </p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Slider label={hasVisitors ? "Visitors" : "Orders"} value={visitorsPct} onChange={setVisitors} min={-50} max={100} step={5} suffix="%" hint={hasVisitors ? undefined : "No visitor numbers yet (connect Analytics on Measure), so this changes orders directly."} />
        {hasVisitors ? <Slider label="Conversion rate" value={conversionRatePct} onChange={setConversion} min={-50} max={100} step={5} suffix="%" hint={`Now ${((base.orders / visitors) * 100).toFixed(2)}% of visits order. Relative change.`} /> : null}
        <Slider label="Average order value" value={aovPct} onChange={setAov} min={-50} max={100} step={5} suffix="%" hint={`Now ${money(base.revenue / base.orders)}.`} />
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Extra ad spend over {base.days} days</span>
          <input type="number" min={-ads} step={50} value={extraAds} onChange={(e) => setExtraAds(Math.max(-ads, Number(e.target.value) || 0))} className={inputClass} />
          <span className="text-xs text-fg-3">Counted as a cost only. Pair it with the visitor change you expect it to buy.</span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Gross margin %</span>
          <input type="number" min={-100} max={100} step={1} value={margin} onChange={(e) => setMargin(Math.min(100, Math.max(-100, Number(e.target.value) || 0)))} className={inputClass} />
          <span className="text-xs text-fg-3">{knownMargin !== null ? "From your product costs (some may be estimated)." : `No product costs yet, so ${DEFAULT_MARGIN}% is a guess. Change it to yours.`}</span>
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-red">{error}</p>
      ) : result ? (
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
          {[
            { label: "Orders", v: result.orders, d: result.delta.orders, f: (n: number) => Math.round(n).toLocaleString("en-GB") },
            { label: "Revenue", v: result.revenue, d: result.delta.revenue, f: money },
            { label: "Contribution profit", v: result.contributionProfit, d: result.delta.contributionProfit, f: money },
          ].map((o) => (
            <div key={o.label} className="flex flex-col gap-1">
              <Eyebrow>{o.label} · {base.days} days</Eyebrow>
              <span className="figure text-[22px] leading-none">{o.f(o.v)}</span>
              {delta(o.d, o.f)}
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
