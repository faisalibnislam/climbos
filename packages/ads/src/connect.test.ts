import { describe, expect, it } from "vitest";
import {
  googleAdsAuthorizeUrl,
  googleDiscoverCustomers,
  googleExchangeCode,
  googleRevoke,
  metaAppSecretProof,
  metaAuthorizeUrl,
  metaDiscover,
  metaExchangeCode,
  metaRevoke,
  metaSpendCap,
  type FetchLike,
} from "./index";

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function fakeFetch(answer: (call: Call) => { status?: number; body: unknown }): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ?? "" };
    calls.push(call);
    const a = answer(call);
    const status = a.status ?? 200;
    const text = JSON.stringify(a.body);
    return { ok: status < 400, status, json: async () => a.body, text: async () => text };
  };
  return { fetch, calls };
}

describe("Meta connect", () => {
  it("builds the login dialog with a Login for Business configuration or scopes", () => {
    const withConfig = new URL(metaAuthorizeUrl({ appId: "1", redirectUri: "https://x.test/cb", state: "s", configId: "cfg" }));
    expect(withConfig.origin + withConfig.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(withConfig.searchParams.get("config_id")).toBe("cfg");
    expect(withConfig.searchParams.has("scope")).toBe(false);
    expect(withConfig.searchParams.get("response_type")).toBe("code");
    const withScope = new URL(metaAuthorizeUrl({ appId: "1", redirectUri: "https://x.test/cb", state: "s" }));
    expect(withScope.searchParams.get("scope")).toContain("ads_management");
  });

  it("computes appsecret_proof as hex HMAC-SHA256", async () => {
    expect(await metaAppSecretProof("tok", "secret")).toBe("f0c099f5e1c2eaf7ec38d2ecff522ea9fe584937e6f681b12734af2b1fe25e2c");
  });

  it("exchanges the code and lists ad accounts, pixels, Instagram accounts and Pages", async () => {
    const ex = fakeFetch(() => ({ body: { access_token: "long", token_type: "bearer", expires_in: 5183944 } }));
    const t = await metaExchangeCode({ fetch: ex.fetch, appId: "1", appSecret: "sec", redirectUri: "https://x.test/cb", code: "c" });
    expect(t.accessToken).toBe("long");
    expect(t.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * 86400_000);
    const q = new URL(ex.calls[0]!.url).searchParams;
    expect(ex.calls[0]!.url).toContain("https://graph.facebook.com/v27.0/oauth/access_token");
    expect([q.get("client_id"), q.get("code"), q.get("redirect_uri")]).toEqual(["1", "c", "https://x.test/cb"]);

    const d = fakeFetch((c) => {
      const u = new URL(c.url);
      if (u.pathname.endsWith("/me")) return { body: { id: "42", name: "Sam" } };
      if (u.pathname.endsWith("/me/adaccounts"))
        return u.searchParams.has("after")
          ? { body: { data: [{ account_id: "222222", name: "Second", currency: "usd", timezone_name: "America/New_York", account_status: 2 }] } }
          : { body: { data: [{ account_id: "111111", name: "Main", currency: "GBP", timezone_name: "Europe/London", account_status: 1 }], paging: { next: "https://graph.facebook.com/v27.0/me/adaccounts?after=x" } } };
      if (u.pathname.endsWith("/me/accounts")) return { body: { data: [{ id: "900001", name: "Acme Page" }] } };
      if (u.pathname.endsWith("/act_111111/adspixels")) return { body: { data: [{ id: "700001", name: "Pixel" }] } };
      if (u.pathname.endsWith("/act_111111/instagram_accounts")) return { body: { data: [{ id: "800001", username: "acme" }] } };
      return { status: 400, body: { error: { message: "nope", code: 100 } } };
    });
    const found = await metaDiscover({ fetch: d.fetch, accessToken: "long", appSecretProof: "proof" });
    expect(found.user).toEqual({ id: "42", name: "Sam" });
    expect(found.pages).toEqual([{ id: "900001", name: "Acme Page" }]);
    expect(found.adAccounts).toEqual([
      { id: "111111", name: "Main", currency: "GBP", timeZone: "Europe/London", status: 1, pixels: [{ id: "700001", name: "Pixel" }], instagramAccounts: [{ id: "800001", username: "acme" }] },
      { id: "222222", name: "Second", currency: "USD", timeZone: "America/New_York", status: 2, pixels: [], instagramAccounts: [] },
    ]);
    for (const c of d.calls) {
      expect(new URL(c.url).searchParams.get("access_token")).toBe("long");
      expect(new URL(c.url).searchParams.get("appsecret_proof")).toBe("proof");
    }
  });

  it("revokes with DELETE /me/permissions and surfaces Meta errors", async () => {
    const ok = fakeFetch(() => ({ body: { success: true } }));
    await metaRevoke({ fetch: ok.fetch, accessToken: "t" });
    expect(ok.calls[0]!.method).toBe("DELETE");
    expect(ok.calls[0]!.url).toContain("/v27.0/me/permissions");
    const bad = fakeFetch(() => ({ status: 400, body: { error: { message: "Invalid code", code: 100 } } }));
    await expect(metaExchangeCode({ fetch: bad.fetch, appId: "1", appSecret: "s", redirectUri: "r", code: "c" })).rejects.toThrow("Invalid code");
  });

  it("only sends a campaign spend cap Meta will accept", () => {
    expect(metaSpendCap(30000, "GBP")).toBe(30000);
    expect(metaSpendCap(5000, "USD")).toBeUndefined();
    expect(metaSpendCap(12000, "AUD")).toBeUndefined();
  });
});

describe("Google Ads connect", () => {
  it("asks for the AdWords scope with offline access", () => {
    const u = new URL(googleAdsAuthorizeUrl({ clientId: "cid", redirectUri: "https://x.test/cb", state: "s" }));
    expect(u.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/adwords");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
  });

  it("exchanges the code for a refresh token", async () => {
    const f = fakeFetch(() => ({ body: { access_token: "a", refresh_token: "r", scope: "https://www.googleapis.com/auth/adwords openid" } }));
    const t = await googleExchangeCode({ fetch: f.fetch, clientId: "c", clientSecret: "s", redirectUri: "https://x.test/cb", code: "code" });
    expect(t).toMatchObject({ accessToken: "a", refreshToken: "r", scopes: ["https://www.googleapis.com/auth/adwords", "openid"] });
    expect(f.calls[0]!.body).toContain("grant_type=authorization_code");
  });

  it("lists accessible customers and client accounts under managers", async () => {
    const f = fakeFetch((c) => {
      if (c.url.endsWith("customers:listAccessibleCustomers")) return { body: { resourceNames: ["customers/1111111111", "customers/2222222222", "customers/3333333333"] } };
      const id = c.url.split("/customers/")[1]!.split("/")[0];
      if (id === "1111111111")
        return { body: { results: [{ customerClient: { clientCustomer: "customers/1111111111", descriptiveName: "Shop", currencyCode: "GBP", timeZone: "Europe/London", manager: false, level: "0" } }] } };
      if (id === "2222222222")
        return {
          body: {
            results: [
              { customerClient: { clientCustomer: "customers/2222222222", descriptiveName: "Agency MCC", manager: true, level: "0" } },
              { customerClient: { clientCustomer: "customers/4444444444", descriptiveName: "Client", currencyCode: "USD", timeZone: "America/Chicago", manager: false, level: "1" } },
              { customerClient: { clientCustomer: "customers/1111111111", descriptiveName: "Shop", currencyCode: "GBP", timeZone: "Europe/London", manager: false, level: "1" } },
            ],
          },
        };
      return { status: 403, body: { error: { status: "PERMISSION_DENIED", message: "cancelled" } } };
    });
    const found = await googleDiscoverCustomers({ fetch: f.fetch, accessToken: "a", developerToken: "dev" });
    expect(found).toEqual([
      { id: "1111111111", name: "Shop", currency: "GBP", timeZone: "Europe/London", loginCustomerId: "", testAccount: false },
      { id: "4444444444", name: "Client", currency: "USD", timeZone: "America/Chicago", loginCustomerId: "2222222222", testAccount: false },
    ]);
    expect(f.calls[0]!.method).toBe("GET");
    expect(f.calls[0]!.url).toBe("https://googleads.googleapis.com/v26/customers:listAccessibleCustomers");
    expect(f.calls[0]!.headers["developer-token"]).toBe("dev");
    expect(f.calls[2]!.headers["login-customer-id"]).toBe("2222222222");
  });

  it("revokes, treating an already-dead token as done", async () => {
    const f = fakeFetch(() => ({ status: 400, body: { error: "invalid_token" } }));
    await googleRevoke({ fetch: f.fetch, token: "r" });
    expect(f.calls[0]!.body).toBe("token=r");
  });
});
