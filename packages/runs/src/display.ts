// What a run looks like to the owner: the state shown on plan items and the
// run screen, and plain time and credit wording. Pure (safe in the browser).

import type { RunDisplayState, RunStatus } from "./types";

export type { RunStatus };

export type Tone = "neutral" | "good" | "warn" | "bad" | "info";

export type RunDisplay = { state: RunDisplayState; label: string; tone: Tone };

export function runDisplay(r: { status: RunStatus; missing?: number; pendingApprovals?: number; percent?: number | null }): RunDisplay {
  switch (r.status) {
    case "draft":
      return (r.missing ?? 0) > 0 ? { state: "needs_input", label: "Needs your input", tone: "warn" } : { state: "planning", label: "Planning", tone: "info" };
    case "queued":
    case "running": {
      const pct = typeof r.percent === "number" && Number.isFinite(r.percent) ? Math.max(0, Math.min(99, Math.round(r.percent))) : null;
      return { state: "running", label: pct === null ? "Running" : `Running ${pct}%`, tone: "info" };
    }
    case "needs_input":
      return { state: "needs_input", label: "Needs your input", tone: "warn" };
    case "done":
      return (r.pendingApprovals ?? 0) > 0 ? { state: "waiting_approval", label: "Waiting for approval", tone: "warn" } : { state: "done", label: "Done", tone: "good" };
    case "failed":
      return { state: "failed", label: "Didn't finish", tone: "bad" };
    case "cancelled":
      return { state: "cancelled", label: "Cancelled", tone: "neutral" };
    case "undone":
      return { state: "undone", label: "Undone", tone: "neutral" };
  }
}

/** "under a minute", "about 4 minutes", "about 1 hour". */
export function durationText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return "under a minute";
  const m = Math.round(seconds / 60);
  if (m < 60) return `about ${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.round(m / 60);
  return `about ${h} hour${h === 1 ? "" : "s"}`;
}

export function creditsText(credits: number, ownKey: boolean, aiCredits = credits): string {
  if (ownKey && aiCredits >= credits) return "No credits (your own AI key)";
  if (credits <= 0) return "No credits";
  return `Up to ${credits} credit${credits === 1 ? "" : "s"}`;
}

/** One line of a run's cost preview. */
export type CostRow = { label: string; value: string };
export type CostPreview = { rows: CostRow[]; short: boolean; note: string | null };

/**
 * The plan's cost against the team's limits (there are no credits in the team app, 20261222100000_ai_no_credits):
 * the AI it may use against what today's AI limit has left, and paid lookups against the team budget, which climbOS
 * checks before every paid call. `short` when the plan needs more AI than today's limit has left.
 */
export function costPreview(estimate: { credits: number; aiCredits: number }, ai: { ownKey: boolean; usedToday: number; cap: number }): CostPreview {
  const whole = (n: number) => Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  const cap = whole(ai.cap);
  const used = Math.min(whole(ai.usedToday), cap);
  const left = cap - used;
  const aiUse = ai.ownKey ? 0 : whole(estimate.aiCredits);
  const paid = whole(estimate.credits - estimate.aiCredits);
  const rows: CostRow[] = [{ label: "AI use", value: ai.ownKey ? "On your own AI key" : aiUse ? `Up to ${aiUse.toLocaleString("en-US")} of ${left.toLocaleString("en-US")} left today` : "None" }];
  if (!ai.ownKey) rows.push({ label: "Today's AI limit", value: `${used.toLocaleString("en-US")} of ${cap.toLocaleString("en-US")} used` });
  if (paid) rows.push({ label: "Paid lookups", value: `Up to ${paid.toLocaleString("en-US")}, from the team budget` });
  const short = aiUse > left;
  const note = short
    ? "This plan needs more AI than today's limit has left. Make it smaller, or an Owner or Admin can raise the limit."
    : paid
      ? "Each paid lookup is checked against the team budget first; climbOS stops when it runs out."
      : null;
  return { rows, short, note };
}

/** Labels for the kinds of things a run makes, on the result page. */
export const ITEM_LABELS: Record<string, { one: string; many: string }> = {
  list: { one: "list", many: "lists" },
  list_member: { one: "company added to a list", many: "companies added to lists" },
  company: { one: "company", many: "companies" },
  contact: { one: "person", many: "people" },
  deal: { one: "pipeline card", many: "pipeline cards" },
  deal_stage: { one: "deal moved", many: "deals moved" },
  outreach_batch: { one: "email batch", many: "email batches" },
  partner: { one: "partner", many: "partners" },
  referral_link: { one: "referral code", many: "referral codes" },
  merge: { one: "merge", many: "merges" },
  fix_brief: { one: "fix brief", many: "fix briefs" },
  note: { one: "note", many: "notes" },
  journey: { one: "journey", many: "journeys" },
  journey_enrollments: { one: "group added to a journey", many: "groups added to journeys" },
  page_draft: { one: "landing page draft", many: "landing page drafts" },
  page_edit: { one: "landing page changed", many: "landing pages changed" },
  content_item: { one: "post in Content", many: "posts in Content" },
  landing_page: { one: "landing page", many: "landing pages" },
  experiment: { one: "experiment", many: "experiments" },
  ad_spend_cap: { one: "ad spend cap", many: "ad spend caps" },
  notification_pref: { one: "alert setting", many: "alert settings" },
};
