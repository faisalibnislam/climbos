// Intent topics: placing a signal under a topic (rules first, then e5
// embeddings on the Mac when the local model is on), and how relevant it is
// to what the team sells. Safe in the browser.

import { intentTerms, stem, termMatches, type Term } from "../intent/terms";
import { categoryOf, type SignalCategory } from "./taxonomy";

export const TOPIC_KINDS = ["category", "industry", "competitor", "product", "service", "problem"] as const;
export type TopicKind = (typeof TOPIC_KINDS)[number];
export const TOPIC_KIND_LABEL: Record<TopicKind, string> = {
  category: "Category",
  industry: "Industry",
  competitor: "Competitor",
  product: "Product",
  service: "Service",
  problem: "Problem",
};
export const isTopicKind = (v: unknown): v is TopicKind => typeof v === "string" && (TOPIC_KINDS as readonly string[]).includes(v);

export type Topic = {
  id: string;
  parentId: string | null;
  kind: TopicKind;
  slug: string;
  name: string;
  keywords: string[];
  /** null: built in. */
  workspaceId: string | null;
};

export type TopicMatch = { topicId: string; by: "rules" | "e5" | "kind"; score: number };

/** The built-in category topic a signal category falls back to when nothing more specific matches. */
export const CATEGORY_TOPIC: Partial<Record<SignalCategory, string>> = {
  funding: "funding",
  procurement: "procurement",
  leadership: "leadership",
  hiring: "hiring",
  growth: "growth",
  marketing: "marketing",
  technology: "technology",
};

/** More specific kinds win a tie: a named problem or competitor says more than a whole category. */
const SPECIFICITY: Record<TopicKind, number> = { competitor: 3, product: 3, service: 2.5, problem: 2.5, industry: 1, category: 0.5 };

const termCache = new WeakMap<Topic, Term[]>();
/** A topic's phrases: its keywords, then its name. */
export function topicTerms(t: Topic): Term[] {
  let terms = termCache.get(t);
  if (!terms) {
    terms = intentTerms({ keywords: [...t.keywords, t.name] });
    termCache.set(t, terms);
  }
  return terms;
}

/**
 * The best topic for a signal's text by keyword rules: the most phrases
 * matched, then the most specific kind; a workspace's own topic beats a
 * built-in one on a tie. Without a match, the category's built-in topic.
 */
export function matchTopicRules(text: string, topics: readonly Topic[], kind: string): TopicMatch | null {
  let best: { t: Topic; n: number; s: number } | null = null;
  for (const t of topics) {
    const n = topicTerms(t).filter((term) => termMatches(term, text)).length;
    if (!n) continue;
    const s = n + SPECIFICITY[t.kind] + (t.workspaceId ? 0.25 : 0);
    if (!best || s > best.s) best = { t, n, s };
  }
  if (best) return { topicId: best.t.id, by: "rules", score: Math.min(1, 0.5 + 0.15 * best.n) };
  const slug = CATEGORY_TOPIC[categoryOf(kind)];
  const fallback = slug ? topics.find((t) => t.slug === slug && t.workspaceId === null) : undefined;
  return fallback ? { topicId: fallback.id, by: "kind", score: 0.4 } : null;
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * e5 similarity that places a signal: the nearest topic when it is close
 * enough and clearly nearer than the runner-up. Used only where the rules
 * found nothing more specific than a category.
 */
export const E5_MIN = 0.84;
export const E5_MARGIN = 0.01;
export function nearestTopic(vector: readonly number[], topicVectors: readonly { id: string; vector: readonly number[] }[]): TopicMatch | null {
  const ranked = topicVectors.map((t) => ({ id: t.id, s: cosine(vector, t.vector) })).sort((a, b) => b.s - a.s);
  const [first, second] = ranked;
  if (!first || first.s < E5_MIN || (second && first.s - second.s < E5_MARGIN)) return null;
  return { topicId: first.id, by: "e5", score: Math.round(first.s * 100) / 100 };
}

/** What e5 reads for a topic ("query: " / "passage: " prefixes are e5's convention). */
export const topicPassage = (t: Pick<Topic, "name" | "keywords">) => `passage: ${t.name}. ${t.keywords.slice(0, 12).join(", ")}`;
export const signalQuery = (text: string) => `query: ${text.slice(0, 400)}`;

/** A topic and its ancestors' ids (so "Hiring" covers "Recruiting at volume"). */
export function lineage(id: string | null | undefined, byId: ReadonlyMap<string, Pick<Topic, "id" | "parentId">>): string[] {
  const out: string[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur && out.length < 6) {
    out.push(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** Words for comparing names loosely ("Health care" ~ "healthcare" is not attempted; stems only). */
export const loose = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem).join(" ");
