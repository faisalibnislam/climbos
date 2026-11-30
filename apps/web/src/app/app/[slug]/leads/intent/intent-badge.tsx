// The Intent badge: Hot, Warm or Cold with the score, and the reasons on hover.
// Used on Companies and People rows and on the company and person pages.

import { Pill, Tooltip } from "@/components/ui";
import { TIER_LABEL, TIER_TONE, formatReasons, parseReasons, tierOf } from "@/lib/intent";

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
