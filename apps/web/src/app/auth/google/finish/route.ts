import { NextResponse, type NextRequest } from "next/server";
import { site } from "@/server/cloud";
import { redeem } from "@/server/google";
import { isMacApp, keep } from "@/server/session";

/** The Mac app opens this with the ticket its sign-in window brought back and the verifier only it knows. The authenticator step follows for someone who has two-factor on. */
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams, got = isMacApp(request.headers) ? redeem(p.get("ticket"), p.get("verifier")) : null;
  if (!got) return NextResponse.redirect(`${site()}/sign-in?google=failed`);
  await keep(got.token, 30);
  return NextResponse.redirect(`${site()}/sign-in?${new URLSearchParams({ next: got.next })}`);
}
