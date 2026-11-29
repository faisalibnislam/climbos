import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeCode, getAccount, issuerOk, LIVOFORM_SCOPES, livoformRedirectUri } from "@/lib/livoform";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Livoform sends people back with ?code&state&iss, or ?error&error_description&state&iss.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const saved = jar.get("lf_oauth")?.value;
  jar.delete("lf_oauth");
  let slug = "";
  let back = "insights";
  let verifier = "";
  try {
    const s = JSON.parse(saved ?? "{}") as { state?: string; slug?: string; back?: string; verifier?: string };
    slug = s.slug ?? "";
    back = s.back === "pages" ? "pages" : "insights";
    verifier = s.verifier ?? "";
    if (!s.state || s.state !== params.get("state") || !verifier) throw new Error("state");
  } catch {
    return NextResponse.redirect(new URL(slug ? `/app/${slug}/${back}?livoform=expired` : "/app", origin));
  }
  const done = (q: string) => NextResponse.redirect(new URL(`/app/${slug}/${back}?livoform=${q}`, origin));
  // RFC 9207: the answer must come from Livoform itself.
  if (!issuerOk(params.get("iss"))) return done("error");
  const code = params.get("code");
  if (!code) return done(params.get("error") && params.get("error") !== "access_denied" ? "error" : "cancelled");

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return done("permission");
  try {
    const t = await exchangeCode(code, livoformRedirectUri(origin), verifier);
    // The token response doesn't say whose account it is; GET /api/v2/me does.
    const account = await getAccount(t.access_token).catch(() => null);
    const label = account?.name || account?.email || "Livoform account";
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: "livoform",
      external_id_in: account?.id ?? "livoform",
      label,
      scopes_in: t.scope ? t.scope.split(/\s+/).filter(Boolean) : LIVOFORM_SCOPES,
      // Both tokens, sealed. Livoform replaces the refresh token on every use.
      secret: seal(JSON.stringify({ refresh: t.refresh_token ?? null, access: t.access_token, expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null })),
      settings_in: {},
    });
    if (error) throw new Error(error.message);
    return done("connected");
  } catch {
    return done("error");
  }
}
