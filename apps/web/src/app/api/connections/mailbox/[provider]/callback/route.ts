import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeMailboxCode, isMailboxProvider, MailboxConnectError } from "@/lib/outreach-mailbox";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Google or Microsoft sends the owner back here. The refresh token is sealed
// with CONNECTIONS_KEY and saved by save_outreach_mailbox(), which checks the
// caller owns the workspace. Nothing about the token reaches the page.
export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const origin = request.nextUrl.origin;
  const jar = await cookies();
  const saved = jar.get("mb_oauth")?.value;
  jar.delete({ name: "mb_oauth", path: "/api/connections/mailbox" });
  let slug = "";
  let verifier = "";
  try {
    const s = JSON.parse(saved ?? "{}") as { state?: string; verifier?: string; slug?: string; provider?: string };
    slug = s.slug ?? "";
    verifier = s.verifier ?? "";
    if (!s.state || s.state !== request.nextUrl.searchParams.get("state") || s.provider !== provider || !verifier) throw new Error("state");
  } catch {
    return NextResponse.redirect(new URL(slug ? `/app/${slug}/leads/outreach?mailbox=expired` : "/app", origin));
  }
  const back = (result: string) => NextResponse.redirect(new URL(`/app/${slug}/leads/outreach?mailbox=${result}`, origin));
  if (!isMailboxProvider(provider)) return back("failed");
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back("cancelled");

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role !== "owner") return back("permission");
  try {
    const grant = await exchangeMailboxCode(provider, code, `${origin}/api/connections/mailbox/${provider}/callback`, verifier);
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_outreach_mailbox", {
      ws: ws.id,
      provider_in: provider,
      address_in: grant.address,
      scopes_in: grant.scopes,
      secret: seal(grant.refreshToken),
    });
    if (error) throw new Error(error.message);
    return back(`connected-${provider}`);
  } catch (e) {
    if (e instanceof MailboxConnectError) return back(e.code);
    console.error("[outreach] mailbox connect failed", e instanceof Error ? e.message : e);
    return back("failed");
  }
}
