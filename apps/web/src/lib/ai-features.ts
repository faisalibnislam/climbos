// AI features and what each run costs in credits. The database is the
// authority (ai_feature_cost(), last set in
// supabase/migrations/20261129310000_ai_safety.sql); tests/ai.test.ts checks
// these numbers match it. Runs on a workspace's own AI key cost no credits.
//
// Costs follow what a run costs us. The "analysis" tier (a larger model) costs
// roughly three times the "rewrite" tier per token, so a how-to on the
// analysis tier costs as much as rewording a whole plan on the rewrite tier,
// and the brief, which reads the most data on the analysis tier, costs most.

import type { ModelTier } from "@climbos/plan/ai";

export const AI_FEATURES = {
  plan_explain: { label: "Explain this plan", credits: 2, tier: "rewrite" },
  plan_howto: { label: "How do I do this?", credits: 2, tier: "analysis" },
  insights_themes: { label: "Summarise themes", credits: 1, tier: "rewrite" },
  strategist_brief: { label: "Write this week's brief", credits: 3, tier: "analysis" },
  advisor_ask: { label: "Ask climbOS", credits: 5, tier: "analysis" },
  advisor_refine: { label: "Refine the answer", credits: 1, tier: "analysis" },
  playbook_plan: { label: "Plan it with AI", credits: 1, tier: "rewrite" },
  // Paid from a run's reserved credits, on the worker (apps/worker/src/ai.ts).
  playbook_draft: { label: "Write a draft for Make it happen", credits: 1, tier: "analysis" },
  playbook_titles: { label: "Write a page title", credits: 1, tier: "rewrite" },
  // Outreach, on the worker (apps/worker/src/ai.ts makeOutreachAi).
  outreach_label: { label: "Label a reply", credits: 1, tier: "rewrite" },
  outreach_draft: { label: "Draft a reply", credits: 1, tier: "analysis" },
  outreach_first_line: { label: "Write a first line", credits: 1, tier: "rewrite" },
  // Buying intent, on the worker (apps/worker/src/tasks/intent-match.ts): the hottest companies' likely need, capped weekly.
  intent_match: { label: "Suggest a likely need", credits: 1, tier: "analysis" },
  opportunity_explain: { label: "Explain an opportunity", credits: 1, tier: "analysis" },
  // Business profile suggestions, on the worker (apps/worker/src/tasks/business-profile-suggest.ts): only when the local models' answer fails its checks.
  profile_suggest: { label: "Suggest your business profile", credits: 1, tier: "analysis" },
  // The assistant (lib/assistant): one model step on the cheapest tier.
  assistant_chat: { label: "Assistant chat", credits: 1, tier: "rewrite" },
} as const satisfies Record<string, { label: string; credits: number; tier: ModelTier }>;

export type AiFeature = keyof typeof AI_FEATURES;

/** The default daily cap, in credits, when an owner hasn't set one (ai_daily_cap()). */
export const DEFAULT_DAILY_CAP = 100;

/** Failed runs a workspace may have per UTC day before start_ai_run refuses more (ai_failed_run_cap()). */
export const DAILY_FAILED_RUN_CAP = 20;

/**
 * Credits kept when the model answered but the answer failed climbOS's checks:
 * half the feature's cost, rounded up. The model call still cost us, and a
 * free retry would let anyone run the model for nothing by making it fail.
 * Only a provider error with no tokens used is refunded in full
 * (finish_ai_run applies the same rule).
 */
export const rejectedCharge = (cost: number) => Math.ceil(cost / 2);

/** What the owner is told when a run fails, matching what finish_ai_run did with the credits. */
export function failureMessage(ownKey: boolean, providerError: boolean, cost: number, refunded: number): string {
  const what = providerError ? "The AI provider didn't answer, so nothing changed." : "The AI answer didn't pass our checks, so nothing changed.";
  if (ownKey) return `${what} Please try again.`;
  if (refunded >= cost) return `${what} Your credits were given back. Please try again.`;
  const kept = cost - refunded;
  return `${what} The model still ran, so it used ${kept} of the ${cost} credit${cost === 1 ? "" : "s"}${refunded > 0 ? "; the rest were given back" : ""}. Please try again.`;
}

/** Whether a feature's failure came from the model call itself (it threw) rather than our checks. */
export const providerFailed = (reasons: string) => /\bcall failed\b/.test(reasons);

/**
 * The own key a run uses. A workspace normally has one, but if it has several,
 * Anthropic's is chosen, then OpenAI's, then Gemini's, so runs don't switch provider at random.
 */
export function pickOwnKey<T extends { provider: string }>(rows: readonly T[]): (T & { provider: OwnKeyProvider }) | null {
  for (const p of ["ai_anthropic", "ai_openai", "ai_google"] as const) {
    const row = rows.find((r) => r.provider === p);
    if (row) return row as T & { provider: OwnKeyProvider };
  }
  return null;
}

/** Providers a workspace can bring its own key for, stored in connections. */
export const OWN_KEY_PROVIDERS = {
  ai_anthropic: { label: "Anthropic (Claude)", provider: "anthropic", placeholder: "sk-ant-…" },
  ai_openai: { label: "OpenAI", provider: "openai", placeholder: "sk-…" },
  ai_google: { label: "Google Gemini", provider: "google", placeholder: "AIza…" },
} as const;

export type OwnKeyProvider = keyof typeof OWN_KEY_PROVIDERS;

export const isOwnKeyProvider = (v: string): v is OwnKeyProvider => v in OWN_KEY_PROVIDERS;

/**
 * Checks an own key with one free request (listing models; no tokens used).
 * Only called when an owner saves a key. Returns null when the key works,
 * otherwise a message for the owner.
 */
export async function verifyAiKey(provider: OwnKeyProvider, key: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const k = key.trim();
  if (k.length < 20 || /\s/.test(k)) return "That doesn't look like an API key. Copy the whole key and paste it again.";
  // The key goes in a header, never in the address.
  const req: { url: string; headers: Record<string, string> } =
    provider === "ai_anthropic"
      ? { url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": k, "anthropic-version": "2023-06-01" } }
      : provider === "ai_google"
        ? { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", headers: { "x-goog-api-key": k } }
        : { url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${k}` } };
  try {
    const res = await fetchImpl(req.url, { headers: req.headers, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return null;
    if (res.status === 401 || res.status === 403) return `${OWN_KEY_PROVIDERS[provider].label} didn't accept that key. Check it's active and copied in full.`;
    if (res.status === 429) return `${OWN_KEY_PROVIDERS[provider].label} says this key is over its rate limit or out of credit.`;
    return `${OWN_KEY_PROVIDERS[provider].label} returned an error (${res.status}). Please try again.`;
  } catch {
    return `We couldn't reach ${OWN_KEY_PROVIDERS[provider].label}. Please try again.`;
  }
}

/** Last four characters of a key, for display. */
export const last4 = (key: string) => key.trim().slice(-4);
