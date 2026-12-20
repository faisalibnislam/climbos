// Which earlier test a new one is compared with. The web app uses the same rule.
type Like = { host: string; status: string; date: number; kind?: string | null; relation?: string | null };
/** The newest earlier report of the same kind on the same website. A draft of a design is never the website's past. `list` is newest first. */
export function earlierOf<T extends Like>(run: Like, list: T[]): T | undefined {
  if (run.relation === "versions") return undefined;
  return list.find((r) => r.host === run.host && r.date < run.date && r.status === "finished" && (r.kind ?? "full") === (run.kind ?? "full") && r.relation !== "versions");
}
