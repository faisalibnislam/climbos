// The one Supabase client the desktop pages use. Every page reaches the
// database through db(); which transport it uses depends on where the page is:
//
// - climbos://localhost (window mode, the default since stage 5): the shell
//   serves the bundle on its own scheme (apps/mac/src-tauri/src/app_scheme.rs)
//   and passes /rest/v1, /auth/v1 and /storage/v1 to the background window's
//   data layer, which answers as the person signed in on this Mac. No session
//   or cookie: supabase-js gets a stand-in address (it only takes http and
//   https) and a fetch that sends each call to the page's own scheme.
// - http://127.0.0.1 (CLIMBOS_RUNTIME=node, the 1.1 engine, and development):
//   HTTP to the engine's local Supabase stand-in on the page's origin, signed
//   in with the session cookie the engine set at launch (/__climbos/launch).
import { createBrowserClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseEnv } from "@/lib/supabase/env";

/** The shell's scheme for the bundle (app_scheme.rs). */
export const APP_SCHEME = "climbos:";

/** What supabase-js is given on climbos:// (it refuses other schemes); never fetched, every call is rewritten to the page's scheme. */
export const SCHEME_STAND_IN = "http://climbos.localhost";

/** Whether this page is the bundle on the shell's scheme (no local server, no session cookie). */
export function onAppScheme(): boolean {
  return typeof window !== "undefined" && window.location.protocol === APP_SCHEME;
}

/** A fetch that sends supabase-js's calls to the stand-in address to `origin` (the page's own scheme) instead. */
export function schemeFetch(origin: string, base: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(`${SCHEME_STAND_IN}/`)) return base(input, init);
    const to = `${origin}${url.slice(SCHEME_STAND_IN.length)}`;
    return base(input instanceof Request ? new Request(to, input) : to, init);
  };
}

/**
 * The client on climbos://: calls go to the shell, which answers as the person signed in. The publishable key as
 * the Authorization header makes supabase-js ask /auth/v1/user for getUser() (the window answers with the person)
 * instead of looking for a session it doesn't have. Storage links (signed and public URLs) name the page's scheme.
 */
function schemeClient(): SupabaseClient {
  const { key } = supabaseEnv();
  const origin = `${window.location.protocol}//${window.location.host}`;
  const c = createClient(SCHEME_STAND_IN, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${key}` }, fetch: schemeFetch(origin) },
  });
  // Storage requests go through the fetch above anyway; this makes the links it builds point at the page's scheme.
  (c.storage as unknown as { url: string }).url = `${origin}/storage/v1`;
  return withoutRealtime(c);
}

/** HTTP to the engine's local server, with @supabase/ssr's cookie session (the same cookie the Next.js pages use). */
function httpClient(): SupabaseClient {
  const { url, key } = supabaseEnv();
  return withoutRealtime(createBrowserClient(url, key));
}

type ChannelStatus = "SUBSCRIBED" | "CHANNEL_ERROR" | "TIMED_OUT" | "CLOSED";

/**
 * The engine's local server has no realtime socket (/realtime/v1/websocket answered 404 on every
 * subscribe). Here no socket is opened: every channel reports CLOSED straight away, so job progress
 * (lib/use-job-request.ts) and the notification bell poll, exactly as they do when realtime drops.
 */
export function withoutRealtime(c: SupabaseClient): SupabaseClient {
  const channel = () => {
    const ch = {
      on: () => ch,
      subscribe: (cb?: (status: ChannelStatus, err?: Error) => void) => {
        if (cb) queueMicrotask(() => cb("CLOSED"));
        return ch;
      },
      unsubscribe: async () => "ok" as const,
      send: async () => "ok" as const,
    };
    return ch;
  };
  return Object.assign(c, { channel, removeChannel: async () => "ok" as const, removeAllChannels: async () => [] });
}

const TRANSPORT = (): SupabaseClient => (onAppScheme() ? schemeClient() : httpClient());

let client: SupabaseClient | null = null;

/** The signed-in person's Supabase client (row-level security applies, as on the server). */
export function db(): SupabaseClient {
  return (client ??= TRANSPORT());
}

/** For tests: use this client instead. */
export function setDesktopClient(c: SupabaseClient | null): void {
  client = c;
}
