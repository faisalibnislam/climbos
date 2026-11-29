export function scoreTone(score: number | null): "good" | "warn" | "neutral" {
  if (score === null) return "neutral";
  return score >= 70 ? "good" : score >= 45 ? "warn" : "neutral";
}

export type EmailStatus = "valid" | "risky" | "invalid" | "unverified" | null;

export const EMAIL_BADGE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" }> = {
  valid: { label: "Verified", tone: "good" },
  risky: { label: "Risky", tone: "warn" },
  invalid: { label: "Invalid", tone: "bad" },
  unverified: { label: "Not verified", tone: "neutral" },
};

export const CONSENT_LABEL: Record<string, string> = {
  opted_in: "Opted in",
  legitimate_interest: "Legitimate interest",
  customer: "Customer",
  none: "No consent",
};
