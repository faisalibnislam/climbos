import type { CleanField, CleanMethod } from "./types";
import type { JunkReason } from "./junk";

// When a suggestion applies on its own and when it waits for review, per field
// and method. Set from the labelled quality set's tuning half
// (packages/leads/quality/directory-clean/, `node packages/leads/quality/run.mjs
// --gate directory-clean`): the lowest confidence at which the tuning half was
// at least 95% precise; the held-out half's numbers are in the plan's
// "AI clean-up" table. Below `review`, a suggestion isn't shown at all.
// A method with no auto threshold never applies on its own.

export type Thresholds = { auto: number | null; review: number };

export const THRESHOLDS: Record<CleanField, Partial<Record<CleanMethod, Thresholds>>> = {
  // Gate of 2026-12-01 (results-directory-clean.json; 679 titles, 68 industry texts, 69 places, 69 company pairs, 129 rows):
  // rules 97.4% precise on the tuning half at every confidence they give (held out: 96.5%, recall 26.2%). e5 never
  // reached 70% on the tuning half (66% at 0.96, 47% at 0.94): review only, and only from 0.94 so the list stays short.
  // Qwen mostly answered "other" (2 placed of 60): review only.
  title: {
    rule: { auto: 0.8, review: 0.7 },
    e5: { auto: null, review: 0.94 },
    qwen: { auto: null, review: 0 },
  },
  // Rules 100% / 96.2% (held out), recall 96.2%: the rules leave too few for e5 to be measured (1 of 3 right): review only.
  industry: {
    rule: { auto: 0.7, review: 0.7 },
    e5: { auto: null, review: 0.86 },
    qwen: { auto: null, review: 0 },
  },
  // Rules 100% / 100% (held out), recall 96.8%; GLiNER and Qwen saw one value each after them: review only.
  place: {
    rule: { auto: 0.7, review: 0.6 },
    gliner: { auto: null, review: 0.5 },
    qwen: { auto: null, review: 0 },
  },
  // Rules: 100% from 0.87 on both halves (one name inside the other, 0.86, is wrong too often: review). e5 on pairs
  // the rules couldn't call: 0 of 2 (tuning), 2 of 9 (held out): not used.
  company: {
    rule: { auto: 0.87, review: 0.7 },
  },
};

/** Junk rules: at or above `auto` a row is flagged on its own, else it waits for review. */
export const JUNK_THRESHOLDS: Record<JunkReason, Thresholds> = {
  // Tuning half 100% for team inboxes (with and without a name), test names and digits (held out: 100, 100, 86.7, 100%).
  role_only: { auto: 0.9, review: 0 },
  role_named: { auto: 0.7, review: 0 },
  test_name: { auto: 0.85, review: 0 },
  digits: { auto: 0.85, review: 0 },
  // Too few on the tuning half to set (held out: 4 of 4 and 7 of 7): kept on, from the rule's own confidence.
  no_letters: { auto: 0.95, review: 0 },
  repeated: { auto: 0.9, review: 0 },
  // 1 of 3 right on the tuning half: review only.
  no_vowels: { auto: null, review: 0 },
};

/**
 * GLiNER letting go of a name the junk rules flagged: all three it let go on the labelled set were junk ("Customer 1",
 * "User123", a no-vowel mash), so it is off.
 */
export const JUNK_GLINER_RESCUE = false;

export type CleanStatus = "auto" | "review" | "none";

export function statusFor(field: CleanField, method: CleanMethod, confidence: number, t = THRESHOLDS): CleanStatus {
  const th = t[field][method];
  if (!th) return "none";
  if (th.auto !== null && confidence >= th.auto) return "auto";
  return confidence >= th.review ? "review" : "none";
}

export function junkStatus(reason: JunkReason, confidence: number, t = JUNK_THRESHOLDS): CleanStatus {
  const th = t[reason];
  if (th.auto !== null && confidence >= th.auto) return "auto";
  return confidence >= th.review ? "review" : "none";
}
