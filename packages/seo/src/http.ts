// Copyright (c) 2026 the Climbos authors. Licensed under AGPL-3.0-or-later.
//
// One guarded request path for the whole audit: every hop is checked against
// the SSRF policy, redirects are followed by hand so chains and loops are
// visible, and every request stops at its own timeout or the audit deadline.

import { isCrawlableUrl, type HostCheck } from "./url-policy";

export const DEFAULT_USER_AGENT = "ClimbosBot/1.0 (+https://climbos.app/bot)";
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_REDIRECT_HOPS = 10;

export type Fetcher = {
  fetchImpl: typeof fetch;
  userAgent: string;
  hostCheck: HostCheck | null;
  /** Aborts when the audit's time budget runs out. */
  deadline: AbortSignal;
  requestTimeoutMs: number;
};

export type FetchOutcome = {
  /** Final non-redirect response (body unread), or null when none was reached. */
  response: Response | null;
  /** Every URL requested, in order: [start, ...redirect targets]. */
  hops: string[];
  /** Status of each hop (0 when it failed). */
  statuses: number[];
  loop: boolean;
  tooManyRedirects: boolean;
  /** A hop pointed somewhere the SSRF policy refuses. */
  refused: boolean;
  /** Network error, timeout or abort message. */
  error: string | null;
  /** True when the audit deadline (not the request timeout) cut it short. */
  deadlineHit: boolean;
  /** Time from the first request to the final response headers. */
  elapsedMs: number;
};

export async function isAllowedTarget(
  f: Fetcher,
  url: string,
): Promise<boolean> {
  if (!isCrawlableUrl(url)) return false;
  if (!f.hostCheck) return true;
  return f.hostCheck(new URL(url).hostname);
}

/**
 * GET `url`, following redirects by hand (at most MAX_REDIRECT_HOPS).
 * `accept` is sent as the Accept header.
 */
export async function fetchManual(
  f: Fetcher,
  url: string,
  accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
): Promise<FetchOutcome> {
  const started = performance.now();
  const out: FetchOutcome = {
    response: null,
    hops: [],
    statuses: [],
    loop: false,
    tooManyRedirects: false,
    refused: false,
    error: null,
    deadlineHit: false,
    elapsedMs: 0,
  };
  const seen = new Set<string>();
  let current = url;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (seen.has(current)) {
      out.loop = true;
      out.hops.push(current);
      break;
    }
    seen.add(current);
    out.hops.push(current);

    if (!(await isAllowedTarget(f, current))) {
      out.refused = true;
      out.statuses.push(0);
      break;
    }
    if (f.deadline.aborted) {
      out.deadlineHit = true;
      out.error = "time budget used up";
      out.statuses.push(0);
      break;
    }

    let response: Response;
    try {
      response = await f.fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": f.userAgent,
          accept,
          "accept-language": "en;q=0.9,*;q=0.5",
        },
        signal: AbortSignal.any([
          AbortSignal.timeout(f.requestTimeoutMs),
          f.deadline,
        ]),
      });
    } catch (error) {
      out.statuses.push(0);
      out.deadlineHit = f.deadline.aborted;
      out.error =
        error instanceof Error
          ? error.name === "TimeoutError"
            ? "timed out"
            : error.message
          : String(error);
      break;
    }

    out.statuses.push(response.status);
    if (response.status < 300 || response.status >= 400) {
      out.response = response;
      break;
    }
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location) {
      // A redirect status with nowhere to go: treat it as the final answer.
      out.response = new Response(null, {
        status: response.status,
        headers: response.headers,
      });
      break;
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      out.error = "bad redirect location";
      break;
    }
    next.hash = "";
    current = next.toString();
    if (hop === MAX_REDIRECT_HOPS) out.tooManyRedirects = true;
  }

  out.elapsedMs = Math.round(performance.now() - started);
  return out;
}
