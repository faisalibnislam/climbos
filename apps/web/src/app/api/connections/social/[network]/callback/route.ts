import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeCode, isOAuthNetwork, providerFor } from "@climbos/social";
import { seal } from "@/lib/secrets";
import { oauthClient, socialFetch } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Finishes a network's consent: checks the state, trades the code for tokens,
// and saves one sealed connection per account it can post to (a Meta login
// can bring several Pages and Instagram accounts). Tokens are never logged.
export async function GET(request: NextRequest, { params }: { params: Promise<{ network: string }> }) {
  const { network } = await params;
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = jar.get("s_oauth")?.value;
  jar.delete({ name: "s_oauth", path: "/api/connections/social" });

  let slug = "";
  let verifier: string | undefined;
  try {
    const s = JSON.parse(saved ?? "{}") as { state?: string; slug?: string; network?: string; verifier?: string };
    slug = s.slug ?? "";
    verifier = s.verifier;
    if (!s.state || s.state !== request.nextUrl.searchParams.get("state") || s.network !== network) throw new Error("state");
  } catch {
    return NextResponse.redirect(new URL(slug ? `/app/${slug}/calendar/connections?error=expired` : "/app", origin));
  }
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${slug}/calendar/connections?${q}`, origin));
  if (!isOAuthNetwork(network)) return back("error=unknown");
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back(`error=cancelled&network=${network}`);

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return back("error=permission");
  const client = oauthClient(network, origin);
  if (!client) return back(`error=not-configured&network=${network}`);

  try {
    const accounts = await exchangeCode(network, client, code, { fetch: socialFetch, codeVerifier: verifier });
    if (!accounts.length) return back(`error=no-accounts&network=${network}`);
    const supabase = await createClient();
    for (const a of accounts) {
      const { error } = await supabase.rpc("save_connection", {
        ws: ws.id,
        provider_in: providerFor(a.network),
        external_id_in: a.externalId,
        label: a.label,
        scopes_in: a.scopes,
        secret: seal(JSON.stringify(a.credentials)),
        settings_in: { network: a.network },
      });
      if (error) throw new Error("save");
    }
    return back(`connected=${network}&count=${accounts.length}`);
  } catch {
    return back(`error=failed&network=${network}`);
  }
}
