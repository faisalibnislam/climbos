// The climbOS sign-in service baked into a build: the Convex site URL of the
// app in apps/auth (Google sign-in, the team's invite list and join bundle).
// The URL is public, so a default is committed: the dev deployment.
//
// CLIMBOS_AUTH_URL overrides it. release.mjs sets the production deployment's
// URL (see PRODUCTION_AUTH_URL below) once it exists.

/** apps/auth's dev deployment (hallowed-walrus-849). */
export const DEV_AUTH_URL = "https://hallowed-walrus-849.convex.site";

/**
 * apps/auth's production deployment, for release builds. Empty until it is
 * deployed (`pnpm --filter @climbos/auth deploy`); release.mjs then sets
 * CLIMBOS_AUTH_URL to it.
 */
export const PRODUCTION_AUTH_URL = "";

/** The sign-in service's site URL, without a trailing slash. */
export function authUrl() {
  const url = process.env.CLIMBOS_AUTH_URL?.trim() || DEV_AUTH_URL;
  return url.replace(/\/+$/, "");
}
