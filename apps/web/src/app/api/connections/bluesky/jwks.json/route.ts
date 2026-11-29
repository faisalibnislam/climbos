import { NextResponse } from "next/server";
import { blueskyConfigured, publicJwks } from "@/lib/bluesky-oauth";

// The public half of BLUESKY_OAUTH_PRIVATE_KEY, which authorization servers
// use to check climbOS's signed token requests (private_key_jwt).
export async function GET() {
  if (!blueskyConfigured()) return NextResponse.json({ error: "Not available." }, { status: 404 });
  return NextResponse.json(await publicJwks(), { headers: { "cache-control": "public, max-age=600" } });
}
