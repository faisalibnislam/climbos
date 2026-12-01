import "server-only";
import { presenceEnv } from "@/lib/deployment-env";

// Google Search Console and Analytics (GA4) over plain REST, read-only scopes.
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/analytics.readonly",
  "openid",
  "email",
];

function client() {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Google connections aren't set up: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are missing.");
  return { id, secret };
}

/** Presence only (presenceEnv: the server's environment, or the names the desktop engine reports). */
export function googleConfigured(): boolean {
  const env = presenceEnv();
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.CONNECTIONS_KEY);
}

export function authUrl(redirectUri: string, state: string): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", client().id);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

type Tokens = { access_token: string; refresh_token?: string; expires_in: number; scope: string; id_token?: string };

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Google token request failed (${res.status}).`);
  return res.json();
}

export function exchangeCode(code: string, redirectUri: string) {
  const { id, secret } = client();
  return tokenRequest({ code, client_id: id, client_secret: secret, redirect_uri: redirectUri, grant_type: "authorization_code" });
}

export async function accessToken(refreshToken: string): Promise<string> {
  const { id, secret } = client();
  return (await tokenRequest({ refresh_token: refreshToken, client_id: id, client_secret: secret, grant_type: "refresh_token" })).access_token;
}

export function emailFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")).email ?? null;
  } catch {
    return null;
  }
}

async function api<T>(token: string, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Google API error ${res.status} for ${new URL(url).pathname}`);
  return res.json() as Promise<T>;
}

export async function listSearchConsoleSites(token: string): Promise<string[]> {
  const r = await api<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(token, "https://www.googleapis.com/webmasters/v3/sites");
  return (r.siteEntry ?? []).filter((s) => s.permissionLevel !== "siteUnverifiedUser").map((s) => s.siteUrl);
}

export async function listAnalyticsProperties(token: string): Promise<{ id: string; name: string }[]> {
  const r = await api<{ accountSummaries?: { propertySummaries?: { property: string; displayName: string }[] }[] }>(
    token,
    "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
  );
  return (r.accountSummaries ?? []).flatMap((a) => (a.propertySummaries ?? []).map((p) => ({ id: p.property.replace("properties/", ""), name: p.displayName })));
}

/** GA4 property ids are plain numbers ("123456789"). */
export function validAnalyticsProperty(id: string): boolean {
  return /^\d{1,20}$/.test(id);
}

/** Search Console sites are either "sc-domain:example.com" or an http(s) URL prefix. */
export function validSearchConsoleSite(site: string): boolean {
  if (site.length > 300) return false;
  if (site.startsWith("sc-domain:")) return /^sc-domain:[a-z0-9.-]+$/i.test(site);
  try {
    const u = new URL(site);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export type GoogleSettings = {
  searchConsoleSites?: string[];
  analyticsProperties?: { id: string; name: string }[];
  searchConsoleSite?: string | null;
  analyticsProperty?: string | null;
  [key: string]: unknown;
};

/**
 * Applies a customer's choice of site and property to the stored settings. Only values
 * that Google listed for this connection (saved server-side when it was connected) are
 * accepted; everything else in the stored settings is kept as it was.
 */
export function chooseGoogleSources(stored: GoogleSettings, site: string, property: string): { settings: GoogleSettings } | { error: string } {
  const sites = Array.isArray(stored.searchConsoleSites) ? stored.searchConsoleSites : [];
  const props = Array.isArray(stored.analyticsProperties) ? stored.analyticsProperties.map((p) => p.id) : [];
  if (site && (!validSearchConsoleSite(site) || !sites.includes(site))) return { error: "Choose a Search Console site from the list." };
  if (property && (!validAnalyticsProperty(property) || !props.includes(property))) return { error: "Choose an Analytics property from the list." };
  return { settings: { ...stored, searchConsoleSite: site || null, analyticsProperty: property || null } };
}

export type FactRow = { date: string; metric: string; dimension?: string; value: number };

/** Daily clicks, impressions and average position from Search Console. */
export async function searchConsoleFacts(token: string, siteUrl: string, from: string, to: string): Promise<FactRow[]> {
  const r = await api<{ rows?: { keys: string[]; clicks: number; impressions: number; position: number }[] }>(
    token,
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { method: "POST", body: JSON.stringify({ startDate: from, endDate: to, dimensions: ["date"], rowLimit: 1000 }) },
  );
  return (r.rows ?? []).flatMap((row) => [
    { date: row.keys[0], metric: "search_clicks", value: row.clicks },
    { date: row.keys[0], metric: "search_impressions", value: row.impressions },
    { date: row.keys[0], metric: "search_position", value: Math.round(row.position * 10) / 10 },
  ]);
}

/** Daily sessions, conversions, revenue and new users from GA4. */
export async function analyticsFacts(token: string, propertyId: string, from: string, to: string): Promise<FactRow[]> {
  if (!validAnalyticsProperty(propertyId)) throw new Error("That Analytics property id isn't valid.");
  const r = await api<{ rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] }>(
    token,
    `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`,
    {
      method: "POST",
      body: JSON.stringify({
        dateRanges: [{ startDate: from, endDate: to }],
        dimensions: [{ name: "date" }],
        metrics: [{ name: "sessions" }, { name: "conversions" }, { name: "purchaseRevenue" }, { name: "newUsers" }],
        limit: 1000,
      }),
    },
  );
  const names = ["sessions", "conversions", "revenue", "new_customers"];
  return (r.rows ?? []).flatMap((row) => {
    const d = row.dimensionValues[0].value;
    const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    return row.metricValues.map((m, i) => ({ date, metric: names[i], value: Number(m.value) || 0 }));
  });
}
