import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { emailFromIdToken, exchangeCode, listAnalyticsProperties, listSearchConsoleSites } from "@/lib/google";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = jar.get("g_oauth")?.value;
  jar.delete("g_oauth");
  let slug = "";
  let next: string | null = null;
  try {
    const { state, slug: s, next: n } = JSON.parse(saved ?? "{}") as { state?: string; slug?: string; next?: string };
    slug = s ?? "";
    next = typeof n === "string" && n.startsWith(`/app/${slug}/`) && /^\/app\/[a-z0-9-]+\/[a-zA-Z0-9/_-]{1,200}$/.test(n) ? n : null;
    if (!state || state !== request.nextUrl.searchParams.get("state")) throw new Error("state");
  } catch {
    return NextResponse.redirect(new URL(slug ? `/app/${slug}/measure?error=expired` : "/app", origin));
  }
  const back = (q: string) => NextResponse.redirect(new URL(`/app/${slug}/measure?${q}`, origin));
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back("error=cancelled");

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return back("error=permission");
  try {
    const tokens = await exchangeCode(code, `${origin}/api/connections/google/callback`);
    if (!tokens.refresh_token) return back("error=no-refresh");
    const email = emailFromIdToken(tokens.id_token) ?? "Google account";
    const [sites, properties] = await Promise.all([
      listSearchConsoleSites(tokens.access_token).catch(() => []),
      listAnalyticsProperties(tokens.access_token).catch(() => []),
    ]);
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: "google",
      external_id_in: email,
      label: email,
      scopes_in: tokens.scope.split(" "),
      secret: seal(tokens.refresh_token),
      settings_in: { searchConsoleSites: sites, analyticsProperties: properties },
    });
    if (error) throw new Error(error.message);
    return next ? NextResponse.redirect(new URL(`${next}?connected=google`, origin)) : back("connected=google");
  } catch {
    return back("error=google");
  }
}
