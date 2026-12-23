// What one website's hill shows and says. Everything comes from its graded tests, so nothing here can claim more than they do.
import { day, plural } from "./format";

export type Graded = { uuid: string; date: number; score: number; pair?: string | null };
export const ON_HILL = 8, ON_PHONE = 5;

/** The newest graded tests, oldest first: one terrace each. `tests` come newest first, as the server lists them. */
export const climbOf = <T extends { score: number | null }>(tests: T[], most: number): (T & { score: number })[] => tests.filter((t): t is T & { score: number } => t.score !== null).slice(0, most).reverse();

/** Where a grade of 40 and one of 100 stand, as shares of the hill's height from the top. Grades below 40 are rare and stand at the bottom, so the ones people get have room to show a change. The scale never moves with the website, so ten points look the same everywhere. The lowest leaves room for the label under it. */
const FLOOR = 40, SCALE = { wide: { low: 0.86, full: 0.54 }, phone: { low: 0.76, full: 0.26 } } as const;
export const gradeTops = (scores: number[], phone = false) => { const { low, full } = SCALE[phone ? "phone" : "wide"]; return scores.map((s) => low - ((low - full) * (Math.min(100, Math.max(FLOOR, s)) - FLOOR)) / (100 - FLOOR)); };

/** How the grade moved, in words. `all` is how many graded tests there are, which may be more than the ones shown. */
export function climbWords(host: string, shown: Pick<Graded, "score">[], all = shown.length): string {
  const s = shown.map((t) => Math.round(t.score));
  if (!s.length) return host;
  if (s.length === 1) return `${host} has its first grade`;
  const last = s.at(-1)! - s.at(-2)!, whole = s.at(-1)! - s[0]!, over = `in ${all > s.length ? "its last " : ""}${plural(s.length, "test")}`;
  // The newest news first: a drop in the last test isn't hidden behind a long climb.
  if (last < 0) return `${host} slipped ${plural(-last, "point")} in its last test`;
  if (whole > 0) return `${host} is up ${plural(whole, "point")} ${over}`;
  if (whole < 0) return `${host} is down ${plural(-whole, "point")} ${over}`;
  return `${host} is where it was ${plural(s.length - 1, "test")} ago`;
}

/** A date short enough for a terrace: "Dec 16", or "Dec 2025" for another year. */
export function shortDay(at: number, now = Date.now()) {
  const d = new Date(at), same = d.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, same ? { month: "short", day: "numeric" } : { month: "short", year: "numeric" }).format(d);
}
/** What a terrace is called for someone who can't see it. */
export const terraceName = (t: Graded, letter: string, latest: boolean) => `Grade ${letter}, ${Math.round(t.score)} of 100, ${day(t.date)}${latest ? ", the latest test" : ""}`;

const WORST = ["critical", "high", "medium", "low"];
type Ranked = { severity: string; times: number; last: number; back: boolean };
/** Which problem to fix first: the worst, then one that came back, then the one seen most often, then the newest. */
export const worstFirst = (a: Ranked, b: Ranked) => WORST.indexOf(a.severity) - WORST.indexOf(b.severity) || Number(b.back) - Number(a.back) || b.times - a.times || b.last - a.last;
/** What Copy the fix copies: enough for someone who hasn't seen the report. */
export const fixText = (p: { host: string; title: string; fix: string }) => `${p.title}\nWebsite: ${p.host}${p.fix ? `\n\nHow to fix it: ${p.fix}` : ""}`;
/** Addresses compare without "www.", as the server counts them. */
export const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
