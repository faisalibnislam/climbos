// Deterministic scenario planner: what happens to revenue and contribution
// profit if traffic, conversion, order value or ad spend change.

export type ScenarioBase = {
  /** Visitors (sessions) in the period. */
  visitors: number;
  /** Orders per visitor, as a fraction (0.02 = 2%). */
  conversionRate: number;
  /** Average order value. */
  aov: number;
  /** Gross margin after product costs, as a fraction (0.6 = 60%). */
  grossMargin: number;
  /** Ad spend in the period. */
  adSpend: number;
  /** Extra repeat orders per first order in the period, as a fraction (0.25 adds 25%). Default 0. */
  repeatRate?: number;
};

export type ScenarioChanges = Partial<{
  /** Percent change in visitors (10 = +10%). */
  visitorsPct: number;
  /** Percent change in conversion rate (10 = +10%, relative, not percentage points). */
  conversionRatePct: number;
  /** Percent change in average order value. */
  aovPct: number;
  /** Change in ad spend, in money (500 = spend 500 more). */
  adSpend: number;
}>;

export type ScenarioOutcome = { revenue: number; orders: number; contributionProfit: number };

function check(name: string, v: number | undefined, min: number, max = Number.POSITIVE_INFINITY): void {
  if (v === undefined) return;
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be a number between ${min} and ${max}, got ${v}`);
}

function outcome(visitors: number, cr: number, aov: number, gm: number, ads: number, repeat: number): ScenarioOutcome {
  const orders = visitors * cr * (1 + repeat);
  const revenue = orders * aov;
  return { orders, revenue, contributionProfit: revenue * gm - ads };
}

/**
 * orders = visitors x conversion rate x (1 + repeat rate)
 * revenue = orders x AOV
 * contribution profit = revenue x gross margin - ad spend
 * Changes are applied to the base and the result is compared with it.
 */
export function scenario(
  base: ScenarioBase,
  changes: ScenarioChanges,
): ScenarioOutcome & { delta: ScenarioOutcome } {
  check("visitors", base.visitors, 0);
  check("conversionRate", base.conversionRate, 0, 1);
  check("aov", base.aov, 0);
  check("grossMargin", base.grossMargin, -1, 1);
  check("adSpend", base.adSpend, 0);
  check("repeatRate", base.repeatRate, 0);
  check("visitorsPct", changes.visitorsPct, -100);
  check("conversionRatePct", changes.conversionRatePct, -100);
  check("aovPct", changes.aovPct, -100);
  check("adSpend change", changes.adSpend, -base.adSpend);

  const repeat = base.repeatRate ?? 0;
  const before = outcome(base.visitors, base.conversionRate, base.aov, base.grossMargin, base.adSpend, repeat);
  const cr = base.conversionRate * (1 + (changes.conversionRatePct ?? 0) / 100);
  if (cr > 1) throw new Error(`conversion rate after the change is above 100% (${cr})`);
  const after = outcome(
    base.visitors * (1 + (changes.visitorsPct ?? 0) / 100),
    cr,
    base.aov * (1 + (changes.aovPct ?? 0) / 100),
    base.grossMargin,
    base.adSpend + (changes.adSpend ?? 0),
    repeat,
  );
  return {
    ...after,
    delta: {
      revenue: after.revenue - before.revenue,
      orders: after.orders - before.orders,
      contributionProfit: after.contributionProfit - before.contributionProfit,
    },
  };
}
