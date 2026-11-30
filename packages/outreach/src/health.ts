// A mailbox's health score, its band, and when to pause it automatically.
//
// The bands and thresholds follow Warmbly (Apache-2.0,
// https://github.com/warmbly/warmbly, internal/app/guardrail/guardrail.go and
// its deliverability docs; ported to TypeScript and changed): automatic pause
// at a 5% bounce rate over at least 50 sends in 7 days, or spam complaints at
// 0.3%; warm-up placement in spam dampens volume. Gmail and Outlook don't send
// complaint reports to individual senders, so a "complaint" here is a reply
// that says it is one (spam complaint, legal threat) or a one-click
// unsubscribe straight after the first email.

export type HealthInput = {
  sent7d: number;
  hardBounces7d: number;
  complaints7d: number;
  optOuts7d: number;
  replies7d: number;
  /** Warm-up placement over 14 days, when there is enough of it. */
  warmup?: { delivered: number; spam: number } | null;
  /** DNS checks of the mailbox's domain. */
  dns?: { spf: boolean; dkim: boolean; dmarc: boolean; mx: boolean } | null;
  blocklisted?: boolean;
  needsSignIn?: boolean;
};

export type HealthBand = "healthy" | "watch" | "throttled" | "blocked";
export type Health = { score: number; band: HealthBand; parts: { key: string; label: string; points: number }[] };

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function healthScore(h: HealthInput): Health {
  const parts: Health["parts"] = [];
  const take = (key: string, label: string, points: number) => {
    if (points > 0) parts.push({ key, label, points: Math.round(points) });
  };
  if (h.sent7d >= 20) {
    take("bounces", "Bounces", clamp((h.hardBounces7d / h.sent7d / 0.1) * 40, 0, 40));
    take("opt_outs", "Unsubscribes", clamp(((h.optOuts7d / h.sent7d - 0.01) / 0.04) * 15, 0, 15));
    if (h.sent7d >= 100 && h.replies7d / h.sent7d < 0.01) take("replies", "Few replies", 10);
  }
  if (h.complaints7d > 0) take("complaints", "Spam complaints", clamp(h.complaints7d * 10, 0, 30));
  if (h.warmup && h.warmup.delivered >= 20) take("warmup", "Warm-up landing in spam", clamp((h.warmup.spam / h.warmup.delivered / 0.4) * 30, 0, 30));
  if (h.dns) {
    if (!h.dns.spf) take("spf", "Sender check (SPF)", 10);
    if (!h.dns.dkim) take("dkim", "Signature check (DKIM)", 10);
    if (!h.dns.dmarc) take("dmarc", "Domain policy (DMARC)", 8);
    if (!h.dns.mx) take("mx", "Mail server (MX)", 5);
  }
  if (h.blocklisted) take("blocklist", "On a blocklist", 25);
  if (h.needsSignIn) take("sign_in", "Needs you to sign in again", 20);
  const score = clamp(100 - parts.reduce((s, p) => s + p.points, 0), 0, 100);
  const bounceRate = h.sent7d >= 50 ? h.hardBounces7d / h.sent7d : 0;
  const band: HealthBand =
    bounceRate >= 0.1 || h.blocklisted ? "blocked" : score < 50 ? "throttled" : score < 80 ? "watch" : "healthy";
  return { score, band, parts: parts.sort((a, b) => b.points - a.points) };
}

export const PAUSE_MIN_SENDS = 50;
export const PAUSE_BOUNCE_RATE = 0.05;
export const PAUSE_COMPLAINT_RATE = 0.003;

/** A plain reason to pause the mailbox now, or null. */
export function autoPauseReason(h: Pick<HealthInput, "sent7d" | "hardBounces7d" | "complaints7d">): string | null {
  if (h.sent7d >= PAUSE_MIN_SENDS && h.hardBounces7d / h.sent7d >= PAUSE_BOUNCE_RATE) {
    return `${h.hardBounces7d} of the last ${h.sent7d} emails bounced (${Math.round((h.hardBounces7d / h.sent7d) * 100)}%). Paused to protect your mailbox: check the list, then resume.`;
  }
  if (h.complaints7d >= 3 || (h.sent7d >= 100 && h.complaints7d / h.sent7d >= PAUSE_COMPLAINT_RATE)) {
    return `${h.complaints7d} people marked these emails as unwanted this week. Paused to protect your mailbox: look at who you're writing to and what you say, then resume.`;
  }
  return null;
}
