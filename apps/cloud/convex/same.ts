// Which earlier test a new one is compared with. The web app uses the same rule.
type Like = { host: string; status: string; date: number; kind?: string | null; relation?: string | null; uuid?: string; retestOf?: string | null; condition?: string | null; study?: string | null; audience?: { set: string } | null };
/**
 * The newest earlier report of the same kind on the same website. A draft of a design is never the website's past. `list` is newest first.
 * Each audience is compared with itself only: another audience's report would make its problems look gone.
 * A test of one group may also follow a test from before audiences were recorded; one of an audience test may not.
 */
export function earlierOf<T extends Like>(run: Like, list: T[]): T | undefined {
  if (run.relation === "versions" || run.condition) return undefined;
  if (run.retestOf) return list.find((r) => r.uuid === run.retestOf && r.status === "finished");
  const all = list.filter((r) => r.host === run.host && r.date < run.date && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && r.relation !== "versions" && !r.retestOf && !r.condition);
  if (!run.audience) return all.find((r) => !r.audience);
  return all.find((r) => r.audience?.set === run.audience!.set) ?? (run.study ? undefined : all.find((r) => !r.audience));
}
/** Whether two tests were played by the same audience, as far as anyone recorded. */
export const sameAudience = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
