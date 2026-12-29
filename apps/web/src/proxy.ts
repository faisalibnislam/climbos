// Runs before every request: sends a team's own address to its shared reports, and sets the security headers.
import { NextResponse, type NextRequest } from "next/server";
import { madeAnew, policy } from "@/lib/csp";

const home = new URL(process.env.SITE_URL ?? "http://localhost:3000").host;
const FONT = /^\/fonts\/[\w-]+\.woff2$/;
/** Mail apps show an email on a page of their own, and a browser loads a font for another page only with this. */
const forAll = (response: NextResponse) => { response.headers.set("access-control-allow-origin", "*"); return response; };
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers), host = (request.headers.get("host") ?? "").toLowerCase(), path = request.nextUrl.pathname;
  headers.delete("x-report-host");
  // For the app's layout, which can't see the address: where to come back to after signing in.
  headers.set("x-path", path + request.nextUrl.search);
  const own = host === home || host === `www.${home}` || host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.endsWith(".vercel.app");
  if (!own) {
    // Only reports, the links in a team's emails and their fonts answer here, so an unknown address never shows the app or a sign-in page.
    if (/^\/stop\/[\w-]+$/.test(path)) return NextResponse.next({ request: { headers } });
    if (FONT.test(path)) return forAll(NextResponse.next({ request: { headers } }));
    headers.set("x-report-host", host.replace(/:\d+$/, ""));
    if (/^\/audit\/(news\/)?[\w-]{20,64}$/.test(path)) return NextResponse.next({ request: { headers } });
    const url = request.nextUrl.clone();
    url.pathname = `/r${path === "/" ? "/none" : path}`;
    return NextResponse.rewrite(url, { request: { headers } });
  }
  const dev = process.env.NODE_ENV !== "production", mark = madeAnew(path) ? btoa(crypto.randomUUID()) : undefined, rules = policy(dev, process.env.CLOUD_URL, mark);
  // Next reads the mark from here and puts it on its own scripts. A visitor can't bring one.
  headers.delete("x-nonce"); headers.delete("content-security-policy");
  if (mark) { headers.set("x-nonce", mark); headers.set("content-security-policy", rules); }
  const response = NextResponse.next({ request: { headers } });
  if (!/^\/(r|stop|audit)\//.test(path)) response.headers.set("content-security-policy", rules);
  response.headers.set("x-content-type-options", "nosniff");
  // What is set here wins over a route's own header. An address under /link/ holds a one-time code or state, so no other page is told of it.
  response.headers.set("referrer-policy", path.startsWith("/link/") ? "no-referrer" : "strict-origin-when-cross-origin");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!dev) response.headers.set("strict-transport-security", "max-age=63072000; includeSubDomains");
  return FONT.test(path) ? forAll(response) : response;
}
export const config = { matcher: ["/((?!_next/static|_next/image|faces/).*)"] };
