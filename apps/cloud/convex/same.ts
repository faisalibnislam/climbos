// Which earlier test a new one is compared with. The web app uses the same rule.
type Like = { host: string; status: string; date: number; kind?: string | null; relation?: string | null; uuid?: string; retestOf?: string | null; condition?: string | null; study?: string | null; audience?: { set: string } | null; subject?: string | null; schedule?: string | null; watch?: string | null };
/** The landing page of an ad-to-page test or a campaign: only the people who clicked the ad played it, so it is never a website's past. */
export const landing = (r: Pick<Like, "relation" | "subject">) => (r.relation === "adToPage" || r.relation === "campaign") && !r.subject;
/** A later step of such a test, a campaign's emails too: only the people who went on from the step before played it. */
export const later = (r: Pick<Like, "relation" | "subject">) => landing(r) || (r.relation === "campaign" && r.subject === "sequence");
/** A test a competitor watch started by itself, not one a person added to it. */
export const byWatch = (r: Pick<Like, "schedule" | "watch">) => Boolean(r.watch) && r.schedule === r.watch;
/** A test that is never compared with an earlier one, whatever came before it. */
export const alone = (r: Pick<Like, "relation" | "subject" | "condition">) => r.relation === "versions" || r.relation === "campaign" || landing(r) || Boolean(r.condition);
/**
 * The newest earlier report of the same kind on the same website. A draft of a design is never the website's past. `list` is newest first.
 * A test of a page, an email or anything else that isn't the website is compared only with tests of the same type on that host.
 * Each audience is compared with itself only: another audience's report would make its problems look gone.
 * A competitor watch's test is compared only with that watch's own: a test someone ran in between isn't last month's.
 * No other test is compared with a watch's, or the team's own problems would look new.
 * A test of one group may also follow a test from before audiences were recorded; one of an audience test may not.
 */
export function earlierOf<T extends Like>(run: Like, list: T[]): T | undefined {
  if (alone(run)) return undefined;
  if (run.retestOf) return list.find((r) => r.uuid === run.retestOf && r.status === "finished");
  const all = list.filter((r) => r.host === run.host && r.date < run.date && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && (r.subject ?? null) === (run.subject ?? null) && r.relation !== "versions" && !later(r) && !r.retestOf && !r.condition && (byWatch(run) ? r.schedule === run.schedule : !byWatch(r)));
  if (!run.audience) return all.find((r) => !r.audience);
  return all.find((r) => r.audience?.set === run.audience!.set) ?? (run.study ? undefined : all.find((r) => !r.audience));
}
/** Whether two tests were played by the same audience, as far as anyone recorded. */
export const sameAudience = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
/** Whether two tests are of the same thing: both of the website, or both of the same type of subject. */
export const sameSubject = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
