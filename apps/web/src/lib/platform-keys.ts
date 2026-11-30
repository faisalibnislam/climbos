import "server-only";
// Provider keys from the admin console for the web app's own server code
// (inline enrichment), read like the worker reads them
// (apps/worker/src/platform-keys.ts): the newest active key in
// platform_secrets through the service role, else the environment. Keys are
// opened only on the server and never returned to the browser.
//
// Also the web app's side of the one web-search service: the shared cache
// (web_search_cache) and the workspace's meter (web_search_usage).

import {
  createWebSearch,
  parseDataForSeoKey,
  parseReacherKey,
  type CachedSearch,
  type ReacherConfig,
  type SearchCache,
  type SearchKeys,
  type SearchMeter,
  type WebSearchService,
} from "@climbos/leads";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open } from "@/lib/secrets";
import { createAdminClient } from "@/lib/supabase/admin";

const DEFAULT_WEB_SEARCH_MONTHLY_CAP = 300;

/** The newest active key for a provider, opened; null when there is none. */
export async function platformKey(provider: string, admin: SupabaseClient | null = createAdminClient()): Promise<string | null> {
  if (!admin) return null;
  const { data } = await admin.from("platform_secrets").select("ciphertext, created_at, rotated_at").eq("provider", provider).eq("active", true).limit(10);
  const newest = (data ?? []).sort((a, b) => Date.parse(b.rotated_at ?? b.created_at) - Date.parse(a.rotated_at ?? a.created_at))[0];
  if (!newest) return null;
  try {
    return open(newest.ciphertext as string).trim() || null;
  } catch {
    return null;
  }
}

export async function companiesHouseKey(admin = createAdminClient()): Promise<string | null> {
  return (await platformKey("companies_house", admin)) ?? (process.env.COMPANIES_HOUSE_API_KEY?.trim() || null);
}

export async function reacherConfig(admin = createAdminClient()): Promise<ReacherConfig | null> {
  const extra = {
    ...(process.env.REACHER_FROM_EMAIL?.trim() ? { fromEmail: process.env.REACHER_FROM_EMAIL.trim() } : {}),
    ...(process.env.REACHER_HELLO_NAME?.trim() ? { helloName: process.env.REACHER_HELLO_NAME.trim() } : {}),
  };
  const saved = parseReacherKey(await platformKey("reacher", admin));
  if (saved) return { ...saved, ...extra };
  const url = process.env.REACHER_URL?.trim();
  if (!url) return null;
  const secret = process.env.REACHER_SECRET?.trim();
  return { baseUrl: url, ...(secret ? { secret } : {}), ...extra };
}

export async function searchKeys(admin = createAdminClient()): Promise<SearchKeys> {
  const [serper, brave, dfs] = await Promise.all([platformKey("serper", admin), platformKey("brave_search", admin), platformKey("dataforseo", admin)]);
  const env = process.env;
  const envDfs = env.DATAFORSEO_LOGIN?.trim() && env.DATAFORSEO_PASSWORD?.trim() ? { login: env.DATAFORSEO_LOGIN.trim(), password: env.DATAFORSEO_PASSWORD.trim() } : null;
  return { serper: serper ?? (env.SERPER_API_KEY?.trim() || null), brave: brave ?? (env.BRAVE_SEARCH_API_KEY?.trim() || null), dataforseo: parseDataForSeoKey(dfs) ?? envDfs };
}

function adminCache(admin: SupabaseClient): SearchCache {
  return {
    async get(key) {
      const { data } = await admin.from("web_search_cache").select("provider, kind, query, value").eq("key", key).gt("expires_at", new Date().toISOString()).maybeSingle();
      if (!data) return null;
      const value = data.value as { results?: unknown[]; pending?: string };
      if (typeof value.pending === "string") return { pending: value.pending, provider: "dataforseo", kind: data.kind as "web" | "news" };
      return Array.isArray(value.results) ? ({ kind: data.kind, query: data.query, provider: data.provider, results: value.results } as CachedSearch) : null;
    },
    async set(key, value, ttlSeconds) {
      await admin.from("web_search_cache").upsert({
        key,
        kind: value.kind,
        query: value.query.slice(0, 1000),
        provider: value.provider,
        value: "results" in value ? { results: value.results } : { pending: value.pending },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      });
    },
  };
}

function adminMeter(admin: SupabaseClient, workspaceId: string): SearchMeter {
  return {
    async left() {
      const { data } = await admin.rpc("web_search_usage_month", { ws: workspaceId });
      const u = (data ?? {}) as { cap?: number; used?: number };
      return Math.max(0, (u.cap ?? DEFAULT_WEB_SEARCH_MONTHLY_CAP) - (u.used ?? 0));
    },
    async record(use) {
      await admin.from("web_search_usage").insert({ workspace_id: workspaceId, purpose: use.purpose, provider: use.provider, kind: use.kind, mode: use.mode });
    },
  };
}

/** The search service for a workspace's inline enrichment (null without the service key). */
export async function webSearchService(workspaceId: string): Promise<WebSearchService | null> {
  const admin = createAdminClient();
  if (!admin) return null;
  return createWebSearch({ keys: await searchKeys(admin), cache: adminCache(admin), meter: adminMeter(admin, workspaceId) });
}
