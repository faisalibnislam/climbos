// Which earlier test a new one is compared with. The web app uses the same rule.
type Like = { host: string; status: string; date: number; kind?: string | null; relation?: string | null; uuid?: string; retestOf?: string | null; condition?: string | null; /** Buyers chose between websites, so it has no grade to compare. */ battle?: boolean | null; /** What the website was to its visitors, such as a portfolio. */ siteAs?: string | null; /** Its visitors went through a saved copy, which lacks half of what the website is graded on. */ copy?: unknown; study?: string | null; audience?: { set: string } | null; subject?: string | null; schedule?: string | null; watch?: string | null; /** The test this one was started again from. */ again?: string | null };
/** Points a grade moves between two tests of an unchanged website. The report calls smaller changes normal variation. */
export const NOISE = 5;
/** The landing page of an ad-to-page test or a campaign: only the people who clicked the ad played it, so it is never a website's past. */
export const landing = (r: Pick<Like, "relation" | "subject">) => (r.relation === "adToPage" || r.relation === "campaign") && !r.subject;
/** A later step of such a test, a campaign's emails too: only the people who went on from the step before played it. */
export const later = (r: Pick<Like, "relation" | "subject">) => landing(r) || (r.relation === "campaign" && r.subject === "sequence");
/** A test a competitor watch started by itself, not one a person added to it. */
export const byWatch = (r: Pick<Like, "schedule" | "watch">) => Boolean(r.watch) && r.schedule === r.watch;
/** A test that is never compared with an earlier one, whatever came before it. */
export const alone = (r: Pick<Like, "relation" | "subject" | "condition" | "battle">) => r.relation === "versions" || r.relation === "campaign" || landing(r) || Boolean(r.condition) || Boolean(r.battle);
/**
 * The newest earlier report of the same kind on the same website. A draft of a design is never the website's past. `list` is newest first.
 * A test of a page, an email or anything else that isn't the website is compared only with the one it was started again from: two emails of one company have nothing to do with each other.
 * Each audience is compared with itself only: another audience's report would make its problems look gone.
 * A competitor watch's test is compared only with that watch's own: a test someone ran in between isn't last month's.
 * No other test is compared with a watch's, or the team's own problems would look new.
 * A test of one group may also follow a test from before audiences were recorded; one of an audience test may not.
 */
export function earlierOf<T extends Like>(run: Like, list: T[]): T | undefined {
  if (alone(run)) return undefined;
  if (run.retestOf) return list.find((r) => r.uuid === run.retestOf && r.status === "finished");
  if (run.subject) return run.again ? list.find((r) => r.uuid === run.again && r.host === run.host && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && sameSubject(r.subject, run.subject) && !later(r) && !r.condition && ((r.audience?.set ?? null) === (run.audience?.set ?? null) || (!r.audience && !run.study))) : undefined;
  const all = list.filter((r) => r.host === run.host && r.date < run.date && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && !r.subject && r.relation !== "versions" && !later(r) && !r.retestOf && !r.condition && !r.battle && (r.siteAs ?? null) === (run.siteAs ?? null) && !r.copy === !run.copy && (byWatch(run) ? r.schedule === run.schedule : !byWatch(r)));
  if (!run.audience) return all.find((r) => !r.audience);
  return all.find((r) => r.audience?.set === run.audience!.set) ?? (run.study ? undefined : all.find((r) => !r.audience));
}
/** Whether two tests were played by the same audience, as far as anyone recorded. */
export const sameAudience = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
/** Whether two tests are of the same thing: both of the website, or both of the same type of subject. */
export const sameSubject = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);

/** Whether two grades are on the same scale. Since engine 4 a normal answer is a C and no longer an F, so an older grade beside a newer one would show a rise nobody earned. Since engine 6 visitors are harder to please, which would show a fall nobody caused. */
export const sameScale = (a: { scale?: number | null }, b: { scale?: number | null }) => (a.scale ?? 1) === (b.scale ?? 1);
/** What says whether a grade counts. A list's own rows have these too, whatever else they hold. */
type Countable = { status: string; score?: number | null; scale?: number | null; kind?: string | null; relation?: string | null; subject?: string | null; condition?: string | null; retest?: unknown; retestOf?: string | null; side?: number | null; siteAs?: string | null; copy?: unknown };
type Graded = Like & Countable & { uuid: string };
/** A graded full test that can stand beside another: no retest, quick check or trial condition, and no side of a comparison but the team's own. */
export const counted = (r: Countable) => r.status === "finished" && r.score != null && !r.condition && !r.retest && !r.retestOf && !r.side && r.relation !== "versions" && (r.kind ?? "full") === "full";
/**
 * The tests a website's grade and its line come from, in the order given: full tests of the website itself. Quick checks and retests count only
 * while there is nothing else, or a few people looking for one problem would move the grade. So do tests of it as a portfolio or a fundraiser, whose visitors were asked other things. A saved copy never does: its grade isn't the website's. `tests` is newest first, and only those on the newest one's scale count.
 */
export function siteGrades<T extends Countable>(tests: T[]): T[] {
  const all = tests.filter((r) => r.status === "finished" && r.score != null && !r.condition && !r.subject && !r.copy), plain = all.filter((r) => !r.siteAs), every = plain.length ? plain : all, full = every.filter(counted);
  const list = full.length ? full : every;
  return list.filter((r) => sameScale(r, list[0]!));
}
/** How far a grade moved from the test before by the same group, in whole points as they are shown. */
export type Move = { by: number; before: number; after: number; uuid: string; date: number; /** When the test before was. */ since: number };
/** The one rule for how a grade moved, for the lists, Home, a website's page and the weekly email. Null when there is nothing to hold it against. `list` is newest first. */
export function moveOf<T extends Graded>(run: T, list: T[]): Move | null {
  if (!counted(run)) return null;
  const old = earlierOf(run, list);
  if (!old || !counted(old) || !sameScale(old, run)) return null;
  const before = Math.round(old.score!), after = Math.round(run.score!);
  return { by: after - before, before, after, uuid: run.uuid, date: run.date, since: old.date };
}
/** Whether a grade moved more than two tests of an unchanged website differ by. Anything less is no news. */
export const isNews = (m: { by: number } | null): m is { by: number } => m !== null && Math.abs(m.by) > NOISE;
/**
 * The newest report of a project when it isn't of its website, such as an email's. Its problems aren't followed from test to test, so a list shows
 * that report instead of saying that nothing is open. `list` is newest first.
 */
export function newestOther<T extends { status: string; subject?: string | null; retest?: unknown; condition?: unknown }>(list: T[]): T | undefined {
  const newest = list.find((r) => r.status === "finished" && !r.retest && !r.condition);
  return newest?.subject ? newest : undefined;
}
