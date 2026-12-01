import { invoke } from "@tauri-apps/api/core";
import { resolveMx, resolveTxt, lookup } from "@climbos/platform/dns";
import { BlockedAddressError, pinnedFetch } from "@climbos/platform/pinned-fetch";
import { setNetBackend, type LookupAddress, type NetBackend, type PinnedResponse } from "@climbos/platform/backend";
import type { PeerCertificateResult } from "@climbos/platform/tls";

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
  // SMTP and IMAP for the outreach engine (src-tauri/src/mail.rs); errors stay JSON for @climbos/platform/mail.
  mailSmtp: (request) => invoke("mail_smtp", { request }),
  mailImap: (request) => invoke("mail_imap", { request }),
  async tlsPeer(host, port, timeoutMs) {
    try {
      return await invoke<PeerCertificateResult>("net_tls_peer", { host, port, timeoutMs });
    } catch (e) {
      throw nodeError(e);
    }
  },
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

const PRIVATE = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1$|f[cd]|fe80)/i;

/** CLIMBOS_NET_CHECK: the shims' DNS and pinned fetch through the shell, once, into the log. */
export async function netCheck(log: (line: string) => void): Promise<void> {
  const step = async (name: string, run: () => Promise<string>) => {
    const t0 = performance.now();
    try {
      log(`[net] check ${name}: ${await run()} (${Math.round(performance.now() - t0)} ms)`);
    } catch (e) {
      log(`[net] check ${name}: ${e instanceof Error ? `${e.name} ${(e as { code?: string }).code ?? ""} ${e.message}` : String(e)} (${Math.round(performance.now() - t0)} ms)`);
    }
  };
  const publicOnly = (ip: string) => !PRIVATE.test(ip);
  await step("lookup", async () => JSON.stringify(await lookup("example.com", { all: true })));
  await step("mx", async () => (await resolveMx("gmail.com")).map((m) => m.exchange).sort().join(","));
  await step("txt", async () => String((await resolveTxt("gmail.com")).some((t) => t.join("").startsWith("v=spf1"))));
  await step("nxdomain", async () => JSON.stringify(await resolveMx("no-such-name-climbos.invalid")));
  await step("pinned", async () => {
    const r = await pinnedFetch(publicOnly)("https://example.com/");
    return `${r.status} ${(await r.text()).length} bytes`;
  });
  await step("redirect", async () => {
    const r = await pinnedFetch(publicOnly)("http://github.com/");
    return `${r.status} ${r.url} redirected=${r.redirected}`;
  });
  await step("tls", async () => {
    const r = await windowNet.tlsPeer!("example.com", 443, 8_000);
    return `authorized=${r.authorized} ${r.protocol} valid_to=${r.cert?.valid_to} names=${(r.cert?.subjectaltname ?? "").split(",").length}`;
  });
  await step("tls expired", async () => `error=${(await windowNet.tlsPeer!("expired.badssl.com", 443, 8_000)).error}`);
  await step("private refused", async () => {
    try {
      await pinnedFetch(publicOnly)("http://localhost:9/");
      return "NOT refused";
    } catch (e) {
      return e instanceof BlockedAddressError ? "refused" : `other error: ${String(e)}`;
    }
  });
}
