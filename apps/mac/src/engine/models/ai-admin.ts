// What Admin › Local AI models shows about the AI router, and its settings
// (docs/mac-architecture-plan.md stage 2b): each language model and its tier,
// this Mac's tier, every feature's state with its gate scores and the model
// Balanced (or the chosen mode) runs it on, the fallback log, the cloud chain
// with each provider's status, and cloud AI spending against its limits.
// Settings change only for Owners and Admins (modelsApi checks canManage).

import {
  AI_FEATURES,
} from "../../../../web/src/lib/ai-features";
import {
  CLOUD_CHAIN_SETTING,
  CLOUD_PROVIDERS,
  costOf,
  DEFAULT_MODELS,
  FALLBACK_REASONS,
  isCloudProvider,
  isLocalAiMode,
  LOCAL_AI_GATE,
  LOCAL_AI_MODES,
  LOCAL_FEATURES,
  parseCloudChain,
  priceOf,
  routeAi,
  type CloudChain,
  type CloudProvider,
  type LocalAiFeature,
  type LocalAiMode,
  type MemoryTier,
  type Route,
} from "../../../../../packages/plan/src/ai";
import { modelBytes } from "@climbos/leads/models";
import type { RelayBudget } from "../compute/budget";
import { LOCAL_AI_SETTING, readLocalAiMode } from "./ai-local";
import { CLOUD_SPEND_SETTINGS, DEFAULT_CLOUD_MONTHLY_USD, readSpendLimits } from "./cloud-budget";
import type { LocalModelsService, Query } from "./service";

export type FeatureRow = {
  feature: LocalAiFeature;
  label: string;
  kind: "interactive" | "background";
  /** local: runs here now; approved: passed, but this Mac can't run it now (model not downloaded, tier, paused); cloud: no model passed. */
  state: "local" | "approved" | "cloud";
  model: string | null;
  why: string;
  models: { name: string; score: number; passRate: number; firstTokenMs: number; totalMs: number; memoryMb: number; bytes: number; approved: boolean; why: string }[];
};

export type ProviderStatus = {
  provider: CloudProvider;
  label: string;
  on: boolean;
  keySet: boolean;
  lastSuccess: string | null;
  lastFailure: { at: string; reason: string | null } | null;
  monthRuns: number;
  monthUsd: number;
};

export type AiAdminView = {
  mode: LocalAiMode;
  modes: typeof LOCAL_AI_MODES;
  tier: MemoryTier;
  llms: { name: string; label: string; tier: MemoryTier; bytes: number; params: number; activeParams: number; installed: boolean; withinTier: boolean }[];
  gate: { generatedAt: string | null; machine: string | null; baseline: "cloud" | "fixture"; bar: typeof LOCAL_AI_GATE.bar };
  features: FeatureRow[];
  fallbacks: { at: string; feature: string; reason: string; label: string; detail: string | null; tier: string | null }[];
  summary: { month: string; localRuns: number; cloudRuns: number; fallbacks: Record<string, number>; localShare: number; savedUsd: number };
  chain: CloudChain;
  providers: ProviderStatus[];
  spending: {
    limits: { total: number; daily: number | null; anthropic: number | null; openai: number | null; google: number | null };
    month: { total: number; byProvider: Record<string, number>; byFeature: Record<string, number>; byDay: { day: string; usd: number }[] };
    remaining: number;
    /** The team's spend from the relay (every Mac), or null when it can't be reached. */
    team: { spent: number; cap: number } | null;
  };
};

const monthStart = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();

function stateOf(route: Route, approved: boolean): FeatureRow["state"] {
  if (route.route === "local") return "local";
  return approved ? "approved" : "cloud";
}

export async function aiAdminView(o: { query: Query; models: LocalModelsService; relay: () => RelayBudget | null }): Promise<AiAdminView> {
  const { query } = o;
  const status = await o.models.readStatus(5_000);
  const tier = (status?.tier ?? "8gb") as MemoryTier;
  const mode = await readLocalAiMode(query);
  const paused = await o.models.pausedBecause();
  const within = new Set(o.models.llmsWithin(tier).map((m) => m.name));
  // The gate in force on this Mac: the shipped results with this Mac's own measurements and switches (model manager).
  const gate = o.models.catalog.gate(LOCAL_AI_GATE);
  const overrides = (await o.models.policy()).overrides;
  const llms = o.models.entries().filter((m) => m.kind === "llm").map((m) => ({
    name: m.name,
    label: m.label,
    tier: m.minTier as MemoryTier,
    bytes: modelBytes(m),
    params: m.params,
    activeParams: m.activeParams,
    installed: o.models.installed(m),
    withinTier: within.has(m.name),
  }));
  const installed = llms.filter((m) => m.installed && m.withinTier).map((m) => m.name);

  const features: FeatureRow[] = (Object.keys(LOCAL_FEATURES) as LocalAiFeature[]).map((feature) => {
    const g = gate.features[feature];
    const route = routeAi({ feature, mode, runtime: { tier, paused, installed, loaded: null }, gate, override: overrides[feature] ?? null });
    const models = Object.entries(g?.models ?? {}).map(([name, m]) => ({ name, score: m.score, passRate: m.passRate, firstTokenMs: m.firstTokenMs, totalMs: m.totalMs, memoryMb: m.memoryMb, bytes: m.bytes, approved: m.approved, why: m.why }));
    return {
      feature,
      label: AI_FEATURES[feature].label,
      kind: LOCAL_FEATURES[feature].kind,
      state: stateOf(route, models.some((m) => m.approved)),
      model: route.route === "local" ? route.model : null,
      why: route.route === "local" ? route.why : route.route === "cloud" ? route.detail : route.why,
      models,
    };
  });

  const since = monthStart();
  const rows = async <T>(sql: string, params: unknown[] = []) => {
    try {
      return (await query(sql, params)).rows as T[];
    } catch {
      return [] as T[];
    }
  };
  const fallbacks = (
    await rows<{ at: string; feature: string; reason: string; detail: string | null; tier: string | null }>(
      "select created_at::text as at, feature, reason, detail, tier from public.ai_route_events where kind = 'fallback' order by id desc limit 50",
    )
  ).map((f) => ({ ...f, label: FALLBACK_REASONS[f.reason as keyof typeof FALLBACK_REASONS] ?? f.reason }));
  const counts = await rows<{ kind: string; reason: string | null; n: number }>(
    "select kind, reason, count(*)::int as n from public.ai_route_events where created_at >= $1 and (kind = 'fallback' or (kind = 'local' and outcome = 'succeeded') or (kind = 'cloud_attempt' and outcome = 'succeeded')) group by 1, 2",
    [since],
  );
  const localRuns = counts.filter((c) => c.kind === "local").reduce((n, c) => n + c.n, 0);
  const cloudRuns = counts.filter((c) => c.kind === "cloud_attempt").reduce((n, c) => n + c.n, 0);
  const fb: Record<string, number> = {};
  for (const c of counts.filter((x) => x.kind === "fallback")) fb[c.reason ?? "other"] = (fb[c.reason ?? "other"] ?? 0) + c.n;

  // What the local runs would have cost on the first cloud provider in the chain, at its price for the feature's tier.
  const chain = parseCloudChain((await rows<{ value: unknown }>("select value from public.platform_settings where key = $1", [CLOUD_CHAIN_SETTING]))[0]?.value ?? null);
  const first = chain.order.find((p) => !chain.off.includes(p)) ?? "anthropic";
  const localUsage = await rows<{ feature: string; i: number; o: number }>(
    "select feature, coalesce(sum(input_tokens), 0)::int as i, coalesce(sum(output_tokens), 0)::int as o from public.ai_route_events where kind = 'local' and outcome = 'succeeded' and created_at >= $1 group by 1",
    [since],
  );
  const savedUsd = localUsage.reduce((n, u) => {
    const tierName = (AI_FEATURES as Record<string, { tier: "rewrite" | "analysis" }>)[u.feature]?.tier ?? "rewrite";
    return n + costOf(priceOf(first, DEFAULT_MODELS[first][tierName]), u.i, u.o);
  }, 0);

  const keys = new Set((await rows<{ provider: string }>("select distinct provider from public.platform_secrets where active")).map((r) => (r.provider === "google_ai" ? "google" : r.provider)));
  for (const r of await rows<{ provider: string }>("select distinct provider from public.connections where provider in ('ai_anthropic', 'ai_openai', 'ai_google') and status = 'connected'")) keys.add(r.provider.slice(3));
  const attempts = await rows<{ provider: string; outcome: string; reason: string | null; at: string; usd: number; n: number }>(
    `select provider, outcome, reason, max(created_at)::text as at, coalesce(sum(cost_usd), 0)::float8 as usd, count(*)::int as n
     from public.ai_route_events where kind = 'cloud_attempt' and provider is not null group by provider, outcome, reason`,
  );
  const monthAttempts = await rows<{ provider: string; feature: string; day: string; usd: number; n: number }>(
    `select provider, feature, to_char(created_at, 'YYYY-MM-DD') as day, coalesce(sum(cost_usd), 0)::float8 as usd, count(*)::int as n
     from public.ai_route_events where kind = 'cloud_attempt' and created_at >= $1 group by 1, 2, 3`,
    [since],
  );
  const provKey = (p: string): CloudProvider | null => (isCloudProvider(p) ? p : p === "gateway" ? "anthropic" : null);
  const providers: ProviderStatus[] = chain.order.map((p) => {
    const mine = attempts.filter((a) => provKey(a.provider) === p);
    const ok = mine.filter((a) => a.outcome === "succeeded").sort((a, b) => b.at.localeCompare(a.at))[0];
    const bad = mine.filter((a) => a.outcome === "failed").sort((a, b) => b.at.localeCompare(a.at))[0];
    const month = monthAttempts.filter((a) => provKey(a.provider) === p);
    return {
      provider: p,
      label: CLOUD_PROVIDERS.find((x) => x.provider === p)!.label,
      on: !chain.off.includes(p),
      keySet: keys.has(p),
      lastSuccess: ok?.at ?? null,
      lastFailure: bad ? { at: bad.at, reason: bad.reason } : null,
      monthRuns: month.reduce((n, a) => n + a.n, 0),
      monthUsd: Math.round(month.reduce((n, a) => n + a.usd, 0) * 1e4) / 1e4,
    };
  });

  const limits = await readSpendLimits(query);
  const total = monthAttempts.reduce((n, a) => n + a.usd, 0);
  const sum = (key: (a: (typeof monthAttempts)[number]) => string) => {
    const out: Record<string, number> = {};
    for (const a of monthAttempts) out[key(a)] = Math.round(((out[key(a)] ?? 0) + a.usd) * 1e4) / 1e4;
    return out;
  };
  let team: { spent: number; cap: number } | null = null;
  const relay = o.relay();
  if (relay) {
    const s = await relay.status().catch(() => null);
    const cloud = s?.find((b) => b.provider === "ai_cloud");
    if (cloud) team = { spent: cloud.spent, cap: cloud.cap };
  }
  const spent = team?.spent ?? total;
  const byDay = Object.entries(sum((a) => a.day)).map(([day, usd]) => ({ day, usd })).sort((a, b) => a.day.localeCompare(b.day));
  return {
    mode,
    modes: LOCAL_AI_MODES,
    tier,
    llms,
    gate: { generatedAt: LOCAL_AI_GATE.generatedAt, machine: LOCAL_AI_GATE.machine, baseline: "fixture", bar: LOCAL_AI_GATE.bar },
    features,
    fallbacks,
    summary: { month: since.slice(0, 7), localRuns, cloudRuns, fallbacks: fb, localShare: localRuns + cloudRuns ? localRuns / (localRuns + cloudRuns) : 0, savedUsd: Math.round(savedUsd * 1e4) / 1e4 },
    chain,
    providers,
    spending: {
      limits: { total: limits.total.cap, daily: limits.daily?.cap ?? null, anthropic: limits.anthropic?.cap ?? null, openai: limits.openai?.cap ?? null, google: limits.google?.cap ?? null },
      month: { total: Math.round(total * 1e4) / 1e4, byProvider: sum((a) => provKey(a.provider) ?? a.provider), byFeature: sum((a) => a.feature), byDay },
      remaining: Math.max(0, Math.round((limits.total.cap - spent) * 1e4) / 1e4),
      team,
    },
  };
}

/** Saves the mode, the chain and the spending limits (Owners and Admins; the caller checks). */
export async function saveAiSettings(query: Query, body: unknown, actor: string | null): Promise<void> {
  const b = (body ?? {}) as { mode?: unknown; chain?: unknown; limits?: Record<string, unknown> };
  const put = (key: string, value: unknown) =>
    query(
      `insert into public.platform_settings (key, value, updated_by) values ($1, $2::jsonb, $3)
       on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
      [key, JSON.stringify(value), actor],
    );
  if (b.mode !== undefined) {
    if (!isLocalAiMode(b.mode)) throw new Error("Choose Balanced, Faster or Higher quality.");
    await put(LOCAL_AI_SETTING, { mode: b.mode });
  }
  if (b.chain !== undefined) await put(CLOUD_CHAIN_SETTING, parseCloudChain(b.chain));
  if (b.limits) {
    for (const [k, setting] of Object.entries(CLOUD_SPEND_SETTINGS)) {
      if (!(k in b.limits)) continue;
      const v = b.limits[k];
      if (v === null || v === "") {
        if (k === "total") await put(setting, DEFAULT_CLOUD_MONTHLY_USD);
        else await query("delete from public.platform_settings where key = $1", [setting]);
        continue;
      }
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 100_000) throw new Error("Limits are dollars between 0 and 100,000.");
      await put(setting, Math.round(n * 100) / 100);
    }
  }
}
