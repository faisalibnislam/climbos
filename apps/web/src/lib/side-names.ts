// What the sides of a comparison are called, for the screens and the server. No React here: the server imports it.
import { sideNames, type Relation, type Run } from "@climbos/engine";

type Side = { side: number; host: string; title: string | null; subject: string | null; relation: Relation | "campaign" | null };
/** Each side's name by its number, the way the comparison names it. A deleted side leaves the others' names alone. */
export function namesOfSides(rows: Side[]): Map<number, string> {
  const first = rows[0];
  if (!first) return new Map();
  if (first.relation === "campaign") return new Map(rows.map((r) => [r.side, ["The ad", "The landing page", "The emails"][r.side] ?? r.host] as const).sort((a, b) => a[0] - b[0]));
  // The engine names sides by their place, so a missing one is filled with any other.
  const all = Array.from({ length: Math.max(2, ...rows.map((r) => r.side + 1)) }, (_, n) => rows.find((r) => r.side === n) ?? first)
    .map((r) => ({ setup: { url: `https://${r.host}`, ...(r.subject ? { subject: { type: r.subject, title: r.title ?? "", files: [], fields: {} } } : {}) } }) as unknown as Run);
  const names = sideNames(all[0]!, all[1]!, first.relation ?? "competitor", all.slice(2));
  return new Map(rows.map((r) => [r.side, names[r.side]!] as const).sort((a, b) => a[0] - b[0]));
}
