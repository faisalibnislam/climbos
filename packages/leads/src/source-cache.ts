// A small cache for the free public sources (DNS records, RSS feeds, the
// Wayback Machine, crt.sh): answers are public facts about a domain, shared by
// every workspace. The worker keeps them in public.worker_cache (pruned by the
// maintenance job); tests and the web app use the in-memory one.

export type SourceCache = {
  get: <T = unknown>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, ttlMs: number) => Promise<void>;
};

/** An in-memory cache (tests, one-off runs). */
export function memorySourceCache(now: () => number = Date.now): SourceCache & { size: () => number } {
  const store = new Map<string, { value: unknown; expires: number }>();
  return {
    async get<T>(key: string) {
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expires <= now()) {
        store.delete(key);
        return null;
      }
      return hit.value as T;
    },
    async set(key, value, ttlMs) {
      store.set(key, { value, expires: now() + Math.max(1, ttlMs) });
    },
    size: () => store.size,
  };
}

/**
 * The cached answer for `key`, else `load()` saved for `ttlMs` (or what
 * `ttlFor` says for that answer, e.g. a shorter time for a failure). A broken
 * cache never breaks the lookup.
 */
export async function cachedLookup<T>(cache: SourceCache | null | undefined, key: string, ttlMs: number, load: () => Promise<T>, ttlFor?: (value: T) => number): Promise<{ value: T; cached: boolean }> {
  if (cache) {
    try {
      const hit = await cache.get<T>(key);
      if (hit !== null && hit !== undefined) return { value: hit, cached: true };
    } catch {
      // A cache that can't be read is skipped.
    }
  }
  const value = await load();
  if (cache) {
    const ttl = ttlFor ? ttlFor(value) : ttlMs;
    if (ttl > 0) await cache.set(key, value, ttl).catch(() => undefined);
  }
  return { value, cached: false };
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** "acme.com" from "https://www.Acme.com/x" or "acme.com". */
export function bareDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  try {
    const host = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "").replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Waits `ms`, rejecting with `message` if `p` takes longer. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms));
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
