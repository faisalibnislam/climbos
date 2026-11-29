import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authUrl, googleConfigured } from "@/lib/google";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Google's consent screen for Search Console and Analytics (read-only).
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!googleConfigured()) return NextResponse.redirect(new URL(`/app/${slug}/measure?error=not-configured`, origin));
  const state = randomBytes(16).toString("base64url");
  (await cookies()).set("g_oauth", JSON.stringify({ state, slug }), { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 600, path: "/" });
  return NextResponse.redirect(authUrl(`${origin}/api/connections/google/callback`, state));
}
