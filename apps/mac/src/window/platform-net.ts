import { invoke } from "@tauri-apps/api/core";
import { setNetBackend, type LookupAddress, type NetBackend, type PinnedResponse } from "@climbos/platform/backend";

// The shims' network backend in the background window (packages/platform
// backend.ts): DNS and the pinned fetch through the shell's Rust
// (src-tauri/src/net.rs). Errors come back as JSON {code, message} and become
// Node-style errors with that code (ENOTFOUND, ENODATA, ETIMEOUT, EBLOCKED…).

function nodeError(e: unknown): Error {
  const text = e instanceof Error ? e.message : String(e);
  try {
    const { code, message } = JSON.parse(text) as { code: string; message: string };
    if (code === "EBLOCKED") return Object.assign(new Error(message), { name: "BlockedAddressError", code });
    return Object.assign(new Error(message), { code });
  } catch {
    return new Error(text);
  }
}

const base64 = (s: string) => {
  const b = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(bin);
};

export const windowNet: NetBackend = {
  async lookup(host, family) {
    try {
      return await invoke<LookupAddress[]>("net_dns", { kind: "lookup", name: host, family });
    } catch (e) {
      throw nodeError(e);
    }
  },
  async resolve(name, type, opts) {
    try {
      return await invoke<unknown[]>("net_dns", { kind: type, name, timeoutMs: opts.timeoutMs, tries: opts.tries });
    } catch (e) {
      throw nodeError(e);
    }
  },
  async fetchPinned(req) {
    const meta = { url: req.url, address: req.address, method: req.method, headers: req.headers, timeoutMs: req.timeoutMs, maxBytes: req.maxBytes, refusePrivate: req.refusePrivate };
    const body = req.body ?? new Uint8Array(0);
    let out: ArrayBuffer;
    try {
      out = await invoke<ArrayBuffer>("net_fetch_pinned", body.byteLength ? body.slice().buffer : new ArrayBuffer(0), { headers: { "x-climbos-request": base64(JSON.stringify(meta)) } });
    } catch (e) {
      throw nodeError(e);
    }
    const bytes = new Uint8Array(out);
    const n = new DataView(out).getUint32(0, false);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n))) as Omit<PinnedResponse, "body">;
    return { ...head, body: bytes.slice(4 + n) };
  },
};

export function useWindowNet(): void {
  setNetBackend(windowNet);
}
