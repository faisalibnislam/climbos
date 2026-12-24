// What needs someone on Home, in the order to deal with it. Only what the tests really say, and few enough to finish.
import { isNews } from "@climbos/cloud/same";
import { plural } from "./format";
import { bare, worstFirst } from "./website";

type Site = { host: string; archived: boolean; competitor: boolean; running: boolean; move: { by: number } | null; /** The newest report, when it isn't of the website. */ report?: { date: number } | null; latest: { status: string; date: number } };
type Problem = { key: string; host: string; state: string; severity: string; times: number; last: number; back: boolean };
export type Need<S, P> = { kind: "stuck" | "waiting" | "running" | "report"; site: S } | { kind: "down"; site: S; by: number } | { kind: "problem"; problem: P };

/** The most things Home asks for at once, and how many places problems keep for themselves, and reports that aren't of a website. */
export const MOST = 5, FOR_PROBLEMS = 2, FOR_REPORTS = 1;
/** A test that hasn't begun after this long won't begin by itself. */
export const LONG = 15 * 60_000;

/** How a grade moved since the test before by the same people, in a few words. `grades` is how many the website has. */
export const moveWords = (m: { by: number } | null, grades: number) => (m === null ? (grades < 2 ? "First grade" : "Nothing to compare") : isNews(m) ? `${m.by > 0 ? "Up" : "Down"} ${plural(Math.abs(m.by), "point")}` : "About the same");
/** Whether it fell by more than two tests of the same website differ by. Anything less is nobody's job. */
export const fell = (m: { by: number } | null) => isNews(m) && m.by < 0;
export const waits = (s: { running: boolean; latest: { status: string } }) => s.running && s.latest.status === "queued";

/** Tests that are stuck come first, then those running, grades that dropped, the worst problems, and the newest reports that aren't of a website. */
export function needs<S extends Site, P extends Problem>(sites: S[], problems: P[], now = Date.now()): Need<S, P>[] {
  const ours = sites.filter((s) => !s.archived && !s.competitor), hosts = new Set(ours.map((s) => bare(s.host)));
  const late = (s: S) => now - s.latest.date > LONG, waiting = ours.filter(waits).sort((a, b) => a.latest.date - b.latest.date);
  const down = ours.filter((s) => !s.running && fell(s.move)).sort((a, b) => a.move!.by - b.move!.by);
  const tests: Need<S, P>[] = [...waiting.filter(late).map((site) => ({ kind: "stuck" as const, site })), ...ours.filter((s) => s.running && !waits(s)).map((site) => ({ kind: "running" as const, site })), ...waiting.filter((s) => !late(s)).map((site) => ({ kind: "waiting" as const, site })), ...down.map((site) => ({ kind: "down" as const, site, by: -site.move!.by }))];
  const open = problems.filter((p) => p.state === "open" && hosts.has(bare(p.host))).sort(worstFirst);
  const reports = ours.filter((s) => s.report).sort((a, b) => b.report!.date - a.report!.date), kept = Math.min(FOR_REPORTS, reports.length), first = tests.slice(0, MOST - kept - Math.min(FOR_PROBLEMS, open.length)), worst = open.slice(0, MOST - kept - first.length);
  return [...first, ...worst.map((problem) => ({ kind: "problem" as const, problem })), ...reports.slice(0, MOST - first.length - worst.length).map((site) => ({ kind: "report" as const, site }))];
}
