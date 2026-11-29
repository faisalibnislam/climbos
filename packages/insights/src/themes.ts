// Themes in customer feedback, without AI.
//
// 1. Candidates. Each sentence is split into words; every run of 1 to 3 words
//    is a candidate phrase unless it starts or ends with a stopword, a negator
//    or an opinion word (any lexicon word: "great", "slow"), has a stopword
//    or opinion word inside other than "of", "for" or "to" ("value for money"
//    is kept, "service and price" isn't), contains a number, or is a single
//    word under 2 letters. Phrases don't cross commas, colons or brackets. Plurals fold to the singular,
//    so "prices" and "price" are one key.
// 2. Scores (TF-IDF over the feedback set, N items):
//      idf(k)   = ln((1 + N) / (1 + df(k))) + 1        (smoothed, as in scikit-learn)
//      score(k) = Σ_items tf(k, item) × idf(k) × w(n)   with w(n) = 1 + 0.25 × (n − 1) for an n-word phrase
//    df(k) counts items mentioning k, tf the mentions in one item. Because
//    df × idf grows with df, common topics rank first; longer phrases get a
//    boost because they are more specific.
// 3. Themes. Keys mentioned in at least `minMentions` items qualify. A key
//    that nearly always appears inside a longer qualifying key is folded into
//    it: k is dropped when such a key has df ≥ 0.8 × df(k) ("bean" inside
//    "coffee bean"). The rest are taken in score
//    order (ties: more items, then alphabetical), skipping any key that is a
//    sub-phrase or super-phrase of one already taken ("customer service" vs
//    "service"). An item belongs to every theme whose key it mentions.
// 4. Theme sentiment is per mention: the lexicon score of the item's sentences
//    that mention the key, squashed to -1…1; when those sentences match no
//    opinion word, the item's rating (as -1…1), or 0 without one.

import { periodOf, periodRange, ms, DAY_MS, type Grain } from "./dates";
import { feedbackSentiment, isOpinionWord, labelOf, ratingScore, scoreWords, squash, type SentimentLabel } from "./sentiment";
import { NEGATORS, STOPWORDS, normalise, sentences, singular, words } from "./text";

export type FeedbackInput = {
  id: string;
  text: string;
  /** ISO date or timestamp the feedback was given. */
  createdAt: string;
  /** Star rating on a 1–5 scale, when there is one. */
  rating?: number | null;
  source?: string | null;
};

export type Quote = { id: string; text: string; sentiment: number; createdAt: string; source: string | null };

export type Theme = {
  key: string;
  /** Most common wording of the key in the feedback. */
  label: string;
  /** Items that mention it. */
  count: number;
  /** count / all items. */
  share: number;
  score: number;
  /** Mean per-mention sentiment, -1…1. */
  sentiment: number;
  positive: number;
  neutral: number;
  negative: number;
  quotes: Quote[];
  ids: string[];
};

export type ThemeOptions = {
  maxThemes?: number;
  minMentions?: number;
  quotesPerTheme?: number;
  maxQuoteLength?: number;
};

type Sentence = { raw: string; keys: Map<string, string[]>; score: number; hasHits: boolean };
export type Doc = {
  id: string;
  createdAt: string;
  source: string | null;
  sentiment: number;
  label: SentimentLabel;
  /** The rating as -1…1, or null. */
  rating: number | null;
  sentences: Sentence[];
  /** key → mentions in this item. */
  tf: Map<string, number>;
};

const MAX_N = 3;
const round = (v: number, dp = 4) => Math.round(v * 10 ** dp) / 10 ** dp;
const lengthWeight = (key: string) => 1 + 0.25 * (key.split(" ").length - 1);
const INNER = new Set(["of", "for", "to"]);

const isEdgeBlocked = (w: string) => STOPWORDS.has(w) || NEGATORS.has(w) || isOpinionWord(w);
const hasNumber = (w: string) => /\p{N}/u.test(w);

/** Candidate phrases of one sentence's words: key → surface wordings. */
export function candidates(tokens: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 1; n <= MAX_N && i + n <= tokens.length; n++) {
      const run = tokens.slice(i, i + n);
      if (run.some(hasNumber)) break;
      if (isEdgeBlocked(run[0]!)) break;
      if (n === 3 && ((STOPWORDS.has(run[1]!) && !INNER.has(run[1]!)) || NEGATORS.has(run[1]!) || isOpinionWord(run[1]!))) break;
      if (isEdgeBlocked(run[n - 1]!)) continue;
      if (n === 1 && run[0]!.length < 2) continue;
      const key = run.map(singular).join(" ");
      const list = out.get(key) ?? [];
      list.push(run.join(" "));
      out.set(key, list);
    }
  }
  return out;
}

/** Splits, scores and extracts candidates for one item. */
export function prepare(item: FeedbackInput): Doc {
  const overall = feedbackSentiment(item.text, item.rating);
  const tf = new Map<string, number>();
  const sents: Sentence[] = sentences(item.text).map((raw) => {
    const tokens = words(normalise(raw));
    const keys = new Map<string, string[]>();
    for (const clause of raw.split(/[,:()[\]"\u201C\u201D]+/))
      for (const [k, v] of candidates(words(normalise(clause)))) keys.set(k, [...(keys.get(k) ?? []), ...v]);
    const s = scoreWords(tokens);
    for (const [k, v] of keys) tf.set(k, (tf.get(k) ?? 0) + v.length);
    return { raw, keys, score: s.score, hasHits: s.hits.length > 0 };
  });
  const rating = item.rating === null || item.rating === undefined || !Number.isFinite(item.rating) ? null : ratingScore(item.rating);
  return { id: item.id, createdAt: item.createdAt, source: item.source ?? null, sentiment: overall.value, label: overall.label, rating, sentences: sents, tf };
}

/** The key's sub-phrase relation: true when one is a contiguous run of the other's words. */
export function overlaps(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return ` ${long} `.includes(` ${short} `);
}

export type Scored = { key: string; df: number; score: number; label: string };

/** TF-IDF score for every candidate key in the set. */
export function scoreKeys(docs: Doc[]): Scored[] {
  const n = docs.length;
  const df = new Map<string, number>();
  const tfSum = new Map<string, number>();
  const surfaces = new Map<string, Map<string, number>>();
  for (const d of docs) {
    for (const [k, c] of d.tf) {
      df.set(k, (df.get(k) ?? 0) + 1);
      tfSum.set(k, (tfSum.get(k) ?? 0) + c);
    }
    for (const s of d.sentences)
      for (const [k, list] of s.keys) {
        const m = surfaces.get(k) ?? new Map<string, number>();
        for (const w of list) m.set(w, (m.get(w) ?? 0) + 1);
        surfaces.set(k, m);
      }
  }
  return [...df.entries()].map(([key, d]) => {
    const idf = Math.log((1 + n) / (1 + d)) + 1;
    const forms = [...(surfaces.get(key) ?? new Map<string, number>()).entries()];
    const label = forms.sort((a, b) => b[1] - a[1])[0]?.[0] ?? key;
    return { key, df: d, score: round(tfSum.get(key)! * idf * lengthWeight(key)), label };
  });
}

/** Drops keys that nearly always appear inside a longer key (see 3. above). */
export function absorb<T extends { key: string; df: number }>(keys: T[], ratio = 0.8): T[] {
  return keys.filter((k) => !keys.some((l) => l.key.length > k.key.length && overlaps(l.key, k.key) && l.df >= ratio * k.df));
}

const byRank = (a: Scored, b: Scored) => b.score - a.score || b.df - a.df || a.key.localeCompare(b.key);

/** Picks non-overlapping keys in order. */
export function pickKeys<T extends { key: string }>(ranked: T[], max: number): T[] {
  const chosen: T[] = [];
  for (const c of ranked) {
    if (chosen.length >= max) break;
    if (chosen.some((x) => overlaps(x.key, c.key))) continue;
    chosen.push(c);
  }
  return chosen;
}

/** Sentiment of an item's mentions of a key (see 4. above). */
export function mentionSentiment(d: Doc, key: string): number {
  const hit = d.sentences.filter((s) => s.keys.has(key));
  if (!hit.length) return d.sentiment;
  if (!hit.some((s) => s.hasHits)) return d.rating ?? 0;
  return squash(hit.reduce((t, s) => t + s.score, 0));
}

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/**
 * Example quotes: the strongest negative mention, the strongest positive one,
 * then the most recent others, up to `count`; shown newest first.
 */
export function pickQuotes(docs: Doc[], key: string, count: number, maxLength: number): Quote[] {
  const all = docs
    .map((d) => {
      const s = d.sentences.find((x) => x.keys.has(key));
      return s ? { id: d.id, text: clip(s.raw, maxLength), sentiment: mentionSentiment(d, key), createdAt: d.createdAt, source: d.source } : null;
    })
    .filter((q): q is Quote => q !== null)
    .sort((a, b) => ms(b.createdAt) - ms(a.createdAt) || a.id.localeCompare(b.id));
  const picked: Quote[] = [];
  const take = (q: Quote | undefined) => {
    if (q && picked.length < count && !picked.includes(q)) picked.push(q);
  };
  const neg = all.reduce<Quote | undefined>((m, q) => (q.sentiment <= -0.05 && (!m || q.sentiment < m.sentiment) ? q : m), undefined);
  const pos = all.reduce<Quote | undefined>((m, q) => (q.sentiment >= 0.05 && (!m || q.sentiment > m.sentiment) ? q : m), undefined);
  take(neg);
  take(pos);
  for (const q of all) take(q);
  return picked.sort((a, b) => ms(b.createdAt) - ms(a.createdAt) || a.id.localeCompare(b.id));
}

/** Groups prepared items into themes. */
export function themesOf(docs: Doc[], opts: ThemeOptions = {}): Theme[] {
  const { maxThemes = 12, minMentions = 2, quotesPerTheme = 3, maxQuoteLength = 280 } = opts;
  const ranked = absorb(scoreKeys(docs).filter((s) => s.df >= minMentions)).sort(byRank);
  return pickKeys(ranked, maxThemes).map((s) => {
    const members = docs.filter((d) => d.tf.has(s.key));
    const scores = members.map((d) => mentionSentiment(d, s.key));
    const labels = scores.map(labelOf);
    return {
      key: s.key,
      label: s.label,
      count: members.length,
      share: docs.length ? round(members.length / docs.length) : 0,
      score: s.score,
      sentiment: scores.length ? round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
      positive: labels.filter((l) => l === "positive").length,
      neutral: labels.filter((l) => l === "neutral").length,
      negative: labels.filter((l) => l === "negative").length,
      quotes: pickQuotes(members, s.key, quotesPerTheme, maxQuoteLength),
      ids: members.map((d) => d.id),
    };
  });
}

export type TrendPoint = { period: string; count: number; total: number; share: number };

/** Mentions of each theme per period, and the share of that period's feedback. */
export function themeTrend(docs: Doc[], themes: Pick<Theme, "key">[], grain: Grain = "month", range?: { from: string; to: string }): Record<string, TrendPoint[]> {
  const out: Record<string, TrendPoint[]> = {};
  if (!docs.length && !range) return out;
  const times = docs.map((d) => ms(d.createdAt));
  const from = range?.from ?? new Date(Math.min(...times)).toISOString();
  const to = range?.to ?? new Date(Math.max(...times)).toISOString();
  const periods = periodRange(from, to, grain);
  const totals = new Map<string, number>(periods.map((p) => [p, 0]));
  for (const d of docs) {
    const p = periodOf(d.createdAt, grain);
    if (totals.has(p)) totals.set(p, totals.get(p)! + 1);
  }
  for (const t of themes) {
    const counts = new Map<string, number>();
    for (const d of docs) if (d.tf.has(t.key)) counts.set(periodOf(d.createdAt, grain), (counts.get(periodOf(d.createdAt, grain)) ?? 0) + 1);
    out[t.key] = periods.map((p) => {
      const count = counts.get(p) ?? 0;
      const total = totals.get(p) ?? 0;
      return { period: p, count, total, share: total ? round(count / total) : 0 };
    });
  }
  return out;
}

export type Rising = { key: string; label: string; recent: number; baseline: number; recentShare: number; baselineShare: number; lift: number; isNew: boolean };

export type RisingOptions = { asOf?: string; recentDays?: number; baselineDays?: number; minRecent?: number; minLift?: number; max?: number };

/**
 * Topics mentioned more often lately. Recent window: the `recentDays` up to
 * asOf; baseline: the `baselineDays` before that. With smoothed rates
 *   rate = (mentions + 0.5) / (items in window + 1)
 * lift = recent rate / baseline rate. A key is rising when it has at least
 * `minRecent` recent mentions and lift ≥ `minLift`; overlapping keys keep the
 * one with the higher lift.
 */
export function rising(docs: Doc[], opts: RisingOptions = {}): Rising[] {
  const { recentDays = 30, baselineDays = 90, minRecent = 2, minLift = 1.5, max = 5 } = opts;
  const end = opts.asOf ? ms(opts.asOf) : Math.max(0, ...docs.map((d) => ms(d.createdAt)));
  const recentStart = end - recentDays * DAY_MS;
  const baseStart = recentStart - baselineDays * DAY_MS;
  const recent = docs.filter((d) => ms(d.createdAt) > recentStart && ms(d.createdAt) <= end);
  const base = docs.filter((d) => ms(d.createdAt) > baseStart && ms(d.createdAt) <= recentStart);
  const labels = new Map(scoreKeys(docs).map((s) => [s.key, s.label]));
  const count = (set: Doc[]) => {
    const m = new Map<string, number>();
    for (const d of set) for (const k of d.tf.keys()) m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  };
  const rc = count(recent);
  const bc = count(base);
  const list: Rising[] = [];
  for (const [key, r] of rc) {
    if (r < minRecent) continue;
    const b = bc.get(key) ?? 0;
    const rr = (r + 0.5) / (recent.length + 1);
    const br = (b + 0.5) / (base.length + 1);
    const lift = round(rr / br, 2);
    if (lift < minLift) continue;
    list.push({
      key,
      label: labels.get(key) ?? key,
      recent: r,
      baseline: b,
      recentShare: round(r / recent.length),
      baselineShare: base.length ? round(b / base.length) : 0,
      lift,
      isNew: b === 0,
    });
  }
  list.sort((a, b) => b.lift - a.lift || b.recent - a.recent || lengthWeight(b.key) - lengthWeight(a.key) || a.key.localeCompare(b.key));
  return pickKeys(list, max);
}
