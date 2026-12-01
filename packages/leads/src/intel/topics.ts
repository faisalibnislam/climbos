// Intent topics: placing a signal under a topic (rules first, then e5
// embeddings on the Mac when the local model is on), and how relevant it is
// to what the team sells. Safe in the browser.

import { stem, type Term } from "../intent/terms";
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

// Words a topic phrase can drop. The offer matcher's stop list (../intent/terms)
// also drops "new", "online", "it", "help" and the like, which is right for
// what a team sells but empties topic phrases: "new site" became "site" (every
// site manager), "online store" "store", "new director" "director", "it
// support" "support", "help desk" "desk".
const FUNCTION_WORDS = new Set("a an and or the of for to in on at by with from our your we you us its is are be as that this these those".split(" "));
/** Too general to place a signal alone; they still count inside a phrase ("new site", "online store"). */
const GENERIC_ALONE = new Set(
  "new more most other others all any etc plus per via service solution small business company help helping people team local software platform app tool consulting consultancy agency system product online digital it".split(" "),
);

function topicTerm(raw: string): Term | null {
  const phrase = raw.replace(/\s+/g, " ").replace(/^[\s\-–•*·:]+|[\s.;:,]+$/g, "").trim().slice(0, 60);
  if (phrase.length < 2) return null;
  const words: string[] = [];
  let acronyms = 0;
  for (const tok of phrase.match(/[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu) ?? []) {
    const t = tok.replace(/[.-]+$/, "");
    const w = t.toLowerCase();
    if (t.length >= 2 && t.length <= 5 && t === t.toUpperCase() && /\p{L}/u.test(t)) {
      acronyms += 1;
      words.push(w);
    } else if (w.length >= 2 && !FUNCTION_WORDS.has(w)) words.push(stem(w));
  }
  const unique = [...new Set(words)];
  if (!unique.length || unique.length > 4) return null;
  if (unique.length === 1 && !acronyms && (unique[0]!.length < 3 || GENERIC_ALONE.has(unique[0]!))) return null;
  return { phrase, words: unique };
}

const termCache = new WeakMap<Topic, Term[]>();
/** A topic's phrases: its keywords, then its name. */
export function topicTerms(t: Topic): Term[] {
  let terms = termCache.get(t);
  if (!terms) {
    const seen = new Set<string>();
    terms = [];
    for (const raw of [...t.keywords, t.name]) {
      const term = topicTerm(raw);
      if (!term || seen.has(term.words.join(" "))) continue;
      seen.add(term.words.join(" "));
      terms.push(term);
    }
    termCache.set(t, terms);
  }
  return terms;
}

/**
 * Built-in keywords too general to place a signal on their own outside a
 * technology signal: "replacing windows" is not a legacy system, "patient
 * data" is not a reporting gap, "post-merger integration" is not tools that
 * don't work together. They still count next to another of the topic's phrases,
 * and alone for a tool change ("Replaced X with Y", "Switched ...").
 */
export const WEAK_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  "replacing-legacy-system": ["replace", "replacing", "switch", "removed"],
  "tool-integration": ["integration", "integrate", "automation", "workflow"],
  "data-reporting-gaps": ["data", "reporting"],
  technology: ["implementation"],
};

/** A text word's forms: as stemmed, and without a past-tense "-d" or "-ed" ("replaced" ~ "replace", "switched" ~ "switch"). */
const formsOf = (w: string) => (w.length > 4 && w.endsWith("ed") ? [w, w.slice(0, -1), w.slice(0, -2)] : [w]);

/** Where each word (in each of its forms) appears in a text. */
function wordPositions(text: string): Map<string, number[]> {
  const at = new Map<string, number[]>();
  (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu) ?? []).forEach((tok, i) => {
    for (const f of formsOf(stem(tok.replace(/[.-]+$/, "")))) {
      const list = at.get(f);
      if (list) list.push(i);
      else at.set(f, [i]);
    }
  });
  return at;
}

/**
 * True when every word of the phrase is in the text and, for a phrase of
 * several words, close together (at most two other words in between, any
 * order): "new site" matches "opens a new site", not "site managers for new
 * housing".
 */
function phraseIn(term: Term, at: ReadonlyMap<string, number[]>): boolean {
  const lists = term.words.map((w) => at.get(w));
  if (lists.some((l) => !l)) return false;
  if (lists.length === 1) return true;
  const span = term.words.length + 1;
  return lists.some((l) => l!.some((start) => lists.every((other) => other!.some((p) => p >= start && p - start <= span))));
}

/**
 * The best topic for a signal's text by keyword rules: the most phrases
 * matched, then the most specific kind (an industry's own problem first when
 * the text names that industry too); a workspace's own topic beats a built-in
 * one on a tie. Without a match, the category's built-in topic.
 */
export function matchTopicRules(text: string, topics: readonly Topic[], kind: string): TopicMatch | null {
  const tech = categoryOf(kind) === "technology";
  const at = wordPositions(text);
  const matched = new Map<string, { t: Topic; n: number }>();
  for (const t of topics) {
    const hits = topicTerms(t).filter((term) => phraseIn(term, at));
    if (!hits.length) continue;
    const weak = t.workspaceId === null ? WEAK_KEYWORDS[t.slug] : undefined;
    if (weak && !tech && hits.every((h) => weak.includes(h.phrase.toLowerCase()))) continue;
    matched.set(t.id, { t, n: hits.length });
  }
  let best: { t: Topic; n: number; s: number } | null = null;
  for (const { t, n } of matched.values()) {
    const parent = t.parentId ? matched.get(t.parentId)?.t : undefined;
    const s = n + SPECIFICITY[t.kind] + (t.workspaceId ? 0.25 : 0) + (parent?.kind === "industry" ? 0.1 : 0);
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
