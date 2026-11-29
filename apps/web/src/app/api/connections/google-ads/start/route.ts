import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { googleAdsAuthorizeUrl } from "@climbos/ads";
import { ADS_STATE_COOKIE, ADS_STATE_PATH, adsRedirectUri, googleAdsApp, googleAdsConfigured, newAdsState } from "@/lib/ads-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Google's consent screen for the AdWords scope with offline access.
// The state travels in a short-lived, signed, httpOnly cookie.
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!googleAdsConfigured()) return NextResponse.redirect(new URL(`/app/${ws.slug}/ads/accounts?error=google-not-configured`, origin));
  const { state, cookie } = newAdsState(ws.slug, "google");
  (await cookies()).set(ADS_STATE_COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 600, path: ADS_STATE_PATH });
  return NextResponse.redirect(googleAdsAuthorizeUrl({ clientId: googleAdsApp().clientId, redirectUri: adsRedirectUri(origin, "google"), state }));
}
