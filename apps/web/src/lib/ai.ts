import "server-only";
import { createHash } from "node:crypto";
import { createModel, modelIdFor, type LanguageModel, type ModelTier, type Provider, type TokenUsage } from "@climbos/plan/ai";
import { AI_FEATURES, DEFAULT_DAILY_CAP, OWN_KEY_PROVIDERS, failureMessage, pickOwnKey, type AiFeature, type OwnKeyProvider } from "@/lib/ai-features";
import { open } from "@/lib/secrets";
import { createAdminClient } from "@/lib/supabase/admin";
import type { createClient } from "@/lib/supabase/server";

// Model access for the AI features. Included AI uses a platform key (the
// newest active Anthropic or OpenAI key in platform_secrets, read with the
// service role) or, failing that, the Vercel AI Gateway (AI_GATEWAY_API_KEY).
// A workspace's own key, when saved, is used instead and costs no credits.
// Keys are decrypted only on the server, only when a run starts.
//
// Runs are started and finished with the service-role client, after this
// server has checked the signed-in member can edit the workspace: members
// can't call start_ai_run or finish_ai_run themselves, so they can't record a
// "checked" answer the server never checked, or trigger refunds.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type AiAccess =
  | { kind: "own"; provider: "anthropic" | "openai"; connectionId: string; last4: string | null; label: string }
  | { kind: "included"; provider: "anthropic" | "openai" | "gateway" }
  | { kind: "off" };

const PLATFORM_PROVIDERS = ["anthropic", "openai"] as const;

/** Which key a run would use, without decrypting anything. */
export async function aiAccess(supabase: Supabase, workspaceId: string): Promise<AiAccess> {
  const { data: owned } = await supabase
    .from("connections")
    .select("id, provider, settings, status")
    .eq("workspace_id", workspaceId)
    .in("provider", Object.keys(OWN_KEY_PROVIDERS))
    .eq("status", "connected");
  // A workspace normally has one own key; if it has both, Anthropic's is used, every time.
  const own = pickOwnKey(owned ?? []);
  if (own) {
    const p = own.provider as OwnKeyProvider;
    return { kind: "own", provider: OWN_KEY_PROVIDERS[p].provider, connectionId: own.id, last4: (own.settings as { last4?: string } | null)?.last4 ?? null, label: OWN_KEY_PROVIDERS[p].label };
  }
  const admin = createAdminClient();
  if (admin) {
    const { data } = await admin.from("platform_secrets").select("provider").eq("active", true).in("provider", [...PLATFORM_PROVIDERS]);
    const have = new Set((data ?? []).map((r) => r.provider as string));
    const p = PLATFORM_PROVIDERS.find((x) => have.has(x));
    if (p) return { kind: "included", provider: p };
  }
  if (process.env.AI_GATEWAY_API_KEY?.trim()) return { kind: "included", provider: "gateway" };
  return { kind: "off" };
}

async function apiKeyFor(supabase: Supabase, access: Exclude<AiAccess, { kind: "off" }>): Promise<string | null> {
  if (access.kind === "own") {
    const { data, error } = await supabase.rpc("connection_secret", { conn: access.connectionId });
    return error || !data ? null : open(data as string);
  }
  if (access.provider === "gateway") return process.env.AI_GATEWAY_API_KEY?.trim() || null;
  const admin = createAdminClient();
  if (!admin) return null;
  const { data } = await admin
    .from("platform_secrets")
    .select("ciphertext, created_at, rotated_at")
    .eq("provider", access.provider)
    .eq("active", true)
    .order("created_at", { ascending: false })
    .limit(5);
  const newest = (data ?? []).sort((a, b) => Date.parse(b.rotated_at ?? b.created_at) - Date.parse(a.rotated_at ?? a.created_at))[0];
  return newest ? open(newest.ciphertext as string) : null;
}

export type AiStatus = { access: AiAccess; usedToday: number; cap: number; balance: number };

/** What the AI buttons need to show: which key, today's use, the cap and the credit balance. */
export async function aiStatus(supabase: Supabase, workspaceId: string): Promise<AiStatus> {
  const [access, used, cap, bal] = await Promise.all([
    aiAccess(supabase, workspaceId),
    supabase.rpc("ai_used_today", { ws: workspaceId }),
    supabase.rpc("ai_daily_cap", { ws: workspaceId }),
    supabase.rpc("credit_balance", { ws: workspaceId }),
  ]);
  return { access, usedToday: Number(used.data ?? 0), cap: Number(cap.data ?? DEFAULT_DAILY_CAP), balance: Number(bal.data ?? 0) };
}

/**
 * What a feature's call produced. A failure is "provider_error" when the
 * model call itself failed (it threw) and "rejected" when the model answered
 * but the answer failed climbOS's checks.
 */
export type RunOutcome<T> =
  | { ok: true; output: T; usage: TokenUsage }
  | { ok: false; reason: string; usage: TokenUsage; failure?: "provider_error" | "rejected" };
export type RunResult<T> = { ok: true; output: T; runId: string } | { ok: false; error: string };

export const AI_OFF_MESSAGE = "AI features are coming soon for your workspace.";
export const AI_UNAVAILABLE_MESSAGE = "AI isn't available right now. Please try again later.";
/** Shown when the run couldn't be recorded: it says nothing about credits, because we don't know what happened to them. */
export const AI_NOT_SAVED_MESSAGE = "Something went wrong while saving that AI run, so nothing changed. Please try again in a few minutes.";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;

/** Calls finish_ai_run, retrying once with a fresh service-role client. Returns the credits given back, or null when both tries failed. */
async function finishRun(admin: Admin, args: Record<string, unknown>): Promise<number | null> {
  const first = await admin.rpc("finish_ai_run", args);
  if (!first.error) return Number(first.data ?? 0);
  console.error("[ai] finish_ai_run failed, retrying", first.error.message);
  const retry = await (createAdminClient() ?? admin).rpc("finish_ai_run", args);
  if (!retry.error) return Number(retry.data ?? 0);
  console.error("[ai] finish_ai_run failed again", retry.error.message);
  return null;
}

/**
 * Runs one AI feature: checks the signed-in member can edit the workspace,
 * picks the key, records the run with the service role (charging its credits
 * unless the workspace's own key is used), calls the model, and records the
 * outcome. Credits come back in full only when the provider failed before
 * answering; an answer that fails our checks still costs part of the run
 * (see rejectedCharge in ai-features.ts).
 */
export async function runAi<T>(opts: {
  supabase: Supabase;
  workspaceId: string;
  feature: AiFeature;
  target: string | null;
  tier?: ModelTier;
  call: (model: LanguageModel) => Promise<RunOutcome<T>>;
}): Promise<RunResult<T>> {
  const { supabase, workspaceId, feature, target } = opts;
  const tier = opts.tier ?? AI_FEATURES[feature].tier;

  // Who is asking, and may they use AI here? Checked with their own session before the service role is used.
  const { data: auth } = await supabase.auth.getUser();
  const actor = auth?.user?.id;
  if (!actor) return { ok: false, error: "Please sign in again." };
  const { data: canEdit } = await supabase.rpc("can_edit_workspace", { ws: workspaceId });
  if (canEdit !== true) return { ok: false, error: "Only owners and editors can use AI." };
  const admin = createAdminClient();
  if (!admin) return { ok: false, error: AI_UNAVAILABLE_MESSAGE };

  const access = await aiAccess(supabase, workspaceId);
  if (access.kind === "off") return { ok: false, error: AI_OFF_MESSAGE };

  let model: LanguageModel;
  const provider: Provider = access.provider;
  const modelId = modelIdFor(provider, tier);
  try {
    const key = await apiKeyFor(supabase, access);
    if (!key) return { ok: false, error: AI_OFF_MESSAGE };
    model = createModel({ provider, apiKey: key, tier });
  } catch (e) {
    console.error("[ai] key could not be read", e instanceof Error ? e.message : e);
    return { ok: false, error: AI_UNAVAILABLE_MESSAGE };
  }

  const { data: runId, error: startError } = await admin.rpc("start_ai_run", {
    ws: workspaceId,
    actor,
    feature_in: feature,
    target_in: target,
    provider_in: provider,
    model_in: modelId,
    own_key_in: access.kind === "own",
  });
  if (startError?.hint === "daily_cap") return { ok: false, error: "Today's AI limit for this workspace is used up. It resets at midnight UTC." };
  if (startError?.hint === "failed_cap") return { ok: false, error: "Too many AI runs failed in this workspace today, so AI is paused until midnight UTC." };
  if (startError?.hint === "insufficient_credits") return { ok: false, error: startError.message };
  if (startError || !runId) {
    if (startError) console.error("[ai] start_ai_run failed", startError.message);
    return { ok: false, error: "We couldn't start that. Please try again." };
  }

  let outcome: RunOutcome<T>;
  try {
    outcome = await opts.call(model);
  } catch (e) {
    outcome = { ok: false, reason: e instanceof Error ? e.message : String(e), usage: { inputTokens: 0, outputTokens: 0 }, failure: "provider_error" };
  }
  const failure = outcome.ok ? null : (outcome.failure ?? "rejected");
  const refunded = await finishRun(admin, {
    run: runId,
    ok: outcome.ok,
    input_tokens_in: outcome.usage.inputTokens,
    output_tokens_in: outcome.usage.outputTokens,
    output_in: outcome.ok ? outcome.output : null,
    error_in: outcome.ok ? null : outcome.reason.slice(0, 500),
    failure_in: failure,
  });
  // The run couldn't be recorded: say so plainly, without claiming anything about credits.
  if (refunded === null) return { ok: false, error: AI_NOT_SAVED_MESSAGE };
  if (!outcome.ok) {
    console.error(`[ai] ${feature} failed (${failure})`, outcome.reason);
    return { ok: false, error: failureMessage(access.kind === "own", failure === "provider_error", AI_FEATURES[feature].credits, refunded) };
  }
  return { ok: true, output: outcome.output, runId: runId as string };
}

export type LatestRun<T> = { output: T; created_at: string; model: string; own_key: boolean };

/** The newest successful run of a feature for a target, or null. */
export async function latestRun<T>(supabase: Supabase, workspaceId: string, feature: AiFeature, target: string | null): Promise<LatestRun<T> | null> {
  let query = supabase.from("ai_runs").select("output, created_at, model, own_key").eq("workspace_id", workspaceId).eq("feature", feature).eq("status", "succeeded");
  query = target === null ? query.is("target", null) : query.eq("target", target);
  const { data } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data ? (data as LatestRun<T>) : null;
}

/** The newest successful runs of a feature, keyed by target. */
export async function latestRunsByTarget<T>(supabase: Supabase, workspaceId: string, feature: AiFeature, targets: string[]): Promise<Map<string, LatestRun<T>>> {
  const out = new Map<string, LatestRun<T>>();
  if (!targets.length) return out;
  const { data } = await supabase
    .from("ai_runs")
    .select("target, output, created_at, model, own_key")
    .eq("workspace_id", workspaceId)
    .eq("feature", feature)
    .eq("status", "succeeded")
    .in("target", targets)
    .order("created_at", { ascending: false })
    .limit(500);
  for (const r of data ?? []) if (r.target && !out.has(r.target)) out.set(r.target, r as unknown as LatestRun<T>);
  return out;
}

/** A short, stable id for a set of rows (for example the feedback a summary was written from). */
export const fingerprint = (ids: string[]) => createHash("sha256").update([...ids].sort().join(",")).digest("hex").slice(0, 32);
