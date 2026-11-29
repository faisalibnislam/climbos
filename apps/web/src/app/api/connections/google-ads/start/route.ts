import { NextResponse, type NextRequest } from "next/server";
import { googleAdsConfigured } from "@/lib/ads-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts connecting a Google Ads account. Stubbed: the OAuth flow (the
// https://www.googleapis.com/auth/adwords scope with offline access, then the
// refresh token sealed into connections as provider "google_ads") is built
// once Google approves the developer token and the sensitive scope. Until
// then this explains why and goes back.
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  const error = googleAdsConfigured() ? "google-pending" : "google-not-configured";
  return NextResponse.redirect(new URL(`/app/${slug}/ads/accounts?error=${error}`, origin));
}
