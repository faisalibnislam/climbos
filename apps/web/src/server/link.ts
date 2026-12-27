// A link a test is about, fetched once on our server and kept as a file, so the runner never has to reach out for it.
import { cut } from "@climbos/cloud/cut";
import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivate, webAddress, type Kind } from "@climbos/engine";
import { robotsSay } from "@climbos/cloud/robots";
import { MAX_SIZE, MIMES } from "@climbos/cloud/uploads";
import { Agent } from "undici";
import { CloudError } from "./cloud";

export const SHOWN = "A Page test can show PDFs, pictures and pasted text. Upload one of those instead.";
export const EMAIL_SHOWN = "An email test reads an .eml or .html file, pasted text or a link to the web version. Use one of those instead.";
/** What a test of this kind is told when it is given something it can't read. */
export const shownFor = (kind: Pick<Kind, "inbox">) => (kind.inbox ? EMAIL_SHOWN : SHOWN);
const NOT_OPENED = "That link didn’t open. Try again or upload the file.";
const SIGN_IN = "That link needs a sign-in. Upload the file instead.";
/** Why a link was refused, for a caller that treats some reasons differently. */
export type Refused = { /** What the server answered, or 413 for a file over the caller's own limit. */ status?: number; /** The address typed has a name that leads to a private one. Never set for a redirect. */ inside?: boolean; /** With a 503, how its page begins. */ said?: string };
const refuse = (message: string, why: Refused = {}): never => { throw Object.assign(new CloudError("invalid", message), why); };
const SECONDS = 30, MOST_HOPS = 5;

/** The address of something to test, as a full one. Refuses what isn't one and, unless a Mac plays the test, one that isn't open to the internet. */
export const address = (typed: string, mac = false): string => {
  const url = webAddress(typed);
  if (!url) return refuse("That isn’t a web address.");
  if (!mac && isPrivate(url)) return refuse("That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet.");
  return url;
};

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
/** Refuses an address that isn't open to the internet, by its name and by where the name leads. Gives up when `signal` does. */
async function checked(typed: string, signal: AbortSignal): Promise<{ url: URL; addresses: { address: string; family: number }[] }> {
  const address = webAddress(typed);
  if (!address || isPrivate(address)) return refuse(NOT_OPENED);
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (signal.aborted) return refuse(NOT_OPENED);
  const stopped = new Promise<never>((_, reject) => { if (signal.aborted) reject(signal.reason); else signal.addEventListener("abort", () => reject(signal.reason), { once: true }); });
  stopped.catch(() => {});
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await Promise.race([lookup(host, { all: true }), stopped]).catch(() => []);
  if (!found.length) return refuse(NOT_OPENED);
  if (found.some((f) => reserved(f.address))) return refuse(NOT_OPENED, { inside: true });
  return { url, addresses: found };
}
const unescaped = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const nameOf = (url: URL, mime: string) => cut(unescaped(url.pathname.split("/").filter(Boolean).at(-1) ?? ""), 120) || `link.${mime === "application/pdf" ? "pdf" : mime === "text/html" ? "html" : "txt"}`;

/** A connection that only goes to the addresses that were checked, so a name that answers differently the second time can't lead inside. */
const pinned = (addresses: { address: string; family: number }[]) => new Agent({
  connect: { lookup: (_host, options, done) => { const cb = done as (e: Error | null, a: unknown, f?: number) => void; if ((options as { all?: boolean }).all) cb(null, addresses); else cb(null, addresses[0]!.address, addresses[0]!.family); } },
});
/** The first 64 KB of an answer, as text. */
async function beginning(response: Response): Promise<string> {
  const reader = response.body?.getReader(), decoder = new TextDecoder();
  let text = "";
  for (let size = 0; reader && size < 65_536;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength; text += decoder.decode(value, { stream: true });
  }
  await reader?.cancel().catch(() => {});
  return text;
}
/** How fetchPublic reads one address: the types it takes, the most bytes, how long it waits, what it asks for, and what a refused type is told. */
export type PublicFetch = { allowed(mime: string): boolean; most: number; seconds: number; accept: string; shown?: string; /** Stops it early. */ signal?: AbortSignal; /** Asked before each redirect is followed, with the address it leads to. It throws to stay away. */ before?(address: string): Promise<void> };
/**
 * A file on the open internet, fetched once. The name and every redirect's name are checked against private addresses,
 * and each connection goes only to the addresses checked. Everything, the name lookups too, stops after `seconds`.
 */
export async function fetchPublic(typed: string, o: PublicFetch): Promise<{ bytes: Uint8Array; mime: string; charset?: string; name: string }> {
  // A timer of our own rather than AbortSignal.timeout, so the wait is the same one the tests' clock moves.
  const control = new AbortController(), timer = setTimeout(() => control.abort(new Error("timed out")), o.seconds * 1000), signal = o.signal ? AbortSignal.any([o.signal, control.signal]) : control.signal;
  let agent: Agent | undefined, response: Response | undefined, whole = false;
  try {
    let { url, addresses } = await checked(typed, signal);
    agent = pinned(addresses);
    for (let hop = 0; ; hop++) {
      response = await fetch(url, { redirect: "manual", signal, dispatcher: agent, headers: { accept: o.accept, "user-agent": "climbOS link reader" } } as RequestInit);
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) break;
      if (hop >= MOST_HOPS) return refuse(NOT_OPENED);
      await response.body?.cancel().catch(() => {});
      agent.close().catch(() => {});
      ({ url, addresses } = await checked(new URL(next, url).toString(), signal).catch(() => refuse(NOT_OPENED)));
      await o.before?.(url.toString());
      agent = pinned(addresses);
    }
    if (response.status === 401 || response.status === 403) return refuse(SIGN_IN, { status: response.status });
    // A bot check often comes with a 503, and only its words tell it from a site that is down.
    if (response.status === 503) return refuse(NOT_OPENED, { status: 503, said: await beginning(response) });
    if (!response.ok) return refuse(NOT_OPENED, { status: response.status });
    const mime = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!o.allowed(mime)) return refuse(o.shown ?? SHOWN);
    const tooBig = () => refuse(`That file is over ${Math.round(o.most / 1024 / 1024)} MB. Upload a smaller one.`, { status: 413 });
    if (Number(response.headers.get("content-length")) > o.most) return tooBig();
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    for (;;) {
      const { done, value } = reader ? await reader.read() : { done: true as const, value: undefined };
      if (done || !value) break;
      size += value.byteLength;
      if (size > o.most) { await reader!.cancel().catch(() => {}); return tooBig(); }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.byteLength; }
    whole = true;
    const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1];
    return { bytes, mime, ...(charset ? { charset } : {}), name: nameOf(url, mime) };
  } catch (e) {
    if (e instanceof CloudError) throw e;
    return refuse(NOT_OPENED);
  } finally {
    clearTimeout(timer);
    // What was refused isn't read to its end: its body and its connection are let go at once.
    if (whole) agent?.close().catch(() => {});
    else { response?.body?.cancel().catch(() => {}); agent?.destroy().catch(() => {}); }
  }
}
/** The file a link leads to, if `allowed` takes its type. Follows a few redirects, each checked like the first address. */
export const fetchLink = (typed: string, allowed: (mime: string) => boolean) =>
  fetchPublic(typed, { allowed: (m) => MIMES.includes(m) && allowed(m), most: MAX_SIZE, seconds: SECONDS, accept: MIMES.filter(allowed).join(", ") });
/** Whether a link names a Word or PowerPoint file, which a Page test can't show, so it is refused before anything is opened. */
export const namesOffice = (typed: string): boolean => { const url = webAddress(typed); return Boolean(url && /\.(?:doc|dot|ppt|pps|pot)[xm]?$/i.test(unescaped(new URL(url).pathname))); };
/**
 * Whether a website's robots.txt lets climbOS open this address: a file that allows it, or none at all. Anything that can't be read, such as a
 * server error or a file over 500 KB, isn't permission. Never throws.
 */
export const robotsAllow = async (address: string, signal: AbortSignal): Promise<boolean> => (await robotsAt(address, signal)) === "yes";
/** The same, with whether nothing answered there at all, as at a bare address whose website only lives behind www. */
export async function robotsAt(address: string, signal: AbortSignal): Promise<"yes" | "no" | "silent"> {
  try {
    const url = new URL(address), path = url.pathname + url.search;
    let inside = false;
    const answer = await fetchPublic(new URL("/robots.txt", url).href, { allowed: (m) => !m || m.startsWith("text/"), most: 500 * 1024, seconds: 5, accept: "text/plain", signal })
      .then((r) => ({ status: 200, text: new TextDecoder().decode(r.bytes) }), (e: Refused) => { inside = Boolean(e.inside); return e.status ? { status: e.status, text: "" } : null; });
    return answer === null && !inside ? "silent" : robotsSay(answer, path) === "yes" ? "yes" : "no";
  } catch { return "no"; }
}
