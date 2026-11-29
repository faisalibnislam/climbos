import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import type { NodeSavedSession, NodeSavedState } from "@atproto/oauth-client-node";
import { providerFor } from "@climbos/social";
import { blueskyClient, blueskyConfigured } from "@/lib/bluesky-oauth";
import { open, seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Finishes Bluesky sign-in: the official client checks the state, the issuer
// and the account's authorization server, trades the code (with PKCE, DPoP
// and our signed client assertion) and hands back the session. The whole
// session (DPoP key and tokens) is sealed into the connection; the worker
// restores it to post and refreshes it as needed. Tokens are never logged.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const raw = jar.get("b_oauth")?.value;
  jar.delete({ name: "b_oauth", path: "/api/connections/bluesky" });

  let saved: { key?: string; data?: NodeSavedState; slug?: string; nonce?: string } = {};
  try {
    saved = raw ? (JSON.parse(open(raw, "cookie:bluesky-oauth")) as typeof saved) : {};
  } catch {
    saved = {};
  }
  const slug = saved.slug ?? "";
  if (!slug) return NextResponse.redirect(new URL("/app", origin));
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${encodeURIComponent(slug)}/calendar/connections?${q}`, origin));
  if (!saved.key || !saved.data || params.get("state") !== saved.key) return back("error=expired");
  if (params.get("error")) return back("error=cancelled&network=bluesky");
  if (!blueskyConfigured()) return back("error=not-configured&network=bluesky");
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return back("error=permission");

  try {
    let stored: NodeSavedSession | undefined;
    const client = await blueskyClient({ state: new Map([[saved.key, saved.data]]), onSession: (_sub, s) => (stored = s) });
    const { session, state } = await client.callback(params);
    if (state !== saved.nonce || !stored) throw new Error("state");
    const did = session.did;
    const info = await session.getTokenInfo(false);
    const handle = await handleOf(session, did);
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: providerFor("bluesky"),
      external_id_in: did,
      label: handle ? `@${handle}` : did,
      scopes_in: String(info.scope).split(" ").filter(Boolean),
      secret: seal(JSON.stringify({ network: "bluesky", did, handle, session: stored })),
      settings_in: { network: "bluesky", ...(handle ? { handle } : {}) },
    });
    if (error) throw new Error("save");
    return back("connected=bluesky&count=1");
  } catch (e) {
    console.error("[social] bluesky callback failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return back("error=failed&network=bluesky");
  }
}

/** The account's current handle, from its own repository description. */
async function handleOf(session: { fetchHandler(path: string, init?: RequestInit): Promise<Response> }, did: string): Promise<string | undefined> {
  try {
    const res = await session.fetchHandler(`/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`, { method: "GET" });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { handle?: string; handleIsCorrect?: boolean };
    return body.handle && body.handleIsCorrect !== false ? body.handle.slice(0, 253) : undefined;
  } catch {
    return undefined;
  }
}
