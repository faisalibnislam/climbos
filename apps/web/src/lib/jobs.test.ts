import { afterEach, describe, expect, it, vi } from "vitest";
import { fundingSearchReady } from "./jobs";

describe("fundingSearchReady", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("needs the worker and a SEC contact on the web", () => {
    expect(fundingSearchReady({})).toBe(false);
    expect(fundingSearchReady({ WORKER_ENABLED: "true" })).toBe(false);
    expect(fundingSearchReady({ WORKER_ENABLED: "true", SEC_USER_AGENT: "climbOS ops@example.com" })).toBe(true);
  });

  it("is always ready in the Mac app, whose engine reads the contact from Admin › Data sources", () => {
    expect(fundingSearchReady({ NEXT_PUBLIC_CLIMBOS_DESKTOP: "1" })).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    expect(fundingSearchReady({})).toBe(true);
  });
});
