// Axis maths for the charts in components/charts.tsx: "nice" y-axis ticks that
// are always distinct (no "1" printed twice), evenly spread x labels, and the
// check for a chart with nothing to draw. Pure, so it's unit tested.

export type Scale = { min: number; max: number; step: number; ticks: number[] };

const STEPS = [1, 2, 2.5, 5, 10];

/** Rounds away floating-point noise (0.1 + 0.2) at the step's precision. */
const clean = (v: number, step: number) => {
  const digits = Math.max(0, Math.min(12, -Math.floor(Math.log10(step)) + 2));
  const r = Number(v.toFixed(digits));
  return Object.is(r, -0) ? 0 : r;
};

/** The smallest 1, 2, 2.5 or 5 times a power of ten that covers `span` in `count` steps. Whole numbers only when `integer`. */
export function niceStep(span: number, count = 4, integer = false): number {
  const raw = Math.max(span / Math.max(1, count), integer ? 1 : Number.MIN_VALUE);
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const s of STEPS) {
    if (integer && s === 2.5 && p < 10) continue;
    const step = s * p;
    if (step >= raw * (1 - 1e-9)) return integer ? Math.max(1, Math.round(step)) : step;
  }
  return 10 * p;
}

/**
 * A y scale from `lo` to `hi` with about `count` steps. It starts at zero
 * unless the data goes below it, and a flat or empty range still gets a real
 * span, so every tick is a different number. `integer` keeps ticks whole (counts,
 * and money shown without pence).
 */
export function niceScale(lo: number, hi: number, { count = 4, integer = false, zero = true }: { count?: number; integer?: boolean; zero?: boolean } = {}): Scale {
  let a = Number.isFinite(lo) ? lo : 0;
  let b = Number.isFinite(hi) ? hi : 0;
  if (a > b) [a, b] = [b, a];
  if (zero) {
    a = Math.min(0, a);
    b = Math.max(0, b);
  }
  if (b - a === 0) {
    // Nothing to spread over: give it one whole unit (or a few, for counts) above the value.
    const unit = Math.abs(b) > 0 ? 10 ** Math.floor(Math.log10(Math.abs(b))) : 1;
    if (zero && b === 0) b = integer ? count : 1;
    else {
      a -= unit;
      b += unit;
    }
  }
  const step = niceStep(b - a, count, integer);
  const min = clean(Math.floor(a / step + 1e-9) * step, step);
  let max = clean(Math.ceil(b / step - 1e-9) * step, step);
  if (max <= min) max = clean(min + step, step);
  const ticks: number[] = [];
  for (let i = 0; ; i++) {
    const t = clean(min + i * step, step);
    if (t > max + step / 1e6) break;
    ticks.push(t);
  }
  return { min, max, step, ticks };
}

/**
 * The ticks with their labels, dropping any tick whose label repeats the one
 * before (a format that rounds can still collide), and always keeping zero
 * and the top tick.
 */
export function tickLabels(ticks: number[], format: (v: number) => string): { value: number; text: string }[] {
  const out: { value: number; text: string }[] = [];
  for (const value of ticks) {
    const text = format(value);
    if (out.length && out[out.length - 1]!.text === text) {
      // Keep the top of the axis rather than the lower duplicate.
      if (value === ticks[ticks.length - 1]) out[out.length - 1] = { value, text };
      continue;
    }
    out.push({ value, text });
  }
  return out;
}

/** Which of `n` periods get an x label: the first, the last and up to `max - 2` evenly between, never twice. */
export function xLabelIndices(n: number, max = 5): number[] {
  if (n <= 0) return [];
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const k = Math.max(2, max);
  const out = new Set<number>();
  for (let j = 0; j < k; j++) out.add(Math.round((j * (n - 1)) / (k - 1)));
  return [...out].sort((x, y) => x - y);
}

/** True when a series has nothing to show: no numbers, or only zeros. */
export const nothingToDraw = (...series: (number | null | undefined)[][]) => series.every((s) => s.every((v) => v === null || v === undefined || v === 0 || !Number.isFinite(v)));

/** Where `v` sits on the scale, 0 (bottom) to 100 (top). */
export const toPercent = (v: number, s: Pick<Scale, "min" | "max">) => ((v - s.min) / (s.max - s.min || 1)) * 100;
