// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Whether one link works: its final HTTP status after redirects, through the
// SSRF-checked fetch. Private and internal addresses are never contacted.

import { DEFAULT_USER_AGENT } from "./http";
import { pinnedFetch } from "./pinned-fetch";
import { isCrawlableUrl, isPublicAddress } from "./url-policy";

const MAX_HOPS = 5;

export type LinkCheckOptions = { fetch?: typeof fetch; timeoutMs?: number; userAgent?: string };

let shared: typeof fetch | null = null;

/** The link's final status, or 0 when it isn't public or doesn't answer. */
export async function checkLinkStatus(url: string, opts: LinkCheckOptions = {}): Promise<number> {
  const fetchImpl = opts.fetch ?? (shared ??= pinnedFetch(isPublicAddress));
  let current = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!isCrawlableUrl(current)) return 0;
    let res: Response;
    try {
      const init = { redirect: "manual" as const, headers: { "user-agent": opts.userAgent ?? DEFAULT_USER_AGENT, accept: "text/html,*/*" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) };
      res = await fetchImpl(current, { ...init, method: "HEAD" });
      if (res.status === 405 || res.status === 501) res = await fetchImpl(current, { ...init, method: "GET" });
    } catch {
      return 0;
    }
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      try {
        current = new URL(location, current).toString();
      } catch {
        return 0;
      }
      continue;
    }
    return res.status;
  }
  return 0;
}
