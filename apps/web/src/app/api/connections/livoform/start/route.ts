import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authUrl, livoformConfigured } from "@/lib/livoform";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Livoform's consent screen (read forms and responses).
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const back = request.nextUrl.searchParams.get("back") === "pages" ? "pages" : "insights";
  const ws = await workspaceBySlug(slug);
  const origin = request.nextUrl.origin;
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!livoformConfigured()) return NextResponse.redirect(new URL(`/app/${slug}/${back}?livoform=not-configured`, origin));
  const state = randomBytes(16).toString("base64url");
  (await cookies()).set("lf_oauth", JSON.stringify({ state, slug, back }), { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 600, path: "/" });
  return NextResponse.redirect(authUrl(`${origin}/api/connections/livoform/callback`, state));
}
