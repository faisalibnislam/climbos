// Intent strength bands (Very High to Very Low, configurable thresholds) and
// trends (rising, falling, stable, new, renewed, spike) from the daily score
// history. Safe in the browser.

export const BANDS = ["very_high", "high", "medium", "low", "very_low"] as const;
export type Band = (typeof BANDS)[number];
export const BAND_LABEL: Record<Band, string> = { very_high: "Very High", high: "High", medium: "Medium", low: "Low", very_low: "Very Low" };
export const isBand = (v: unknown): v is Band => typeof v === "string" && (BANDS as readonly string[]).includes(v);

/** The lowest score of each band but the last. */
export type BandThresholds = { very_high: number; high: number; medium: number; low: number };
export const DEFAULT_BANDS: BandThresholds = { very_high: 80, high: 60, medium: 40, low: 20 };

/** A workspace's thresholds: valid ones only, falling back to the defaults, always strictly falling. */
export function cleanBands(raw: unknown): BandThresholds {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_BANDS };
  for (const k of ["very_high", "high", "medium", "low"] as const) {
    const v = typeof r[k] === "string" ? Number(r[k]) : r[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 100) out[k] = Math.round(v);
  }
  return out.very_high > out.high && out.high > out.medium && out.medium > out.low ? out : { ...DEFAULT_BANDS };
}

export function bandOf(score: number | null | undefined, t: BandThresholds = DEFAULT_BANDS): Band | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  if (score >= t.very_high) return "very_high";
  if (score >= t.high) return "high";
  if (score >= t.medium) return "medium";
  if (score >= t.low) return "low";
  return "very_low";
}

export const TRENDS = ["spike", "rising", "new", "renewed", "stable", "falling"] as const;
export type Trend = (typeof TRENDS)[number];
export const TREND_LABEL: Record<Trend, string> = { spike: "Spike", rising: "Rising", new: "New", renewed: "Renewed", stable: "Stable", falling: "Falling" };
export const TREND_HELP: Record<Trend, string> = {
  spike: "Up 25 points or more within a week.",
  rising: "Up 5 points or more over two weeks.",
  new: "First buying intent seen in the last week.",
  renewed: "Back after a month or more with none.",
  stable: "Within 5 points of two weeks ago.",
  falling: "Down 5 points or more over two weeks.",
};
export const isTrend = (v: unknown): v is Trend => typeof v === "string" && (TRENDS as readonly string[]).includes(v);

/** Points that make a spike (within 7 days) and a rise or fall (over 14 days). */
export const SPIKE_POINTS = 25;
export const MOVE_POINTS = 5;

export type HistoryPoint = { day: string; intent: number | null };

const DAY_MS = 86_400_000;

/**
 * The trend of today's intent score against the daily history (any order;
 * today's own row is ignored). Null without a score today.
 */
export function trendOf(history: readonly HistoryPoint[], current: number | null, now: Date): Trend | null {
  if (current === null || !Number.isFinite(current)) return null;
  const today = now.toISOString().slice(0, 10);
  const past = history
    .filter((h) => h.day < today)
    .map((h) => ({ t: Date.parse(`${h.day}T00:00:00Z`), v: h.intent && h.intent > 0 ? h.intent : 0 }))
    .filter((h) => Number.isFinite(h.t))
    .sort((a, b) => a.t - b.t);
  const ago = (t: number) => (now.getTime() - t) / DAY_MS;
  const everBefore = past.some((h) => h.v > 0);
  const lastPositive = [...past].reverse().find((h) => h.v > 0);
  if (!everBefore) return current > 0 ? "new" : "stable";
  if (current > 0 && lastPositive && ago(lastPositive.t) >= 30) return "renewed";
  const week = past.filter((h) => ago(h.t) <= 7);
  const weekMin = week.length ? Math.min(...week.map((h) => h.v)) : null;
  if (weekMin !== null && current - weekMin >= SPIKE_POINTS) return "spike";
  // Two weeks ago (the nearest day at or before it, else the oldest we have).
  const ref = [...past].reverse().find((h) => ago(h.t) >= 14) ?? past[0]!;
  const delta = current - ref.v;
  if (delta >= MOVE_POINTS) return "rising";
  if (delta <= -MOVE_POINTS) return "falling";
  return "stable";
}
