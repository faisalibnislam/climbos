// The free public sources on the worker (plan stage 2c): their shared cache
// (public.worker_cache), their switches (platform settings, default on) and
// what each saw last time for a company (public.company_intent_checks).

import { mergeDnsTech, mergeGithubTech, SOURCE_IDS, SOURCE_SETTING, type DnsTool, type SourceCache, type SourceFlags, type SourceStates, type Tech } from "@climbos/leads";
import type { Database, Queryable } from "./db";
import { getCache, setCache } from "./store";

/** The sources' cache in public.worker_cache (shared by every workspace; the maintenance job prunes it). */
export function workerSourceCache(db: Database): SourceCache {
  return {
    get: <T>(key: string) => db.asService((q) => getCache<T>(q, key.slice(0, 500))),
    set: (key, value, ttlMs) => db.asService((q) => setCache(q, key.slice(0, 500), value, ttlMs)),
  };
}

/** Which sources are on: each platform setting that is false turns its source off (missing means on). */
export async function loadSourceFlags(q: Queryable): Promise<SourceFlags> {
  const keys = Object.values(SOURCE_SETTING);
  const rows = (await q.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key = any($1::text[])", [keys])).rows;
  const off = new Set(rows.filter((r) => r.value === false).map((r) => r.key));
  return Object.fromEntries(Object.entries(SOURCE_SETTING).map(([source, key]) => [source, !off.has(key)])) as SourceFlags;
}

/** What each source saw last time for a company. */
export async function loadSourceStates(q: Queryable, workspaceId: string, companyId: string): Promise<SourceStates> {
  const rows = (
    await q.query<{ detector: string; state: Record<string, unknown> }>(
      "select detector, state from public.company_intent_checks where company_id = $1 and workspace_id = $2 and detector = any($3::text[]) and error is null",
      [companyId, workspaceId, [...SOURCE_IDS]],
    )
  ).rows;
  return Object.fromEntries(rows.map((r) => [r.detector, r.state])) as SourceStates;
}

/** companies.tech with today's DNS tools in place of the last ones. */
export async function saveDnsTech(q: Queryable, workspaceId: string, companyId: string, tools: readonly DnsTool[]): Promise<void> {
  const row = (await q.query<{ tech: Tech[] | null }>("select tech from public.companies where id = $1 and workspace_id = $2", [companyId, workspaceId])).rows[0];
  if (!row) return;
  const tech = mergeDnsTech(Array.isArray(row.tech) ? row.tech : [], tools);
  await q.query("update public.companies set tech = $3::jsonb where id = $1 and workspace_id = $2", [companyId, workspaceId, JSON.stringify(tech)]);
}

/** companies.tech with today's GitHub languages in place of the last ones. */
export async function saveGithubTech(q: Queryable, workspaceId: string, companyId: string, languages: readonly Tech[]): Promise<void> {
  const row = (await q.query<{ tech: Tech[] | null }>("select tech from public.companies where id = $1 and workspace_id = $2", [companyId, workspaceId])).rows[0];
  if (!row) return;
  const tech = mergeGithubTech(Array.isArray(row.tech) ? row.tech : [], languages);
  await q.query("update public.companies set tech = $3::jsonb where id = $1 and workspace_id = $2", [companyId, workspaceId, JSON.stringify(tech)]);
}
