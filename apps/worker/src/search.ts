// The worker's side of the one web-search service (packages/leads/src/web-search.ts):
// the shared cache (public.web_search_cache), the meter (public.web_search_usage
// against the admin's web_search_monthly_cap) and the keys from the admin
// console. Every task that searches gets its service from searchFor().

import {
  createWebSearch,
  type CachedSearch,
  type SearchCache,
  type SearchKeys,
  type SearchMeter,
  type SearchPurpose,
  type WebSearchService,
} from "@climbos/leads";
import type { Database, Queryable } from "./db";
import { loadSearchKeys } from "./platform-keys";

/** Web searches a workspace may run each month unless the admin console says otherwise. */
export const DEFAULT_WEB_SEARCH_MONTHLY_CAP = 300;

/** The cache in the database, shared by every workspace (search results are public). */
export function dbSearchCache(db: Database): SearchCache {
  return {
    async get(key) {
      const row = await db.asService(
        async (q) => (await q.query<{ provider: string; kind: string; query: string; value: Record<string, unknown> }>("select provider, kind, query, value from public.web_search_cache where key = $1 and expires_at > now()", [key])).rows[0],
      );
      if (!row) return null;
      if (typeof row.value.pending === "string") return { pending: row.value.pending, provider: "dataforseo", kind: row.kind as "web" | "news" };
      return Array.isArray(row.value.results) ? ({ kind: row.kind, query: row.query, provider: row.provider, results: row.value.results } as CachedSearch) : null;
    },
    async set(key, value, ttlSeconds) {
      const body = "results" in value ? { results: value.results } : { pending: value.pending };
      await db.asService((q) =>
        q.query(
          `insert into public.web_search_cache (key, kind, query, provider, value, expires_at) values ($1, $2, left($3, 1000), $4, $5::jsonb, now() + make_interval(secs => $6))
           on conflict (key) do update set kind = excluded.kind, query = excluded.query, provider = excluded.provider, value = excluded.value, created_at = now(), expires_at = excluded.expires_at`,
          [key, value.kind, value.query, value.provider, JSON.stringify(body), ttlSeconds],
        ),
      );
    },
  };
}

/** Paid searches the workspace has left this month (the admin console's web_search_monthly_cap, default 300). */
export async function searchesLeft(q: Queryable, ws: string): Promise<number> {
  const r = (
    await q.query<{ cap: number; used: number }>(
      `select coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                        where s.key = 'web_search_monthly_cap' and jsonb_typeof(s.value) = 'number'), $2) as cap,
              (select count(*)::integer from public.web_search_usage u
                where u.workspace_id = $1 and u.created_at >= date_trunc('month', now())) as used`,
      [ws, DEFAULT_WEB_SEARCH_MONTHLY_CAP],
    )
  ).rows[0];
  return Math.max(0, (r?.cap ?? DEFAULT_WEB_SEARCH_MONTHLY_CAP) - (r?.used ?? 0));
}

/**
 * The meter for one workspace: each paid search is a web_search_usage row
 * (by purpose and provider). Null workspace: platform work (the Directory),
 * recorded but not capped here (its own budget is per job).
 */
export function dbSearchMeter(db: Database, workspaceId: string | null): SearchMeter {
  return {
    left: async () => (workspaceId ? db.asService((q) => searchesLeft(q, workspaceId)) : Number.MAX_SAFE_INTEGER),
    record: async (use) => {
      await db.asService((q) =>
        q.query("insert into public.web_search_usage (workspace_id, purpose, provider, kind, mode) values ($1, $2, $3, $4, $5)", [workspaceId, use.purpose, use.provider, use.kind, use.mode]),
      );
    },
  };
}

export type SearchFactory = (workspaceId: string | null) => Promise<WebSearchService>;

/** The search service for a workspace: keys from the admin console (else the environment), the shared cache, the workspace's meter. */
export function searchFor(db: Database, env: NodeJS.ProcessEnv = process.env, opts: { keys?: (q: Queryable) => Promise<SearchKeys>; fetch?: typeof fetch } = {}): SearchFactory {
  const cache = dbSearchCache(db);
  return async (workspaceId) => {
    const keys = await db.asService((q) => (opts.keys ?? ((x: Queryable) => loadSearchKeys(x, env)))(q));
    return createWebSearch({ keys, cache, meter: dbSearchMeter(db, workspaceId), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  };
}

/** A purpose's plain search function from a factory, for code that takes a WebSearch. */
export async function webSearchFn(factory: SearchFactory, workspaceId: string | null, purpose: SearchPurpose) {
  const s = await factory(workspaceId);
  return s.available ? s.forPurpose(purpose) : null;
}
