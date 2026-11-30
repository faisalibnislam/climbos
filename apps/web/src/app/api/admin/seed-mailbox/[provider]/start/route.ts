import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeUrl, isMailboxProvider, mailboxOptions, newPkce } from "@/lib/outreach-mailbox";
import { createClient } from "@/lib/supabase/server";

// Staff connect a Gmail or Outlook seed mailbox (placement tests, warm-up
// partners, DMARC reports) with the same one-click sign-in customers use.
export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const back = new URL("/admin/outreach-engine", request.nextUrl.origin);
  if (!isMailboxProvider(provider) || !mailboxOptions()[provider]) return NextResponse.redirect(back);
  const supabase = await createClient();
  const { data: role } = await supabase.rpc("platform_admin_role");
  if (role !== "owner" && role !== "admin") return NextResponse.redirect(back);
  const { state, verifier, challenge } = newPkce();
  (await cookies()).set("seed_oauth", JSON.stringify({ state, verifier, provider }), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.origin.startsWith("https"),
    maxAge: 600,
    path: "/api/admin/seed-mailbox",
  });
  return NextResponse.redirect(authorizeUrl(provider, `${request.nextUrl.origin}/api/admin/seed-mailbox/${provider}/callback`, state, challenge));
}
