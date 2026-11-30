// Provider keys from the admin console (public.platform_secrets, sealed with
// CONNECTIONS_KEY), with the environment as the fallback. The Fly worker, the
// Mac app's engine and the web app's inline enrichment all read keys this way,
// so a key entered once in Admin › API keys works everywhere. Values are
// never logged.

import { parseDataForSeoKey, parseReacherKey, type ReacherConfig, type SearchKeys } from "@climbos/leads";
import type { Queryable } from "./db";
import { open, parseKey } from "./secrets";

/** The newest active key for a provider, opened; null when there is none (or it was sealed with another CONNECTIONS_KEY). */
export async function platformSecret(q: Queryable, provider: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const row = (
    await q.query<{ ciphertext: string }>(
      "select ciphertext from public.platform_secrets where active and provider = $1 order by coalesce(rotated_at, created_at) desc limit 1",
      [provider],
    )
  ).rows[0];
  const rawKey = env.CONNECTIONS_KEY?.trim();
  if (!row || !rawKey) return null;
  try {
    return open(row.ciphertext, parseKey(rawKey)).trim() || null;
  } catch {
    return null;
  }
}

/** Reacher's address and secret: the admin console's "reacher" key, else REACHER_URL / REACHER_SECRET. */
export async function loadReacherConfig(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<ReacherConfig | null> {
  const extra = {
    ...(env.REACHER_FROM_EMAIL?.trim() ? { fromEmail: env.REACHER_FROM_EMAIL.trim() } : {}),
    ...(env.REACHER_HELLO_NAME?.trim() ? { helloName: env.REACHER_HELLO_NAME.trim() } : {}),
  };
  const saved = parseReacherKey(await platformSecret(q, "reacher", env));
  if (saved) return { ...saved, ...extra };
  const url = env.REACHER_URL?.trim();
  if (!url) return null;
  const secret = env.REACHER_SECRET?.trim();
  return { baseUrl: url, ...(secret ? { secret } : {}), ...extra };
}

/** BetterContact's API key: the admin console's, else BETTERCONTACT_API_KEY. */
export async function loadBetterContactKey(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return (await platformSecret(q, "bettercontact", env)) ?? (env.BETTERCONTACT_API_KEY?.trim() || null);
}

/** Every web-search key there is (admin console first, then SERPER_API_KEY, BRAVE_SEARCH_API_KEY, DATAFORSEO_LOGIN/DATAFORSEO_PASSWORD). */
export async function loadSearchKeys(q: Queryable, env: NodeJS.ProcessEnv = process.env): Promise<SearchKeys> {
  const [serper, brave, dfs] = await Promise.all([platformSecret(q, "serper", env), platformSecret(q, "brave_search", env), platformSecret(q, "dataforseo", env)]);
  const envDfs = env.DATAFORSEO_LOGIN?.trim() && env.DATAFORSEO_PASSWORD?.trim() ? { login: env.DATAFORSEO_LOGIN.trim(), password: env.DATAFORSEO_PASSWORD.trim() } : null;
  return {
    serper: serper ?? (env.SERPER_API_KEY?.trim() || null),
    brave: brave ?? (env.BRAVE_SEARCH_API_KEY?.trim() || null),
    dataforseo: parseDataForSeoKey(dfs) ?? envDfs,
  };
}

/** A platform setting that's a whole number, else the fallback. */
export async function numberSetting(q: Queryable, key: string, fallback: number): Promise<number> {
  const r = (
    await q.query<{ n: number | null }>(
      "select (s.value #>> '{}')::numeric as n from public.platform_settings s where s.key = $1 and jsonb_typeof(s.value) = 'number'",
      [key],
    )
  ).rows[0];
  const n = Number(r?.n);
  return r && Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}
