import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeUrl, isMailboxProvider, mailboxOptions, newPkce } from "@/lib/outreach-mailbox";
import { safeNext } from "@/lib/safe-next";
import { workspaceBySlug } from "@/lib/workspaces";

// "Connect Gmail" / "Connect Outlook" on Outreach › Mailboxes: the owner signs in
// with Google or Microsoft and allows sending (and reading reply headers).
// State and the PKCE verifier live in a short-lived httpOnly cookie.
export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const origin = request.nextUrl.origin;
  const ws = await workspaceBySlug(slug);
  if (!ws) return NextResponse.redirect(new URL("/app", origin));
  // Where to come back to (a run waiting for the mailbox), only within this workspace.
  const wanted = safeNext(request.nextUrl.searchParams.get("next"), "");
  const next = wanted.startsWith(`/app/${ws.slug}/`) ? wanted : `/app/${ws.slug}/outreach/mailboxes`;
  const back = new URL(next, origin);
  if (!isMailboxProvider(provider) || !mailboxOptions()[provider]) return NextResponse.redirect(back);
  if (ws.role !== "owner") {
    back.searchParams.set("mailbox", "permission");
    return NextResponse.redirect(back);
  }
  const { state, verifier, challenge } = newPkce();
  (await cookies()).set("mb_oauth", JSON.stringify({ state, verifier, slug: ws.slug, provider, next }), {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https"),
    maxAge: 600,
    path: "/api/connections/mailbox",
  });
  return NextResponse.redirect(authorizeUrl(provider, `${origin}/api/connections/mailbox/${provider}/callback`, state, challenge));
}
