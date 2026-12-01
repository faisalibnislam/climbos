// The intent score: how strongly, and how recently, a company (or a person)
// shows it is buying. Separate from fit (is this the right buyer), and
// combined with it only for ranking.
//
// Adapted from Signal Prospector (https://github.com/thomasproject-stack/signal-prospector,
// MIT, Copyright (c) 2026 thomasproject-stack), prospector/icp.py:
//   - each signal counts strength x recency, with step recency decay
//     (the default decay profile since 2026-12-02: <=7 days 1.0, <=30 0.85,
//     <=60 0.65, <=90 0.4, <=180 0.2, older 0.05; intel/decay.ts);
//   - signal_score = clamp(best + 0.35 x second + 0.12 x third), so several
//     strong, fresh signals beat one, and the strength of the others matters
//     (not merely how many there are);
//   - priority = 100 x (0.55 x signal_score + 0.45 x fit);
//   - missing evidence is neutral, never a penalty (no fit score counts as
//     0.5), and nothing is invented: every reason is a stored signal.
//
// The database computes the same numbers in SQL (public.intent_recompute_company
// in supabase/migrations/20261201000000_intent_signals.sql), so lists can sort by them;
// tests/intent.test.ts checks the two agree. Safe in the browser.

import { DEFAULT_STRENGTH, clamp01, weightFor, type IntentWeights, type SignalKind } from "./kinds";

export const W_SIGNAL = 0.55;
export const W_FIT = 0.45;
/** Weights of the second and third strongest signals. */
export const STACK_WEIGHTS = [0.35, 0.12] as const;
/** A score at or above this is Hot; at or above WARM_AT, Warm; otherwise Cold. */
export const HOT_AT = 60;
export const WARM_AT = 30;
/** Fit when a company has no fit score: neutral. */
export const NEUTRAL_FIT = 0.5;

const DAY_MS = 86_400_000;

/**
 * Step recency decay. A date more than a day in the future is not a fresh
 * signal (a typo or a planned event): it counts as stale. Up to a day ahead
 * is clock skew and counts as today.
 */
export function recencyFactor(at: string | Date | null | undefined, now: Date): number {
  if (!at) return 0.5;
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  if (!Number.isFinite(t)) return 0.5;
  const age = (now.getTime() - t) / DAY_MS;
  if (age < -1) return 0.05;
  if (age <= 7) return 1;
  if (age <= 30) return 0.85;
  if (age <= 60) return 0.65;
  if (age <= 90) return 0.4;
  if (age <= 180) return 0.2;
  return 0.05;
}

export type IntentSignal = {
  id: string;
  kind: SignalKind;
  /** The detector's strength for this one signal; null means the kind's default. */
  strength: number | null;
  /** When the event happened (a filing, a reply); null means when climbOS noticed it. */
  eventAt: string | null;
  detectedAt: string;
  /** The one-line reason ("Raised $5M"); the title when there is none. */
  reason: string | null;
  title: string;
};

export type IntentReason = {
  signal_id: string;
  kind: SignalKind;
  text: string;
  /** How many signals say the same thing ("opened your pricing page twice"). */
  count: number;
  /** The latest of them. */
  at: string;
};

export type IntentScore = {
  /** 0..1, rounded to 3 places. */
  signalScore: number;
  /** 0..100; null when there is no signal at all (no evidence is not a zero). */
  score: number | null;
  /** The signals that made the score, strongest first (at most 3). */
  top: { id: string; kind: SignalKind; value: number }[];
  /** At most 3 reasons, strongest first. */
  reasons: IntentReason[];
};

export type WeightSet = { manual?: IntentWeights | null; learned?: IntentWeights | null };

/** A signal's strength after the workspace's weight for its kind (scaled from the default). */
export function effectiveStrength(s: Pick<IntentSignal, "kind" | "strength">, weights: WeightSet = {}): number {
  const base = s.strength === null || !Number.isFinite(s.strength) ? DEFAULT_STRENGTH[s.kind] : clamp01(s.strength);
  return clamp01((base * weightFor(s.kind, weights.manual, weights.learned)) / DEFAULT_STRENGTH[s.kind]);
}

/** clamp(best + 0.35 x second + 0.12 x third) over values already sorted or not. */
export function signalComponent(values: readonly number[]): number {
  const v = [...values].filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => b - a);
  if (!v.length) return 0;
  return clamp01(v[0]! + (v[1] ?? 0) * STACK_WEIGHTS[0] + (v[2] ?? 0) * STACK_WEIGHTS[1]);
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function scoreIntent(signals: readonly IntentSignal[], opts: { now: Date } & WeightSet): IntentScore {
  const valued = signals
    .map((s) => {
      const at = s.eventAt ?? s.detectedAt;
      return { s, at, value: round3(effectiveStrength(s, opts) * recencyFactor(at, opts.now)) };
    })
    .filter((x) => x.value > 0)
    .sort((a, b) => b.value - a.value || Date.parse(b.at) - Date.parse(a.at) || a.s.id.localeCompare(b.s.id));
  // No signal (or only kinds the workspace turned off): no evidence, which is not a zero.
  if (!valued.length) return { signalScore: 0, score: null, top: [], reasons: [] };
  const signalScore = round3(signalComponent(valued.map((x) => x.value)));
  const groups = new Map<string, IntentReason & { value: number }>();
  for (const x of valued) {
    const text = (x.s.reason ?? x.s.title).trim();
    const key = `${x.s.kind}\u0000${text.toLowerCase()}`;
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      if (Date.parse(x.at) > Date.parse(g.at)) g.at = x.at;
    } else groups.set(key, { signal_id: x.s.id, kind: x.s.kind, text, count: 1, at: x.at, value: x.value });
  }
  const reasons = [...groups.values()]
    .sort((a, b) => b.value - a.value || Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 3)
    .map(({ value: _v, ...r }) => r);
  return {
    signalScore,
    score: Math.round(signalScore * 100),
    top: valued.slice(0, 3).map((x) => ({ id: x.s.id, kind: x.s.kind, value: x.value })),
    reasons,
  };
}

/** Fit x intent for ranking: 100 x (0.55 x signal + 0.45 x fit), fit 0..100 or null (neutral). */
export function priorityScore(signalScore: number | null, fitScore: number | null): number {
  const fit = fitScore === null || !Number.isFinite(fitScore) ? NEUTRAL_FIT : clamp01(fitScore / 100);
  return Math.round(100 * (W_SIGNAL * clamp01(signalScore ?? 0) + W_FIT * fit));
}

export type IntentTier = "hot" | "warm" | "cold";

export function tierOf(score: number | null | undefined): IntentTier | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  return score >= HOT_AT ? "hot" : score >= WARM_AT ? "warm" : "cold";
}

export const TIER_LABEL: Record<IntentTier, string> = { hot: "Hot", warm: "Warm", cold: "Cold" };

/** The score range of a tier, for filters: [min, max). */
export const TIER_RANGE: Record<IntentTier, [number, number]> = { hot: [HOT_AT, 101], warm: [WARM_AT, HOT_AT], cold: [0, WARM_AT] };

/** "today", "yesterday", "12 days ago", "3 weeks ago", "4 months ago". */
export function ageText(at: string, now: Date): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "";
  const days = Math.floor((now.getTime() - t) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  const months = Math.floor(days / 30);
  return months < 24 ? `${months} months ago` : `${Math.floor(days / 365)} years ago`;
}

const times = (n: number) => (n <= 1 ? "" : n === 2 ? " twice" : ` ${n} times`);

/** One reason as a phrase: "Raised $5M 12 days ago", "Opened your pricing page twice". */
export function reasonText(r: Pick<IntentReason, "text" | "count" | "at">, now: Date): string {
  const text = r.text.replace(/[.\s]+$/, "");
  const age = ageText(r.at, now);
  return `${text}${times(r.count)}${age ? ` ${age}` : ""}`;
}

/** "Raised $5M 12 days ago · Hiring 3 sales roles 3 days ago · Opened your pricing page twice yesterday". */
export function formatReasons(reasons: readonly Pick<IntentReason, "text" | "count" | "at">[] | null | undefined, now: Date): string {
  return (reasons ?? []).map((r) => reasonText(r, now)).join(" · ");
}

/** Reads stored reasons (companies.intent_reasons) defensively. */
export function parseReasons(raw: unknown): IntentReason[] {
  if (!Array.isArray(raw)) return [];
  const out: IntentReason[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    if (typeof x.text !== "string" || typeof x.kind !== "string" || typeof x.at !== "string") continue;
    out.push({
      signal_id: typeof x.signal_id === "string" ? x.signal_id : "",
      kind: x.kind as SignalKind,
      text: x.text.slice(0, 200),
      count: typeof x.count === "number" && x.count > 0 ? Math.floor(x.count) : 1,
      at: x.at,
    });
  }
  return out.slice(0, 3);
}
