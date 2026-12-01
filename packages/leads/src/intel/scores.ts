// The four explainable company scores (0..100): fit, intent, signal and
// opportunity, plus timing, the intent band and trend. Every score comes with
// its explanation: the factors, positives, negatives, missing data, source
// reliability, freshness, confidence and one plain calculation line.
//
//   signal       how strong and fresh the company's buying signals are: each
//                active signal counts strength x the kind's weight x decay
//                (the kind's profile) x (0.5 + 0.5 confidence); the best three
//                stack as best + 0.35 second + 0.12 third (intent/score.ts).
//                First-party engagement is left to intent.
//   intent       the same, but each signal also times its relevance to the
//                team's offers (engagement counts in full): are they showing
//                interest in what the team sells?
//   timing       how fresh the strongest evidence is, moved by the trend
//                (spike +15, rising +10, new or renewed +5, falling -15).
//   opportunity  30% fit + 30% intent + 25% signal + 15% timing (configurable),
//                then the safeguards: missing data, low confidence and
//                contradictory evidence pull it down; duplicate events count once.
//
// Nothing is invented: a score without evidence is null ("not available"),
// never a guess. Safe in the browser.

import { DEFAULT_STRENGTH, clamp01, isSignalKind, weightFor, type IntentWeights } from "../intent/kinds";
import { signalComponent } from "../intent/score";
import type { LeadScore } from "../score";
import { bandOf, DEFAULT_BANDS, trendOf, type Band, type BandThresholds, type Trend } from "./bands";
import { ageDays, freshnessLabel, profileFor, signalFreshness, type DecayProfiles } from "./decay";
import { VERIFICATION_CONFIDENCE, isVerification, type Verification } from "./taxonomy";

export const SCORE_PARTS = ["fit", "intent", "signal", "timing"] as const;
export type ScorePart = (typeof SCORE_PARTS)[number];
export type ScoreWeights = Record<ScorePart, number>;
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = { fit: 30, intent: 30, signal: 25, timing: 15 };
export const PART_LABEL: Record<ScorePart | "opportunity", string> = { fit: "Fit", intent: "Intent", signal: "Signal", timing: "Timing", opportunity: "Opportunity" };

/** Saved weights when they are four numbers adding up to 100, else the defaults. */
export function cleanScoreWeights(raw: unknown): ScoreWeights {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SCORE_WEIGHTS };
  let any = false;
  for (const k of SCORE_PARTS) {
    const v = typeof r[k] === "string" ? Number(r[k]) : r[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100) {
      out[k] = Math.round(v);
      any = true;
    }
  }
  return any && SCORE_PARTS.reduce((n, k) => n + out[k], 0) === 100 ? out : { ...DEFAULT_SCORE_WEIGHTS };
}

export type Evidence = {
  id: string;
  kind: string;
  title: string;
  reason: string | null;
  strength: number | null;
  confidence: number | null;
  /** 0..1 against the team's offers; null when topics haven't been looked for yet. */
  relevance: number | null;
  verification: string;
  status: string;
  eventAt: string | null;
  detectedAt: string;
  sourceUrl: string | null;
  topicId: string | null;
  /** The date it stays true until (a tender's deadline): full weight until then, none after. */
  freshUntil?: string | null;
};

export type ScoreSettings = {
  weights: ScoreWeights;
  profiles: DecayProfiles;
  bands: BandThresholds;
  manual?: IntentWeights | null;
  learned?: IntentWeights | null;
};
export const DEFAULT_SETTINGS: ScoreSettings = { weights: DEFAULT_SCORE_WEIGHTS, profiles: {}, bands: DEFAULT_BANDS };

export type Factor = { key: string; label: string; points: number; max: number; detail?: string };
export type ConfidenceLabel = "High" | "Medium" | "Low";
export type Explanation = {
  score: number | null;
  factors: Factor[];
  positives: string[];
  negatives: string[];
  missing: string[];
  reliability: Record<Verification, number> & { label: string };
  freshness: { newest: string | null; days: number | null; label: string };
  confidence: number | null;
  confidence_label: ConfidenceLabel | null;
  calculation: string;
  evidence_ids: string[];
  flags: string[];
};

export type CompanyScores = {
  fit: number | null;
  intent: number | null;
  signal: number | null;
  timing: number | null;
  opportunity: number | null;
  band: Band | null;
  trend: Trend | null;
  confidence: number | null;
  topicIds: string[];
  evidenceAt: string | null;
  explanation: Record<ScorePart | "opportunity", Explanation>;
};

export type ScoreHistoryPoint = { day: string; intent: number | null; signal?: number | null };

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const pct = (n: number) => Math.round(n * 100);
const MAX_LISTED = 8;

export function confidenceLabel(c: number | null): ConfidenceLabel | null {
  if (c === null) return null;
  return c >= 0.75 ? "High" : c >= 0.5 ? "Medium" : "Low";
}

/** The text a signal is grouped and shown by. */
const textOf = (e: Pick<Evidence, "reason" | "title">) => (e.reason?.trim() || e.title).trim();
const normUrl = (u: string | null) =>
  u
    ? u
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, "")
        .replace(/^www\./, "")
        .replace(/[?#].*$/, "")
        .replace(/\/+$/, "")
    : "";

type Valued = { e: Evidence; at: string; eff: number; decay: number; conf: number; value: number; dupes: number };

function value(e: Evidence, s: ScoreSettings, now: Date): Valued {
  const base = isSignalKind(e.kind) ? DEFAULT_STRENGTH[e.kind] : 0.5;
  const weight = isSignalKind(e.kind) ? weightFor(e.kind, s.manual, s.learned) : base;
  const raw = e.strength === null || !Number.isFinite(e.strength) ? base : clamp01(e.strength);
  const eff = clamp01((raw * weight) / base);
  const at = e.eventAt ?? e.detectedAt;
  const decay = signalFreshness(at, now, profileFor(e.kind, s.profiles), e.freshUntil);
  const conf = e.confidence ?? (isVerification(e.verification) ? VERIFICATION_CONFIDENCE[e.verification] : 0.3);
  return { e, at, eff, decay, conf, value: round3(eff * decay * (0.5 + 0.5 * conf)), dupes: 0 };
}

/** One per event: the same kind and link, or the same kind and words, counts once, at its strongest. */
export function collapseDuplicates(items: readonly Valued[]): Valued[] {
  const groups: Valued[] = [];
  const index = new Map<string, number>();
  for (const v of items) {
    const url = normUrl(v.e.sourceUrl);
    const keys = [url ? `u\u0000${v.e.kind}\u0000${url}` : "", `t\u0000${v.e.kind}\u0000${textOf(v.e).toLowerCase()}`].filter(Boolean);
    const at = keys.map((k) => index.get(k)).find((i) => i !== undefined);
    if (at === undefined) {
      groups.push({ ...v });
      for (const k of keys) index.set(k, groups.length - 1);
      continue;
    }
    const g = groups[at]!;
    groups[at] = v.value > g.value ? { ...v, dupes: g.dupes + 1 } : { ...g, dupes: g.dupes + 1 };
    for (const k of keys) index.set(k, at);
  }
  return groups;
}

// Word stems end in \w* ("redundancies", "dissolved", "liquidation", "insolvency": a bare stem
// before \b never matched them). Administration only as insolvency ("entered administration"),
// not a job title; closing, not a "closing date".
const NEGATIVE =
  /\b(clos(ed|ure|ures)|closing(?!\s+dates?\b)|layoffs?|laid off|redundanc\w*|hiring freeze|freez(e|es|ing) (hiring|recruitment)|shut(s|ting)? down|dissolv\w*|liquidat\w*|(enter(s|ed|ing)?|went into|gone into|placed into|placed in|into|in) administration|administrators? (appointed|called in)|insolven\w*|bankrupt\w*|cancell?ed|withdr[ae]w\w*|no open roles|removed|stopped)\b/i;
const POSITIVE_KINDS = new Set(["funding", "expansion", "hiring", "launch", "budget"]);

/** Evidence that points both ways: growth signals beside closure, layoffs or a hiring freeze. */
export function contradictions(items: readonly Valued[]): { a: string; b: string; text: string }[] {
  const neg = items.filter((v) => NEGATIVE.test(textOf(v.e)) || (v.e.kind === "hiring" && v.e.strength === 0));
  const pos = items.filter((v) => POSITIVE_KINDS.has(v.e.kind) && !neg.includes(v) && v.decay >= 0.2);
  if (!neg.length || !pos.length) return [];
  return [{ a: pos[0]!.e.id, b: neg[0]!.e.id, text: `"${textOf(pos[0]!.e)}" against "${textOf(neg[0]!.e)}"` }];
}

function reliability(items: readonly Valued[]): Explanation["reliability"] {
  const r = { verified: 0, reported: 0, estimated: 0, inferred: 0, unverified: 0 } as Record<Verification, number>;
  for (const v of items) r[isVerification(v.e.verification) ? v.e.verification : "unverified"] += 1;
  const n = items.length;
  const label = !n
    ? "No evidence"
    : r.verified === n
      ? "All verified at the source"
      : `${r.verified} of ${n} verified at the source${r.inferred ? `, ${r.inferred} inferred by a model` : ""}${r.unverified ? `, ${r.unverified} unverified` : ""}`;
  return { ...r, label };
}

function freshness(items: readonly Valued[], now: Date): Explanation["freshness"] {
  const newest = items.map((v) => v.at).sort().at(-1) ?? null;
  const days = ageDays(newest, now);
  return { newest, days: days === null ? null : Math.max(0, Math.floor(days)), label: freshnessLabel(days) };
}

/** Value-weighted confidence of what made a score. */
function weightedConfidence(items: readonly Valued[]): number | null {
  const total = items.reduce((n, v) => n + v.value, 0);
  if (!total) return items.length ? round3(items.reduce((n, v) => n + v.conf, 0) / items.length) : null;
  return round3(items.reduce((n, v) => n + v.conf * v.value, 0) / total);
}

function empty(score: number | null, missing: string[], calculation: string): Explanation {
  return {
    score,
    factors: [],
    positives: [],
    negatives: [],
    missing,
    reliability: reliability([]),
    freshness: { newest: null, days: null, label: "No dated evidence" },
    confidence: null,
    confidence_label: null,
    calculation,
    evidence_ids: [],
    flags: [],
  };
}

/** Stacked score of valued evidence (best + 0.35 second + 0.12 third), with its explanation. */
function stacked(items: Valued[], label: string, now: Date, extraMissing: string[]): Explanation {
  const top = [...items].filter((v) => v.value > 0).sort((a, b) => b.value - a.value || b.at.localeCompare(a.at));
  if (!top.length) return empty(null, extraMissing, `No ${label.toLowerCase()} evidence yet.`);
  const comp = signalComponent(top.map((v) => v.value));
  const score = pct(comp);
  const used = top.slice(0, 3);
  const factors: Factor[] = top.slice(0, MAX_LISTED).map((v, i) => ({
    key: v.e.id,
    label: textOf(v.e).slice(0, 160),
    points: i < 3 ? Math.round(v.value * [1, 0.35, 0.12][i]! * 100) : 0,
    max: 100,
    detail: `strength ${pct(v.eff)}%, ${pct(v.decay)}% fresh, ${pct(v.conf)}% confidence${v.dupes ? `, ${v.dupes + 1} reports counted once` : ""}`,
  }));
  const conf = weightedConfidence(used);
  return {
    score,
    factors,
    positives: used.map((v) => textOf(v.e)),
    negatives: top.filter((v) => v.decay <= 0.2).slice(0, 3).map((v) => `${textOf(v.e)} is old`),
    missing: extraMissing,
    reliability: reliability(top),
    freshness: freshness(top, now),
    confidence: conf,
    confidence_label: confidenceLabel(conf),
    calculation: `${used.map((v, i) => `${i === 0 ? "" : i === 1 ? "0.35 × " : "0.12 × "}${pct(v.value)}`).join(" + ")} = ${score}${comp >= 1 ? " (capped at 100)" : ""}`,
    evidence_ids: top.slice(0, MAX_LISTED).map((v) => v.e.id),
    flags: [],
  };
}

/** The fit score's explanation, from scoreLead's reasons (packages/leads/src/score.ts). */
export function explainFit(fit: LeadScore | null): Explanation {
  if (!fit) return empty(null, ["Not scored yet: enrich the company or save your targets."], "Not scored yet.");
  const factors = fit.reasons.map((r) => ({ key: r.factor, label: r.text, points: r.points, max: r.max }));
  const missing = fit.reasons.filter((r) => r.missing).map((r) => r.text.replace(/\.$/, ""));
  return {
    score: fit.score,
    factors,
    positives: fit.reasons.filter((r) => r.max > 0 && r.points >= r.max).map((r) => r.text),
    negatives: fit.reasons.filter((r) => !r.missing && r.points < r.max / 2).map((r) => r.text),
    missing,
    reliability: { ...reliability([]), label: "From the company's stored details" },
    freshness: { newest: null, days: null, label: "As stored now" },
    confidence: round3(1 - missing.length / Math.max(1, fit.reasons.length)),
    confidence_label: confidenceLabel(1 - missing.length / Math.max(1, fit.reasons.length)),
    calculation: `${fit.reasons.map((r) => r.points).join(" + ")} = ${fit.score}${fit.reasons.reduce((n, r) => n + r.points, 0) > 100 ? " (capped at 100)" : ""}`,
    evidence_ids: [],
    flags: [],
  };
}

const TREND_TIMING: Partial<Record<Trend, number>> = { spike: 15, rising: 10, new: 5, renewed: 5, falling: -15 };

export type ScoreInput = {
  fit: LeadScore | null;
  evidence: readonly Evidence[];
  history: readonly ScoreHistoryPoint[];
  /** Whether the workspace has offers (or keywords) to measure intent against. */
  hasOffers: boolean;
};

export function scoreCompany(input: ScoreInput, settings: ScoreSettings, now: Date): CompanyScores {
  const active = input.evidence.filter((e) => e.status === "active");
  const valued = collapseDuplicates(active.map((e) => value(e, settings, now)));
  const dupes = valued.reduce((n, v) => n + v.dupes, 0);
  const unmapped = active.filter((e) => e.kind !== "engagement" && e.relevance === null).length;

  // Signal: every active signal but first-party engagement.
  const signal = stacked(valued.filter((v) => v.e.kind !== "engagement"), "Signal", now, active.length ? [] : ["No buying signals yet."]);

  // Intent: relevance to the team's offers (engagement in full).
  const intentItems = valued
    .map((v) => {
      const rel = v.e.kind === "engagement" ? 1 : (v.e.relevance ?? 0);
      return { ...v, value: round3(v.value * rel) };
    })
    .filter((v) => v.value > 0);
  const intentMissing = [
    ...(!input.hasOffers ? ["Add your offers (Settings › Business profile) to measure intent in what you sell."] : []),
    ...(unmapped ? [`${unmapped} signal${unmapped === 1 ? "" : "s"} not yet matched to topics.`] : []),
  ];
  const intent = stacked(intentItems, "Intent", now, intentMissing);
  if (intent.score !== null) intent.calculation += " (each signal × its relevance to your offers)";

  // Trend and band on intent, else on the signal score when there is no intent.
  const trendBasis = intent.score ?? signal.score;
  const trend = trendOf(
    input.history.map((h) => ({ day: h.day, intent: intent.score !== null ? h.intent : (h.signal ?? null) })),
    trendBasis,
    now,
  );
  const band = bandOf(intent.score, settings.bands);

  // Timing: freshness of the strongest evidence, moved by the trend.
  const strong = valued.filter((v) => v.eff >= 0.5).sort((a, b) => b.decay - a.decay);
  let timing: Explanation;
  if (!strong.length) timing = empty(null, active.length ? ["No strong signal to time an approach by."] : ["No buying signals yet."], "No strong evidence yet.");
  else {
    const base = pct(strong[0]!.decay);
    const move = trend ? (TREND_TIMING[trend] ?? 0) : 0;
    const score = Math.max(0, Math.min(100, base + move));
    timing = {
      ...empty(score, [], `${base}% fresh${move ? ` ${move > 0 ? "+" : "−"} ${Math.abs(move)} (${trend})` : ""} = ${score}`),
      factors: [
        { key: "freshest", label: `Freshest strong signal: ${textOf(strong[0]!.e).slice(0, 140)}`, points: base, max: 100 },
        ...(move ? [{ key: "trend", label: `Trend: ${trend}`, points: move, max: 15 }] : []),
      ],
      positives: base >= 85 ? [`${textOf(strong[0]!.e)} is recent`] : [],
      negatives: base <= 40 ? ["The strongest evidence is over two months old"] : move < 0 ? ["Interest is falling"] : [],
      freshness: freshness([strong[0]!], now),
      confidence: round3(strong[0]!.conf),
      confidence_label: confidenceLabel(strong[0]!.conf),
      evidence_ids: [strong[0]!.e.id],
    };
  }

  const fit = explainFit(input.fit);

  // Opportunity: the weighted blend, then the safeguards.
  let opportunity: Explanation;
  if (!active.length) opportunity = empty(null, ["No buying signals yet: an opportunity needs evidence."], "No evidence yet.");
  else {
    const w = settings.weights;
    const parts: Record<ScorePart, Explanation> = { fit, intent, signal, timing };
    const raw = SCORE_PARTS.reduce((n, k) => n + (w[k] * (parts[k].score ?? 0)) / 100, 0);
    const flags: string[] = [];
    let mult = 1;
    const missingFit = fit.missing.length;
    if (missingFit >= 3) {
      mult *= 0.9;
      flags.push(`Missing data (${missingFit} fit factors unknown): × 0.9`);
    }
    const missingParts = SCORE_PARTS.filter((k) => parts[k].score === null);
    const used = valued.filter((v) => v.value > 0);
    const conf = weightedConfidence(used);
    if (conf !== null && conf < 0.6) {
      mult *= 0.85;
      flags.push(`Low confidence in the evidence (${pct(conf)}%): × 0.85`);
    }
    const contra = contradictions(valued);
    if (contra.length) {
      mult *= 0.85;
      flags.push(`Contradictory evidence: ${contra[0]!.text}: × 0.85`);
    }
    if (dupes) flags.push(`${dupes} duplicate report${dupes === 1 ? "" : "s"} counted once`);
    const score = Math.max(0, Math.min(100, Math.round(raw * mult)));
    const overall = conf === null ? null : round3(conf * (contra.length ? 0.8 : 1) * (missingFit >= 3 ? 0.9 : 1));
    opportunity = {
      score,
      factors: SCORE_PARTS.map((k) => ({ key: k, label: PART_LABEL[k], points: Math.round((w[k] * (parts[k].score ?? 0)) / 100), max: w[k], detail: parts[k].score === null ? "not available" : `${parts[k].score} × ${w[k]}%` })),
      positives: SCORE_PARTS.filter((k) => (parts[k].score ?? 0) >= 60).map((k) => `${PART_LABEL[k]} ${parts[k].score}`),
      negatives: SCORE_PARTS.filter((k) => parts[k].score !== null && parts[k].score! < 30).map((k) => `${PART_LABEL[k]} only ${parts[k].score}`),
      missing: [...missingParts.map((k) => `${PART_LABEL[k]} not available (counted as 0)`), ...fit.missing.slice(0, 4)],
      reliability: reliability(used),
      freshness: freshness(used.length ? used : valued, now),
      confidence: overall,
      confidence_label: confidenceLabel(overall),
      calculation: `${SCORE_PARTS.map((k) => `${w[k]}% × ${parts[k].score ?? 0}`).join(" + ")} = ${Math.round(raw)}${mult !== 1 ? ` × ${round3(mult)} = ${score}` : ""}`,
      evidence_ids: [...new Set([...intent.evidence_ids, ...signal.evidence_ids])].slice(0, MAX_LISTED),
      flags,
    };
  }

  const topicIds = [...new Set(valued.filter((v) => v.e.topicId && v.value > 0).sort((a, b) => b.value - a.value).map((v) => v.e.topicId!))].slice(0, 10);
  const evidenceAt = active.map((e) => e.detectedAt).sort().at(-1) ?? null;
  return {
    fit: fit.score,
    intent: intent.score,
    signal: signal.score,
    timing: timing.score,
    opportunity: opportunity.score,
    band,
    trend: trendBasis === null ? null : trend,
    confidence: opportunity.confidence,
    topicIds,
    evidenceAt,
    explanation: { fit, intent, signal, timing, opportunity },
  };
}
