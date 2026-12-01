// The intelligence badges: confidence (verified, provider-reported,
// estimated, AI-inferred, unverified, outdated) with what it means on hover
// and the evidence one click away; intent band and trend; statement labels;
// opportunity status. Server-safe (no state).

import Link from "next/link";
import { Pill, Tooltip } from "@/components/ui";
import {
  BADGE_HELP,
  BADGE_LABEL,
  BADGE_TONE,
  BAND_LABEL,
  BAND_TONE,
  LABEL_TONE,
  OPPORTUNITY_STATUS_LABEL,
  STATUS_TONE,
  TREND_HELP,
  TREND_LABEL,
  TREND_TONE,
  badgeOf,
  isBand,
  isOpportunityStatus,
  isTrend,
  type Label,
} from "@/lib/intel";

/** Confidence of one piece of evidence; `href` makes the badge open the evidence (its source or the signal). */
export function ConfidenceBadge({ verification, at, href }: { verification: string | null | undefined; at?: string | null; href?: string | null }) {
  const b = badgeOf(verification, at ?? null, new Date());
  const pill = <Pill tone={BADGE_TONE[b]}>{BADGE_LABEL[b]}</Pill>;
  const external = href && /^https?:\/\//i.test(href);
  return (
    <Tooltip content={<span className="block max-w-64">{BADGE_HELP[b]}{href ? " Opens the evidence." : ""}</span>}>
      {href ? (
        external ? (
          <a href={href} target="_blank" rel="noreferrer" aria-label={`${BADGE_LABEL[b]}: open the evidence`} className="shrink-0 rounded-chip">
            {pill}
          </a>
        ) : (
          <Link href={href} aria-label={`${BADGE_LABEL[b]}: open the evidence`} className="shrink-0 rounded-chip">
            {pill}
          </Link>
        )
      ) : (
        <span className="shrink-0" aria-label={BADGE_LABEL[b]}>
          {pill}
        </span>
      )}
    </Tooltip>
  );
}

export function BandBadge({ band, score }: { band: string | null | undefined; score?: number | null }) {
  if (!isBand(band)) return <span className="text-meta text-fg-3">–</span>;
  return (
    <Pill tone={BAND_TONE[band]}>
      {BAND_LABEL[band]}
      {score !== null && score !== undefined ? <span className="tnum">{score}</span> : null}
    </Pill>
  );
}

export function TrendBadge({ trend }: { trend: string | null | undefined }) {
  if (!isTrend(trend)) return null;
  return (
    <Tooltip content={TREND_HELP[trend]}>
      <span className="shrink-0">
        <Pill tone={TREND_TONE[trend]}>{TREND_LABEL[trend]}</Pill>
      </span>
    </Tooltip>
  );
}

export function LabelPill({ label }: { label: Label }) {
  return <Pill tone={LABEL_TONE[label]}>{label}</Pill>;
}

export function StatusPill({ status }: { status: string }) {
  if (!isOpportunityStatus(status)) return <Pill>{status}</Pill>;
  return <Pill tone={STATUS_TONE[status]}>{OPPORTUNITY_STATUS_LABEL[status]}</Pill>;
}
