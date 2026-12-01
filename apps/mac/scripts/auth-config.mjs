// The climbOS sign-in service baked into a build: the Convex site URL of the
// app in apps/auth (Google sign-in, the team's invite list and join bundle).
// The URL is public, so it is committed. Every build uses the production
// deployment (the team's real invite list), everyday local builds included, so
// invites made from any Mac reach the same list. CLIMBOS_AUTH_URL overrides it
// (e.g. DEV_AUTH_URL for testing changes to apps/auth).

/** apps/auth's dev deployment (hallowed-walrus-849). */
export const DEV_AUTH_URL = "https://hallowed-walrus-849.convex.site";

/** apps/auth's production deployment (polite-cobra-661), deployed 2026-12-01. */
export const PRODUCTION_AUTH_URL = "https://polite-cobra-661.convex.site";

/** The sign-in service's site URL, without a trailing slash. */
export function authUrl() {
  const url = process.env.CLIMBOS_AUTH_URL?.trim() || PRODUCTION_AUTH_URL;
  return url.replace(/\/+$/, "");
}
