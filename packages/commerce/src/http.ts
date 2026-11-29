// Shared HTTP for the read-only commerce connectors: JSON requests with
// retries on rate limits and server errors. Credentials travel only in the
// headers the caller passes; error messages never include them.

import type { HttpOptions } from "./types";

export class CommerceApiError extends Error {
  override name = "CommerceApiError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const MAX_BACKOFF_MS = 30_000;

/** Wait in ms from a Retry-After header (seconds or an HTTP date), else null. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Exponential backoff: 1s, 2s, 4s ... capped at 30s. */
export const backoffMs = (attempt: number) => Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);

export type JsonResponse<T> = { body: T; headers: Headers };

/**
 * Send a request and parse JSON. Retries 429 and 5xx up to maxRetries times,
 * waiting Retry-After when given, else exponential backoff. Other errors throw
 * a CommerceApiError with the status and the first 300 characters of the body.
 */
export async function requestJson<T>(
  url: string,
  init: RequestInit,
  opts: HttpOptions & { label: string },
): Promise<JsonResponse<T>> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const maxRetries = opts.maxRetries ?? 5;
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, init);
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= maxRetries) {
        throw new CommerceApiError(`${opts.label}: HTTP ${res.status} after ${attempt + 1} attempts`, res.status);
      }
      await res.text().catch(() => "");
      await sleep(retryAfterMs(res.headers.get("retry-after")) ?? backoffMs(attempt));
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CommerceApiError(`${opts.label}: HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    try {
      return { body: JSON.parse(text) as T, headers: res.headers };
    } catch {
      throw new CommerceApiError(`${opts.label}: response was not JSON`, res.status);
    }
  }
}

/** Parse a decimal string or number; null for missing or invalid values. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Round away floating-point noise (4 decimal places). */
export const round = (n: number, places = 4) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
