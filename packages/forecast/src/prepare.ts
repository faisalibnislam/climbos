// Turning a list of dated points into a gap-free daily series.

export type Point = { date: string; value: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export function dayNumber(date: string): number {
  if (!DATE_RE.test(date)) throw new Error(`Invalid date ${date}: expected YYYY-MM-DD`);
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid date ${date}: expected YYYY-MM-DD`);
  }
  return Math.round(ms / DAY_MS);
}

export function dateFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Sort, merge and fill a daily history.
 * Points on the same date are added for count metrics and averaged otherwise.
 * Missing days are filled with 0 for count metrics (no record means nothing
 * happened) and by linear interpolation between neighbours for everything else.
 */
export function prepareHistory(history: Point[], countMetric: boolean): { start: number; values: number[] } {
  const byDay = new Map<number, { sum: number; n: number }>();
  for (const p of history) {
    if (!Number.isFinite(p.value)) continue;
    const d = dayNumber(p.date);
    const cur = byDay.get(d) ?? { sum: 0, n: 0 };
    cur.sum += p.value;
    cur.n += 1;
    byDay.set(d, cur);
  }
  if (byDay.size === 0) return { start: 0, values: [] };
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const start = days[0]!;
  const end = days[days.length - 1]!;
  const values: (number | null)[] = new Array(end - start + 1).fill(null);
  for (const [d, { sum, n }] of byDay) values[d - start] = countMetric ? sum : sum / n;

  const filled: number[] = new Array(values.length);
  let prevIdx = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== null && v !== undefined) {
      filled[i] = v;
      prevIdx = i;
      continue;
    }
    if (countMetric) {
      filled[i] = 0;
      continue;
    }
    let next = i + 1;
    while (values[next] === null) next++;
    const a = values[prevIdx]!;
    const b = values[next]!;
    filled[i] = a + ((b - a) * (i - prevIdx)) / (next - prevIdx);
  }
  return { start, values: filled };
}
