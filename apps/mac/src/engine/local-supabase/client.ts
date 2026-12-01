import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Caller, Gateway } from "./gateway";

// supabase-js over the local Supabase stand-in, in-process: a fetch that hands
// each request straight to the gateway (gateway.ts) instead of the network.
// Code written against Supabase (`.from()`, `.rpc()`, `.storage`) runs
// unchanged, and every call still runs as its caller, so row-level security
// applies exactly as on the web app's server (docs/mac-architecture-plan.md stage 3).

/** The address supabase-js is given; it is never fetched over the network. */
export const LOCAL_SUPABASE_URL = "http://supabase.climbos.internal";
/** What SUPABASE_URL and APP_URL are for the worker's tasks with no local server (stage 5): the engine answers it in-process, and so does the background window for its own tasks. */
export const ENGINE_INTERNAL_URL = "http://engine.climbos.internal";
export const LOCAL_PUBLISHABLE_KEY = "sb_publishable_climbos_local";

/** Who calls: the signed-in person (their claims), or the service role for the app's own work. */
export type CallerSource = Caller | (() => Caller | Promise<Caller>);

/** A fetch that answers from the gateway; requests to any other address are refused. */
export function gatewayFetch(gateway: Pick<Gateway, "handle">, caller: CallerSource): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request && !init ? input : new Request(input, init);
    if (!request.url.startsWith(`${LOCAL_SUPABASE_URL}/`)) throw new TypeError(`The local data layer only answers ${LOCAL_SUPABASE_URL}, not ${request.url}`);
    const who = typeof caller === "function" ? await caller() : caller;
    return gateway.handle(request, who);
  };
}

/** supabase-js on the local database, as `caller`. Sessions aren't kept: the caller is fixed per client (or looked up per call). */
export function createLocalClient<Db = any>(gateway: Pick<Gateway, "handle">, caller: CallerSource): SupabaseClient<Db> {
  return createClient<Db>(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: gatewayFetch(gateway, caller) },
  });
}

export const serviceCaller: Caller = { role: "service_role", claims: { role: "service_role" } };

/** The caller for a signed-in person (what PostgREST would take from their JWT). */
export const personCaller = (person: { id: string; email: string }): Caller => ({
  role: "authenticated",
  claims: { sub: person.id, email: person.email, role: "authenticated", aud: "authenticated" },
});
