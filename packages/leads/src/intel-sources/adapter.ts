// One adapter shape for the step 2 intelligence sources (docs/intelligence-plan.md,
// "Providers"): each source says who it is, whether it needs a key, its rate
// limit, how it retries, what it costs, its terms and the attribution to show,
// and every request it makes goes through one client that keeps to the rate
// limit, retries what is worth retrying and counts usage.
//
// The client never invents an answer: a request that still fails after its
// retries throws SourceError, and callers record the failure and try again on
// the next run.

import { safeFetch, type FetchLike, type SafeResponse } from "../http";

export type SourceAdapterInfo = {
  /** Stable id, also used as company_signals.source where the source writes signals. */
  id: string;
  name: string;
  homepage: string;
  /** "none", or the admin key slot (platform_secrets provider) it needs. */
  auth: { kind: "none" } | { kind: "key"; provider: string };
  /** Requests allowed per window, and the plain-language limit as published. */
  rateLimit: { requests: number; perMs: number; published: string };
  retry: { attempts: number; baseMs: number; maxWaitMs: number };
  cost: string;
  /** What the terms allow, as read on `checked`. */
  terms: string;
  /** The line shown wherever the data appears. */
  attribution: string;
  checked: string;
};

export type SourceUsage = { requests: number; retries: number; failures: number; rateLimited: number };

export class SourceError extends Error {
  override name = "SourceError";
  constructor(
    message: string,
    readonly status: number | null = null,
    /** True when the source asked us to slow down or refused us: the run stops asking it. */
    readonly refused = false,
  ) {
    super(message);
  }
}

export type SourceClientDeps = {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type SourceRequest = {
  url: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  accept?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  /** Statuses that are an answer, not a failure (404 "no such filer"). */
  okStatuses?: number[];
};

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * An error message with every address cut to its origin and path. A fetch error can quote the
 * URL ("Too many redirects from ..."), and SAM.gov's key is a query parameter: the message goes to
 * intel_source_status.last_error (Admin › Data sources, synced to every Mac) and the log.
 */
export const withoutQueries = (message: string): string =>
  message.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (u) => {
    try {
      const url = new URL(u);
      return `${url.origin}${url.pathname}`;
    } catch {
      return "(an address)";
    }
  });

/** Seconds or an HTTP date from Retry-After, as milliseconds (null when absent or unreadable). */
export function retryAfterMs(value: string | undefined, now: number): number | null {
  if (!value) return null;
  const s = value.trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const at = Date.parse(s);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export type SourceClient = {
  info: SourceAdapterInfo;
  usage: () => SourceUsage;
  request: (req: SourceRequest) => Promise<SafeResponse>;
  json: <T = unknown>(req: SourceRequest) => Promise<{ status: number; body: T | null; response: SafeResponse }>;
};

/**
 * A client for one source: requests are spaced so the published rate limit
 * is never passed (one at a time, at least perMs/requests apart), 429 and 5xx
 * answers are retried with growing waits (honouring Retry-After, capped at
 * retry.maxWaitMs), and usage is counted.
 */
export function sourceClient(info: SourceAdapterInfo, deps: SourceClientDeps = {}): SourceClient {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const gap = Math.ceil(info.rateLimit.perMs / Math.max(1, info.rateLimit.requests));
  const usage: SourceUsage = { requests: 0, retries: 0, failures: 0, rateLimited: 0 };
  let next = 0;
  let chain: Promise<unknown> = Promise.resolve();

  const slot = async () => {
    const t = now();
    const wait = Math.max(0, next - t);
    next = Math.max(t, next) + gap;
    if (wait) await sleep(wait);
  };

  const once = async (req: SourceRequest): Promise<SafeResponse> => {
    let attempt = 0;
    for (;;) {
      await slot();
      usage.requests += 1;
      let res: SafeResponse;
      try {
        res = await safeFetch(req.url, {
          fetch: deps.fetch,
          method: req.method ?? "GET",
          body: req.body,
          contentType: req.contentType,
          accept: req.accept ?? "application/json",
          headers: req.headers,
          userAgent: req.userAgent,
          timeoutMs: req.timeoutMs ?? 30_000,
          maxBytes: req.maxBytes ?? 8_000_000,
          trustedEndpoint: true,
        });
      } catch (e) {
        if (attempt + 1 < info.retry.attempts) {
          usage.retries += 1;
          await sleep(Math.min(info.retry.maxWaitMs, info.retry.baseMs * 2 ** attempt));
          attempt += 1;
          continue;
        }
        usage.failures += 1;
        throw new SourceError(`${info.name} didn't answer (${e instanceof Error ? withoutQueries(e.message).slice(0, 120) : "network error"}).`);
      }
      if (res.status === 429) usage.rateLimited += 1;
      if (RETRY_STATUS.has(res.status) && attempt + 1 < info.retry.attempts) {
        const asked = retryAfterMs(res.headers["retry-after"], now());
        // A Retry-After longer than we will wait means "not now": stop instead of sleeping for minutes.
        if (asked !== null && asked > info.retry.maxWaitMs) {
          usage.failures += 1;
          throw new SourceError(`${info.name} asked us to slow down (${res.status}).`, res.status, true);
        }
        usage.retries += 1;
        await sleep(asked ?? Math.min(info.retry.maxWaitMs, info.retry.baseMs * 2 ** attempt));
        attempt += 1;
        continue;
      }
      if (res.status === 429) {
        usage.failures += 1;
        throw new SourceError(`${info.name} asked us to slow down (429).`, 429, true);
      }
      if (res.status === 401 || res.status === 403) {
        usage.failures += 1;
        throw new SourceError(`${info.name} refused the request (${res.status}).`, res.status, true);
      }
      if (res.status >= 400 && !(req.okStatuses ?? []).includes(res.status)) {
        usage.failures += 1;
        throw new SourceError(`${info.name} answered ${res.status}.`, res.status, res.status >= 500);
      }
      return res;
    }
  };

  const request = (req: SourceRequest) => {
    // One request at a time per source, so the spacing holds across callers.
    const p = chain.then(() => once(req));
    chain = p.catch(() => undefined);
    return p;
  };

  return {
    info,
    usage: () => ({ ...usage }),
    request,
    async json<T>(req: SourceRequest) {
      const response = await request(req);
      if (response.status >= 400) return { status: response.status, body: null, response };
      try {
        return { status: response.status, body: JSON.parse(response.body) as T, response };
      } catch {
        throw new SourceError(`${info.name} sent an answer that isn't JSON.`, response.status);
      }
    },
  };
}
