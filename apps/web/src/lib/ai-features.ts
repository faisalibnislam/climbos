// AI features and what each run costs in credits. The database is the
// authority (ai_feature_cost() in supabase/migrations/20261129180000_ai.sql);
// tests/ai.test.ts checks these numbers match it. Runs on a workspace's own
// AI key cost no credits.

import type { ModelTier } from "@climbos/plan/ai";

export const AI_FEATURES = {
  plan_explain: { label: "Explain this plan", credits: 2, tier: "rewrite" },
  plan_howto: { label: "How do I do this?", credits: 1, tier: "analysis" },
  insights_themes: { label: "Summarise themes", credits: 1, tier: "rewrite" },
  strategist_brief: { label: "Write this week's brief", credits: 3, tier: "analysis" },
} as const satisfies Record<string, { label: string; credits: number; tier: ModelTier }>;

export type AiFeature = keyof typeof AI_FEATURES;

/** The default daily cap, in credits, when an owner hasn't set one (ai_daily_cap()). */
export const DEFAULT_DAILY_CAP = 100;

/** Providers a workspace can bring its own key for, stored in connections. */
export const OWN_KEY_PROVIDERS = {
  ai_anthropic: { label: "Anthropic (Claude)", provider: "anthropic", placeholder: "sk-ant-…" },
  ai_openai: { label: "OpenAI", provider: "openai", placeholder: "sk-…" },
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
  const req: { url: string; headers: Record<string, string> } =
    provider === "ai_anthropic"
      ? { url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": k, "anthropic-version": "2023-06-01" } }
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
