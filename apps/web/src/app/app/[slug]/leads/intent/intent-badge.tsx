// The Intent badges: the band (Very High to Very Low) from the intelligence scores, and the older
// Hot, Warm or Cold with the score; the reasons on hover.
// Used on Companies and People rows and on the company and person pages.

import { Pill, Tooltip } from "@/components/ui";
import { TIER_LABEL, TIER_TONE, formatReasons, parseReasons, tierOf } from "@/lib/intent";
import { BAND_LABEL, BAND_TONE, isBand } from "@/lib/intel";

export function IntentBadge({ score, reasons, via }: { score: number | null | undefined; reasons?: unknown; via?: string }) {
  const tier = tierOf(score ?? null);
  if (!tier || score === null || score === undefined) return <span className="text-meta text-fg-3">–</span>;
  const why = formatReasons(parseReasons(reasons), new Date());
  const pill = (
    <Pill tone={TIER_TONE[tier]}>
      {TIER_LABEL[tier]} <span className="tnum">{score}</span>
    </Pill>
  );
  if (!why && !via) return pill;
  return (
    <Tooltip content={<span className="block max-w-72">{via ? `${via}. ` : ""}{why}</span>}>
      <span aria-label={`Intent ${TIER_LABEL[tier]} ${score}${why ? `: ${why}` : ""}`}>{pill}</span>
    </Tooltip>
  );
}

/**
 * The intent band pill (intelligence step 1's relevance-weighted intent: Very High to Very Low) with the
 * score, and on hover the evidence that put it there. Falls back to the older Hot/Warm/Cold badge while a
 * company has no intelligence score yet.
 */
export function IntentBandBadge({ band, score, reasons, fallback }: { band: string | null | undefined; score: number | null | undefined; reasons?: readonly string[]; fallback?: { score: number | null | undefined; reasons?: unknown } }) {
  if (!isBand(band) || score === null || score === undefined) return fallback ? <IntentBadge score={fallback.score} reasons={fallback.reasons} /> : <span className="text-meta text-fg-3">–</span>;
  const why = (reasons ?? []).filter(Boolean).slice(0, 3);
  const pill = (
    <Pill tone={BAND_TONE[band]}>
      {BAND_LABEL[band]} <span className="tnum">{score}</span>
    </Pill>
  );
  return (
    <Tooltip content={<span className="block max-w-72">{why.length ? why.join(" · ") : "No signals behind it yet."}</span>}>
      <span aria-label={`Intent ${BAND_LABEL[band]} ${score}${why.length ? `: ${why.join("; ")}` : ""}`}>{pill}</span>
    </Tooltip>
  );
}
