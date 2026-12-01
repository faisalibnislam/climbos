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
/**
 * Words that give a phrase its direction. A phrase with one matches in order,
 * word by word (at most one other word between): "launches in" is a launch in
 * a place, not every launch; "named to" a list, "joins as" a role.
 */
const LINKING_WORDS = new Set("in into to as for of on at by with from onto".split(" "));
/** Too general to place a signal alone; they still count inside a phrase ("new site", "online store"). */
const GENERIC_ALONE = new Set(
  "new more most other others all any etc plus per via service solution small business company help helping people team local software platform app tool consulting consultancy agency system product online digital it".split(" "),
);
const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu;

/** A topic phrase: its stemmed words and, for a phrase with a linking word, all its words in order. */
export type TopicTerm = Term & { seq?: string[] };

function topicTerm(raw: string): TopicTerm | null {
  const phrase = raw.replace(/\s+/g, " ").replace(/^[\s\-–•*·:]+|[\s.;:,]+$/g, "").trim().slice(0, 60);
  if (phrase.length < 2) return null;
  const words: string[] = [];
  const seq: string[] = [];
  let linked = false;
  let acronyms = 0;
  for (const tok of phrase.match(TOKEN) ?? []) {
    const t = tok.replace(/[.-]+$/, "");
    const w = t.toLowerCase();
    if (t.length >= 2 && t.length <= 5 && t === t.toUpperCase() && /\p{L}/u.test(t)) {
      acronyms += 1;
      words.push(w);
      seq.push(w);
    } else if (LINKING_WORDS.has(w)) {
      linked = true;
      seq.push(w);
    } else if ((w.length >= 2 || /^\p{N}$/u.test(w)) && !FUNCTION_WORDS.has(w)) {
      // A single digit stays: "scope 3" is not "scope".
      words.push(stem(w));
      seq.push(stem(w));
    }
  }
  const unique = [...new Set(words)];
  if (!unique.length || unique.length > 4) return null;
  if (linked && seq.length >= 2) return { phrase, words: unique, seq };
  if (unique.length === 1 && !acronyms && (unique[0]!.length < 3 || GENERIC_ALONE.has(unique[0]!))) return null;
  return { phrase, words: unique };
}
const termKey = (t: TopicTerm) => (t.seq ?? t.words).join(" ");

const termCache = new WeakMap<Topic, TopicTerm[]>();
/** A topic's phrases: its keywords, then its name. */
export function topicTerms(t: Topic): TopicTerm[] {
  let terms = termCache.get(t);
  if (!terms) {
    const seen = new Set<string>();
    terms = [];
    for (const raw of [...t.keywords, t.name]) {
      const term = topicTerm(raw);
      if (!term || seen.has(termKey(term))) continue;
      seen.add(termKey(term));
      terms.push(term);
    }
    termCache.set(t, terms);
  }
  return terms;
}

/**
 * How a built-in topic's phrases place a signal (keyed by slug; a workspace's
 * own topics place on any of their phrases).
 *
 * - `weak`: too general alone ("replacing windows" is not a legacy system,
 *   "patient data" is not a reporting gap, "fossil fuels" not a fleet's fuel).
 *   A weak phrase counts next to another of the topic's phrases, when the text
 *   names the topic's industry, or in a signal of a category in `alone`. Under
 *   an industry every single word is weak unless `strong` lists it: "grant"
 *   is a school's funding problem only when the text is about a school.
 * - `not`: words or phrases that rule the topic out ("machine learning" isn't training).
 * - `never`: signal categories the topic is never placed in.
 *
 * A built-in industry places a signal on two of its phrases, or one of
 * several words ("civil engineering", "planning permission"): one passing
 * "bank" or "hotel" is rarely news about that industry.
 */
export type TopicRule = {
  weak?: readonly string[];
  strong?: readonly string[];
  alone?: readonly SignalCategory[];
  not?: readonly string[];
  never?: readonly SignalCategory[];
};

const TECH: readonly SignalCategory[] = ["technology"];
const HIRING: readonly SignalCategory[] = ["hiring"];
export const BUILT_IN_TOPIC_RULES: Readonly<Record<string, TopicRule>> = {
  // Categories' problems and services.
  "scaling-new-site": { weak: ["opening"], alone: ["growth"] },
  "entering-new-market": { weak: ["international"], alone: ["growth"] },
  // One job post is hiring, not recruiting at volume: that needs "vacancies", "new jobs", "open roles" or the like.
  "recruiting-at-volume": { weak: ["hiring", "recruiting", "headcount"] },
  "onboarding-staff": { weak: ["onboarding"], alone: HIRING },
  "recruitment-services": { weak: ["recruitment", "staffing"], alone: HIRING },
  "training-services": { weak: ["learning", "courses"], not: ["machine learning", "deep learning"] },
  "replacing-legacy-system": { weak: ["replace", "replacing", "switch", "removed", "migration", "migrating"], alone: TECH },
  "tool-integration": { weak: ["integration", "integrate", "automation", "workflow", "api"], alone: TECH },
  "data-reporting-gaps": { weak: ["data", "reporting", "analytics", "dashboard"], alone: TECH },
  "cloud-migration": { weak: ["cloud", "migration"], alone: TECH },
  technology: { weak: ["implementation"], alone: TECH },
  "compliance-consulting": { weak: ["compliance", "consultant", "policies"], alone: ["compliance"] },
  "more-leads": { weak: ["campaign"], alone: ["marketing"] },
  "seo-content": { weak: ["blog"], alone: ["marketing"] },
  "supply-disruption": { weak: ["shortage", "delays", "disruption", "supplier"] },
  "manual-processes": { weak: ["manual", "paper", "efficiency"], not: ["white paper", "energy efficiency"] },
  "reduce-costs": { weak: ["savings", "efficiency"], not: ["energy efficiency"] },
  "accounting-services": { weak: ["accounting", "tax", "payroll"] },
  "cyber-threats": { weak: ["cyber", "security", "threats"] },
  "energy-emissions": { weak: ["climate", "energy"] },
  "winning-contracts": { weak: ["awarded", "tender"], alone: ["procurement"], never: ["leadership"], not: ["regulatory framework", "legal framework", "open-source framework", "open source framework"] },
  // Industries: single words that are something else as often as not.
  manufacturing: { weak: ["production", "engineering", "plant"] },
  "professional-services": { weak: ["agency", "advisory"] },
  healthcare: { weak: ["practice", "treatment"] },
  finance: { not: ["capital markets day"] },
  logistics: { weak: ["delivery", "transport"] },
  construction: { weak: ["property"] },
  hospitality: { weak: ["bar", "travel", "venue", "leisure"] },
  // Industries' own problems: single words are weak unless strong.
  "mfg-downtime": { strong: ["downtime"] },
  "mfg-quality": { strong: ["defects", "recall"] },
  "mfg-automation": { strong: ["iot", "plc"] },
  "retail-stock": { strong: ["replenishment"] },
  "retail-online": { strong: ["e-commerce", "ecommerce", "shopify", "webshop"] },
  "retail-staffing": { alone: HIRING },
  "ps-utilisation": { strong: ["billable", "utilisation", "utilization"] },
  "ps-client-onboarding": { strong: ["kyc"] },
  "health-compliance": { strong: ["cqc", "hipaa"] },
  "health-staffing": { strong: ["locum"], alone: HIRING },
  "fin-reporting": { strong: ["fca", "basel", "solvency"] },
  "fin-fraud": { strong: ["fraud", "aml", "kyc"] },
  "log-fleet": { strong: ["telematics"], not: ["fossil fuel", "fossil fuels"] },
  "log-warehouse": { strong: ["fulfilment", "fulfillment"] },
  "con-delays": { strong: ["overrun", "overruns"] },
  "con-safety": { strong: ["hse", "cscs"] },
  "con-tendering": { strong: ["pre-qualification"], alone: ["procurement"] },
  "hosp-bookings": { strong: ["occupancy", "reservations"] },
  "hosp-staffing": { alone: HIRING },
  "hosp-reviews": { strong: ["tripadvisor"] },
  "tech-scaling": { strong: ["kubernetes", "devops"] },
  "tech-dev-hiring": { alone: HIRING },
  "edu-enrolment": { strong: ["enrolment", "enrollment", "admissions"] },
  "edu-learning-platforms": { strong: ["lms", "edtech"] },
};

/** News about an award, prize or ranking is recognition, not a need: no built-in problem or service from it. */
const RECOGNITION_WORDS = new Set(["award", "awards", "prize", "prizes", "finalist", "finalists", "ranked", "ranking", "rankings"]);
const RECOGNITION_PHRASES = ["named to", "named in", "named among", "recognised as", "recognized as", "shortlisted for award"].map(topicTerm).filter((t): t is TopicTerm => Boolean(t));

/** A text word's forms: as stemmed, and without a past-tense "-d" or "-ed" ("replaced" ~ "replace", "switched" ~ "switch"). */
const formsOf = (w: string) => (w.length > 4 && w.endsWith("ed") ? [w, w.slice(0, -1), w.slice(0, -2)] : [w]);

type TextIndex = { at: Map<string, number[]>; raw: Set<string> };
/**
 * Where each word (in each of its forms) appears in a text. A hyphenated word
 * also counts as its parts, in the same place: "cyber-attack" is "cyber attack".
 */
function indexText(text: string): TextIndex {
  const at = new Map<string, number[]>();
  const raw = new Set<string>();
  (text.toLowerCase().match(TOKEN) ?? []).forEach((tok, i) => {
    const t = tok.replace(/[.-]+$/, "");
    const parts = t.includes("-") ? [t, ...t.split("-").filter((p) => p.length >= 2)] : [t];
    for (const part of parts) {
      raw.add(part);
      for (const f of formsOf(stem(part))) {
        const list = at.get(f);
        if (!list) at.set(f, [i]);
        else if (list[list.length - 1] !== i) list.push(i);
      }
    }
  });
  return { at, raw };
}

/**
 * True when the phrase is in the text. A phrase with a linking word: its
 * words in order, at most one other word between each. Otherwise every word,
 * and for several words close together, in any order, with at most one other
 * word in between for two words (two for three): "new site" matches "opens a
 * new site", not "site managers for new housing"; "new market" matches "new
 * export markets", not "new work and market space".
 */
function phraseIn(term: TopicTerm, at: ReadonlyMap<string, number[]>): boolean {
  if (term.seq) {
    const lists = term.seq.map((w) => at.get(w));
    if (lists.some((l) => !l)) return false;
    return lists[0]!.some((start) => {
      let p = start;
      for (const l of lists.slice(1)) {
        const next = l!.find((q) => q > p && q - p <= 2);
        if (next === undefined) return false;
        p = next;
      }
      return true;
    });
  }
  const lists = term.words.map((w) => at.get(w));
  if (lists.some((l) => !l)) return false;
  if (lists.length === 1) return true;
  const span = term.words.length;
  return lists.some((l) => l!.some((start) => lists.every((other) => other!.some((p) => p >= start && p - start <= span))));
}

const notCache = new Map<string, TopicTerm[]>();
const notTerms = (slug: string, rule: TopicRule) => {
  let terms = notCache.get(slug);
  if (!terms) notCache.set(slug, (terms = (rule.not ?? []).map(topicTerm).filter((t): t is TopicTerm => Boolean(t))));
  return terms;
};

/**
 * The best topic for a signal's text by keyword rules: the most phrases
 * matched, then the most specific kind (an industry's own problem first when
 * the text names that industry too); a workspace's own topic beats a built-in
 * one on a tie. Built-in topics follow BUILT_IN_TOPIC_RULES. Without a match,
 * the category's built-in topic.
 */
export function matchTopicRules(text: string, topics: readonly Topic[], kind: string): TopicMatch | null {
  const category = categoryOf(kind);
  const { at, raw } = indexText(text);
  const recognition = [...RECOGNITION_WORDS].some((w) => raw.has(w)) || RECOGNITION_PHRASES.some((t) => phraseIn(t, at));
  const byId = new Map(topics.map((t) => [t.id, t]));
  const hits = new Map<string, { t: Topic; strong: number; weak: number; phrases: number }>();
  for (const t of topics) {
    const rule = t.workspaceId === null ? BUILT_IN_TOPIC_RULES[t.slug] : undefined;
    if (rule?.never?.includes(category)) continue;
    if (t.workspaceId === null && recognition && (t.kind === "problem" || t.kind === "service")) continue;
    const all = topicTerms(t).filter((term) => phraseIn(term, at));
    if (!all.length) continue;
    // One mention counts once: "cyber" inside a matched "cyber attack" adds nothing.
    const found = all.filter((h) => !all.some((o) => o !== h && o.words.length > h.words.length && h.words.every((w) => o.words.includes(w))));
    if (rule && notTerms(t.slug, rule).some((n) => phraseIn(n, at))) continue;
    let strong = 0;
    let weak = 0;
    let phrases = 0;
    const underIndustry = t.workspaceId === null && t.parentId !== null && byId.get(t.parentId)?.kind === "industry";
    for (const h of found) {
      const p = h.phrase.toLowerCase();
      const isWeak = t.workspaceId === null && (rule?.weak?.includes(p) || (underIndustry && !h.seq && h.words.length === 1 && !rule?.strong?.includes(p)));
      if (isWeak) weak += 1;
      else strong += 1;
      if (!isWeak && (h.seq || h.words.length > 1)) phrases += 1;
    }
    hits.set(t.id, { t, strong, weak, phrases });
  }
  let best: { t: Topic; n: number; s: number } | null = null;
  for (const { t, strong, weak, phrases } of hits.values()) {
    const parent = t.parentId ? hits.get(t.parentId) : undefined;
    const parentIndustry = parent?.t.kind === "industry";
    const rule = t.workspaceId === null ? BUILT_IN_TOPIC_RULES[t.slug] : undefined;
    if (!strong && !parentIndustry && !rule?.alone?.includes(category)) continue;
    if (t.workspaceId === null && t.kind === "industry" && strong < 2 && !phrases) continue;
    const n = strong + weak;
    // Ties go to the workspace's own topic, then to the industry's own problem, then to the topic made for this kind of signal.
    const s = n + SPECIFICITY[t.kind] + (t.workspaceId ? 0.25 : 0) + (parentIndustry ? 0.1 : 0) + (rule?.alone?.includes(category) ? 0.05 : 0);
    if (!best || s > best.s) best = { t, n, s };
  }
  if (best) return { topicId: best.t.id, by: "rules", score: Math.min(1, 0.5 + 0.15 * best.n) };
  const slug = CATEGORY_TOPIC[category];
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
