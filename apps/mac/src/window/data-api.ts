import type { Caller, Gateway } from "../engine/local-supabase/gateway";
import { LOCAL_SUPABASE_URL } from "../engine/local-supabase/client";
import { fromBase64 } from "../engine/sync/team-core";
import { invoke } from "@tauri-apps/api/core";
import { shell } from "./shell";
import { count, tracing } from "./mem-trace";

// The data layer for the app's own pages (stage 4): Supabase calls from
// client.ts arrive through the shell's data_request, and the desktop bundle's
// through its climbos:// protocol (app_scheme.rs, stage 5); the shell checks
// they come from one of the app's own pages, says which window, and they are
// answered here by the gateway, as the signed-in person, so row-level
// security applies per call. A page may ask for the service role only from
// the main window (server code moving to the client in stage 4 that used
// Supabase's service client).

type DataEvent = { id: string; from: string; request: string; body: string };
type DataMeta = { method: string; url: string; headers: Record<string, string>; service?: boolean };

const te = new TextEncoder();

/** [u32 meta length][meta JSON][body], the packing client.ts reads. */
export function packReply(status: number, headers: Record<string, string>, body: Uint8Array): Uint8Array {
  const meta = te.encode(JSON.stringify({ status, headers }));
  const out = new Uint8Array(4 + meta.length + body.length);
  new DataView(out.buffer).setUint32(0, meta.length, true);
  out.set(meta, 4);
  out.set(body, 4 + meta.length);
  return out;
}

export function serveDataApi(gateway: () => Gateway | null, person: () => Caller) {
  const service: Caller = { role: "service_role", claims: { role: "service_role" } };
  return shell.on<DataEvent>("climbos://data", (e) => {
    void (async () => {
      let reply: Uint8Array;
      try {
        const g = gateway();
        if (!g) throw new Error("climbOS is still starting.");
        // client.ts sends the meta URI-encoded (an invoke header); the shell's climbos:// protocol sends it as JSON.
        const meta = JSON.parse(e.request.startsWith("{") ? e.request : decodeURIComponent(e.request)) as DataMeta;
        const body = e.body ? fromBase64(e.body) : null;
        const caller = meta.service && e.from === "main" ? service : person();
        const res = await g.handle(new Request(`${LOCAL_SUPABASE_URL}${meta.url}`, { method: meta.method, headers: meta.headers, ...(body?.length ? { body: body as Uint8Array<ArrayBuffer> } : {}) }), caller);
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => (headers[k] = v));
        reply = packReply(res.status, headers, new Uint8Array(await res.arrayBuffer()));
      } catch (err) {
        reply = packReply(503, { "content-type": "application/json" }, te.encode(JSON.stringify({ message: err instanceof Error ? err.message : String(err) })));
      }
      if (tracing) count(`reply data ${e.request.slice(0, 90)}`, reply.length);
      await invoke("data_reply", reply.buffer as ArrayBuffer, { headers: { "x-climbos-reply-id": e.id } });
    })();
  });
}
