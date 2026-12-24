// Runs before every request: sends a team's own address to its shared reports, and sets the security headers.
import { NextResponse, type NextRequest } from "next/server";
import { policy } from "@/lib/csp";

const home = new URL(process.env.SITE_URL ?? "http://localhost:3000").host;
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers), host = (request.headers.get("host") ?? "").toLowerCase(), path = request.nextUrl.pathname;
  headers.delete("x-report-host");
  // For the app's layout, which can't see the address: where to come back to after signing in.
  headers.set("x-path", path + request.nextUrl.search);
  const own = host === home || host === `www.${home}` || host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.endsWith(".vercel.app");
  if (!own) {
    // Only reports and the link that stops emailed ones answer here, so an unknown address never shows the app or a sign-in page.
    if (/^\/stop\/[\w-]+$/.test(path)) return NextResponse.next({ request: { headers } });
    headers.set("x-report-host", host.replace(/:\d+$/, ""));
    const url = request.nextUrl.clone();
    url.pathname = `/r${path === "/" ? "/none" : path}`;
    return NextResponse.rewrite(url, { request: { headers } });
  }
  const dev = process.env.NODE_ENV !== "production", response = NextResponse.next({ request: { headers } });
  if (!/^\/(r|stop|audit)\//.test(path)) response.headers.set("content-security-policy", policy(dev, process.env.CLOUD_URL));
  response.headers.set("x-content-type-options", "nosniff");
  // What is set here wins over a route's own header. An address under /link/ holds a one-time code or state, so no other page is told of it.
  response.headers.set("referrer-policy", path.startsWith("/link/") ? "no-referrer" : "strict-origin-when-cross-origin");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!dev) response.headers.set("strict-transport-security", "max-age=63072000; includeSubDomains");
  return response;
}
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
