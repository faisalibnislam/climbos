import { NextResponse } from "next/server";
import { clientMetadata, metadataDocumentUrl } from "@/lib/livoform";

// climbOS's OAuth Client ID Metadata Document. Livoform reads it when someone
// connects: the client_id climbOS sends is this document's address, and
// Livoform only sends people back to the redirect_uris listed here.
// checked 2026-11-29 against Livoform's convex/oauth.ts (readDocument, isDocumentId).
export function GET() {
  const url = metadataDocumentUrl();
  if (!url) return NextResponse.json({ error: "APP_URL isn't a public https address." }, { status: 404 });
  return NextResponse.json(clientMetadata(url), { headers: { "Cache-Control": "public, max-age=3600" } });
}
