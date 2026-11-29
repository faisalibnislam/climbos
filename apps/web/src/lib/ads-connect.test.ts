import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

beforeAll(() => {
  process.env.CONNECTIONS_KEY = Buffer.alloc(32, 9).toString("base64");
});

describe("ads OAuth state cookie", () => {
  it("round-trips for the same platform and state, within ten minutes", async () => {
    const { newAdsState, readAdsState } = await import("./ads-connect");
    const now = Date.now();
    const { state, cookie } = newAdsState("acme", "meta", now);
    expect(readAdsState(cookie, "meta", state, now + 60_000)).toEqual({ slug: "acme" });
    expect(readAdsState(cookie, "google", state, now)).toBeNull();
    expect(readAdsState(cookie, "meta", "other", now)).toBeNull();
    expect(readAdsState(cookie, "meta", state, now + 11 * 60_000)).toBeNull();
    expect(readAdsState(undefined, "meta", state, now)).toBeNull();
  });

  it("refuses a cookie whose payload was changed", async () => {
    const { newAdsState, readAdsState } = await import("./ads-connect");
    const { state, cookie } = newAdsState("acme", "google");
    const [, sig] = cookie.split(".");
    const forged = Buffer.from(JSON.stringify({ state, slug: "rival", platform: "google", exp: Date.now() + 60_000 })).toString("base64url");
    expect(readAdsState(`${forged}.${sig}`, "google", state)).toBeNull();
  });

  it("says what's configured", async () => {
    const { googleAdsConfigured, metaAdsConfigured, adsRedirectUri } = await import("./ads-connect");
    process.env.META_APP_ID = "1";
    process.env.META_APP_SECRET = "s";
    expect(metaAdsConfigured()).toBe(true);
    delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    expect(googleAdsConfigured()).toBe(false);
    expect(adsRedirectUri("https://climbos.app", "google")).toBe("https://climbos.app/api/connections/google-ads/callback");
  });
});
