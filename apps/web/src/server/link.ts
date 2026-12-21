// A link a test is about, fetched once on our server and kept as a file, so the runner never has to reach out for it.
import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivate, webAddress } from "@climbos/engine";
import { MAX_SIZE, MIMES } from "@climbos/cloud/uploads";
import { Agent } from "undici";
import { CloudError } from "./cloud";

export const SHOWN = "A Page test can show PDFs, pictures and pasted text. Upload one of those instead.";
const NOT_OPENED = "That link didn’t open. Try again or upload the file.";
const SIGN_IN = "That link needs a sign-in. Upload the file instead.";
const refuse = (message: string): never => { throw new CloudError("invalid", message); };
const SECONDS = 30, MOST_HOPS = 5;

/** An address only this network can reach: our own server, a router, a cloud's metadata service. */
function reserved(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return reserved(mapped[1]!);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const h = ip.toLowerCase();
  // Forms that carry an IPv4 address inside: NAT64 (64:ff9b::/96), 6to4 (2002::/16) and the old IPv4-compatible ::a.b.c.d.
  return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("ff") || h.startsWith("64:ff9b:") || h.startsWith("2002:") || h.startsWith("2001:0:") || h.startsWith("2001::") || /^::[0-9a-f:.]+$/.test(h);
}
/** Refuses an address that isn't open to the internet, by its name and by where the name leads. */
async function checked(typed: string): Promise<{ url: URL; addresses: { address: string; family: number }[] }> {
  const address = webAddress(typed);
  if (!address || isPrivate(address)) return refuse(NOT_OPENED);
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true }).catch(() => []);
  if (!found.length || found.some((f) => reserved(f.address))) return refuse(NOT_OPENED);
  return { url, addresses: found };
}
const unescaped = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const nameOf = (url: URL, mime: string) => unescaped(url.pathname.split("/").filter(Boolean).at(-1) ?? "").slice(0, 120) || `link.${mime === "application/pdf" ? "pdf" : mime === "text/html" ? "html" : "txt"}`;

/** A connection that only goes to the addresses that were checked, so a name that answers differently the second time can't lead inside. */
const pinned = (addresses: { address: string; family: number }[]) => new Agent({
  connect: { lookup: (_host, options, done) => { const cb = done as (e: Error | null, a: unknown, f?: number) => void; if ((options as { all?: boolean }).all) cb(null, addresses); else cb(null, addresses[0]!.address, addresses[0]!.family); } },
});
/** The file a link leads to, if `allowed` takes its type. Follows a few redirects, each checked like the first address. */
export async function fetchLink(typed: string, allowed: (mime: string) => boolean): Promise<{ bytes: Uint8Array; mime: string; charset?: string; name: string }> {
  let { url, addresses } = await checked(typed), response: Response | undefined, agent = pinned(addresses);
  const signal = AbortSignal.timeout(SECONDS * 1000);
  try {
    for (let hop = 0; ; hop++) {
      response = await fetch(url, { redirect: "manual", signal, dispatcher: agent, headers: { accept: MIMES.join(", "), "user-agent": "climbOS link reader" } } as RequestInit);
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) break;
      if (hop >= MOST_HOPS) return refuse(NOT_OPENED);
      await response.body?.cancel();
      agent.close().catch(() => {});
      ({ url, addresses } = await checked(new URL(next, url).toString()));
      agent = pinned(addresses);
    }
    if (response.status === 401 || response.status === 403) return refuse(SIGN_IN);
    if (!response.ok) return refuse(NOT_OPENED);
    const mime = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!MIMES.includes(mime) || !allowed(mime)) return refuse(SHOWN);
    const tooBig = () => refuse("That file is over 25 MB. Upload a smaller one.");
    if (Number(response.headers.get("content-length")) > MAX_SIZE) return tooBig();
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    for (;;) {
      const { done, value } = reader ? await reader.read() : { done: true as const, value: undefined };
      if (done || !value) break;
      size += value.byteLength;
      if (size > MAX_SIZE) { await reader!.cancel(); return tooBig(); }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.byteLength; }
    const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1];
    return { bytes, mime, ...(charset ? { charset } : {}), name: nameOf(url, mime) };
  } catch (e) {
    if (e instanceof CloudError) throw e;
    return refuse(NOT_OPENED);
  } finally { agent.close().catch(() => {}); }
}
