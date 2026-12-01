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
