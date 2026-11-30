import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER } from "@/lib/request-path";
import { APP_PAUSED, isPausedPath } from "@/lib/site-mode";
import { supabaseUrl } from "@/lib/supabase/env";

// Keeps the Supabase session fresh on every request and sends signed-out
// visitors from the app to the sign-in page. This is an optimistic check only:
// every query is still limited by row-level security in the database.
export async function proxy(request: NextRequest) {
  // The app shell's sidebar slot reads the path on pages its routes don't
  // mirror (app/app/@sidebar/default.tsx). Always overwritten here, so a
  // client can't set it; it only picks a workspace, which is then checked.
  request.headers.set(PATH_HEADER, request.nextUrl.pathname);
  // While the web app is paused, only the landing site is served: app pages go
  // to the home page and the app's API answers 404 (src/lib/site-mode.ts).
  if (APP_PAUSED && isPausedPath(request.nextUrl.pathname)) {
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "The climbOS web app is paused." }, { status: 404 });
    }
    const home = request.nextUrl.clone();
    home.pathname = "/";
    home.search = "";
    return NextResponse.redirect(home);
  }
  const url = supabaseUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;
  const needsSignIn =
    path === "/app" || path.startsWith("/app/") || path.startsWith("/onboarding") || path.startsWith("/invite/") || path === "/admin" || path.startsWith("/admin/") || path === "/workspaces";

  if (needsSignIn && !signedIn) {
    const signIn = request.nextUrl.clone();
    signIn.pathname = "/sign-in";
    signIn.search = "";
    signIn.searchParams.set("next", path + request.nextUrl.search);
    return NextResponse.redirect(signIn);
  }
  return response;
}

// Only the paths that use the cookie session. Everything else (the marketing
// site, docs, /p landing pages, /l links, /u unsubscribes, the API under
// /api/v1 and /api/mcp, provider webhooks, static files, and prefetches of
// those) skips the proxy and so never waits on it. Prefetches of app pages
// still run it, so a token is only ever refreshed where the new cookies can be
// saved. Next.js reads this list at build time, so it has to stay literal.
export const config = {
  matcher: [
    "/app/:path*",
    "/admin/:path*",
    "/onboarding/:path*",
    "/invite/:path*",
    "/workspaces",
    "/sign-in",
    "/auth/:path*",
    "/api/search",
    "/api/connections/:path*",
    // Only while the web app is paused (src/lib/site-mode.ts).
    "/docs/:path*",
    "/api/v1/:path*",
    "/api/mcp",
    "/api/admin/:path*",
  ],
};
