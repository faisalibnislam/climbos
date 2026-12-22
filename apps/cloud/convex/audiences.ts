// The arithmetic of a test with several audiences, shared by the backend, the web app and the exported report.
// Every input is counted from the visits; nothing here asks Claude.

export type Weight = "equal" | "visitors";
/** At most this many audiences in one test. */
export const MOST_AUDIENCES = 6;
/** People in each month's test of a watched competitor. */
export const LEAST_WATCHERS = 3, MOST_WATCHERS = 10;
/** Two audiences are compared on a measure only when each has at least this many visitors who finished. */
export const SMALLEST = 5;
/** A gap must be more than this many points, out of 100, before it is shown. */
export const GAP = 5;

/**
 * The combined grade: each audience's grade counted the same, or by how many of its visitors finished.
 * Audiences without a grade (not finished, or a trial condition) are left out.
 */
export function combined(parts: { score: number | null; visitors: number }[], weight: Weight): number | null {
  const graded = parts.filter((p) => p.score !== null && (weight === "equal" || p.visitors > 0));
  if (!graded.length) return null;
  const w = (p: { visitors: number }) => (weight === "equal" ? 1 : p.visitors);
  return graded.reduce((t, p) => t + p.score! * w(p), 0) / graded.reduce((t, p) => t + w(p), 0);
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const variance = (v: number[]) => { const m = mean(v); return v.length > 1 ? v.reduce((t, x) => t + (x - m) ** 2, 0) / (v.length - 1) : 0; };
export type Gap = { a: number; b: number; gap: number; /** Bigger than chance would usually make it, at these sizes. */ likely: boolean };
/**
 * Two audiences on one measure. Each value is one visitor, from 0 to 100: a yes is 100 and a no is 0, a rating of 1 to 5 is 0 to 100.
 * Shown only when both have at least SMALLEST visitors and the means are more than GAP points apart.
 * "Likely real" when the gap is at least twice its standard error (Welch's), which for yes/no values is the usual test of two shares.
 */
export function gap(a: number[], b: number[]): Gap | null {
  if (a.length < SMALLEST || b.length < SMALLEST) return null;
  const ma = mean(a), mb = mean(b), d = Math.abs(ma - mb);
  if (!(d > GAP)) return null;
  const se = Math.sqrt(variance(a) / a.length + variance(b) / b.length);
  return { a: ma, b: mb, gap: d, likely: se === 0 ? true : d >= 1.96 * se };
}

export type Reach = { hit: number; of: number };
/** How widely a finding reached, from 0 to 1, counted the same way as the grade. */
export function reachOf(reach: Reach[], weight: Weight): number {
  const used = reach.filter((r) => r.of > 0);
  if (!used.length) return 0;
  if (weight === "visitors") return used.reduce((t, r) => t + r.hit, 0) / used.reduce((t, r) => t + r.of, 0);
  return used.reduce((t, r) => t + r.hit / r.of, 0) / used.length;
}

const SEVERITY = ["critical", "high", "medium", "low"];
/** The key a finding is known by across tests of a site, or its own when it has none yet. */
export const findingKey = (run: string, f: { id: string; problem?: string }) => f.problem ?? `${run}/${f.id}`;
type Found = { id: string; problem?: string; severity: string; visitors: string[] };
export type Merged<F extends Found> = { key: string; severity: string; /** One per audience, in order. */ reach: Reach[]; /** The findings this is made of, with the audience each came from. */ members: { audience: number; finding: F }[] };

/**
 * One list of problems from every audience. Findings with the same problem key are one problem; `groups` joins keys that a
 * later look found to be the same problem. Severity is the highest any audience gave; the order is by reach, then severity.
 */
export function merge<F extends Found>(parts: { run: string; finished: number; findings: F[] }[], weight: Weight, groups: string[][] = []): Merged<F>[] {
  const parent = new Map<string, string>(), root = (k: string): string => { const p = parent.get(k); if (!p || p === k) return k; const r = root(p); parent.set(k, r); return r; };
  for (const g of groups) for (const k of g.slice(1)) { const a = root(g[0]!), b = root(k); if (a !== b) parent.set(b, a); }
  const out = new Map<string, Merged<F>>();
  parts.forEach((p, n) => {
    for (const f of p.findings) {
      const key = root(findingKey(p.run, f)), m = out.get(key) ?? { key, severity: f.severity, reach: parts.map((x) => ({ hit: 0, of: x.finished })), members: [] };
      m.members.push({ audience: n, finding: f });
      if (SEVERITY.indexOf(f.severity) < SEVERITY.indexOf(m.severity)) m.severity = f.severity;
      out.set(key, m);
    }
  });
  // Visitors are counted once per audience, even when two of its findings became one problem.
  for (const m of out.values()) m.reach = parts.map((p, n) => ({ hit: new Set(m.members.filter((x) => x.audience === n).flatMap((x) => x.finding.visitors)).size, of: p.finished }));
  return [...out.values()].sort((a, b) => reachOf(b.reach, weight) - reachOf(a.reach, weight) || SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || (a.key < b.key ? -1 : 1));
}
/** Which audiences a merged finding reached. */
export const reached = (m: { reach: Reach[] }) => m.reach.filter((r) => r.hit > 0).length;
