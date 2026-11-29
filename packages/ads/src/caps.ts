// Budget and spend-cap rules. The database enforces the same rules (see the
// ads migration); these run first so people get clear messages, and the
// worker's guard uses planGuard() to decide what to pause.

import type { AdPlatform } from "./http";
import { formatMoney } from "./money";

/**
 * How far over its daily budget a platform may spend on a single day.
 * verify: Meta's Business Help page (https://www.facebook.com/business/help/190490051321426)
 * says ad sets may spend up to 75% over a daily budget on a given day, but it
 * can't be read without a browser, and Meta's developer budget guide
 * (https://developers.facebook.com/documentation/ads-commerce/marketing-api/bidding/overview/budgets.md)
 * still says 25%. 1.75 keeps the larger, safer figure.
 * Google: checked 2026-11-29 against https://support.google.com/google-ads/answer/2375423
 * (up to 2x the average daily budget on a day, at most 30.4x in a month).
 */
export const DAILY_OVERSPEND: Record<AdPlatform, number> = { meta: 1.75, google: 2 };

export type BudgetInput = {
  platform: AdPlatform;
  dailyBudgetMinor: number;
  lifetimeCapMinor: number;
  currency: string;
  /** The ad account's currency. */
  accountCurrency: string;
  /** The workspace's monthly cap, if one is set. */
  monthlyCap?: { minor: number; currency: string } | null;
  startAt: Date;
  endAt: Date;
  now?: Date;
};

export type Issue = { field: string; message: string };

const MAX_MINOR = 2_000_000_000; // about 20 million in a 2-decimal currency

/** Problems that stop a campaign being sent for approval. Empty means it's fine. */
export function validateBudget(b: BudgetInput): Issue[] {
  const out: Issue[] = [];
  const now = b.now ?? new Date();
  const money = (m: number) => formatMoney(m, b.currency);
  if (b.currency !== b.accountCurrency) {
    out.push({ field: "currency", message: `This ad account bills in ${b.accountCurrency}, not ${b.currency}.` });
  }
  if (b.monthlyCap && b.monthlyCap.currency !== b.currency) {
    out.push({ field: "currency", message: `Your monthly ad cap is in ${b.monthlyCap.currency}; this campaign is in ${b.currency}.` });
  }
  if (!b.monthlyCap) {
    out.push({ field: "monthly_cap", message: "Set a monthly ad spend cap for the workspace first." });
  }
  for (const [field, v] of [["daily_budget", b.dailyBudgetMinor], ["lifetime_cap", b.lifetimeCapMinor]] as const) {
    if (!Number.isSafeInteger(v) || v <= 0) out.push({ field, message: "Enter an amount above zero." });
    else if (v > MAX_MINOR) out.push({ field, message: "That amount is too large." });
  }
  if (b.dailyBudgetMinor > b.lifetimeCapMinor) {
    out.push({ field: "lifetime_cap", message: "The total cap must be at least the daily budget." });
  }
  if (b.monthlyCap && b.monthlyCap.currency === b.currency && b.dailyBudgetMinor * DAILY_OVERSPEND[b.platform] > b.monthlyCap.minor) {
    out.push({
      field: "daily_budget",
      message: `On a busy day ${b.platform === "meta" ? "Meta" : "Google"} may spend up to ${money(Math.ceil(b.dailyBudgetMinor * DAILY_OVERSPEND[b.platform]))}, more than your monthly cap of ${money(b.monthlyCap.minor)}.`,
    });
  }
  if (!(b.startAt instanceof Date) || Number.isNaN(b.startAt.getTime())) out.push({ field: "start_at", message: "Pick a start date." });
  if (!(b.endAt instanceof Date) || Number.isNaN(b.endAt.getTime())) out.push({ field: "end_at", message: "Pick an end date." });
  else {
    if (b.endAt <= b.startAt) out.push({ field: "end_at", message: "The end must be after the start." });
    if (b.endAt <= now) out.push({ field: "end_at", message: "The end must be in the future." });
    if (b.endAt.getTime() - b.startAt.getTime() > 366 * 86_400_000) out.push({ field: "end_at", message: "Campaigns can run for at most a year." });
  }
  return out;
}

/** Most a campaign could spend if it ran every day from start to end at its daily budget (ignoring the cap). */
export function scheduledSpendMinor(dailyBudgetMinor: number, startAt: Date, endAt: Date): number {
  const days = Math.max(1, Math.ceil((endAt.getTime() - startAt.getTime()) / 86_400_000));
  return dailyBudgetMinor * days;
}

export type ApprovedBudget = { dailyBudgetMinor: number; lifetimeCapMinor: number; currency: string };

/**
 * Whether a proposed budget fits inside what was approved. Raising either
 * amount, or a different currency, always needs a new approval; lowering
 * doesn't.
 */
export function needsNewApproval(approved: ApprovedBudget, proposed: ApprovedBudget): boolean {
  return (
    proposed.currency !== approved.currency ||
    proposed.dailyBudgetMinor > approved.dailyBudgetMinor ||
    proposed.lifetimeCapMinor > approved.lifetimeCapMinor
  );
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

export type GuardCampaign = {
  id: string;
  platform: AdPlatform;
  /** What the owner approved: never spend past this. */
  lifetimeCapMinor: number;
  dailyBudgetMinor: number;
  /** Lifetime spend so far, from the latest sync. */
  spentMinor: number;
  currency: string;
  endAt?: Date;
};

export type GuardInput = {
  /** Live campaigns in one workspace. */
  campaigns: GuardCampaign[];
  monthlyCap: { minor: number; currency: string } | null;
  /** Spend so far this calendar month across every ad account, in the cap's currency. */
  monthSpentMinor: number;
  now?: Date;
};

export type PauseReason = "campaign_cap" | "monthly_cap" | "no_monthly_cap" | "currency_mismatch" | "ended";
export type GuardAction = { id: string; reason: PauseReason; message: string };

/** The worst case for one more day: the platform may overspend its daily budget. */
export const nextDayWorstCase = (c: Pick<GuardCampaign, "platform" | "dailyBudgetMinor">) => Math.ceil(c.dailyBudgetMinor * DAILY_OVERSPEND[c.platform]);

/**
 * Which live campaigns to pause, and why. A campaign is paused when one more
 * day of worst-case spend would take it past its approved cap. If the
 * workspace's month would go past the monthly cap, the biggest daily budgets
 * are paused first until the rest fit. Spend data lags by a few hours, which
 * is why the guard looks a full day ahead.
 */
export function planGuard(input: GuardInput): GuardAction[] {
  const now = input.now ?? new Date();
  const out: GuardAction[] = [];
  const paused = new Set<string>();
  const pause = (c: GuardCampaign, reason: PauseReason, message: string) => {
    if (paused.has(c.id)) return;
    paused.add(c.id);
    out.push({ id: c.id, reason, message });
  };

  for (const c of input.campaigns) {
    const money = (m: number) => formatMoney(m, c.currency);
    if (c.endAt && c.endAt <= now) {
      pause(c, "ended", "The campaign reached its end date.");
    } else if (!input.monthlyCap) {
      pause(c, "no_monthly_cap", "The workspace has no monthly ad cap, so climbOS paused it to be safe.");
    } else if (c.currency !== input.monthlyCap.currency) {
      pause(c, "currency_mismatch", `The campaign is in ${c.currency} but the monthly cap is in ${input.monthlyCap.currency}.`);
    } else if (c.spentMinor + nextDayWorstCase(c) > c.lifetimeCapMinor) {
      pause(c, "campaign_cap", `Spent ${money(c.spentMinor)} of its ${money(c.lifetimeCapMinor)} cap; another day could go over.`);
    }
  }

  const cap = input.monthlyCap;
  if (cap) {
    const running = input.campaigns
      .filter((c) => !paused.has(c.id))
      .sort((a, b) => nextDayWorstCase(b) - nextDayWorstCase(a) || a.id.localeCompare(b.id));
    let projected = input.monthSpentMinor + running.reduce((n, c) => n + nextDayWorstCase(c), 0);
    for (const c of running) {
      if (projected <= cap.minor) break;
      pause(
        c,
        "monthly_cap",
        `This month's ad spend is ${formatMoney(input.monthSpentMinor, cap.currency)} of the ${formatMoney(cap.minor, cap.currency)} monthly cap; another day could go over.`,
      );
      projected -= nextDayWorstCase(c);
    }
  }
  return out;
}
