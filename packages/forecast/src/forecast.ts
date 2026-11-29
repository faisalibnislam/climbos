import { fitModel, type MethodName } from "./models";
import { dateFromDay, prepareHistory, type Point } from "./prepare";

export type ForecastPoint = { date: string; mean: number; low80: number; high80: number; low95: number; high95: number };

export type Forecast = {
  method: MethodName;
  points: ForecastPoint[];
  /**
   * Rolling-origin backtest of the chosen method on the history.
   * mape is a fraction (0.12 = 12%) over non-zero actuals; mase is scaled by the
   * in-sample (seasonal) naive error. Either is null when it can't be computed.
   */
  backtest: { mape: number | null; mase: number | null; folds: number };
  /** Season length actually used (null for none). */
  seasonality: number | null;
};

export type ForecastOptions = {
  /** Season length in days; null turns seasonality off; omitted means detect weekly seasonality. */
  seasonality?: 7 | 30 | 365 | null;
  method?: "auto" | MethodName;
  /** Count metrics (orders, sessions, leads) fill missing days with 0; others interpolate. */
  countMetric?: boolean;
  /** Clip forecasts and bands at 0. Defaults to true when the history has no negative values. */
  nonNegative?: boolean;
};

export const MIN_POINTS = 14;
const METHODS: MethodName[] = ["seasonal_naive", "drift", "ets", "theta"];
const TARGET_FOLDS = 20;
const MAX_ORIGINS = 60;

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Autocorrelation of the first differences at a given lag. */
function diffAutocorrelation(y: number[], lag: number): number {
  const d = y.slice(1).map((v, i) => v - y[i]!);
  const n = d.length;
  if (n <= lag + 1) return 0;
  const mean = d.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let t = 0; t < n; t++) {
    den += (d[t]! - mean) ** 2;
    if (t >= lag) num += (d[t]! - mean) * (d[t - lag]! - mean);
  }
  return den === 0 ? 0 : num / den;
}

function chooseSeasonality(y: number[], requested: ForecastOptions["seasonality"]): number | null {
  if (requested === null) return null;
  if (requested !== undefined) return y.length >= 2 * requested ? requested : null;
  // Detect weekly seasonality: differences of a weekly pattern correlate at lag 7.
  return y.length >= 28 && diffAutocorrelation(y, 7) > 0.2 ? 7 : null;
}

type Backtest = {
  /** errors[k-1] holds actual - forecast at step k across origins. */
  errors: number[][];
  absErrors: number[];
  apes: number[];
  folds: number;
};

function backtest(method: MethodName, y: number[], m: number | null, steps: number): Backtest {
  const n = y.length;
  const minTrain = Math.max(7, Math.ceil(n / 2));
  const origins: number[] = [];
  for (let j = 1; j <= steps + TARGET_FOLDS - 1; j++) {
    const o = n - j;
    if (o < minTrain) break;
    origins.push(o);
  }
  // Keep long histories fast: spread at most MAX_ORIGINS origins evenly.
  const picked =
    origins.length <= MAX_ORIGINS
      ? origins
      : Array.from({ length: MAX_ORIGINS }, (_, i) => origins[Math.round((i * (origins.length - 1)) / (MAX_ORIGINS - 1))]!);
  const errors: number[][] = Array.from({ length: steps }, () => []);
  const absErrors: number[] = [];
  const apes: number[] = [];
  for (const o of picked) {
    const h = Math.min(steps, n - o);
    const fc = fitModel(method, y.slice(0, o), m)(h);
    for (let k = 0; k < h; k++) {
      const actual = y[o + k]!;
      const e = actual - fc[k]!;
      errors[k]!.push(e);
      absErrors.push(Math.abs(e));
      if (actual !== 0) apes.push(Math.abs(e) / Math.abs(actual));
    }
  }
  return { errors, absErrors, apes, folds: picked.length };
}

function naiveScale(y: number[], m: number | null): number {
  const lag = m && y.length > m ? m : 1;
  let sum = 0;
  for (let t = lag; t < y.length; t++) sum += Math.abs(y[t]! - y[t - lag]!);
  return y.length > lag ? sum / (y.length - lag) : 0;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Interval offsets (actual - forecast quantiles) for forecast step k. Errors
 * from nearby backtest steps are pooled and rescaled by sqrt(k / j), which also
 * extends the bands past the backtested horizon.
 */
function offsets(errors: number[][], k: number): [number, number, number, number] {
  const steps = errors.length;
  const centre = Math.min(k, steps);
  let pool: number[] = [];
  for (let j = Math.max(1, centre - 2); j <= Math.min(steps, centre + 2); j++) {
    for (const e of errors[j - 1]!) pool.push(e * Math.sqrt(k / j));
  }
  if (pool.length < 8) {
    pool = [];
    errors.forEach((es, i) => es.forEach((e) => pool.push(e * Math.sqrt(k / (i + 1)))));
  }
  pool.sort((a, b) => a - b);
  return [quantile(pool, 0.1), quantile(pool, 0.9), quantile(pool, 0.025), quantile(pool, 0.975)];
}

/**
 * Forecast a daily series. With method "auto" (the default) the method with the
 * lowest rolling-origin backtest MASE is used. Bands come from the backtest
 * errors (empirical quantiles) and never narrow as the horizon grows.
 */
export function forecast(history: Point[], horizonDays: number, opts: ForecastOptions = {}): Forecast {
  if (!Number.isInteger(horizonDays) || horizonDays < 1) {
    throw new Error(`horizonDays must be a positive whole number, got ${horizonDays}`);
  }
  const { start, values: y } = prepareHistory(history, opts.countMetric ?? false);
  if (y.length < MIN_POINTS) {
    throw new Error(`Forecasting needs at least ${MIN_POINTS} days of history; got ${y.length}`);
  }
  const n = y.length;
  const m = chooseSeasonality(y, opts.seasonality);
  const steps = Math.min(horizonDays, Math.max(1, Math.floor(n / 3)));
  const scale = naiveScale(y, m);

  const requested = opts.method ?? "auto";
  if (requested !== "auto" && !METHODS.includes(requested)) throw new Error(`Unknown method: ${requested}`);
  const candidates = requested === "auto" ? METHODS : [requested];
  let best: { method: MethodName; bt: Backtest; score: number } | null = null;
  for (const method of candidates) {
    const bt = backtest(method, y, m, steps);
    const mae = mean(bt.absErrors) ?? Number.POSITIVE_INFINITY;
    const score = scale > 0 ? mae / scale : mae;
    // Ties go to the earlier (simpler) method.
    if (!best || score < best.score - 1e-12) best = { method, bt, score };
  }
  const chosen = best!;

  const nonNegative = opts.nonNegative ?? y.every((v) => v >= 0);
  const clip = (v: number) => (nonNegative ? Math.max(0, v) : v);
  const means = fitModel(chosen.method, y, m)(horizonDays);
  const points: ForecastPoint[] = [];
  let lo80 = 0;
  let hi80 = 0;
  let lo95 = 0;
  let hi95 = 0;
  for (let k = 1; k <= horizonDays; k++) {
    const [q10, q90, q025, q975] = offsets(chosen.bt.errors, k);
    // Widen only: each offset keeps the most extreme value seen so far, and the band holds the mean.
    lo80 = Math.min(lo80, q10);
    hi80 = Math.max(hi80, q90);
    lo95 = Math.min(lo95, q025, lo80);
    hi95 = Math.max(hi95, q975, hi80);
    const mu = means[k - 1]!;
    points.push({
      date: dateFromDay(start + n - 1 + k),
      mean: clip(mu),
      low80: clip(mu + lo80),
      high80: clip(mu + hi80),
      low95: clip(mu + lo95),
      high95: clip(mu + hi95),
    });
  }

  const mae = mean(chosen.bt.absErrors);
  return {
    method: chosen.method,
    points,
    backtest: {
      mape: mean(chosen.bt.apes),
      mase: mae !== null && scale > 0 ? mae / scale : null,
      folds: chosen.bt.folds,
    },
    seasonality: m,
  };
}
