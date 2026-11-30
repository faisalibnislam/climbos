import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { ApiError } from "./errors";
import { API_SCOPES, type Scope } from "./spec";

// Authenticates public API and MCP requests by workspace API key.
//
// The key from "Authorization: Bearer cos_..." is hashed (SHA-256) and looked
// up with authenticate_api_key(), which also counts the request. The database
// compares hashes through a unique index, so the raw key is never compared
// byte by byte and never stored.
// Every query afterwards uses the service-role client and is filtered to the
// key's workspace by the caller (lib/api/service.ts). Workspace ids sent by
// the client are never used.

export type ApiContext = {
  db: SupabaseClient;
  keyId: string;
  workspaceId: string;
  workspaceSlug: string;
  scopes: Scope[];
  rate: { limit: number; remaining: number; reset: number };
};

const KEY_FORMAT = /^cos_[0-9a-f]{64}$/;

export const hashApiKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

export function bearerKey(header: string | null): string | null {
  const m = header?.match(/^Bearer\s+(\S+)\s*$/i);
  const key = m?.[1];
  return key && KEY_FORMAT.test(key) ? key : null;
}

export function hasScope(ctx: Pick<ApiContext, "scopes">, scope: Scope): boolean {
  return ctx.scopes.includes(scope);
}

export function requireScope(ctx: Pick<ApiContext, "scopes">, scope: Scope): void {
  if (!hasScope(ctx, scope)) throw new ApiError(403, "insufficient_scope", `This key needs the "${scope}" scope.`);
}

type Resolved = { key_id: string; workspace_id: string; workspace_slug: string; scopes: string[]; rate_limit: number };
type Hit = { allowed: boolean; hits: number; max: number; reset_at: string };
type Authenticated = Resolved & { allowed: boolean; hits: number; max_hits: number; reset_at: string };

const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

/**
 * The key and this request's rate-limit hit, in one round trip
 * (authenticate_api_key, migration 20261130272000). Before that migration is
 * applied it falls back to resolve_api_key plus api_rate_limit_hit.
 */
async function resolveAndCount(db: SupabaseClient, hash: string): Promise<{ row: Resolved; hit: Hit | undefined } | null> {
  const one = await db.rpc("authenticate_api_key", { hash });
  if (!one.error) {
    const r = (one.data as Authenticated[] | null)?.[0];
    if (!r) return null;
    return { row: r, hit: { allowed: r.allowed, hits: r.hits, max: r.max_hits, reset_at: r.reset_at } };
  }
  if (!MISSING_FUNCTION.has(one.error.code ?? "")) throw new ApiError(503, "unavailable", "Couldn't check the API key. Try again shortly.");

  const { data, error } = await db.rpc("resolve_api_key", { hash });
  if (error) throw new ApiError(503, "unavailable", "Couldn't check the API key. Try again shortly.");
  const row = (data as Resolved[] | null)?.[0];
  if (!row) return null;
  const { data: hitRows, error: hitError } = await db.rpc("api_rate_limit_hit", { key: row.key_id });
  if (hitError) throw new ApiError(503, "unavailable", "Couldn't check the rate limit. Try again shortly.");
  return { row, hit: (hitRows as Hit[] | null)?.[0] };
}

/** Resolves the request's key and counts the request. Throws ApiError (401, 429, 503). */
export async function authenticate(request: Request): Promise<ApiContext> {
  const header = request.headers.get("authorization");
  if (!header) throw new ApiError(401, "unauthorized", "Send your API key as \"Authorization: Bearer cos_...\".");
  const key = bearerKey(header);
  if (!key) throw new ApiError(401, "unauthorized", "That API key isn't valid.");

  const db = createAdminClient();
  if (!db) throw new ApiError(503, "unavailable", "The API isn't configured on this server.");

  const found = await resolveAndCount(db, hashApiKey(key));
  if (!found) throw new ApiError(401, "unauthorized", "That API key isn't valid, was revoked or has expired.");
  const { row, hit } = found;
  const reset = hit ? Math.ceil(new Date(hit.reset_at).getTime() / 1000) : Math.ceil(Date.now() / 1000) + 60;
  const rate = { limit: hit?.max ?? row.rate_limit, remaining: Math.max(0, (hit?.max ?? 0) - (hit?.hits ?? 0)), reset };
  if (!hit?.allowed) {
    const err = new ApiError(429, "rate_limited", `This key may make ${rate.limit} requests a minute. Try again shortly.`);
    throw Object.assign(err, { rate });
  }

  const known = new Set<string>(API_SCOPES);
  return {
    db,
    keyId: row.key_id,
    workspaceId: row.workspace_id,
    workspaceSlug: row.workspace_slug,
    scopes: row.scopes.filter((s): s is Scope => known.has(s)),
    rate,
  };
}

export function rateHeaders(rate: ApiContext["rate"] | undefined): Record<string, string> {
  if (!rate) return {};
  const inSeconds = Math.max(0, rate.reset - Math.floor(Date.now() / 1000));
  return {
    "RateLimit-Limit": String(rate.limit),
    "RateLimit-Remaining": String(rate.remaining),
    "RateLimit-Reset": String(inSeconds),
  };
}
