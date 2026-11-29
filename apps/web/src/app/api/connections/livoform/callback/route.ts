import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeCode, LIVOFORM_SCOPES } from "@/lib/livoform";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = jar.get("lf_oauth")?.value;
  jar.delete("lf_oauth");
  let slug = "";
  let back = "insights";
  try {
    const s = JSON.parse(saved ?? "{}") as { state?: string; slug?: string; back?: string };
    slug = s.slug ?? "";
    back = s.back === "pages" ? "pages" : "insights";
    if (!s.state || s.state !== request.nextUrl.searchParams.get("state")) throw new Error("state");
  } catch {
    return NextResponse.redirect(new URL(slug ? `/app/${slug}/${back}?livoform=expired` : "/app", origin));
  }
  const done = (q: string) => NextResponse.redirect(new URL(`/app/${slug}/${back}?livoform=${q}`, origin));
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return done("cancelled");

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return done("permission");
  try {
    const t = await exchangeCode(code, `${origin}/api/connections/livoform/callback`);
    const label = t.account?.name || t.account?.email || "Livoform account";
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: "livoform",
      external_id_in: t.account?.id ?? "livoform",
      label,
      scopes_in: t.scope ? t.scope.split(/[\s,]+/).filter(Boolean) : LIVOFORM_SCOPES,
      // Both tokens, sealed: the refresh token when Livoform issues one, otherwise the access token alone.
      secret: seal(JSON.stringify({ refresh: t.refresh_token ?? null, access: t.access_token, expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null })),
      settings_in: {},
    });
    if (error) throw new Error(error.message);
    return done("connected");
  } catch {
    return done("error");
  }
}
