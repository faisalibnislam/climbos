import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authUrl, livoformConfigured, livoformRedirectUri, pkcePair } from "@/lib/livoform";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Livoform's consent screen (read forms and responses). Livoform takes
// public clients only, so the request carries a PKCE challenge (S256) and the
// verifier waits in an httpOnly cookie for the callback.
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const back = request.nextUrl.searchParams.get("back") === "pages" ? "pages" : "insights";
  const origin = request.nextUrl.origin;
  // Livoform sends people back to APP_URL's host, so the flow (and its cookie) must start
  // there too; from another host (www., a preview URL) hop over first.
  const home = new URL(livoformRedirectUri(origin)).origin;
  if (home !== origin) {
    const restart = new URL("/api/connections/livoform/start", home);
    restart.searchParams.set("ws", slug);
    restart.searchParams.set("back", back);
    return NextResponse.redirect(restart);
  }
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!livoformConfigured()) return NextResponse.redirect(new URL(`/app/${slug}/${back}?livoform=not-configured`, origin));
  const state = randomBytes(16).toString("base64url");
  const { verifier, challenge } = pkcePair();
  (await cookies()).set("lf_oauth", JSON.stringify({ state, slug, back, verifier }), { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 600, path: "/" });
  return NextResponse.redirect(authUrl(livoformRedirectUri(origin), state, challenge));
}
