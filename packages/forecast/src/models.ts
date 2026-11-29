// Point-forecast models. Each takes a training series and returns a function
// that forecasts h steps past its end. All are deterministic.

export type MethodName = "seasonal_naive" | "drift" | "ets" | "theta";
export type Model = (h: number) => number[];

/** Seasonal naive: repeat the last full season (plain naive when m is 1). */
export function seasonalNaive(y: number[], m: number): Model {
  const n = y.length;
  const lag = m > 1 && n >= m ? m : 1;
  // Step i (0-based) copies the value one season before it, within the last season.
  return (h) => Array.from({ length: h }, (_, i) => y[n - lag + (i % lag)]!);
}

/** Random walk with drift: the line from the first to the last point, extended. */
export function drift(y: number[]): Model {
  const n = y.length;
  const slope = n > 1 ? (y[n - 1]! - y[0]!) / (n - 1) : 0;
  return (h) => Array.from({ length: h }, (_, i) => y[n - 1]! + slope * (i + 1));
}

/** Additive seasonal indices from a centred moving average (classical decomposition). */
export function seasonalIndices(y: number[], m: number): number[] | null {
  const n = y.length;
  if (m < 2 || n < 2 * m) return null;
  const sums = new Array<number>(m).fill(0);
  const counts = new Array<number>(m).fill(0);
  const half = Math.floor(m / 2);
  // Prefix sums for the moving average.
  const pre = [0];
  for (const v of y) pre.push(pre[pre.length - 1]! + v);
  const window = (a: number, b: number) => (pre[b + 1]! - pre[a]!) / (b - a + 1);
  for (let t = half; t < n - half; t++) {
    let trend: number;
    if (m % 2 === 1) {
      trend = window(t - half, t + half);
    } else {
      // 2 x m moving average.
      if (t - half < 0 || t + half > n - 1) continue;
      trend = (window(t - half, t + half - 1) + window(t - half + 1, t + half)) / 2;
    }
    sums[t % m]! += y[t]! - trend;
    counts[t % m]! += 1;
  }
  const idx = sums.map((s, j) => (counts[j]! > 0 ? s / counts[j]! : 0));
  const mean = idx.reduce((a, b) => a + b, 0) / m;
  return idx.map((v) => v - mean);
}

/** Wrap a non-seasonal model so it runs on the seasonally adjusted series. */
function withSeasonality(y: number[], m: number | null, fit: (adj: number[]) => Model): Model {
  const idx = m ? seasonalIndices(y, m) : null;
  if (!idx || !m) return fit(y);
  const n = y.length;
  const inner = fit(y.map((v, t) => v - idx[t % m]!));
  return (h) => inner(h).map((v, i) => v + idx[(n + i) % m]!);
}

const ALPHAS = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99];

/** Simple exponential smoothing: best alpha by one-step squared error. */
function sesFit(y: number[]): { level: number; alpha: number; sse: number } {
  let best = { level: y[y.length - 1]!, alpha: 0.5, sse: Number.POSITIVE_INFINITY };
  for (const alpha of ALPHAS) {
    let level = y[0]!;
    let sse = 0;
    for (let t = 1; t < y.length; t++) {
      const e = y[t]! - level;
      sse += e * e;
      level += alpha * e;
    }
    if (sse < best.sse) best = { level, alpha, sse };
  }
  return best;
}

const BETAS = [0.01, 0.05, 0.1, 0.2, 0.3];
const PHIS = [0.8, 0.9, 0.98, 1];

/** Holt's linear trend (additive, optionally damped): best parameters by one-step squared error. */
function holtFit(y: number[]): { level: number; trend: number; phi: number; sse: number } {
  let best = { level: y[y.length - 1]!, trend: 0, phi: 1, sse: Number.POSITIVE_INFINITY };
  const k = Math.min(y.length - 1, 7);
  const b0 = k > 0 ? (y[k]! - y[0]!) / k : 0;
  for (const alpha of ALPHAS) {
    for (const beta of BETAS) {
      for (const phi of PHIS) {
        let level = y[0]!;
        let trend = b0;
        let sse = 0;
        for (let t = 1; t < y.length; t++) {
          const fc = level + phi * trend;
          const e = y[t]! - fc;
          sse += e * e;
          const newLevel = fc + alpha * e;
          trend = phi * trend + beta * (newLevel - level - phi * trend);
          level = newLevel;
        }
        if (sse < best.sse) best = { level, trend, phi, sse };
      }
    }
  }
  return best;
}

/**
 * Additive ETS without a seasonal state: simple exponential smoothing or Holt's
 * (damped) trend, whichever has the lower AIC-style score. Seasonality, when
 * present, is removed first and added back.
 */
export function ets(y: number[], m: number | null): Model {
  return withSeasonality(y, m, (adj) => {
    const n = adj.length;
    const ses = sesFit(adj);
    if (n < 4) return (h) => new Array<number>(h).fill(ses.level);
    const holt = holtFit(adj);
    const score = (sse: number, k: number) => n * Math.log(Math.max(sse, 1e-12) / n) + 2 * k;
    if (score(ses.sse, 2) <= score(holt.sse, 4)) return (h) => new Array<number>(h).fill(ses.level);
    return (h) => {
      const out: number[] = [];
      let damp = 0;
      let p = 1;
      for (let i = 1; i <= h; i++) {
        p *= holt.phi;
        damp += p;
        out.push(holt.level + damp * holt.trend);
      }
      return out;
    };
  });
}

/**
 * Theta method (Hyndman and Billah's form): SES plus half the slope of a
 * fitted straight line, on the seasonally adjusted series.
 */
export function theta(y: number[], m: number | null): Model {
  return withSeasonality(y, m, (adj) => {
    const n = adj.length;
    const ses = sesFit(adj);
    let slope = 0;
    if (n > 1) {
      const tMean = (n - 1) / 2;
      const yMean = adj.reduce((a, b) => a + b, 0) / n;
      let num = 0;
      let den = 0;
      for (let t = 0; t < n; t++) {
        num += (t - tMean) * (adj[t]! - yMean);
        den += (t - tMean) ** 2;
      }
      slope = num / den;
    }
    const a = ses.alpha;
    const tail = 1 / a - (1 - a) ** n / a;
    return (h) => Array.from({ length: h }, (_, i) => ses.level + (slope / 2) * (i + tail));
  });
}

export function fitModel(method: MethodName, y: number[], m: number | null): Model {
  switch (method) {
    case "seasonal_naive":
      return seasonalNaive(y, m ?? 1);
    case "drift":
      return drift(y);
    case "ets":
      return ets(y, m);
    case "theta":
      return theta(y, m);
  }
}
