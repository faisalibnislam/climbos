// The HTTP surface both ad clients use. fetch is always injected, so tests
// use a fake and no code path reaches a real ad account by accident.

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<FetchResponse>;

export type AdPlatform = "meta" | "google";

/** An error answer from an ad platform. `message` is safe to show; it never includes tokens. */
export class AdsApiError extends Error {
  override name = "AdsApiError";
  constructor(
    message: string,
    readonly platform: AdPlatform,
    readonly status: number,
    /** The platform's own error code, when it gives one. */
    readonly code?: string | number,
    /** True when retrying later may work (rate limits, outages). */
    readonly retryable = false,
  ) {
    super(message);
  }
}

export async function readJson(res: FetchResponse): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A fake fetch for dry runs: records every call and answers with made-up ids,
 * so the exact requests a launch would send can be shown without sending them.
 */
export function recordingFetch(): { fetch: FetchLike; calls: { method: string; url: string; body: unknown }[] } {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let n = 0;
  const fetch: FetchLike = async (url, init) => {
    n += 1;
    const raw = init?.body;
    let body: unknown = raw;
    if (typeof raw === "string") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = Object.fromEntries(new URLSearchParams(raw));
      }
    }
    // Never record credentials.
    if (isObject(body)) delete body.access_token;
    calls.push({ method: init?.method ?? "GET", url: url.replace(/access_token=[^&]+/, "access_token=REDACTED"), body });
    const id = `dryrun_${n}`;
    const answer = url.includes("googleads.googleapis.com")
      ? { results: [{ resourceName: `customers/0/dryRun/${id}` }] }
      : { id, data: [], success: true };
    const text = JSON.stringify(answer);
    return { ok: true, status: 200, json: async () => answer, text: async () => text };
  };
  return { fetch, calls };
}
