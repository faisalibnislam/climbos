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
