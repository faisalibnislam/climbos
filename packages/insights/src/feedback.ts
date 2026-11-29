// One call that turns a set of feedback into what the Insights page shows.

import { periodOf, periodRange, ms, type Grain } from "./dates";
import { feedbackSentiment, type SentimentLabel } from "./sentiment";
import {
  pickKeys,
  prepare,
  rising as risingOf,
  scoreKeys,
  themesOf,
  themeTrend,
  type Doc,
  type FeedbackInput,
  type Rising,
  type RisingOptions,
  type Theme,
  type ThemeOptions,
  type TrendPoint,
} from "./themes";

const round = (v: number, dp = 4) => Math.round(v * 10 ** dp) / 10 ** dp;

export type SentimentPoint = { period: string; count: number; average: number | null; positive: number; neutral: number; negative: number };

export type SentimentSummary = { count: number; average: number | null; positive: number; neutral: number; negative: number };

function summarise(docs: { sentiment: number; label: SentimentLabel }[]): SentimentSummary {
  const count = docs.length;
  return {
    count,
    average: count ? round(docs.reduce((t, d) => t + d.sentiment, 0) / count) : null,
    positive: docs.filter((d) => d.label === "positive").length,
    neutral: docs.filter((d) => d.label === "neutral").length,
    negative: docs.filter((d) => d.label === "negative").length,
  };
}

/** Average sentiment and label counts per period, including empty periods in the range. */
export function sentimentSeries(docs: Pick<Doc, "createdAt" | "sentiment" | "label">[], grain: Grain = "month", range?: { from: string; to: string }): SentimentPoint[] {
  if (!docs.length && !range) return [];
  const times = docs.map((d) => ms(d.createdAt));
  const from = range?.from ?? new Date(Math.min(...times)).toISOString();
  const to = range?.to ?? new Date(Math.max(...times)).toISOString();
  const groups = new Map<string, Pick<Doc, "sentiment" | "label">[]>();
  for (const d of docs) {
    const p = periodOf(d.createdAt, grain);
    groups.set(p, [...(groups.get(p) ?? []), d]);
  }
  return periodRange(from, to, grain).map((period) => ({ period, ...summarise(groups.get(period) ?? []) }));
}

/**
 * Sentiment and the item's own key phrases, for storing when one piece of
 * feedback arrives (before the set's themes are recomputed): the top `max`
 * candidate keys by mentions × phrase-length weight, ties alphabetical.
 */
export function analyseOne(item: Pick<FeedbackInput, "text" | "rating">, max = 5): { sentiment: number; label: SentimentLabel; keyphrases: string[] } {
  const d = prepare({ id: "x", createdAt: new Date(0).toISOString(), ...item });
  const s = feedbackSentiment(item.text, item.rating);
  const ranked = scoreKeys([d]).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const keyphrases = pickKeys(ranked, max).map((k) => k.key);
  return { sentiment: s.value, label: s.label, keyphrases };
}

export type FeedbackAnalysis = {
  sentiment: SentimentSummary;
  bySentiment: SentimentPoint[];
  themes: Theme[];
  trend: Record<string, TrendPoint[]>;
  rising: Rising[];
  /** Per item: its sentiment and the keys of the themes it belongs to (in theme order, at most 5). */
  items: { id: string; sentiment: number; label: SentimentLabel; themes: string[] }[];
};

export type AnalyseOptions = ThemeOptions & { grain?: Grain; range?: { from: string; to: string }; rising?: RisingOptions };

export function analyseFeedback(items: FeedbackInput[], opts: AnalyseOptions = {}): FeedbackAnalysis {
  const docs = items.filter((i) => i.text.trim() && !Number.isNaN(ms(i.createdAt))).map(prepare);
  const themes = themesOf(docs, opts);
  const grain = opts.grain ?? "month";
  return {
    sentiment: summarise(docs),
    bySentiment: sentimentSeries(docs, grain, opts.range),
    themes,
    trend: themeTrend(docs, themes, grain, opts.range),
    rising: risingOf(docs, { asOf: opts.range?.to, ...opts.rising }),
    items: docs.map((d) => ({ id: d.id, sentiment: d.sentiment, label: d.label, themes: themes.filter((t) => d.tf.has(t.key)).slice(0, 5).map((t) => t.key) })),
  };
}
