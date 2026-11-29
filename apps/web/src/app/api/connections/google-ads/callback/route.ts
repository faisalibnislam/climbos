import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { googleDiscoverCustomers, googleExchangeCode } from "@climbos/ads";
import {
  ADS_STATE_COOKIE,
  ADS_STATE_PATH,
  adsErrorMessage,
  adsFetch,
  adsRedirectUri,
  googleAdsApp,
  googleAdsConfigured,
  readAdsState,
  type AdTokens,
  type GoogleConnectionSettings,
} from "@/lib/ads-connect";
import { emailFromIdToken } from "@/lib/google";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Finishes Google's consent for Google Ads: checks the signed state, trades
// the code for a refresh token, lists the accounts the person can run ads in,
// and saves one sealed connection (provider google_ads). Tokens are never logged.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = readAdsState(jar.get(ADS_STATE_COOKIE)?.value, "google", request.nextUrl.searchParams.get("state"));
  jar.delete({ name: ADS_STATE_COOKIE, path: ADS_STATE_PATH });
  if (!saved) return NextResponse.redirect(new URL("/app", origin));
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${saved.slug}/ads/accounts?${q}`, origin));
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back("error=google-cancelled");

  const ws = await workspaceBySlug(saved.slug);
  if (!ws || ws.role === "viewer") return back("error=permission");
  if (!googleAdsConfigured()) return back("error=google-not-configured");
  const app = googleAdsApp();

  let tokens: AdTokens;
  let settings: GoogleConnectionSettings;
  let scopes: string[];
  let email: string;
  try {
    const t = await googleExchangeCode({ fetch: adsFetch, clientId: app.clientId, clientSecret: app.clientSecret, redirectUri: adsRedirectUri(origin, "google"), code });
    if (!t.refreshToken) return back("error=google-no-refresh");
    if (!t.scopes.includes("https://www.googleapis.com/auth/adwords")) return back("error=google-scope");
    tokens = { refresh_token: t.refreshToken };
    scopes = t.scopes;
    email = emailFromIdToken(t.idToken) ?? "Google Ads";
    try {
      const customers = await googleDiscoverCustomers({ fetch: adsFetch, accessToken: t.accessToken, developerToken: app.developerToken });
      settings = { customers, discoveredAt: new Date().toISOString(), discoveryError: null };
    } catch (e) {
      settings = { customers: [], discoveredAt: new Date().toISOString(), discoveryError: adsErrorMessage(e) };
    }
  } catch (e) {
    console.error("[ads] google connect failed", adsErrorMessage(e));
    return back("error=google-failed");
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("save_connection", {
    ws: ws.id,
    provider_in: "google_ads",
    external_id_in: email,
    label: email,
    scopes_in: scopes,
    secret: seal(JSON.stringify(tokens)),
    settings_in: settings,
  });
  if (error) return back("error=google-failed");
  return back("connected=google");
}
