import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { cloud, site } from "@/server/cloud";
import { addressFor, COOKIE, googleOn, kept } from "@/server/google";
import { deviceName, ipOf, isMacApp, keep } from "@/server/session";

/** Google sends the browser back here. A session opens only for an invited address, and only up to the authenticator step. */
export async function GET(request: NextRequest) {
  const jar = await cookies(), saved = kept(jar.get(COOKIE.name)?.value), p = request.nextUrl.searchParams;
  jar.set(COOKIE.name, "", { ...COOKIE.options, maxAge: 0 });
  const back = (problem: string, next = "/app") => NextResponse.redirect(`${site()}/sign-in?${new URLSearchParams({ next, google: problem })}`);
  if (!googleOn()) return back("off");
  if (!saved || p.get("state") !== saved.state) return back("failed");
  if (p.get("error")) return back("cancelled", saved.next);
  const email = await addressFor(p.get("code") ?? "", saved.verifier);
  if (!email) return back("failed", saved.next);
  const h = request.headers;
  const r = await cloud("auth.google", { email, ip: ipOf(h), client: isMacApp(h) ? "mac" : "web", device: deviceName(h.get("user-agent") ?? "") }).catch(() => null);
  if (!r) return back("failed", saved.next);
  if (!r.ok) return back("reason" in r ? r.reason : "failed", saved.next);
  await keep(r.token, 30);
  return NextResponse.redirect(`${site()}/sign-in?${new URLSearchParams({ next: saved.next })}`);
}
