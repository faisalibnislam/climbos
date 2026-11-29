// Lexicon sentiment with AFINN-165, no AI needed.
//
// Per sentence, words and phrases of up to 3 words are looked up in AFINN-165,
// then in FEEDBACK_LEXICON for words AFINN lacks ("slow", "stale"; longest match first; apostrophes are also tried removed, so "don't like"
// matches "dont like"). A word within 3 words after a negator ("not", "never",
// "isn't"…) in the same sentence counts with its sign flipped. Then:
//   score       = Σ matched values
//   comparative = score / number of words
//   normalised  = score / √(score² + 15)        (VADER's squashing, -1…1)
//   label       = positive if normalised ≥ 0.05, negative if ≤ -0.05, else neutral

import { AFINN_165 } from "./afinn-165";
import { FEEDBACK_LEXICON } from "./feedback-lexicon";
import { NEGATORS, normalise, sentences, words } from "./text";

export type SentimentLabel = "positive" | "neutral" | "negative";

export type SentimentHit = { term: string; value: number; negated: boolean };

export type Sentiment = {
  score: number;
  words: number;
  comparative: number;
  normalised: number;
  label: SentimentLabel;
  hits: SentimentHit[];
};

const MAX_PHRASE = 3;
const NEGATION_WINDOW = 3;
const ALPHA = 15;
export const LABEL_THRESHOLD = 0.05;

const round = (v: number, dp = 4) => Math.round(v * 10 ** dp) / 10 ** dp;

/** Squashes a raw lexicon score into -1…1. */
export const squash = (score: number) => (score === 0 ? 0 : round(score / Math.sqrt(score * score + ALPHA)));

export const labelOf = (normalised: number): SentimentLabel =>
  normalised >= LABEL_THRESHOLD ? "positive" : normalised <= -LABEL_THRESHOLD ? "negative" : "neutral";

const known = (term: string) => AFINN_165[term] ?? FEEDBACK_LEXICON[term];

function lookup(term: string): number | undefined {
  const v = known(term);
  if (v !== undefined) return v;
  return term.includes("'") ? known(term.replace(/'/g, "")) : undefined;
}

/** True when the word is in the lexicon (used to keep pure opinion words out of themes). */
export const isOpinionWord = (word: string) => lookup(word) !== undefined;

/** Scores one sentence's words. */
export function scoreWords(tokens: string[]): { score: number; hits: SentimentHit[] } {
  const hits: SentimentHit[] = [];
  let score = 0;
  for (let i = 0; i < tokens.length; ) {
    let matched = 0;
    for (let n = Math.min(MAX_PHRASE, tokens.length - i); n >= 1; n--) {
      const term = tokens.slice(i, i + n).join(" ");
      const v = lookup(term);
      if (v === undefined) continue;
      const negated = tokens.slice(Math.max(0, i - NEGATION_WINDOW), i).some((t) => NEGATORS.has(t));
      const value = negated ? -v : v;
      hits.push({ term, value, negated });
      score += value;
      matched = n;
      break;
    }
    i += matched || 1;
  }
  return { score, hits };
}

/** Sentiment of a piece of text (any length). */
export function sentiment(text: string): Sentiment {
  let score = 0;
  let count = 0;
  const hits: SentimentHit[] = [];
  for (const s of sentences(text)) {
    const tokens = words(normalise(s));
    count += tokens.length;
    const r = scoreWords(tokens);
    score += r.score;
    hits.push(...r.hits);
  }
  const normalised = squash(score);
  return { score, words: count, comparative: count ? round(score / count) : 0, normalised, label: labelOf(normalised), hits };
}

/**
 * A star rating as -1…1: (rating − mid) / half-range, so on a 1–5 scale
 * 5 → 1, 4 → 0.5, 3 → 0, 1 → -1. Values outside the scale are clamped.
 */
export function ratingScore(rating: number, max = 5, min = 1): number {
  const mid = (max + min) / 2;
  const half = (max - min) / 2;
  return round(Math.max(-1, Math.min(1, (rating - mid) / half)));
}

/**
 * One sentiment for a piece of feedback: the mean of the text's normalised
 * score and the rating's score when both exist; the text alone when it matched
 * any lexicon word; else the rating; else 0.
 */
export function feedbackSentiment(text: string, rating?: number | null): { value: number; label: SentimentLabel; text: Sentiment } {
  const s = sentiment(text);
  const hasRating = rating !== null && rating !== undefined && Number.isFinite(rating);
  const r = hasRating ? ratingScore(rating) : null;
  const value = s.hits.length ? (r === null ? s.normalised : round((s.normalised + r) / 2)) : (r ?? 0);
  return { value, label: labelOf(value), text: s };
}
