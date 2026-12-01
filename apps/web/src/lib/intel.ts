// The intelligence engine in the web app: labels, tones and readers shared by
// Leads › Opportunities, Signals and Intent, the company page tabs and the
// Overview card. Safe in the browser.

import {
  BADGE_HELP,
  BADGE_LABEL,
  BAND_LABEL,
  CATEGORY_LABEL,
  OPPORTUNITY_STATUS_LABEL,
  PART_LABEL,
  SIGNAL_STATUS_LABEL,
  TREND_HELP,
  TREND_LABEL,
  badgeOf,
  isBand,
  isCategory,
  isOpportunityStatus,
  isTrend,
  parseDetails,
  type Badge,
  type Band,
  type Explanation,
  type Label,
  type OpportunityStatus,
  type ScorePart,
  type SignalCategory,
  type Trend,
} from "@climbos/leads/intel";

export {
  BADGE_HELP,
  BADGE_LABEL,
  BAND_LABEL,
  CATEGORY_LABEL,
  OPPORTUNITY_STATUS_LABEL,
  PART_LABEL,
  SIGNAL_STATUS_LABEL,
  TREND_HELP,
  TREND_LABEL,
  badgeOf,
  isBand,
  isCategory,
  isOpportunityStatus,
  isTrend,
  parseDetails,
  type Badge,
  type Band,
  type Explanation,
  type Label,
  type OpportunityStatus,
  type ScorePart,
  type SignalCategory,
  type Trend,
};

type Tone = "good" | "info" | "warn" | "bad" | "neutral";

export const BADGE_TONE: Record<Badge, Tone> = { verified: "good", reported: "info", estimated: "warn", inferred: "warn", unverified: "neutral", outdated: "neutral" };
export const BAND_TONE: Record<Band, Tone> = { very_high: "good", high: "good", medium: "warn", low: "neutral", very_low: "neutral" };
export const TREND_TONE: Record<Trend, Tone> = { spike: "good", rising: "good", new: "info", renewed: "info", stable: "neutral", falling: "warn" };
export const STATUS_TONE: Record<OpportunityStatus, Tone> = { new: "info", saved: "good", reviewed: "neutral", dismissed: "neutral", won: "good", lost: "bad" };
export const LABEL_TONE: Record<Label, Tone> = {
  "Verified fact": "good",
  "Observed signal": "info",
  "AI-inferred problem": "warn",
  "Potential opportunity": "neutral",
  "Recommended action": "neutral",
};

/** The opportunity statuses still being worked. */
export const OPEN_STATUSES: readonly OpportunityStatus[] = ["new", "saved", "reviewed"];

/** Reads a stored score explanation defensively. */
export function parseExplanation(raw: unknown): Explanation | null {
  if (!raw || typeof raw !== "object") return null;
  const x = raw as Partial<Explanation>;
  if (typeof x.calculation !== "string") return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
  return {
    score: typeof x.score === "number" ? x.score : null,
    factors: Array.isArray(x.factors) ? x.factors.filter((f) => f && typeof f.label === "string") : [],
    positives: list(x.positives),
    negatives: list(x.negatives),
    missing: list(x.missing),
    reliability: x.reliability ?? { verified: 0, reported: 0, estimated: 0, inferred: 0, unverified: 0, label: "" },
    freshness: x.freshness ?? { newest: null, days: null, label: "" },
    confidence: typeof x.confidence === "number" ? x.confidence : null,
    confidence_label: x.confidence_label ?? null,
    calculation: x.calculation,
    evidence_ids: list(x.evidence_ids),
    flags: list(x.flags),
  };
}

/** A company's stored explanations by part. */
export function parseExplanations(raw: unknown): Partial<Record<ScorePart | "opportunity", Explanation>> {
  const out: Partial<Record<ScorePart | "opportunity", Explanation>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of ["fit", "intent", "signal", "timing", "opportunity"] as const) {
    const e = parseExplanation((raw as Record<string, unknown>)[k]);
    if (e) out[k] = e;
  }
  return out;
}

/** "Not available yet" for an empty value: never a made-up figure. */
export const NOT_AVAILABLE = "Not available yet";
