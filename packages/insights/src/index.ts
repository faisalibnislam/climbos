// @climbos/insights: understanding customers from what they say and do.
// Feedback sentiment (AFINN-165) and themes (TF-IDF over phrases), RFM
// segments and monthly cohorts from orders, and a hook for an AI summary.
// No runtime dependencies and no network calls here; the Livoform client
// (forms and surveys, which do call out) is a separate entry point,
// @climbos/insights/livoform.

export { AFINN_165 } from "./afinn-165";
export { FEEDBACK_LEXICON } from "./feedback-lexicon";
export { normalise, tokenise, words, sentences, singular, STOPWORDS, NEGATORS } from "./text";
export {
  sentiment,
  feedbackSentiment,
  ratingScore,
  scoreWords,
  squash,
  labelOf,
  isOpinionWord,
  LABEL_THRESHOLD,
  type Sentiment,
  type SentimentHit,
  type SentimentLabel,
} from "./sentiment";
export {
  candidates,
  prepare,
  scoreKeys,
  pickKeys,
  overlaps,
  absorb,
  themesOf,
  themeTrend,
  mentionSentiment,
  pickQuotes,
  rising,
  type Doc,
  type FeedbackInput,
  type Quote,
  type Rising,
  type RisingOptions,
  type Scored,
  type Theme,
  type ThemeOptions,
  type TrendPoint,
} from "./themes";
export {
  analyseFeedback,
  analyseOne,
  sentimentSeries,
  type AnalyseOptions,
  type FeedbackAnalysis,
  type SentimentPoint,
  type SentimentSummary,
} from "./feedback";
export {
  rfm,
  cohorts,
  customerOf,
  customersFrom,
  orderValue,
  rankScores,
  frequencyScore,
  segmentOf,
  SEGMENTS,
  SEGMENT_ORDER,
  type CohortRow,
  type CohortTable,
  type OrderLike,
  type RfmCustomer,
  type RfmOptions,
  type RfmResult,
  type Segment,
  type SegmentSummary,
} from "./rfm";
export { parseDelimited, parseFeedbackCsv, parseRating, parseDate, type FeedbackCsv, type FeedbackRow } from "./csv";
export { plainSummary, plainSummariser, summaryPrompt, summaryStats, type SummaryContext, type ThemeSummariser } from "./summary";
export { monthOf, weekOf, periodOf, periodRange, monthRange, type Grain } from "./dates";
export { fenceData, looksLikeInjection } from "./fence";
export { buildSnapshot, segmentsDoneMessage, TOP_PER_SEGMENT, type CustomerSnapshot, type TopCustomer } from "./snapshot";
