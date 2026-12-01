import { INDUSTRIES, INDUSTRY_KEYS } from "../clean/industries";
import type { LocalModels } from "./types";
import { nearest } from "./vectors";

// Industry from the site's own words (stage 2b): e5 similarity between the
// company's title, description and about text and each standard industry's
// description (its name and the other ways files write it), top 3 with scores.

export type IndustryGuess = { name: string; score: number };

/** One description per standard industry: its name and spellings from clean/industries.ts. */
export function industryDescriptions(): { name: string; text: string }[] {
  const syns = new Map<string, Set<string>>();
  for (const [key, name] of INDUSTRY_KEYS) {
    if (!syns.has(name)) syns.set(name, new Set());
    if (key !== name.toLowerCase()) syns.get(name)!.add(key);
  }
  return INDUSTRIES.map((i) => {
    const s = [...(syns.get(i.name) ?? [])].filter((k, _, all) => !all.includes(`${k}s`)).slice(0, 12);
    return { name: i.name, text: s.length ? `${i.name} (${i.group}): ${s.join(", ")}` : `${i.name} (${i.group})` };
  });
}

/** The text a company is judged by: title, description, then the first part of its about or home page. */
export function industryQuery(parts: { title?: string | null; description?: string | null; text?: string | null }, max = 1200): string {
  return [parts.title, parts.description, parts.text]
    .filter((x): x is string => Boolean(x && x.trim()))
    .join(". ")
    .replace(/\s+/g, " ")
    .slice(0, max);
}

export class IndustryClassifier {
  private names = industryDescriptions();
  private vectors: number[][] | null = null;
  constructor(private models: LocalModels) {}

  async top(text: string, k = 3): Promise<IndustryGuess[]> {
    if (!text.trim() || !this.models.has.embed) return [];
    this.vectors ??= await this.models.embed(this.names.map((n) => `passage: ${n.text}`));
    const [q] = await this.models.embed([`query: ${text}`]);
    return nearest(q!, this.vectors, k).map((n) => ({ name: this.names[n.index]!.name, score: Math.round(n.score * 1000) / 1000 }));
  }
}
