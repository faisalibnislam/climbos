import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authorizationUrl, isOAuthNetwork } from "@climbos/social";
import { oauthClient } from "@/lib/social";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts a network's consent screen. The state (and X's PKCE verifier) stay
// in a short-lived httpOnly cookie; the callback checks them.
export async function GET(request: NextRequest, { params }: { params: Promise<{ network: string }> }) {
  const { network } = await params;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const origin = request.nextUrl.origin;
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  const back = `/app/${slug}/calendar/connections`;
  if (!isOAuthNetwork(network)) return NextResponse.redirect(new URL(`${back}?error=unknown`, origin));
  const client = oauthClient(network, origin);
  if (!client) return NextResponse.redirect(new URL(`${back}?error=not-configured&network=${network}`, origin));

  const state = randomBytes(16).toString("base64url");
  const verifier = network === "x" ? randomBytes(32).toString("base64url") : undefined;
  const challenge = verifier ? createHash("sha256").update(verifier).digest("base64url") : undefined;
  (await cookies()).set("s_oauth", JSON.stringify({ state, slug, network, verifier }), {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https"),
    maxAge: 600,
    path: "/api/connections/social",
  });
  return NextResponse.redirect(authorizationUrl(network, client, state, challenge));
}
