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
  title: {
    rule: { auto: 0.9, review: 0.7 },
    e5: { auto: 0.93, review: 0.86 },
    qwen: { auto: null, review: 0 },
  },
  industry: {
    rule: { auto: 0.9, review: 0.7 },
    e5: { auto: null, review: 0.86 },
    qwen: { auto: null, review: 0 },
  },
  place: {
    rule: { auto: 0.85, review: 0.6 },
    gliner: { auto: null, review: 0.5 },
    qwen: { auto: null, review: 0 },
  },
  company: {
    rule: { auto: 0.95, review: 0.7 },
    e5: { auto: null, review: 0.9 },
  },
};

/** Junk rules: at or above `auto` a row is flagged on its own, else it waits for review. */
export const JUNK_THRESHOLDS: Record<JunkReason, Thresholds> = {
  role_only: { auto: 0.95, review: 0 },
  role_named: { auto: null, review: 0 },
  test_name: { auto: 0.9, review: 0 },
  digits: { auto: null, review: 0 },
  no_letters: { auto: 0.95, review: 0 },
  repeated: { auto: 0.9, review: 0 },
  no_vowels: { auto: null, review: 0 },
};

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
