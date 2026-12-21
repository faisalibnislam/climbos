// Runs before every request: sends a team's own address to its shared reports, and sets the security headers.
import { NextResponse, type NextRequest } from "next/server";

const home = new URL(process.env.SITE_URL ?? "http://localhost:3000").host;
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers), host = (request.headers.get("host") ?? "").toLowerCase(), path = request.nextUrl.pathname;
  headers.delete("x-report-host");
  const own = host === home || host === `www.${home}` || host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.endsWith(".vercel.app");
  if (!own) {
    // Only reports and the link that stops emailed ones answer here, so an unknown address never shows the app or a sign-in page.
    if (/^\/stop\/[\w-]+$/.test(path)) return NextResponse.next({ request: { headers } });
    headers.set("x-report-host", host.replace(/:\d+$/, ""));
    const url = request.nextUrl.clone();
    // A client page keeps its own address; everything else is a report.
    url.pathname = /^\/p\/[\w-]+$/.test(path) ? path : `/r${path === "/" ? "/none" : path}`;
    return NextResponse.rewrite(url, { request: { headers } });
  }
  const dev = process.env.NODE_ENV !== "production", response = NextResponse.next({ request: { headers } });
  if (!/^\/(r|p|stop)\//.test(path)) response.headers.set("content-security-policy", [
    "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", `img-src 'self' data: blob: https:${dev ? " http://127.0.0.1:*" : ""}`, "font-src 'self'", `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; "));
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!dev) response.headers.set("strict-transport-security", "max-age=63072000; includeSubDomains");
  return response;
}
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
