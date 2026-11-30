// Engagement: first-party signals from a workspace's own outreach, pages,
// forms and surveys (supabase/migrations/20261201002000_intent_engagement.sql
// records them). Safe in the browser.
//
// The hook for reply labels is outreach_threads.label: whatever sets it (the
// outreach engine's rules and AI, or a person in the Unibox) re-records the
// thread's engagement signal at once, with the strength below. A new label
// only needs a line here and in public.intent_reply_strength() /
// public.intent_reply_reason() (tests/intent-engagement.test.ts keeps them in step).

export type EngagementEvent = "reply" | "click" | "visit" | "form" | "survey" | "open";

/** Reply labels, their strength (0..1) and how they read. Unknown labels (a workspace's own) count as a plain reply. */
export const REPLY_LABELS: Record<string, { strength: number; reason: string }> = {
  interested: { strength: 1, reason: "Replied: interested" },
  meeting_booked: { strength: 1, reason: "Booked a meeting" },
  question: { strength: 0.85, reason: "Replied with a question" },
  not_now: { strength: 0.35, reason: "Replied: not now" },
  wrong_person: { strength: 0.25, reason: "Replied: wrong person" },
  out_of_office: { strength: 0.05, reason: "Auto-reply: out of office" },
  not_interested: { strength: 0, reason: "Replied: not interested" },
  unsubscribe: { strength: 0, reason: "Asked to unsubscribe" },
};
export const UNLABELLED_REPLY = { strength: 0.8, reason: "Replied to your email" };

/** Strengths of the other first-party events. */
export const ENGAGEMENT_STRENGTH: Record<Exclude<EngagementEvent, "reply">, number> = {
  form: 0.85,
  visit: 0.7,
  survey: 0.6,
  click: 0.5,
  open: 0.15,
};

export function replyStrength(label: string | null): { strength: number; reason: string } {
  if (!label) return UNLABELLED_REPLY;
  return REPLY_LABELS[label] ?? { strength: 0.8, reason: `Replied (${label.replace(/_/g, " ")})` };
}
