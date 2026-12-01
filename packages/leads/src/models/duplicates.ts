import type { LocalModels } from "./types";
import { Int8VectorIndex } from "./vectors";

// Duplicate candidates by meaning (stage 2b): companies whose name, place and
// description read alike are proposed as possible duplicates, like the
// nickname matches, and never merged automatically: a person decides.

export type DuplicateInput = { id: string; name: string; city?: string | null; country?: string | null; domain?: string | null; description?: string | null };
export type DuplicateCandidate = { a: string; b: string; score: number; source: "e5" };

/** The plan's 0.8 is on a 0-1 similarity; e5 places unrelated company names around 0.75-0.85, so this is rescaled (see duplicateScore). */
export const DUPLICATE_THRESHOLD = 0.8;

/** e5 cosine (unrelated text sits near 0.7) stretched onto 0-1, so 0.8 means "very alike" as in the nickname matches. */
export function duplicateScore(cosine: number): number {
  return Math.max(0, Math.min(1, (cosine - 0.7) / 0.3));
}

export function duplicateText(c: DuplicateInput): string {
  return [c.name, [c.city, c.country].filter(Boolean).join(", "), c.domain, c.description?.slice(0, 200)].filter(Boolean).join(" | ");
}

export async function duplicateCandidates(models: LocalModels, companies: DuplicateInput[], threshold = DUPLICATE_THRESHOLD, perCompany = 3): Promise<DuplicateCandidate[]> {
  if (companies.length < 2 || !models.has.embed) return [];
  const vectors = await models.embed(companies.map((c) => `query: ${duplicateText(c)}`));
  const index = new Int8VectorIndex(vectors[0]!.length, companies.length);
  companies.forEach((c, i) => index.add(c.id, vectors[i]!));
  const seen = new Set<string>();
  const out: DuplicateCandidate[] = [];
  companies.forEach((c, i) => {
    for (const hit of index.search(vectors[i]!, perCompany + 1)) {
      if (hit.id === c.id) continue;
      const score = duplicateScore(hit.score);
      if (score < threshold) continue;
      const pair = [c.id, hit.id].sort().join("|");
      if (seen.has(pair)) continue;
      seen.add(pair);
      out.push({ a: c.id, b: hit.id, score: Math.round(score * 1000) / 1000, source: "e5" });
    }
  });
  return out.sort((x, y) => y.score - x.score);
}
