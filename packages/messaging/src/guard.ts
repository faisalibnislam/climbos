/** Defaults for the shared climbOS sending domain. A verified own domain passes higher limits. */
export const SHARED_DOMAIN_LIMITS = { maxPerDay: 50, maxBounceRate: 0.04, maxComplaintRate: 0.001 } as const;

/**
 * Decides whether sending may continue, from the stats of a recent window.
 * Pauses when complaints or bounces run above their limit, or when the
 * daily cap (scaled to the window) is used up.
 */
export function sendGuard(
  stats: { sent: number; bounced: number; complaints: number; windowHours: number },
  limits?: { maxPerDay?: number; maxBounceRate?: number; maxComplaintRate?: number },
): { ok: true } | { ok: false; pause: true; reason: string } {
  const maxPerDay = limits?.maxPerDay ?? SHARED_DOMAIN_LIMITS.maxPerDay;
  const maxBounceRate = limits?.maxBounceRate ?? SHARED_DOMAIN_LIMITS.maxBounceRate;
  const maxComplaintRate = limits?.maxComplaintRate ?? SHARED_DOMAIN_LIMITS.maxComplaintRate;
  const { sent, bounced, complaints, windowHours } = stats;

  for (const [k, v] of Object.entries({ sent, bounced, complaints })) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`stats.${k} must be a number of 0 or more.`);
  }
  if (!Number.isFinite(windowHours) || windowHours <= 0) throw new Error("stats.windowHours must be more than 0.");

  if (sent > 0) {
    const complaintRate = complaints / sent;
    if (complaintRate > maxComplaintRate) {
      return pause(
        `Sending is paused: ${pct(complaintRate)} of recent messages were marked as spam (the limit is ${pct(maxComplaintRate)}).`,
      );
    }
    const bounceRate = bounced / sent;
    if (bounceRate > maxBounceRate) {
      return pause(
        `Sending is paused: ${pct(bounceRate)} of recent messages bounced (the limit is ${pct(maxBounceRate)}). Clean the list before sending again.`,
      );
    }
  }

  const cap = (maxPerDay * windowHours) / 24;
  if (sent >= cap) {
    return pause(
      `The daily limit of ${maxPerDay} messages is used up. Sending starts again tomorrow, or verify your own domain to raise the limit.`,
    );
  }
  return { ok: true };
}

function pause(reason: string): { ok: false; pause: true; reason: string } {
  return { ok: false, pause: true, reason };
}

function pct(r: number): string {
  const v = r * 100;
  return `${Number(v.toFixed(v < 1 ? 2 : 1))}%`;
}
