// Shared helpers for the Insights page and its actions: feedback sources, the
// shape of the customer snapshot saved from a store's orders, and formatting.
// Pure and light (type-only imports), so client forms can use it.

/** Feedback the page analyses: the last 12 months, newest first, at most this many rows. */
export const ANALYSIS_ROWS = 5_000;

export const FEEDBACK_SOURCES = ["review", "survey", "support", "social", "manual", "livoform"] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export const isFeedbackSource = (s: string): s is FeedbackSource => (FEEDBACK_SOURCES as readonly string[]).includes(s);

export const SOURCE_LABELS: Record<FeedbackSource, string> = {
  review: "Review",
  survey: "Survey",
  support: "Support",
  social: "Social",
  manual: "Note",
  livoform: "Livoform",
};

/** Common words people put in a CSV "source" column, mapped to ours. */
export function sourceFrom(raw: string | null, fallback: FeedbackSource): FeedbackSource {
  const s = (raw ?? "").toLowerCase().trim();
  if (!s) return fallback;
  if (isFeedbackSource(s)) return s;
  if (/google|trustpilot|yelp|tripadvisor|facebook review|app ?store|play|amazon|etsy|judge\.?me|yotpo|reviews?/.test(s)) return "review";
  if (/survey|nps|form|typeform|questionnaire|poll/.test(s)) return "survey";
  if (/support|email|ticket|chat|intercom|zendesk|help ?scout|chatwoot|phone|call/.test(s)) return "support";
  if (/twitter|x\.com|instagram|tiktok|reddit|linkedin|facebook|social|threads|bluesky|youtube/.test(s)) return "social";
  return fallback;
}

// Built by buildSnapshot() in @climbos/insights (the worker builds the same one).
export type { CustomerSnapshot, TopCustomer } from "@climbos/insights";

/** Sentiment -1…1 as a signed score out of 100, e.g. "+42" or "−18". */
export function sentimentScore(v: number | null): string {
  if (v === null) return "—";
  const n = Math.round(v * 100);
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
}

export const sentimentTone = (v: number | null): "good" | "bad" | "neutral" => (v === null ? "neutral" : v >= 0.05 ? "good" : v <= -0.05 ? "bad" : "neutral");

export const percent = (v: number | null, dp = 0) => (v === null ? "—" : `${(v * 100).toFixed(dp)}%`);

/** "Nov 26" style label for YYYY-MM. */
export function monthLabel(ym: string, withYear = true): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const month = new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  return withYear ? `${month} ${String(y).slice(2)}` : month;
}
