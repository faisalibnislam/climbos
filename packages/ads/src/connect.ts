// Connecting ad accounts by OAuth: the consent URLs, code exchanges, account
// discovery and revocation for Meta (Facebook Login for Business) and Google
// Ads. fetch is injected like the ad clients; nothing here stores tokens.
//
// Meta, checked 2026-11-29 against
//   https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
//   https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
//   https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
//   https://developers.facebook.com/docs/facebook-login/guides/permissions/request-revoke
//   https://developers.facebook.com/docs/graph-api/securing-requests
//   https://developers.facebook.com/docs/marketing-api/reference/ad-account
// Google, checked 2026-11-29 against
//   https://developers.google.com/google-ads/api/docs/account-management/listing-accounts
//   https://developers.google.com/google-ads/api/docs/account-management/get-account-hierarchy
//   https://developers.google.com/identity/protocols/oauth2/web-server

import { GoogleAdsClient } from "./google";
import { AdsApiError, isObject, readJson, type FetchLike } from "./http";
import { API_VERSIONS, GOOGLE_ADS_BASE, GOOGLE_OAUTH_TOKEN_URL, META_GRAPH_BASE } from "./versions";

// ---------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------

/**
 * Permissions asked for when no Facebook Login for Business configuration is
 * set. With a configuration (config_id) the permissions come from it and
 * `scope` is left out, as Meta recommends.
 */
export const META_ADS_SCOPES = ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement", "pages_manage_ads"];

export type MetaAdAccount = {
  /** The number after act_. */
  id: string;
  name: string;
  currency: string;
  timeZone: string;
  /** Meta's account_status: 1 is active; anything else can't run ads now. */
  status: number;
  pixels: { id: string; name: string }[];
  instagramAccounts: { id: string; username: string }[];
};

export type MetaDiscovery = {
  user: { id: string; name: string };
  adAccounts: MetaAdAccount[];
  pages: { id: string; name: string }[];
};

const graph = (path: string, version = API_VERSIONS.meta) => `${META_GRAPH_BASE}/${version}/${path}`;

/** The login dialog. With configId (Facebook Login for Business) the configuration decides the permissions and token type. */
export function metaAuthorizeUrl(p: { appId: string; redirectUri: string; state: string; configId?: string; version?: string }): string {
  const u = new URL(`https://www.facebook.com/${p.version ?? API_VERSIONS.meta}/dialog/oauth`);
  u.searchParams.set("client_id", p.appId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("state", p.state);
  u.searchParams.set("response_type", "code");
  if (p.configId) u.searchParams.set("config_id", p.configId);
  else u.searchParams.set("scope", META_ADS_SCOPES.join(","));
  return u.toString();
}

/** HMAC-SHA256 of the access token keyed with the app secret, hex: Meta's appsecret_proof. */
export async function metaAppSecretProof(accessToken: string, appSecret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(accessToken)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function metaError(data: unknown, status: number, fallback: string): AdsApiError {
  const e = isObject(data) && isObject(data.error) ? data.error : {};
  const msg = typeof e.error_user_msg === "string" ? e.error_user_msg : typeof e.message === "string" ? e.message : fallback;
  const code = typeof e.code === "number" ? e.code : undefined;
  return new AdsApiError(msg.slice(0, 300), "meta", status, code, status >= 500 || e.is_transient === true);
}

async function metaGet(fetch: FetchLike, url: string, accessToken: string, proof?: string): Promise<Record<string, unknown>> {
  const u = new URL(url);
  u.searchParams.set("access_token", accessToken);
  if (proof) u.searchParams.set("appsecret_proof", proof);
  const res = await fetch(u.toString(), { method: "GET" });
  const data = await readJson(res);
  if (!res.ok || (isObject(data) && isObject(data.error))) throw metaError(data, res.status, `Meta answered ${res.status}.`);
  return isObject(data) ? data : {};
}

/** Follows Graph API paging (links back to graph.facebook.com only). */
async function metaList(fetch: FetchLike, url: string, accessToken: string, proof?: string, maxPages = 5): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let next: string | undefined = url;
  for (let page = 0; next && page < maxPages; page++) {
    const data = await metaGet(fetch, next, accessToken, proof);
    if (Array.isArray(data.data)) out.push(...data.data.filter(isObject));
    const n: unknown = isObject(data.paging) ? data.paging.next : undefined;
    next = typeof n === "string" && n.startsWith(`${META_GRAPH_BASE}/`) ? n : undefined;
  }
  return out;
}

/**
 * Trades the dialog's code for a token. A user token from a code is already
 * long-lived (about 60 days); a business integration system user token from
 * Facebook Login for Business doesn't expire by default.
 */
export async function metaExchangeCode(p: { fetch: FetchLike; appId: string; appSecret: string; redirectUri: string; code: string }): Promise<{ accessToken: string; expiresAt: Date | null }> {
  const u = new URL(graph("oauth/access_token"));
  u.searchParams.set("client_id", p.appId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("client_secret", p.appSecret);
  u.searchParams.set("code", p.code);
  const res = await p.fetch(u.toString(), { method: "GET" });
  const data = await readJson(res);
  if (!res.ok || !isObject(data) || typeof data.access_token !== "string") throw metaError(data, res.status, "Meta didn't return a token.");
  const ttl = Number(data.expires_in);
  return { accessToken: data.access_token, expiresAt: Number.isFinite(ttl) && ttl > 0 ? new Date(Date.now() + ttl * 1000) : null };
}

/** Swaps a short-lived user token for a long-lived one (about 60 days). */
export async function metaLongLivedToken(p: { fetch: FetchLike; appId: string; appSecret: string; accessToken: string }): Promise<{ accessToken: string; expiresAt: Date | null }> {
  const u = new URL(graph("oauth/access_token"));
  u.searchParams.set("grant_type", "fb_exchange_token");
  u.searchParams.set("client_id", p.appId);
  u.searchParams.set("client_secret", p.appSecret);
  u.searchParams.set("fb_exchange_token", p.accessToken);
  const res = await p.fetch(u.toString(), { method: "GET" });
  const data = await readJson(res);
  if (!res.ok || !isObject(data) || typeof data.access_token !== "string") throw metaError(data, res.status, "Meta didn't return a long-lived token.");
  const ttl = Number(data.expires_in);
  return { accessToken: data.access_token, expiresAt: Number.isFinite(ttl) && ttl > 0 ? new Date(Date.now() + ttl * 1000) : null };
}

const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/**
 * The person (or system user), the ad accounts the token can manage with
 * their currency, time zone, pixels and Instagram accounts, and the Pages ads
 * can run as. Pixels and Instagram accounts are looked up for the first
 * `detailLimit` ad accounts only; a failed lookup leaves the list empty.
 */
export async function metaDiscover(p: { fetch: FetchLike; accessToken: string; appSecretProof?: string; detailLimit?: number }): Promise<MetaDiscovery> {
  const { fetch, accessToken: t, appSecretProof: proof } = p;
  const me = await metaGet(fetch, graph("me?fields=id,name"), t, proof);
  const [accounts, pages] = await Promise.all([
    metaList(fetch, graph("me/adaccounts?fields=account_id,name,currency,timezone_name,account_status&limit=100"), t, proof),
    metaList(fetch, graph("me/accounts?fields=id,name&limit=100"), t, proof).catch(() => []),
  ]);
  const adAccounts: MetaAdAccount[] = accounts
    .map((a) => ({
      id: s(a.account_id) || s(a.id).replace(/^act_/, ""),
      name: s(a.name).slice(0, 120) || "Meta ad account",
      currency: s(a.currency).toUpperCase(),
      timeZone: s(a.timezone_name).slice(0, 60) || "UTC",
      status: Number(a.account_status) || 0,
      pixels: [] as { id: string; name: string }[],
      instagramAccounts: [] as { id: string; username: string }[],
    }))
    .filter((a) => /^\d{5,20}$/.test(a.id));
  await Promise.all(
    adAccounts.slice(0, p.detailLimit ?? 25).map(async (a) => {
      const [px, ig] = await Promise.all([
        metaList(fetch, graph(`act_${a.id}/adspixels?fields=id,name&limit=50`), t, proof, 1).catch(() => []),
        metaList(fetch, graph(`act_${a.id}/instagram_accounts?fields=id,username&limit=50`), t, proof, 1).catch(() => []),
      ]);
      a.pixels = px.map((x) => ({ id: s(x.id), name: s(x.name).slice(0, 120) })).filter((x) => /^\d{5,20}$/.test(x.id));
      a.instagramAccounts = ig.map((x) => ({ id: s(x.id), username: s(x.username).slice(0, 60) })).filter((x) => /^\d{5,20}$/.test(x.id));
    }),
  );
  return {
    user: { id: s(me.id), name: s(me.name).slice(0, 120) || "Meta account" },
    adAccounts,
    pages: pages.map((x) => ({ id: s(x.id), name: s(x.name).slice(0, 120) })).filter((x) => /^\d{5,20}$/.test(x.id)),
  };
}

/** De-authorizes the app for this person (DELETE /me/permissions), which invalidates its tokens. */
export async function metaRevoke(p: { fetch: FetchLike; accessToken: string; appSecretProof?: string }): Promise<void> {
  const u = new URL(graph("me/permissions"));
  u.searchParams.set("access_token", p.accessToken);
  if (p.appSecretProof) u.searchParams.set("appsecret_proof", p.appSecretProof);
  const res = await p.fetch(u.toString(), { method: "DELETE" });
  const data = await readJson(res);
  if (!res.ok || (isObject(data) && isObject(data.error))) throw metaError(data, res.status, `Meta answered ${res.status}.`);
}

// ---------------------------------------------------------------------------
// Google Ads
// ---------------------------------------------------------------------------

export const GOOGLE_ADS_SCOPES = ["https://www.googleapis.com/auth/adwords", "openid", "email"];

export type GoogleAdsCustomer = {
  /** 10 digits, no dashes. */
  id: string;
  name: string;
  currency: string;
  timeZone: string;
  /** The account the access goes through (send as login-customer-id); empty when direct. */
  loginCustomerId: string;
  testAccount: boolean;
};

export function googleAdsAuthorizeUrl(p: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GOOGLE_ADS_SCOPES.join(" "));
  // Offline access returns a refresh token; prompt=consent makes Google send it again on reconnects.
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("state", p.state);
  return u.toString();
}

export async function googleExchangeCode(p: { fetch: FetchLike; clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<{ accessToken: string; refreshToken?: string; scopes: string[]; idToken?: string }> {
  const res = await p.fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: p.code, client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: p.redirectUri }).toString(),
  });
  const data = await readJson(res);
  if (!res.ok || !isObject(data) || typeof data.access_token !== "string") {
    const err = isObject(data) && typeof data.error === "string" ? data.error : `status ${res.status}`;
    throw new AdsApiError(`Google sign-in failed (${err}).`, "google", res.status, err);
  }
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
    scopes: typeof data.scope === "string" ? data.scope.split(" ").filter(Boolean) : [],
    idToken: typeof data.id_token === "string" ? data.id_token : undefined,
  };
}

/** Customers the signed-in person can reach directly (GET customers:listAccessibleCustomers). */
export async function googleListAccessibleCustomers(p: { fetch: FetchLike; accessToken: string; developerToken: string; version?: string }): Promise<string[]> {
  const res = await p.fetch(`${GOOGLE_ADS_BASE}/${p.version ?? API_VERSIONS.googleAds}/customers:listAccessibleCustomers`, {
    method: "GET",
    headers: { authorization: `Bearer ${p.accessToken}`, "developer-token": p.developerToken },
  });
  const data = await readJson(res);
  if (!res.ok) {
    const e = isObject(data) && isObject(data.error) ? data.error : {};
    throw new AdsApiError(typeof e.message === "string" ? e.message.slice(0, 300) : `Google Ads answered ${res.status}.`, "google", res.status, typeof e.status === "string" ? e.status : undefined);
  }
  const names = isObject(data) && Array.isArray(data.resourceNames) ? data.resourceNames : [];
  return [...new Set(names.map((n) => s(n).replace(/^customers\//, "")).filter((id) => /^\d{10}$/.test(id)))];
}

/**
 * Every account the person can run ads in: each directly accessible account
 * and, for manager accounts, the client accounts one level below. Manager
 * accounts themselves can't hold campaigns, so they're left out.
 */
export async function googleDiscoverCustomers(p: { fetch: FetchLike; accessToken: string; developerToken: string; maxRoots?: number; version?: string }): Promise<GoogleAdsCustomer[]> {
  const roots = (await googleListAccessibleCustomers(p)).slice(0, p.maxRoots ?? 20);
  const found = new Map<string, GoogleAdsCustomer>();
  const query =
    "SELECT customer_client.client_customer, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, " +
    "customer_client.manager, customer_client.level, customer_client.test_account FROM customer_client " +
    "WHERE customer_client.level <= 1 AND customer_client.status = 'ENABLED'";
  for (const root of roots) {
    let rows: unknown[];
    try {
      const client = new GoogleAdsClient({ customerId: root, loginCustomerId: root, developerToken: p.developerToken, accessToken: p.accessToken, fetch: p.fetch, version: p.version });
      rows = await client.search(query, 5);
    } catch {
      continue; // e.g. a cancelled or not-yet-set-up account
    }
    for (const r of rows) {
      const c = isObject(r) && isObject(r.customerClient) ? r.customerClient : null;
      if (!c || c.manager === true) continue;
      const id = s(c.clientCustomer).replace(/^customers\//, "");
      if (!/^\d{10}$/.test(id)) continue;
      const level = Number(c.level) || 0;
      const entry: GoogleAdsCustomer = {
        id,
        name: s(c.descriptiveName).slice(0, 120) || `Google Ads ${id}`,
        currency: s(c.currencyCode).toUpperCase(),
        timeZone: s(c.timeZone).slice(0, 60) || "UTC",
        loginCustomerId: level > 0 ? root : "",
        testAccount: c.testAccount === true,
      };
      // Prefer direct access over access through a manager.
      const prev = found.get(id);
      if (!prev || (prev.loginCustomerId && !entry.loginCustomerId)) found.set(id, entry);
    }
  }
  return [...found.values()];
}

/** Revokes a Google token (and with it the grant). */
export async function googleRevoke(p: { fetch: FetchLike; token: string }): Promise<void> {
  const res = await p.fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: p.token }).toString(),
  });
  if (!res.ok && res.status !== 400) throw new AdsApiError(`Google answered ${res.status} to the revoke.`, "google", res.status);
}
