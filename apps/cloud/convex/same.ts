// Which earlier test a new one is compared with. The web app uses the same rule.
type Like = { host: string; status: string; date: number; kind?: string | null; relation?: string | null; uuid?: string; retestOf?: string | null; condition?: string | null };
/** The newest earlier report of the same kind on the same website. A draft of a design is never the website's past. `list` is newest first. */
export function earlierOf<T extends Like>(run: Like, list: T[]): T | undefined {
  if (run.relation === "versions" || run.condition) return undefined;
  if (run.retestOf) return list.find((r) => r.uuid === run.retestOf && r.status === "finished");
  return list.find((r) => r.host === run.host && r.date < run.date && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && r.relation !== "versions" && !r.retestOf && !r.condition);
}
