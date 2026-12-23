// What needs someone on Home, in the order to deal with it. Only what the tests really say, and few enough to finish.
import { bare, worstFirst } from "./website-hill";

type Site = { host: string; archived: boolean; competitor: boolean; running: boolean; trend: number[]; latest: { status: string; date: number } };
type Problem = { key: string; host: string; state: string; severity: string; times: number; last: number; back: boolean };
export type Need<S, P> = { kind: "stuck" | "waiting" | "running"; site: S } | { kind: "down"; site: S; by: number } | { kind: "problem"; problem: P };

/** The most things Home asks for at once, and how many places problems keep for themselves. */
export const MOST = 5, FOR_PROBLEMS = 2;
/** A test that hasn't begun after this long won't begin by itself. */
export const LONG = 15 * 60_000;
/** A smaller change is within what two tests of the same website differ by, so it is nobody's job. */
export const DROP = 3;

/** Points a website's grade moved since the test before, or null when there are fewer than two. */
export const moved = (s: { trend: number[] }): number | null => (s.trend.length > 1 ? Math.round(s.trend.at(-1)!) - Math.round(s.trend.at(-2)!) : null);
export const waits = (s: { running: boolean; latest: { status: string } }) => s.running && s.latest.status === "queued";

/** Tests that are stuck come first, then those running, grades that dropped, and then the worst problems. */
export function needs<S extends Site, P extends Problem>(sites: S[], problems: P[], now = Date.now()): Need<S, P>[] {
  const ours = sites.filter((s) => !s.archived && !s.competitor), hosts = new Set(ours.map((s) => bare(s.host)));
  const late = (s: S) => now - s.latest.date > LONG, waiting = ours.filter(waits).sort((a, b) => a.latest.date - b.latest.date);
  const down = ours.filter((s) => !s.running && (moved(s) ?? 0) <= -DROP).sort((a, b) => moved(a)! - moved(b)!);
  const tests: Need<S, P>[] = [...waiting.filter(late).map((site) => ({ kind: "stuck" as const, site })), ...ours.filter((s) => s.running && !waits(s)).map((site) => ({ kind: "running" as const, site })), ...waiting.filter((s) => !late(s)).map((site) => ({ kind: "waiting" as const, site })), ...down.map((site) => ({ kind: "down" as const, site, by: -moved(site)! }))];
  const open = problems.filter((p) => p.state === "open" && hosts.has(bare(p.host))).sort(worstFirst), first = tests.slice(0, MOST - Math.min(FOR_PROBLEMS, open.length));
  return [...first, ...open.slice(0, MOST - first.length).map((problem) => ({ kind: "problem" as const, problem }))];
}
