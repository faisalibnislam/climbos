import { NextResponse, type NextRequest } from "next/server";
import { metaAdsConfigured } from "@/lib/ads-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts connecting a Meta ad account. Stubbed: the OAuth flow (Facebook
// Login for Business with ads_management and ads_read, then a long-lived
// token sealed into connections as provider "meta_ads") is built once Meta
// grants climbOS advanced access. Until then this explains why and goes back.
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  const error = metaAdsConfigured() ? "meta-pending" : "meta-not-configured";
  return NextResponse.redirect(new URL(`/app/${slug}/ads/accounts?error=${error}`, origin));
}
