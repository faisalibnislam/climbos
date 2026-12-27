// Which screenshots a shared link may serve: only those its visible parts show. A link that hides the visitors
// must not hand out every step's screenshot to anyone who guesses the names.
import { cleanParts, hasRivals, reportHtml, withoutCompetitors, type Run } from "@climbos/engine";

/** The pictures a report shows with these parts, or null when every part shows (every picture may be served). Of a shelf with real rivals only those of the tested thing alone: the names are drawn on all others. With `hidesNames` no picture of a battle's competitors, or of the list they stand on, is among them. */
export function picturesShown(run: Run, parts: readonly string[] | null | undefined, hidesNames = false): Set<string> | null {
  const shown = cleanParts(parts);
  if (!shown && !hidesNames && !hasRivals(run)) return null;
  const names = new Set<string>();
  reportHtml(hidesNames ? withoutCompetitors(run) : run, { parts: shown, picture: (name) => { names.add(name); return "#"; } });
  return names;
}

const KEPT = 60_000, MOST = 200, seen = new Map<string, { at: number; names: Set<string> | null }>();
/** Remembers a link's pictures for a minute, so a page of screenshots doesn't read the report once per picture. */
export async function mayServe(key: string, name: string, load: () => Promise<{ run: Run; parts: readonly string[] | null; hidesNames?: boolean } | "all" | null>) {
  const now = Date.now(), hit = seen.get(key);
  let names: Set<string> | null;
  if (hit && hit.at > now - KEPT) names = hit.names;
  else {
    const found = await load();
    if (!found) return false;
    names = found === "all" ? null : picturesShown(found.run, found.parts, found.hidesNames);
    if (seen.size >= MOST) seen.delete(seen.keys().next().value!);
    seen.set(key, { at: now, names });
  }
  return names === null || names.has(name);
}
