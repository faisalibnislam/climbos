import "server-only";
import { createHash } from "node:crypto";
import { chainOrder, CLOUD_CHAIN_SETTING, parseCloudChain, runAiWith, type AiRunOutcome, type AiRunResult, type LanguageModel, type ModelTier, type Provider } from "@climbos/plan/ai";
import { AI_FEATURES, DEFAULT_DAILY_CAP, OWN_KEY_PROVIDERS, failureMessage, pickOwnKey, type AiFeature, type OwnKeyProvider } from "@/lib/ai-features";
import { open } from "@/lib/secrets";
import { activePlatformProviders } from "@/lib/platform-cache";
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
  | { kind: "own"; provider: "anthropic" | "openai" | "google"; connectionId: string; last4: string | null; label: string }
  | { kind: "included"; provider: "anthropic" | "openai" | "google" | "gateway" }
  | { kind: "off" };

const PLATFORM_PROVIDERS = ["anthropic", "openai"] as const;

/** Which key a run would use, without decrypting anything. */
export async function aiAccess(supabase: Supabase, workspaceId: string): Promise<AiAccess> {
  // The workspace's own keys and the (cached, platform-wide) active providers, together.
  const [{ data: owned }, active] = await Promise.all([
    supabase
      .from("connections")
      .select("id, provider, settings, status")
      .eq("workspace_id", workspaceId)
      .in("provider", Object.keys(OWN_KEY_PROVIDERS))
      .eq("status", "connected"),
    activePlatformProviders(),
  ]);
  // A workspace normally has one own key; if it has both, Anthropic's is used, every time.
  const own = pickOwnKey(owned ?? []);
  if (own) {
    const p = own.provider as OwnKeyProvider;
    return { kind: "own", provider: OWN_KEY_PROVIDERS[p].provider, connectionId: own.id, last4: (own.settings as { last4?: string } | null)?.last4 ?? null, label: OWN_KEY_PROVIDERS[p].label };
  }
  // Which providers have an active platform key comes from lib/platform-cache (no read per request).
  const p = PLATFORM_PROVIDERS.find((x) => active.includes(x));
  if (p) return { kind: "included", provider: p };
  if (process.env.AI_GATEWAY_API_KEY?.trim()) return { kind: "included", provider: "gateway" };
  return { kind: "off" };
}


type Keyed = Exclude<AiAccess, { kind: "off" }>;

/**
 * The cloud providers a run tries, in the team's chain order (Admin › Local AI models: Anthropic, OpenAI, then
 * Gemini by default), each switched on and holding a key: the workspace's own key for it, else the platform's
 * (Gemini's platform slot is google_ai). The AI Gateway, when configured, comes last.
 */
export async function aiChain(supabase: Supabase, workspaceId: string): Promise<Keyed[]> {
  const admin = createAdminClient();
  const [{ data: owned }, active, setting] = await Promise.all([
    supabase.from("connections").select("id, provider, settings, status").eq("workspace_id", workspaceId).in("provider", Object.keys(OWN_KEY_PROVIDERS)).eq("status", "connected"),
    activePlatformProviders(),
    admin ? admin.from("platform_settings").select("value").eq("key", CLOUD_CHAIN_SETTING).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const out: Keyed[] = [];
  for (const p of chainOrder(parseCloudChain(setting.data?.value ?? null), () => true)) {
    const own = (owned ?? []).find((o) => OWN_KEY_PROVIDERS[o.provider as OwnKeyProvider]?.provider === p);
    if (own) {
      const k = own.provider as OwnKeyProvider;
      out.push({ kind: "own", provider: p, connectionId: own.id, last4: (own.settings as { last4?: string } | null)?.last4 ?? null, label: OWN_KEY_PROVIDERS[k].label });
    } else if (active.includes(p === "google" ? "google_ai" : p)) out.push({ kind: "included", provider: p });
  }
  if (process.env.AI_GATEWAY_API_KEY?.trim()) out.push({ kind: "included", provider: "gateway" });
  return out;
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
    .eq("provider", access.provider === "google" ? "google_ai" : access.provider)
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

export type { AiRunOutcome as RunOutcome, AiRunResult as RunResult } from "@climbos/plan/ai";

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

/** start_ai_run's refusals, in the owner's words. */
export function startErrorMessage(error: { hint?: string | null; message: string } | null): string {
  if (error?.hint === "daily_cap") return "Today's AI limit for this workspace is used up. It resets at midnight UTC.";
  if (error?.hint === "failed_cap") return "Too many AI runs failed in this workspace today, so AI is paused until midnight UTC.";
  if (error?.hint === "insufficient_credits") return error.message;
  return "We couldn't start that. Please try again.";
}

/**
 * Runs one AI feature: checks the signed-in member can edit the workspace,
 * picks the key, records the run with the service role (charging its credits
 * unless the workspace's own key is used), calls the model, and records the
 * outcome. Credits come back in full only when the provider failed before
 * answering; an answer that fails our checks still costs part of the run
 * (see rejectedCharge in ai-features.ts). The accounting itself is
 * runAiWith (@climbos/plan/ai), shared with the worker.
 */
export async function runAi<T>(opts: {
  supabase: Supabase;
  workspaceId: string;
  feature: AiFeature;
  target: string | null;
  tier?: ModelTier;
  call: (model: LanguageModel) => Promise<AiRunOutcome<T>>;
}): Promise<AiRunResult<T>> {
  const { supabase, workspaceId, feature, target } = opts;
  const tier = opts.tier ?? AI_FEATURES[feature].tier;

  // Who is asking, and may they use AI here? Checked with their own session before the service role is used.
  const { data: auth } = await supabase.auth.getUser();
  const actor = auth?.user?.id;
  if (!actor) return { ok: false, error: "Please sign in again." };
  const { data: canEdit } = await supabase.rpc("can_edit_workspace", { ws: workspaceId });
  if (canEdit !== true) return { ok: false, error: "Only people on the team can use AI." };
  const admin = createAdminClient();
  if (!admin) return { ok: false, error: AI_UNAVAILABLE_MESSAGE };

  let chosen: Exclude<AiAccess, { kind: "off" }> | null = null;
  let chain: Exclude<AiAccess, { kind: "off" }>[] = [];
  return runAiWith<T>(
    {
      access: async () => {
        const a = await aiAccess(supabase, workspaceId);
        if (a.kind === "off") return null;
        chosen = a;
        return { kind: a.kind, provider: a.provider as Provider };
      },
      // The cloud chain: providers in the team's order, each tried when the one before failed for a provider reason.
      chain: async () => {
        chain = await aiChain(supabase, workspaceId);
        return chain.map((c) => ({ kind: c.kind, provider: c.provider as Provider }));
      },
      apiKey: async (c) => {
        const pick = chain.find((x) => x.provider === c.provider && x.kind === c.kind) ?? chosen;
        return pick ? apiKeyFor(supabase, pick) : null;
      },
      workspaceId,
      record: async (e) => {
        await admin.rpc("record_ai_route_event", { e }).then(() => undefined, () => undefined);
      },
      start: async (run) => {
        const { data: runId, error } = await admin.rpc("start_ai_run", {
          ws: workspaceId,
          actor,
          feature_in: run.feature,
          target_in: run.target,
          provider_in: run.provider,
          model_in: run.model,
          own_key_in: run.ownKey,
        });
        if (error || !runId) {
          if (error && !error.hint) console.error("[ai] start_ai_run failed", error.message);
          return { error: startErrorMessage(error) };
        }
        return { runId: runId as string };
      },
      finish: (args) => finishRun(admin, args),
      log: (message, detail) => console.error(`[ai] ${message}`, detail ?? ""),
    },
    {
      feature,
      target,
      tier,
      call: opts.call,
      messages: {
        off: AI_OFF_MESSAGE,
        unavailable: AI_UNAVAILABLE_MESSAGE,
        notSaved: AI_NOT_SAVED_MESSAGE,
        failure: (ownKey, providerError, refunded) => failureMessage(ownKey, providerError, AI_FEATURES[feature].credits, refunded),
      },
    },
  );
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
