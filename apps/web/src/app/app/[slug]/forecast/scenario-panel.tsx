"use client";

import { useState } from "react";
import { scenario, type ScenarioOutcome } from "@climbos/forecast";
import { Banner, NumberInput, Section, Slider, Stat, StatGrid } from "@/components/ui";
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

function LeverSlider({ label, value, onChange, min, max, step, suffix, hint }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; suffix: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center justify-between text-ui font-medium">
        {label}
        <span className="tnum text-fg-2">{value > 0 && suffix === "%" ? "+" : ""}{value}{suffix === "%" ? "%" : ""}</span>
      </span>
      <Slider min={min} max={max} step={step} value={value} onValueChange={onChange} aria-label={label} />
      {hint ? <span className="text-meta text-fg-2">{hint}</span> : null}
    </div>
  );
}

/** What-if changes on the last 30 days. The page shows it only when there are orders and sales. */
export function ScenarioPanel({ base, currency }: { base: ScenarioInputs; currency: string | null }) {
  const [visitorsPct, setVisitors] = useState(0);
  const [conversionRatePct, setConversion] = useState(0);
  const [aovPct, setAov] = useState(0);
  const [extraAds, setExtraAds] = useState(0);
  const knownMargin = base.revenue && base.cogs !== null ? Math.round((1 - base.cogs / base.revenue) * 100) : null;
  const [margin, setMargin] = useState(knownMargin ?? DEFAULT_MARGIN);

  if (!base.orders || !base.revenue) return null;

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
  const delta = (v: number, fmt: (n: number) => string) =>
    Math.abs(v) < 0.005 ? { label: "No change", tone: "neutral" as const } : { label: `${v > 0 ? "+" : "−"}${fmt(Math.abs(v))}`, tone: v > 0 ? ("good" as const) : ("bad" as const) };

  return (
    <Section
      card
      title="What if…"
      description={`From your last ${base.days} days: ${hasVisitors ? `${Math.round(visitors).toLocaleString("en-GB")} visits, ` : ""}${Math.round(base.orders).toLocaleString("en-GB")} orders and ${money(base.revenue)} in sales${ads ? `, with ${money(ads)} on ads` : ""}.`}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <LeverSlider label={hasVisitors ? "Visitors" : "Orders"} value={visitorsPct} onChange={setVisitors} min={-50} max={100} step={5} suffix="%" hint={hasVisitors ? undefined : "No visit numbers yet (connect Google on Measure), so this changes orders directly."} />
        {hasVisitors ? <LeverSlider label="Conversion rate" value={conversionRatePct} onChange={setConversion} min={-50} max={100} step={5} suffix="%" hint={`Now ${((base.orders / visitors) * 100).toFixed(2)}% of visits order.`} /> : null}
        <LeverSlider label="Average order value" value={aovPct} onChange={setAov} min={-50} max={100} step={5} suffix="%" hint={`Now ${money(base.revenue / base.orders)}.`} />
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Extra ad spend over {base.days} days</span>
          <NumberInput min={-ads} step={50} value={extraAds} onValueChange={(v) => setExtraAds(Math.max(-ads, v ?? 0))} aria-label={`Extra ad spend over ${base.days} days`} />
          <span className="text-meta text-fg-2">Counted as a cost only. Pair it with the visitor change you expect it to bring.</span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Gross margin %</span>
          <NumberInput min={-100} max={100} step={1} value={margin} onValueChange={(v) => setMargin(Math.min(100, Math.max(-100, v ?? 0)))} aria-label="Gross margin %" />
          <span className="text-meta text-fg-2">{knownMargin !== null ? "From your product costs (some may be estimated)." : `No product costs yet, so ${DEFAULT_MARGIN}% is a guess. Change it to yours.`}</span>
        </label>
      </div>
      {error ? (
        <Banner tone="bad">{error}</Banner>
      ) : result ? (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="text-meta text-fg-2">Over {base.days} days. Orders are visitors times conversion, sales are orders times order value, and profit is sales times margin, less ad spend.</p>
          <StatGrid count={3}>
            {[
              { label: "Orders", v: result.orders, d: result.delta.orders, f: (n: number) => Math.round(n).toLocaleString("en-GB") },
              { label: "Sales", v: result.revenue, d: result.delta.revenue, f: money },
              { label: "Profit after ads", v: result.contributionProfit, d: result.delta.contributionProfit, f: money },
            ].map((o) => (
              <Stat key={o.label} label={o.label} value={o.f(o.v)} delta={delta(o.d, o.f)} />
            ))}
          </StatGrid>
        </div>
      ) : null}
    </Section>
  );
}
