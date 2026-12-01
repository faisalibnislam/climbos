// One-click store connections: the OAuth and app-install flows for Shopify,
// Stripe and WooCommerce, and the signature checks for their webhooks.
//
// Customers never paste a token, key or secret. The platform's own app
// credentials (SHOPIFY_API_KEY/SECRET, STRIPE_CLIENT_ID/SECRET_KEY) are set
// once by the climbOS admin; each store owner just approves climbOS on the
// provider's own page. Everything here is pure apart from the injected fetch,
// so tests never reach a real store.
//
// Server-only (node:crypto); import it from "@climbos/commerce/oauth".

import { createHmac, timingSafeEqual } from "@climbos/platform/crypto";
import { CommerceApiError } from "./http";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function postForm<T>(url: string, form: Record<string, string>, label: string, fetch: FetchLike, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...headers },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new CommerceApiError(`${label}: HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CommerceApiError(`${label}: response was not JSON`, res.status);
  }
}

// ---------------------------------------------------------------------------
// Shopify: authorization code grant for a public or custom-distribution app.
// checked 2026-11-29 against
//   https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant
//   https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens
//   https://shopify.dev/docs/apps/build/webhooks/subscribe/https#step-5-verify-the-webhook
//   https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
// Apps created on or after 2026-12-01 (public apps since 2026-04-01) must use
// expiring offline tokens: we always ask for one (expiring=1). The access
// token lasts an hour and the refresh token 90 days; each refresh rotates both.
// ---------------------------------------------------------------------------

/** read_all_orders lets the 12-month sync see orders older than 60 days; public apps need Shopify's approval for it. */
export const SHOPIFY_SCOPES = ["read_orders", "read_all_orders", "read_products", "read_inventory", "read_customers"] as const;

/** Shopify's own pattern for a shop host; both anchors matter. */
const SHOP_HOST = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

export const isShopDomain = (v: string) => SHOP_HOST.test(v);

/** "Acme", "acme.myshopify.com" or "https://acme.myshopify.com/admin" become "acme.myshopify.com"; anything else is null. */
export function normalizeShopDomain(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  if (!host) return null;
  const full = host.includes(".") ? host : `${host}.myshopify.com`;
  return isShopDomain(full) ? full : null;
}

export function shopifyAuthorizeUrl(o: { shop: string; clientId: string; redirectUri: string; state: string; scopes?: readonly string[] }): string {
  if (!isShopDomain(o.shop)) throw new Error("Not a myshopify.com domain.");
  const qs = new URLSearchParams({ client_id: o.clientId, scope: (o.scopes ?? SHOPIFY_SCOPES).join(","), redirect_uri: o.redirectUri, state: o.state });
  return `https://${o.shop}/admin/oauth/authorize?${qs}`;
}

/**
 * Checks the hmac Shopify adds to the redirect back: every other query
 * parameter, sorted, joined as key=value with &, HMAC-SHA256 with the app
 * secret, hex. Constant-time compare.
 */
export function verifyShopifyQueryHmac(params: URLSearchParams, secret: string): boolean {
  const hmac = params.get("hmac");
  if (!hmac || !secret) return false;
  const pairs = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // The docs join the pairs as they are; Shopify's own library (shopify-api-js
  // validateHmac) re-encodes them form-style first. They differ only for
  // values with reserved characters (a padded `host`), so either may match.
  const messages = new Set([pairs.map(([k, v]) => `${k}=${v}`).join("&"), new URLSearchParams(pairs).toString()]);
  const given = hmac.toLowerCase();
  return [...messages].some((m) => safeEqual(createHmac("sha256", secret).update(m).digest("hex"), given));
}

/** A webhook's X-Shopify-Hmac-Sha256: base64 HMAC-SHA256 of the raw body with the app secret. */
export function verifyShopifyWebhook(rawBody: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  return safeEqual(digest, header.trim());
}

export type ShopifyToken = {
  accessToken: string;
  scope: string;
  /** ISO time the access token stops working; absent for old non-expiring tokens. */
  expiresAt?: string;
  refreshToken?: string;
  refreshExpiresAt?: string;
};

type ShopifyTokenResponse = { access_token: string; scope?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number };

function shopifyToken(r: ShopifyTokenResponse, now: number): ShopifyToken {
  if (!r.access_token) throw new CommerceApiError("Shopify: no access token in the response", 502);
  return {
    accessToken: r.access_token,
    scope: r.scope ?? "",
    ...(r.expires_in ? { expiresAt: new Date(now + r.expires_in * 1000).toISOString() } : {}),
    ...(r.refresh_token ? { refreshToken: r.refresh_token } : {}),
    ...(r.refresh_token_expires_in ? { refreshExpiresAt: new Date(now + r.refresh_token_expires_in * 1000).toISOString() } : {}),
  };
}

/** Trades the one-time code for an expiring offline token. */
export async function shopifyExchangeCode(
  o: { shop: string; clientId: string; clientSecret: string; code: string },
  deps: { fetch?: FetchLike; now?: () => number } = {},
): Promise<ShopifyToken> {
  if (!isShopDomain(o.shop)) throw new Error("Not a myshopify.com domain.");
  const r = await postForm<ShopifyTokenResponse>(
    `https://${o.shop}/admin/oauth/access_token`,
    { client_id: o.clientId, client_secret: o.clientSecret, code: o.code, expiring: "1" },
    "Shopify",
    deps.fetch ?? globalThis.fetch,
  );
  return shopifyToken(r, (deps.now ?? Date.now)());
}

/** Renews an expiring offline token; store both new tokens (the refresh token rotates). */
export async function shopifyRefresh(
  o: { shop: string; clientId: string; clientSecret: string; refreshToken: string },
  deps: { fetch?: FetchLike; now?: () => number } = {},
): Promise<ShopifyToken> {
  if (!isShopDomain(o.shop)) throw new Error("Not a myshopify.com domain.");
  const r = await postForm<ShopifyTokenResponse>(
    `https://${o.shop}/admin/oauth/access_token`,
    { client_id: o.clientId, client_secret: o.clientSecret, grant_type: "refresh_token", refresh_token: o.refreshToken },
    "Shopify",
    deps.fetch ?? globalThis.fetch,
  );
  return shopifyToken(r, (deps.now ?? Date.now)());
}

/** True when an expiring token has less than `marginMs` left (default five minutes). */
export const shopifyNeedsRefresh = (t: Pick<ShopifyToken, "expiresAt" | "refreshToken">, now = Date.now(), marginMs = 5 * 60_000) =>
  Boolean(t.expiresAt && t.refreshToken && Date.parse(t.expiresAt) - marginMs <= now);

// ---------------------------------------------------------------------------
// Stripe: OAuth install of climbOS's Stripe App.
// checked 2026-11-29 against
//   https://docs.stripe.com/stripe-apps/api-authentication/oauth
//   https://docs.stripe.com/connect/oauth-reference ("Only applications registered
//     as extensions can use read_only ... For read-only access to another
//     account's data, build a Stripe App")
//   https://docs.stripe.com/stripe-apps/build-backend#receive-events
//   https://docs.stripe.com/webhooks#verify-manually
// Install link: marketplace.stripe.com/oauth/v2/authorize?client_id&redirect_uri&state.
// The code is exchanged with the platform's secret key; the response names the
// installed account (stripe_user_id). API calls then use the platform key and
// a Stripe-Account header, so no customer key or token is needed for syncs.
// ---------------------------------------------------------------------------

export const STRIPE_AUTHORIZE_URL = "https://marketplace.stripe.com/oauth/v2/authorize";
export const STRIPE_TOKEN_URL = "https://api.stripe.com/v1/oauth/token";

export function stripeAuthorizeUrl(o: { clientId: string; redirectUri: string; state: string }): string {
  return `${STRIPE_AUTHORIZE_URL}?${new URLSearchParams({ client_id: o.clientId, redirect_uri: o.redirectUri, state: o.state })}`;
}

export type StripeInstall = { accountId: string; livemode: boolean; scope: string; refreshToken?: string };

export async function stripeExchangeCode(o: { secretKey: string; code: string }, deps: { fetch?: FetchLike } = {}): Promise<StripeInstall> {
  const r = await postForm<{ stripe_user_id?: string; livemode?: boolean; scope?: string; refresh_token?: string }>(
    STRIPE_TOKEN_URL,
    { grant_type: "authorization_code", code: o.code },
    "Stripe",
    deps.fetch ?? globalThis.fetch,
    { authorization: `Basic ${Buffer.from(`${o.secretKey}:`).toString("base64")}` },
  );
  if (!r.stripe_user_id || !/^acct_[A-Za-z0-9]{6,}$/.test(r.stripe_user_id)) throw new CommerceApiError("Stripe: no account in the response", 502);
  return { accountId: r.stripe_user_id, livemode: r.livemode === true, scope: r.scope ?? "", ...(r.refresh_token ? { refreshToken: r.refresh_token } : {}) };
}

/**
 * Checks a Stripe-Signature header (t=<unix>,v1=<hex>[,v1=...]): HMAC-SHA256
 * of "<t>.<raw body>" with the endpoint secret, and t within `toleranceS` of now.
 */
export function verifyStripeSignature(rawBody: string, header: string | null, secret: string, now = Date.now(), toleranceS = 300): boolean {
  if (!header || !secret) return false;
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v) t = v;
    if (k === "v1" && v) sigs.push(v);
  }
  if (!/^\d{1,12}$/.test(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - Number(t)) > toleranceS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  return sigs.some((s) => safeEqual(expected, s));
}

/** Stripe events that mean an account removed climbOS's app. */
export const STRIPE_UNINSTALL_EVENTS = ["account.application.deauthorized", "apps.install.deleted", "app.install.deleted"] as const;

// ---------------------------------------------------------------------------
// WooCommerce: the REST API authentication endpoint.
// checked 2026-11-29 against https://woocommerce.github.io/woocommerce-rest-api-docs/#rest-api-keys
// The store owner signs in to their own WordPress and clicks Approve; the
// store then POSTs the new read-only keys as JSON to callback_url (https only)
// and sends the browser to return_url with success=1|0 and user_id. user_id
// is ours: a random single-use token that ties the keys to the request.
// ---------------------------------------------------------------------------

/** The store's base address over https, without a trailing slash; null when it isn't a public https URL. */
export function normalizeWooSiteUrl(input: string): string | null {
  let raw = input.trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  // A public host name: a dot, no IP literal, no local names.
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || /(^|\.)(localhost|local|internal|test)$/.test(host)) return null;
  return `https://${host}${url.pathname.replace(/\/+$/, "")}`;
}

export function wooAuthorizeUrl(o: { siteUrl: string; appName: string; userId: string; returnUrl: string; callbackUrl: string }): string {
  const qs = new URLSearchParams({ app_name: o.appName, scope: "read", user_id: o.userId, return_url: o.returnUrl, callback_url: o.callbackUrl });
  return `${o.siteUrl}/wc-auth/v1/authorize?${qs}`;
}

export type WooKeys = { keyId: number | null; userId: string; consumerKey: string; consumerSecret: string; permissions: string };

/** Reads the JSON the store posts to callback_url; null when it isn't a read key pair. */
export function parseWooCallback(body: string): WooKeys | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string).trim() : typeof v[k] === "number" ? String(v[k]) : "");
  const consumerKey = s("consumer_key");
  const consumerSecret = s("consumer_secret");
  const userId = s("user_id");
  const permissions = s("key_permissions");
  if (!/^ck_[a-f0-9]{20,64}$/i.test(consumerKey) || !/^cs_[a-f0-9]{20,64}$/i.test(consumerSecret)) return null;
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(userId)) return null;
  // We only ever ask for read; refuse anything that could write.
  if (permissions !== "read") return null;
  const id = Number(s("key_id"));
  return { keyId: Number.isFinite(id) && id > 0 ? id : null, userId, consumerKey, consumerSecret, permissions };
}
