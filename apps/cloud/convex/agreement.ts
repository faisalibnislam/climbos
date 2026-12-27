// How often the simulated people pointed the same way as the real numbers people add. Counts only, never a forecast.
// Pure: no Convex imports, so the web app can use it too.

/** What a finished test's people did, saved on its row by the runner. The engine has the same shape (its `signals.ts`). */
export type Signals = { people: number; opened?: number; clicked?: number; replied?: number; engaged?: number; acted: number; /** The people a comparison counts (finished, and in a feed reached the post), and those who did what decides it. Not on older tests, nor on other types. */ who?: { counted: string[]; did: string[] }; /** For a job post: a key for what its row in the list showed. */ row?: string };
type Signal = Exclude<keyof Signals, "people" | "who" | "row">;

/** Fewer results than this say too little to show how often they agreed. */
export const LEAST_RESULTS = 5;
/** Only a type's newest tests count, so an old way of testing stops weighing on the numbers. */
const NEWEST = 40;

/** What the simulated people did that stands beside each real measure. */
export const SIM_OF: Record<string, Signal | null> = { openRate: "opened", clickRate: "clicked", replyRate: "replied", conversionRate: "acted", engagementRate: "engaged", soldRate: null, chosenRate: null, winner: null, other: null };

/** Counts from 0 up to the number of people who finished, and people named once each, those who did it among those who count. */
export function soundSignals(s: Signals): boolean {
  const { counted, did } = s.who ?? { counted: [], did: [] }, among = new Set(counted);
  if (among.size !== counted.length || counted.length > s.people || new Set(did).size !== did.length || did.some((id) => !among.has(id))) return false;
  if (s.row !== undefined && !/^[a-z0-9]{1,32}$/.test(s.row)) return false;
  return Number.isFinite(s.people) && s.people >= 0 && [s.opened, s.clicked, s.replied, s.engaged, s.acted].every((n) => n === undefined || (n >= 0 && n <= s.people));
}

/** A count as a share of the people who finished, or undefined when the test doesn't say. */
function shareOf(signals: Signals | undefined, key: Signal): number | undefined {
  const count = signals?.[key];
  return signals && count !== undefined && signals.people > 0 ? count / signals.people : undefined;
}

/** The simulated share beside a real rate, in whole percent. */
export function simOf(measure: string, signals: Signals | undefined): number | undefined {
  const key = SIM_OF[measure], share = key ? shareOf(signals, key) : undefined;
  return share === undefined ? undefined : Math.round(100 * share);
}

type Row = { run: string; value: number; sim: number; at: number };
/** The rows that count: each test's newest, for the newest tests. */
export function newestOf(rows: Row[]): Row[] {
  const latest = new Map<string, Row>();
  for (const r of rows) if (!latest.has(r.run) || r.at > latest.get(r.run)!.at) latest.set(r.run, r);
  return [...latest.values()].sort((a, b) => b.at - a.at).slice(0, NEWEST);
}

/** Of every two tests that differ in both, how often the one with the higher real rate also had the higher simulated share. */
export function agreementOf(rows: Row[]): { results: number; pairs: number; agreed: number } {
  const list = newestOf(rows);
  let pairs = 0, agreed = 0;
  list.forEach((a, n) => {
    for (const b of list.slice(n + 1)) {
      if (a.value === b.value || a.sim === b.sim) continue;
      pairs++;
      if (a.value > b.value === a.sim > b.sim) agreed++;
    }
  });
  return { results: list.length, pairs, agreed };
}

/** The types compared on the same people, as the comparison page compares them. */
const BY_PERSON = ["socialAd", "socialPost", "banner", "jobPost"];
/** Of the people who count on every side, the share who did what decides on each. Null when any side was saved without them, or is another type. */
function sharedShares(sides: Side[]): number[] | null {
  const who = sides.flatMap((s) => (s.signals?.who && s.subject === sides[0]!.subject && BY_PERSON.includes(s.subject ?? "") ? [s.signals.who] : []));
  if (!who.length || who.length < sides.length) return null;
  const everywhere = who.map((w) => new Set(w.counted)), same = who[0]!.counted.filter((id) => everywhere.every((e) => e.has(id)));
  return who.map((w) => { const did = new Set(w.did); return same.length ? same.filter((id) => did.has(id)).length / same.length : 0; });
}

/** The signal that decides a comparison of each type. Every other type goes by the grade. */
const DECIDES: Record<string, Signal> = { searchAd: "clicked", newsletter: "opened", coldEmail: "opened", sequence: "opened", productEmail: "opened", pressRelease: "opened", socialAd: "clicked", banner: "clicked", socialPost: "engaged", jobPost: "clicked" };
export type Side = { side: number; subject?: string; score?: number; signals?: Signals };
/**
 * The sides that can be compared, with what decides: their share of the people who finished, or for an ad, a post, banners and a job post, of the
 * people who count on every side. The page does the same (`versionsVerdict` in the engine). Nobody in common gives every side 0, so no preference.
 * When any side lacks the counts, as every test from before they were saved does, all sides go by their grade.
 */
export function comparedSides(sides: Side[]): { side: number; value: number }[] {
  const shares = sharedShares(sides) ?? sides.map((s) => { const key = DECIDES[s.subject ?? ""]; return key && s.subject === sides[0]!.subject ? shareOf(s.signals, key) : undefined; });
  const values = shares.includes(undefined) ? sides.map((s) => s.score) : shares;
  return sides.flatMap((s, n) => (values[n] === undefined ? [] : [{ side: s.side, value: values[n]! }]));
}
/**
 * Whether who opened a job post can't decide for this side: another version looked the same in the list, or a side doesn't say what it looked like.
 * The page names no winner then either (`alikeInList` in the engine).
 */
function undecided(sides: Side[], side: number): boolean {
  if (!sides.every((s) => s.subject === "jobPost")) return false;
  const rows = sides.map((s) => s.signals?.row), own = rows[sides.findIndex((s) => s.side === side)];
  return rows.includes(undefined) || rows.filter((r) => r === own).length > 1;
}
/** The side the simulated people preferred, or null without a single highest one. */
export function preferredSide(sides: Side[]): number | null {
  const known = comparedSides(sides);
  if (known.length < 2) return null; // nothing to compare it with
  const most = Math.max(...known.map((k) => k.value)), top = known.filter((k) => k.value === most);
  return top.length === 1 && !undecided(sides, top[0]!.side) ? top[0]!.side : null;
}
