import { describe, expect, it } from "vitest";
import { PAGESPEED_TIMEOUT_MS, pageSpeed } from "./pagespeed";

// A PageSpeed API that never answers until the request is aborted.
function hangingFetch(seen: { signal?: AbortSignal | null }) {
  return ((_url: string, init?: RequestInit) => {
    seen.signal = init?.signal;
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
    });
  }) as unknown as typeof fetch;
}

describe("pageSpeed time limit", () => {
  it("gives up after timeoutMs, so an inline audit can't outlive its function", async () => {
    const seen: { signal?: AbortSignal | null } = {};
    const started = Date.now();
    await expect(pageSpeed("https://example.com/", { fetch: hangingFetch(seen), timeoutMs: 40 })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(seen.signal?.aborted).toBe(true);
  });

  it("keeps the long default for the worker", () => {
    expect(PAGESPEED_TIMEOUT_MS).toBe(90_000);
  });
});
