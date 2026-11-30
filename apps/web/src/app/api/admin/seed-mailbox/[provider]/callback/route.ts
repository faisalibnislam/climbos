import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeMailboxCode, isMailboxProvider } from "@/lib/outreach-mailbox";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";

// Google or Microsoft sends staff back here; the refresh token is sealed and
// saved by admin_save_seed_mailbox(), which checks the caller is a platform owner.
export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const back = (result: string) => NextResponse.redirect(new URL(`/admin/outreach-engine?seed=${result}`, request.nextUrl.origin));
  const jar = await cookies();
  const saved = jar.get("seed_oauth")?.value;
  jar.delete({ name: "seed_oauth", path: "/api/admin/seed-mailbox" });
  let verifier = "";
  try {
    const s = JSON.parse(saved ?? "{}") as { state?: string; verifier?: string; provider?: string };
    if (!s.state || s.state !== request.nextUrl.searchParams.get("state") || s.provider !== provider || !s.verifier) return back("expired");
    verifier = s.verifier;
  } catch {
    return back("expired");
  }
  const code = request.nextUrl.searchParams.get("code");
  if (!isMailboxProvider(provider) || !code) return back("cancelled");
  try {
    const grant = await exchangeMailboxCode(provider, code, `${request.nextUrl.origin}/api/admin/seed-mailbox/${provider}/callback`, verifier);
    const supabase = await createClient();
    const { error } = await supabase.rpc("admin_save_seed_mailbox", {
      provider_in: provider,
      address_in: grant.address,
      purposes_in: ["placement"],
      auth_in: "oauth",
      secret_in: seal(grant.refreshToken),
      scopes_in: grant.scopes,
    });
    return back(error ? "failed" : "connected");
  } catch {
    return back("failed");
  }
}
