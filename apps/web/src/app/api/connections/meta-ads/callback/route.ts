import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { META_ADS_SCOPES, metaAppSecretProof, metaDiscover, metaExchangeCode, metaLongLivedToken } from "@climbos/ads";
import {
  ADS_STATE_COOKIE,
  ADS_STATE_PATH,
  adsErrorMessage,
  adsFetch,
  adsRedirectUri,
  metaAdsConfigured,
  metaApp,
  readAdsState,
  type AdTokens,
  type MetaConnectionSettings,
} from "@/lib/ads-connect";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const WEEK = 7 * 86400_000;

// Finishes Meta's login: checks the signed state, trades the code for a
// token (long-lived user token or business system user token), lists the ad
// accounts, Pages, pixels and Instagram accounts it can use, and saves one
// sealed connection (provider meta_ads). Tokens are never logged.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = readAdsState(jar.get(ADS_STATE_COOKIE)?.value, "meta", request.nextUrl.searchParams.get("state"));
  jar.delete({ name: ADS_STATE_COOKIE, path: ADS_STATE_PATH });
  if (!saved) return NextResponse.redirect(new URL("/app", origin));
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${saved.slug}/ads/accounts?${q}`, origin));
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back("error=meta-cancelled");

  const ws = await workspaceBySlug(saved.slug);
  if (!ws || ws.role === "viewer") return back("error=permission");
  if (!metaAdsConfigured()) return back("error=meta-not-configured");
  const app = metaApp();

  let tokens: AdTokens;
  let settings: MetaConnectionSettings;
  let user = { id: "", name: "Meta account" };
  try {
    let t = await metaExchangeCode({ fetch: adsFetch, appId: app.appId, appSecret: app.appSecret, redirectUri: adsRedirectUri(origin, "meta"), code });
    // A token from a code is normally long-lived already; swap it if not.
    if (t.expiresAt && t.expiresAt.getTime() - Date.now() < WEEK) {
      t = await metaLongLivedToken({ fetch: adsFetch, appId: app.appId, appSecret: app.appSecret, accessToken: t.accessToken });
    }
    tokens = { access_token: t.accessToken, expires_at: t.expiresAt?.toISOString() ?? null };
    const proof = await metaAppSecretProof(t.accessToken, app.appSecret);
    const found = await metaDiscover({ fetch: adsFetch, accessToken: t.accessToken, appSecretProof: proof });
    if (!found.user.id) throw new Error("Meta didn't say who signed in.");
    user = found.user;
    settings = { adAccounts: found.adAccounts, pages: found.pages, tokenExpiresAt: tokens.expires_at, discoveredAt: new Date().toISOString(), discoveryError: null };
  } catch (e) {
    console.error("[ads] meta connect failed", adsErrorMessage(e));
    return back("error=meta-failed");
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("save_connection", {
    ws: ws.id,
    provider_in: "meta_ads",
    external_id_in: user.id,
    label: user.name,
    scopes_in: app.configId ? [] : META_ADS_SCOPES,
    secret: seal(JSON.stringify(tokens)),
    settings_in: settings,
  });
  if (error) return back("error=meta-failed");
  return back("connected=meta");
}
