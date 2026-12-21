// A link a test is about, fetched once on our server and kept as a file, so the runner never has to reach out for it.
import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivate, webAddress } from "@climbos/engine";
import { MAX_SIZE, MIMES } from "@climbos/cloud/uploads";
import { CloudError } from "./cloud";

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
  return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("ff");
}
/** Refuses an address that isn't open to the internet, by its name and by where the name leads. */
async function checked(typed: string): Promise<URL> {
  const address = webAddress(typed);
  if (!address || isPrivate(address)) return refuse(NOT_OPENED);
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!found.length || found.some((f) => reserved(f.address))) return refuse(NOT_OPENED);
  return url;
}
const nameOf = (url: URL, mime: string) => decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "").slice(0, 120) || `link.${mime === "application/pdf" ? "pdf" : mime === "text/html" ? "html" : "txt"}`;

/** The file a link leads to. Follows a few redirects, each checked like the first address. */
export async function fetchLink(typed: string): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  let url = await checked(typed), response: Response | undefined;
  const signal = AbortSignal.timeout(SECONDS * 1000);
  try {
    for (let hop = 0; ; hop++) {
      response = await fetch(url, { redirect: "manual", signal, headers: { accept: MIMES.join(", "), "user-agent": "climbOS link reader" } });
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) break;
      if (hop >= MOST_HOPS) return refuse(NOT_OPENED);
      await response.body?.cancel();
      url = await checked(new URL(next, url).toString());
    }
    if (response.status === 401 || response.status === 403) return refuse(SIGN_IN);
    if (!response.ok) return refuse(NOT_OPENED);
    const mime = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!MIMES.includes(mime)) return refuse("climbOS can’t read that kind of file. Upload a PDF, picture, video, email or text file.");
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
    return { bytes, mime, name: nameOf(url, mime) };
  } catch (e) {
    if (e instanceof CloudError) throw e;
    return refuse(NOT_OPENED);
  }
}
