import { NextResponse } from "next/server";
import { blueskyConfigured, clientMetadata } from "@/lib/bluesky-oauth";

// climbOS's AT Protocol OAuth client metadata. Its URL is the client_id, so
// Bluesky (and any other PDS's authorization server) fetches it to learn our
// redirect URI, scope and key set. Public, no secrets.
export async function GET() {
  if (!blueskyConfigured()) return NextResponse.json({ error: "Not available." }, { status: 404 });
  return NextResponse.json(clientMetadata(), { headers: { "cache-control": "public, max-age=600" } });
}
