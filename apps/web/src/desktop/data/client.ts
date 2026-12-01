// The one Supabase client the desktop pages use.
//
// Today it talks HTTP to the engine's local Supabase stand-in on the page's
// own origin (127.0.0.1, PostgREST-style /rest/v1, /auth/v1, /storage/v1),
// signed in with the session cookie the engine set at launch
// (/__climbos/launch). Stage 3 moves the database into the window and gives
// an in-process, supabase-js-compatible client: swap TRANSPORT below for it.
// Nothing else changes; every page reaches the database through db().
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseEnv } from "@/lib/supabase/env";

/** HTTP to the engine's local server, with @supabase/ssr's cookie session (the same cookie the Next.js pages use). */
function httpClient(): SupabaseClient {
  const { url, key } = supabaseEnv();
  return createBrowserClient(url, key);
}

// Stage 3: `const TRANSPORT = inProcessClient;` (one line).
const TRANSPORT: () => SupabaseClient = httpClient;

let client: SupabaseClient | null = null;

/** The signed-in person's Supabase client (row-level security applies, as on the server). */
export function db(): SupabaseClient {
  return (client ??= TRANSPORT());
}

/** For tests: use this client instead. */
export function setDesktopClient(c: SupabaseClient | null): void {
  client = c;
}
