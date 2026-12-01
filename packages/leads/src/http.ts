// Polite, SSRF-safe HTTP for the lead finder and website enrichment.
//
// Every request identifies the bot, follows redirects by hand so each hop is
// checked, refuses private and internal addresses, refuses social networks
// (we only record their profile URLs, never fetch them), caps the body size
// and aborts slow requests.

import { lookup } from "@climbos/platform/dns";
import { isIP } from "@climbos/platform/net";
import { pinnedFetch } from "./pinned-fetch";

export const BOT_USER_AGENT = "ClimbosBot/1.0 (+https://climbos.app/bot)";
/** Product token used to match robots.txt groups. */
export const BOT_TOKEN = "ClimbosBot";

export type FetchLike = typeof fetch;

export class BlockedUrlError extends Error {
  override name = "BlockedUrlError";
}

export type SafeResponse = {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  /** The redirects followed on the way (address and status of each hop), when there were any. */
  redirects?: { url: string; status: number }[];
};

export type SafeFetchOptions = {
  fetch?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  accept?: string;
  userAgent?: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  /** Extra request headers, such as an API key (only for trusted, fixed API endpoints). */
  headers?: Record<string, string>;
  /** Skip the private-address checks (only for trusted, fixed API endpoints). */
  trustedEndpoint?: boolean;
};

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1_500_000;

/** Hosts we never fetch: social networks forbid scraping. Profile URLs are recorded only. */
const NEVER_FETCH_HOSTS = [
  "linkedin.com",
  "facebook.com",
  "fb.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "tiktok.com",
  "youtube.com",
  "youtu.be",
  "threads.net",
  "pinterest.com",
];

export function isSocialHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return NEVER_FETCH_HOSTS.some((s) => h === s || h.endsWith(`.${s}`));
}

const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

function isInternalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h === "metadata" || h === "metadata.google.internal") return true;
  if (!h.includes(".")) return true; // single-label names resolve on the local network
  return INTERNAL_SUFFIXES.some((s) => h.endsWith(s));
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isPrivateV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  return PRIVATE_V4.some(([base, bits]) => {
    const b = ipv4ToInt(base)!;
    const size = 2 ** (32 - bits);
    return n >= b && n < b + size;
  });
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  // Embedded IPv4 tail (::ffff:1.2.3.4)
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]!);
    if (n === null) return null;
    s = s.slice(0, -v4[1]!.length) + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array<string>(Math.max(0, fill)).fill("0"), ...tail].map((g) => parseInt(g || "0", 16));
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  return groups;
}

function isPrivateV6(ip: string): boolean {
  const g = expandV6(ip);
  if (!g) return true;
  const [a, b] = g as [number, number, ...number[]];
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((a & 0xff00) === 0xff00) return true; // multicast
  if (a === 0x2001 && b === 0x0db8) return true; // documentation
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96): check the embedded IPv4.
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const nat64 = a === 0x64 && b === 0xff9b && g.slice(2, 6).every((x) => x === 0);
  if (mapped || nat64) {
    const v4 = `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
    return isPrivateV4(v4);
  }
  return false;
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind === 6) return isPrivateV6(ip);
  return true;
}

/**
 * Throws BlockedUrlError unless the URL is http(s) on a standard port and its
 * host is a public name or public IP literal. With `resolveDns`, every address
 * the name resolves to must be public too.
 */
export async function assertPublicUrl(raw: string | URL, resolveDns: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError(`Not a valid URL: ${String(raw)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError(`Only http and https are allowed: ${url.href}`);
  }
  if (url.username || url.password) throw new BlockedUrlError("URLs with credentials are not allowed");
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new BlockedUrlError(`Non-standard port blocked: ${url.port}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isSocialHost(host)) throw new BlockedUrlError(`Social networks are never fetched: ${host}`);
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new BlockedUrlError(`Private or internal address blocked: ${host}`);
    return url;
  }
  if (isInternalHostname(host)) throw new BlockedUrlError(`Internal hostname blocked: ${host}`);
  if (resolveDns) {
    let addrs: { address: string }[];
    try {
      addrs = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw new BlockedUrlError(`Could not resolve ${host}`);
    }
    if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) {
      throw new BlockedUrlError(`${host} resolves to a private or internal address`);
    }
  }
  return url;
}

function headersToRecord(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let received = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const remaining = maxBytes - received;
    if (value.byteLength >= remaining) {
      out += decoder.decode(value.subarray(0, remaining), { stream: false });
      await reader.cancel().catch(() => {});
      return out;
    }
    received += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

/**
 * Fetches a URL with the bot's User-Agent, manual redirect checks, a timeout
 * and a body cap. When the default fetch is used, DNS answers are checked for
 * private addresses too, and the connection is pinned to the checked answer
 * (an injected fetch is trusted to do its own resolution).
 */
// One pooled dispatcher for every untrusted request: its DNS lookup refuses private
// answers at connect time, so the address checked is the address connected to.
let guarded: FetchLike | null = null;
const guardedFetch = (): FetchLike => (guarded ??= pinnedFetch((ip) => !isPrivateAddress(ip)));

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const resolveDns = !opts.fetch && !opts.trustedEndpoint;
  const doFetch = opts.fetch ?? (opts.trustedEndpoint ? globalThis.fetch : guardedFetch());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? 5;

  let current = opts.trustedEndpoint ? new URL(rawUrl) : await assertPublicUrl(rawUrl, resolveDns);
  let method = opts.method ?? "GET";
  let body = opts.body;
  const hops: { url: string; status: number }[] = [];

  for (let hop = 0; ; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    try {
      const headers: Record<string, string> = {
        "user-agent": opts.userAgent ?? BOT_USER_AGENT,
        accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "accept-language": "en",
      };
      if (body !== undefined) headers["content-type"] = opts.contentType ?? "application/x-www-form-urlencoded";
      // Extra headers (API keys) go only to a trusted endpoint, and only on the first request:
      // never to a page climbOS is crawling, and never along a redirect to another server.
      if (opts.headers && opts.trustedEndpoint && hop === 0) for (const [k, v] of Object.entries(opts.headers)) headers[k.toLowerCase()] = v;
      const res = await doFetch(current.href, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= maxRedirects) throw new Error(`Too many redirects from ${rawUrl}`);
        hops.push({ url: current.href, status: res.status });
        const next = new URL(res.headers.get("location")!, current);
        current = opts.trustedEndpoint ? next : await assertPublicUrl(next, resolveDns);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          body = undefined;
        }
        continue;
      }
      const text = await readCapped(res, maxBytes);
      return { url: current.href, status: res.status, headers: headersToRecord(res.headers), body: text, ...(hops.length ? { redirects: hops } : {}) };
    } finally {
      clearTimeout(timer);
    }
  }
}
