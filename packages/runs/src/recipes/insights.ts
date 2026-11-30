// Recipes for Customer insights: read-complaints-first and
// reply-to-every-review.

import { z } from "zod";
import { INSIGHTS_LIMITS, NO_REVIEW_API } from "../actions/insights";
import { count, ids, line } from "../schemas";
import type { InputSpec } from "../types";
import { defineRecipe } from "./define";
import { FEEDBACK_INPUT, feedbackOption, feedbackRows, noFeedback } from "./content";

// ---------------------------------------------------------------------------
// read-complaints-first
// ---------------------------------------------------------------------------

const complaintsParams = z.object({
  days: count(7, 365, 90),
  top: count(1, INSIGHTS_LIMITS.themes, 3),
  /** Feedback in the window when planned, for the preview. */
  found: count(0, 1_000_000, 0),
});
export type ComplaintsParams = z.output<typeof complaintsParams>;

export const readComplaintsFirst = defineRecipe<ComplaintsParams>({
  key: "read-complaints-first",
  title: "Read your complaints before changing anything",
  params: complaintsParams,
  async defaults({ data }) {
    const stats = data.insights ? await data.insights.stats() : null;
    return complaintsParams.parse({ found: stats?.total ?? 0 });
  },
  inputs(_p, facts) {
    const specs: InputSpec[] = [];
    if (noFeedback(facts)) specs.push(FEEDBACK_INPUT);
    specs.push(
      { key: "days", kind: "number", label: "Look at feedback from the last", min: 7, max: 365, unit: "days" },
      { key: "top", kind: "number", label: "Complaints to report on", min: 1, max: INSIGHTS_LIMITS.themes, help: "climbOS groups feedback into themes on its own, with no AI, and shows the ones people complain about most." },
    );
    return specs;
  },
  steps: (p) => [
    { id: "analyse", action: "insights.analyse", params: { days: p.days } },
    { id: "report", action: "insights.complaints_report", params: { from: "analyse", top: p.top } },
  ],
  repeatable: true,
  weeklyNote: "Every week, a fresh complaints report from your latest feedback.",
  weekly: (p) => ({ ...p, days: Math.max(30, p.days) }),
});

// ---------------------------------------------------------------------------
// reply-to-every-review
// ---------------------------------------------------------------------------

const replyParams = z.object({
  reviews: feedbackRows,
  picks: ids(INSIGHTS_LIMITS.replies),
  days: count(1, 365, 90),
  signoff: line(80),
  /** Weekly repeats: every review in the window, not a list picked once. */
  everyReview: z.unknown().optional().transform((v) => v === true),
  /** Weekly repeats: at most as many replies as the first run wrote (its credits are what each repeat reserves). */
  weeklyMax: count(1, INSIGHTS_LIMITS.replies, 10),
});
export type ReplyParams = z.output<typeof replyParams>;

const chosen = (p: ReplyParams) => p.picks.filter((id) => p.reviews.some((r) => r.id === id));

export const replyToEveryReview = defineRecipe<ReplyParams>({
  key: "reply-to-every-review",
  title: "Reply to every review, good or bad",
  params: replyParams,
  async defaults({ facts, data }) {
    const reviews = data.insights ? await data.insights.feedback({ kind: "reviews", limit: INSIGHTS_LIMITS.replies, days: 90 }) : [];
    return replyParams.parse({ reviews, picks: reviews.map((r) => r.id), signoff: facts.workspace.name ? `The team at ${facts.workspace.name}` : "" });
  },
  async refresh(p, { data }) {
    if (!data.insights) return p;
    const reviews = await data.insights.feedback({ kind: "reviews", limit: INSIGHTS_LIMITS.replies, days: p.days });
    const known = new Set(p.reviews.map((r) => r.id));
    // Keep the owner's picks; reviews new to the window start picked.
    return { ...p, reviews, picks: reviews.filter((r) => !known.has(r.id) || p.picks.includes(r.id)).map((r) => r.id) };
  },
  inputs(p, facts) {
    const specs: InputSpec[] = [];
    if (noFeedback(facts)) specs.push(FEEDBACK_INPUT);
    specs.push(
      { key: "days", kind: "number", label: "Reviews from the last", min: 1, max: 365, unit: "days" },
      {
        key: "picks",
        kind: "multi",
        label: p.reviews.length ? "Reviews to reply to" : "No reviews in Customer insights yet",
        help: p.reviews.length ? NO_REVIEW_API.replace("nothing here is posted", "you get each reply ready to copy, plus a list to send to whoever manages your profiles") : "Import your reviews as a CSV in Customer insights (choose “Review” as the source), then plan this again.",
        options: p.reviews.map(feedbackOption),
        max: INSIGHTS_LIMITS.replies,
        required: true,
      },
      { key: "signoff", kind: "text", label: "Sign each reply as", help: "For example your first name." },
    );
    return specs;
  },
  steps: (p) => {
    const n = p.everyReview ? p.weeklyMax : chosen(p).length;
    return [{ id: "replies", action: "insights.reply_drafts", params: { ids: p.everyReview ? [] : chosen(p), days: p.days, max: Math.max(1, n), signoff: p.signoff } }];
  },
  repeatable: true,
  weeklyNote: "Every week, replies ready to copy for that week's new reviews.",
  // Every week: replies to that week's new reviews.
  weekly: (p) => ({ ...p, days: 7, picks: [], reviews: [], everyReview: true, weeklyMax: Math.max(1, chosen(p).length) }),
});

export const insightsRecipes = [readComplaintsFirst, replyToEveryReview];
