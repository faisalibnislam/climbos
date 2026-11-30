// Public Supabase settings. Both values are safe in the browser: the
// publishable key only works together with row-level security.

/**
 * True in the climbOS Mac app's build of this web app (docs/Plan.md 10.16): it
 * runs on the user's computer behind the app's local server, which also
 * stands in for Supabase on the same origin.
 */
export const CLIMBOS_LOCAL = process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1";

/** Supabase's base URL. In the Mac app it's the local server: the page's own origin, or CLIMBOS_LOCAL_SUPABASE_URL on the server (read at run time). */
export function supabaseUrl(): string | undefined {
  if (CLIMBOS_LOCAL) return typeof window !== "undefined" ? window.location.origin : process.env.CLIMBOS_LOCAL_SUPABASE_URL;
  return process.env.NEXT_PUBLIC_SUPABASE_URL;
}

/** Prefix for public storage links: same-origin ("") in the Mac app, else the Supabase URL. */
export function publicStorageBase(): string | undefined {
  return CLIMBOS_LOCAL ? "" : process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
}

export function supabaseEnv() {
  const url = supabaseUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in apps/web/.env.local (see .env.example).",
    );
  }
  return { url, key };
}

export function supabaseConfigured(): boolean {
  return Boolean(supabaseUrl() && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
}
