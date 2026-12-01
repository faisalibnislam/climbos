import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FetchLike, GoogleAdsCustomer, MetaAdAccount } from "@climbos/ads";
import { presenceEnv } from "@/lib/deployment-env";

// Connecting Meta and Google ad accounts by OAuth. Both platforms must
// approve climbOS itself first (Meta app review for ads_management, a Google
// Ads developer token with Basic or Standard access); without the settings
// below, accounts are added by id and every launch is a dry run.

/** Meta: an app with Marketing API access for ads_management, plus the key that seals tokens. */
export function metaAdsConfigured(): boolean {
  const env = presenceEnv();
  return !!(env.META_APP_ID?.trim() && env.META_APP_SECRET?.trim() && env.CONNECTIONS_KEY?.trim());
}

/** Google: a developer token plus the Google OAuth client, plus the key that seals tokens. */
export function googleAdsConfigured(): boolean {
  const env = presenceEnv();
  return !!(env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() && env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim() && env.CONNECTIONS_KEY?.trim());
}

export function metaApp() {
  return {
    appId: process.env.META_APP_ID?.trim() ?? "",
    appSecret: process.env.META_APP_SECRET?.trim() ?? "",
    /** Facebook Login for Business configuration; without it the dialog asks for META_ADS_SCOPES. */
    configId: process.env.META_ADS_LOGIN_CONFIG_ID?.trim() || undefined,
  };
}

export function googleAdsApp() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    developerToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() ?? "",
  };
}

export type AdsOAuthPlatform = "meta" | "google";

export const adsRedirectUri = (origin: string, platform: AdsOAuthPlatform) =>
  `${origin}/api/connections/${platform === "meta" ? "meta-ads" : "google-ads"}/callback`;

/** Node's fetch as the ads package's FetchLike, with a time limit and no caching. */
export const adsFetch: FetchLike = (url, init) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(30_000), cache: "no-store" }) as never;

// ---------------------------------------------------------------------------
// Signed state cookie
// ---------------------------------------------------------------------------

export const ADS_STATE_COOKIE = "ads_oauth";
export const ADS_STATE_PATH = "/api/connections";
const STATE_TTL_MS = 10 * 60_000;

type StatePayload = { state: string; slug: string; platform: AdsOAuthPlatform; exp: number };

function stateKey(): Buffer {
  const raw = process.env.CONNECTIONS_KEY;
  if (!raw) throw new Error("CONNECTIONS_KEY is not set.");
  // A separate key for signing, derived from the sealing key.
  return createHmac("sha256", Buffer.from(raw, "base64")).update("climbos ads oauth state").digest();
}

const sign = (body: string) => createHmac("sha256", stateKey()).update(body).digest("base64url");

/** A fresh state value and the signed cookie that carries it to the callback. */
export function newAdsState(slug: string, platform: AdsOAuthPlatform, now = Date.now()): { state: string; cookie: string } {
  const payload: StatePayload = { state: randomBytes(16).toString("base64url"), slug, platform, exp: now + STATE_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { state: payload.state, cookie: `${body}.${sign(body)}` };
}

/** The workspace slug if the cookie is ours, unexpired, for this platform and matches the returned state. */
export function readAdsState(cookie: string | undefined, platform: AdsOAuthPlatform, returnedState: string | null, now = Date.now()): { slug: string } | null {
  if (!cookie || !returnedState) return null;
  const [body, sig] = cookie.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  let p: StatePayload;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StatePayload;
  } catch {
    return null;
  }
  const a = Buffer.from(String(p.state ?? ""));
  const b = Buffer.from(returnedState);
  if (p.platform !== platform || !(p.exp > now) || a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return typeof p.slug === "string" && /^[a-z0-9-]{1,60}$/.test(p.slug) ? { slug: p.slug } : null;
}

// ---------------------------------------------------------------------------
// What a connection's settings hold (never tokens)
// ---------------------------------------------------------------------------

export type MetaConnectionSettings = {
  adAccounts?: MetaAdAccount[];
  pages?: { id: string; name: string }[];
  tokenExpiresAt?: string | null;
  discoveredAt?: string;
  discoveryError?: string | null;
};

export type GoogleConnectionSettings = {
  customers?: GoogleAdsCustomer[];
  discoveredAt?: string;
  discoveryError?: string | null;
};

/** What the sealed secret of a meta_ads / google_ads connection holds; the worker reads the same shape. */
export type AdTokens = { access_token?: string; refresh_token?: string; expires_at?: string | null };

/** A short reason for people, never including tokens. */
export function adsErrorMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : "";
  return (m || "The platform didn't answer.").slice(0, 200);
}
