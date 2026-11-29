import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { metaAuthorizeUrl } from "@climbos/ads";
import { ADS_STATE_COOKIE, ADS_STATE_PATH, adsRedirectUri, metaAdsConfigured, metaApp, newAdsState } from "@/lib/ads-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Facebook Login for Business for Meta ads. The state travels in a
// short-lived, signed, httpOnly cookie; the callback checks it.
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!metaAdsConfigured()) return NextResponse.redirect(new URL(`/app/${ws.slug}/ads/accounts?error=meta-not-configured`, origin));
  const { state, cookie } = newAdsState(ws.slug, "meta");
  (await cookies()).set(ADS_STATE_COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 600, path: ADS_STATE_PATH });
  const app = metaApp();
  return NextResponse.redirect(metaAuthorizeUrl({ appId: app.appId, redirectUri: adsRedirectUri(origin, "meta"), state, configId: app.configId }));
}
