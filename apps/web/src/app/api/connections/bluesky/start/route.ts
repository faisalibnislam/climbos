import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import type { NodeSavedState } from "@atproto/oauth-client-node";
import { BLUESKY_ENTRYWAY, BLUESKY_OAUTH_SCOPE } from "@climbos/social";
import { blueskyClient, blueskyConfigured, blueskyOrigin } from "@/lib/bluesky-oauth";
import { seal } from "@/lib/secrets";
import { workspaceBySlug } from "@/lib/workspaces";

// Starts Bluesky sign-in. With no handle the person signs in at bsky.social
// and picks their account there; a handle (or server address) is only needed
// for accounts hosted elsewhere. The client's saved state (PKCE verifier, DPoP
// key, issuer) is sealed into a short-lived httpOnly cookie for the callback.

const HANDLE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
const DID = /^did:(plc|web):[a-z0-9._:%-]{3,200}$/i;
const SERVER = /^https:\/\/[a-z0-9.-]+(\/)?$/i;

export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${encodeURIComponent(slug)}/calendar/connections?${q}`, origin));
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  // The callback lands on APP_URL, so the flow must start there for its cookie to come back.
  if (!blueskyConfigured() || origin !== blueskyOrigin()) return back("error=not-configured&network=bluesky");

  const typed = (request.nextUrl.searchParams.get("handle") ?? "").trim().replace(/^@/, "").toLowerCase();
  if (typed && !HANDLE.test(typed) && !DID.test(typed) && !SERVER.test(typed)) return back("error=bluesky-handle&network=bluesky");
  const input = typed || BLUESKY_ENTRYWAY;

  const state = new Map<string, NodeSavedState>();
  const nonce = randomBytes(16).toString("base64url");
  let url: URL;
  try {
    const client = await blueskyClient({ state });
    url = await client.authorize(input, { scope: BLUESKY_OAUTH_SCOPE, state: nonce, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    console.error("[social] bluesky authorize failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return back(`error=${typed ? "bluesky-handle" : "failed"}&network=bluesky`);
  }
  const [entry] = [...state.entries()];
  if (!entry) return back("error=failed&network=bluesky");
  (await cookies()).set("b_oauth", seal(JSON.stringify({ key: entry[0], data: entry[1], slug, nonce }), "cookie:bluesky-oauth"), {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 900,
    path: "/api/connections/bluesky",
  });
  return NextResponse.redirect(url);
}
