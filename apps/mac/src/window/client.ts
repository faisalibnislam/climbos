import { invoke } from "@tauri-apps/api/core";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { LOCAL_PUBLISHABLE_KEY, LOCAL_SUPABASE_URL } from "../engine/local-supabase/client";

// The in-window data API for the app's own pages (docs/mac-architecture-plan.md
// stage 4 converts the Next.js server pages to client pages that use this).
//
//   const supabase = createAppClient();
//   const { data, error } = await supabase.from("contacts").select("id, name").eq("workspace_id", ws);
//   await supabase.rpc("create_workspace", { ws_name, ws_slug });
//   await supabase.storage.from("exports").download(path);
//
// It is supabase-js, so code written for the web app's server works as it is.
// Every call goes to the background window's data layer (data-api.ts) through
// the shell, runs as the person signed in on this Mac, and row-level security
// applies exactly as on Supabase. `createAppClient({ service: true })` is the
// service role (what the web app's createServiceClient() was); only the main
// window may use it. Needs CLIMBOS_RUNTIME=window during stage 3.

const td = new TextDecoder();

async function appFetch(input: RequestInfo | URL, init: RequestInit | undefined, service: boolean): Promise<Response> {
  const request = input instanceof Request && !init ? input : new Request(input, init);
  if (!request.url.startsWith(`${LOCAL_SUPABASE_URL}/`)) throw new TypeError(`The app's data layer only answers ${LOCAL_SUPABASE_URL}, not ${request.url}`);
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => (headers[k] = v));
  const meta = { method: request.method, url: request.url.slice(LOCAL_SUPABASE_URL.length), headers, service };
  const body = request.method === "GET" || request.method === "HEAD" ? new ArrayBuffer(0) : await request.arrayBuffer();
  const raw = new Uint8Array(await invoke<ArrayBuffer>("data_request", body, { headers: { "x-climbos-request": encodeURIComponent(JSON.stringify(meta)) } }));
  const metaLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
  const out = JSON.parse(td.decode(raw.subarray(4, 4 + metaLen))) as { status: number; headers: Record<string, string> };
  const data = raw.subarray(4 + metaLen);
  const noBody = out.status === 204 || out.status === 304 || request.method === "HEAD";
  return new Response(noBody ? null : data, { status: out.status, headers: out.headers });
}

export function createAppClient<Db = any>(opts: { service?: boolean } = {}): SupabaseClient<Db> {
  return createClient<Db>(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => appFetch(input, init, opts.service === true) },
  });
}
