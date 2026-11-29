import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  normalizeShopDomain,
  normalizeWooSiteUrl,
  parseWooCallback,
  shopifyAuthorizeUrl,
  shopifyExchangeCode,
  shopifyNeedsRefresh,
  shopifyRefresh,
  stripeAuthorizeUrl,
  stripeExchangeCode,
  verifyShopifyQueryHmac,
  verifyShopifyWebhook,
  verifyStripeSignature,
  wooAuthorizeUrl,
} from "./oauth";

const SECRET = "shpss_test_secret";

function fake(json: unknown, status = 200) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

describe("Shopify OAuth", () => {
  it("accepts only myshopify.com shops", () => {
    expect(normalizeShopDomain("Acme")).toBe("acme.myshopify.com");
    expect(normalizeShopDomain("https://acme-2.myshopify.com/admin/orders")).toBe("acme-2.myshopify.com");
    expect(normalizeShopDomain("acme.myshopify.com.evil.example")).toBeNull();
    expect(normalizeShopDomain("evil.example")).toBeNull();
    expect(normalizeShopDomain("-acme")).toBeNull();
    expect(normalizeShopDomain("")).toBeNull();
  });

  it("builds the authorize link with read scopes and the state", () => {
    const url = new URL(shopifyAuthorizeUrl({ shop: "acme.myshopify.com", clientId: "key", redirectUri: "https://climbos.app/cb", state: "s1" }));
    expect(url.origin + url.pathname).toBe("https://acme.myshopify.com/admin/oauth/authorize");
    expect(url.searchParams.get("scope")).toBe("read_orders,read_all_orders,read_products,read_inventory,read_customers");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("grant_options[]")).toBeNull(); // offline, not per-user
    expect(() => shopifyAuthorizeUrl({ shop: "evil.example", clientId: "k", redirectUri: "r", state: "s" })).toThrow();
  });

  it("checks the callback hmac over the sorted parameters", () => {
    const base = "code=0907a61c&shop=acme.myshopify.com&state=s1&timestamp=1337178173";
    const hmac = createHmac("sha256", SECRET).update(base).digest("hex");
    expect(verifyShopifyQueryHmac(new URLSearchParams(`state=s1&hmac=${hmac}&shop=acme.myshopify.com&code=0907a61c&timestamp=1337178173`), SECRET)).toBe(true);
    expect(verifyShopifyQueryHmac(new URLSearchParams(`state=s2&hmac=${hmac}&shop=acme.myshopify.com&code=0907a61c&timestamp=1337178173`), SECRET)).toBe(false);
    expect(verifyShopifyQueryHmac(new URLSearchParams(`state=s1&shop=acme.myshopify.com`), SECRET)).toBe(false);
    expect(verifyShopifyQueryHmac(new URLSearchParams(`${base}&hmac=${hmac}`), "other")).toBe(false);
  });

  it("checks a webhook's base64 hmac of the raw body", () => {
    const body = JSON.stringify({ shop_domain: "acme.myshopify.com" });
    const header = createHmac("sha256", SECRET).update(body).digest("base64");
    expect(verifyShopifyWebhook(body, header, SECRET)).toBe(true);
    expect(verifyShopifyWebhook(`${body} `, header, SECRET)).toBe(false);
    expect(verifyShopifyWebhook(body, null, SECRET)).toBe(false);
  });

  it("asks for an expiring offline token and refreshes it", async () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const { fetch, calls } = fake({ access_token: "shpat_a", scope: "read_orders", expires_in: 3600, refresh_token: "shprt_r", refresh_token_expires_in: 7776000 });
    const t = await shopifyExchangeCode({ shop: "acme.myshopify.com", clientId: "key", clientSecret: SECRET, code: "c" }, { fetch, now: () => now });
    expect(calls[0]!.url).toBe("https://acme.myshopify.com/admin/oauth/access_token");
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.init!.body)))).toEqual({ client_id: "key", client_secret: SECRET, code: "c", expiring: "1" });
    expect(t).toEqual({ accessToken: "shpat_a", scope: "read_orders", expiresAt: "2026-12-01T01:00:00.000Z", refreshToken: "shprt_r", refreshExpiresAt: "2027-03-01T00:00:00.000Z" });
    expect(shopifyNeedsRefresh(t, now)).toBe(false);
    expect(shopifyNeedsRefresh(t, now + 56 * 60_000)).toBe(true);
    expect(shopifyNeedsRefresh({ expiresAt: undefined }, now)).toBe(false);

    const r = fake({ access_token: "shpat_b", expires_in: 3600, refresh_token: "shprt_s" });
    const next = await shopifyRefresh({ shop: "acme.myshopify.com", clientId: "key", clientSecret: SECRET, refreshToken: "shprt_r" }, { fetch: r.fetch, now: () => now });
    expect(new URLSearchParams(String(r.calls[0]!.init!.body)).get("grant_type")).toBe("refresh_token");
    expect(next.refreshToken).toBe("shprt_s");
    await expect(shopifyRefresh({ shop: "acme.myshopify.com", clientId: "k", clientSecret: "s", refreshToken: "x" }, { fetch: fake({ error: "invalid_request" }, 401).fetch })).rejects.toMatchObject({ status: 401 });
  });
});

describe("Stripe App OAuth", () => {
  it("builds the install link and trades the code with the platform key", async () => {
    const url = new URL(stripeAuthorizeUrl({ clientId: "ca_1", redirectUri: "https://climbos.app/cb", state: "s" }));
    expect(url.origin + url.pathname).toBe("https://marketplace.stripe.com/oauth/v2/authorize");
    expect(url.searchParams.get("state")).toBe("s");

    const { fetch, calls } = fake({ stripe_user_id: "acct_123456789", livemode: true, scope: "stripe_apps", refresh_token: "rt", access_token: "at" });
    const r = await stripeExchangeCode({ secretKey: "sk_test_x", code: "ac_1" }, { fetch });
    expect(r).toEqual({ accountId: "acct_123456789", livemode: true, scope: "stripe_apps", refreshToken: "rt" });
    expect(calls[0]!.url).toBe("https://api.stripe.com/v1/oauth/token");
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("sk_test_x:").toString("base64")}`);
    await expect(stripeExchangeCode({ secretKey: "sk", code: "c" }, { fetch: fake({ livemode: true }).fetch })).rejects.toThrow(/no account/);
  });

  it("verifies Stripe-Signature with a time limit", () => {
    const body = '{"type":"account.application.deauthorized"}';
    const t = 1_800_000_000;
    const v1 = createHmac("sha256", "whsec_x").update(`${t}.${body}`).digest("hex");
    expect(verifyStripeSignature(body, `t=${t},v1=bad,v1=${v1}`, "whsec_x", t * 1000)).toBe(true);
    expect(verifyStripeSignature(body, `t=${t},v1=${v1}`, "whsec_x", (t + 301) * 1000)).toBe(false);
    expect(verifyStripeSignature(`${body}x`, `t=${t},v1=${v1}`, "whsec_x", t * 1000)).toBe(false);
    expect(verifyStripeSignature(body, `v1=${v1}`, "whsec_x", t * 1000)).toBe(false);
  });
});

describe("WooCommerce authentication endpoint", () => {
  it("only sends keys to public https stores", () => {
    expect(normalizeWooSiteUrl("shop.example.com/")).toBe("https://shop.example.com");
    expect(normalizeWooSiteUrl("https://Example.com/store/")).toBe("https://example.com/store");
    expect(normalizeWooSiteUrl("http://example.com")).toBeNull();
    expect(normalizeWooSiteUrl("https://localhost")).toBeNull();
    expect(normalizeWooSiteUrl("https://10.0.0.1")).toBeNull();
    expect(normalizeWooSiteUrl("https://user:pw@example.com")).toBeNull();
    expect(normalizeWooSiteUrl("https://example.com:8443")).toBeNull();
  });

  it("asks for read keys and reads only read keys back", () => {
    const url = new URL(wooAuthorizeUrl({ siteUrl: "https://shop.example.com", appName: "climbOS", userId: "u".repeat(32), returnUrl: "https://climbos.app/r", callbackUrl: "https://climbos.app/c" }));
    expect(url.pathname).toBe("/wc-auth/v1/authorize");
    expect(url.searchParams.get("scope")).toBe("read");
    const keys = { key_id: 7, user_id: "u".repeat(32), consumer_key: `ck_${"a".repeat(40)}`, consumer_secret: `cs_${"b".repeat(40)}`, key_permissions: "read" };
    expect(parseWooCallback(JSON.stringify(keys))).toEqual({ keyId: 7, userId: "u".repeat(32), consumerKey: keys.consumer_key, consumerSecret: keys.consumer_secret, permissions: "read" });
    expect(parseWooCallback(JSON.stringify({ ...keys, key_permissions: "read_write" }))).toBeNull();
    expect(parseWooCallback(JSON.stringify({ ...keys, consumer_key: "nope" }))).toBeNull();
    expect(parseWooCallback("not json")).toBeNull();
  });
});
