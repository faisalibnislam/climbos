// A company website's infrastructure: the TLS certificate (issuer, expiry,
// names), the server, the CDN, the redirect chain, whether http:// moves to
// https://, HSTS, and subdomains. Built from the requests climbOS already
// makes (the home page the weekly watch reads, the crt.sh, DNS and Wayback
// readings stored by the intent watch) plus one cheap check: a TLS handshake
// on port 443 (no HTTP request; the certificate is read even when invalid)
// and one HEAD request to http://<host>/ to see whether it redirects. Both go
// only to public addresses (the same SSRF guard as every fetch) with the
// ClimbosBot user agent, after the site's crawl delay.
//
// Signals (company_signals kind tool_change, category technology): a
// certificate expiring within CERT_SOON_DAYS days (or expired), no HTTPS, and
// a CDN change (keyed like a tool replacement, so it is recorded once).
// Server-only (node:tls); the parsing and signal functions are pure.

import { connect as tlsConnect, type DetailedPeerCertificate, type PeerCertificate } from "node:tls";
import type { SignalDraft } from "./hiring";
import { BOT_USER_AGENT, assertPublicUrl, isPrivateAddress, safeFetch, type FetchLike } from "./http";
import { guardedLookup, pinnedFetch } from "./pinned-fetch";
import { loadRobots, normaliseStart, sameSite } from "./website";

export const CERT_SOON_DAYS = 21;
const TLS_TIMEOUT_MS = 8_000;

export type TlsInfo = {
  issuer: string | null;
  subject: string | null;
  valid_from: string | null;
  valid_to: string | null;
  /** Subject alternative names (DNS names only), at most 100. */
  sans: string[];
  /** Whether the certificate chain checked out for this host name. */
  authorized: boolean;
  /** Why not (Node's verification error code), when it didn't. */
  error: string | null;
  protocol: string | null;
};

export type Hop = { url: string; status: number };

export type Hsts = { max_age: number; include_subdomains: boolean; preload: boolean };

export type InfraReading = {
  url: string | null;
  https: boolean | null;
  http_redirects: boolean | null;
  hsts: Hsts | null;
  server: string | null;
  cdn: string | null;
  redirects: Hop[];
  tls: TlsInfo | null;
  subdomains: { name: string; sources: string[] }[];
  error: string | null;
};

const iso = (d: string | undefined) => {
  if (!d) return null;
  const t = Date.parse(d);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** A certificate's names, as Node gives them ("DNS:a.example, DNS:b.example, IP Address:1.2.3.4"). */
export function parseSans(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/,\s*/).filter((x) => x.startsWith("DNS:")).map((x) => x.slice(4).trim().toLowerCase()).filter(Boolean))].slice(0, 100);
}

const nameOf = (o: Record<string, string | string[] | undefined> | undefined) => {
  if (!o) return null;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  return one(o.O) ?? one(o.CN) ?? null;
};

/** What the TLS check keeps from a peer certificate. */
export function parsePeerCertificate(cert: Partial<PeerCertificate> | null | undefined, authorized: boolean, error: string | null, protocol: string | null): TlsInfo | null {
  if (!cert || !Object.keys(cert).length) return null;
  const subject = cert.subject as Record<string, string | string[] | undefined> | undefined;
  return {
    issuer: nameOf(cert.issuer as Record<string, string | string[] | undefined> | undefined),
    subject: subject ? ((Array.isArray(subject.CN) ? subject.CN[0] : subject.CN) ?? null) : null,
    valid_from: iso(cert.valid_from),
    valid_to: iso(cert.valid_to),
    sans: parseSans(cert.subjectaltname),
    authorized,
    error: error ? String(error).slice(0, 80) : null,
    protocol,
  };
}

type TlsConnect = (opts: { host: string; servername: string; port: number }) => Promise<{ cert: Partial<DetailedPeerCertificate> | null; authorized: boolean; error: string | null; protocol: string | null }>;

/** The real handshake: public addresses only, the certificate read even when it doesn't verify, nothing sent. */
const realTls: TlsConnect = ({ host, servername, port }) =>
  new Promise((resolve, reject) => {
    const socket = tlsConnect({ host, servername, port, rejectUnauthorized: false, lookup: guardedLookup((ip) => !isPrivateAddress(ip)), ALPNProtocols: ["http/1.1"] });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("TLS timed out"));
    }, TLS_TIMEOUT_MS);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const out = { cert, authorized: socket.authorized, error: socket.authorizationError ? String(socket.authorizationError) : null, protocol: socket.getProtocol() };
      socket.end();
      resolve(out);
    });
    socket.once("error", (e) => {
      clearTimeout(timer);
      socket.destroy();
      reject(e);
    });
  });

/** The certificate a host serves on 443 (null when nothing answers with TLS). */
export async function checkTls(host: string, deps: { connect?: TlsConnect } = {}): Promise<TlsInfo | null> {
  const h = host.toLowerCase().replace(/\.$/, "");
  await assertPublicUrl(`https://${h}/`, false);
  try {
    const r = await (deps.connect ?? realTls)({ host: h, servername: h, port: 443 });
    return parsePeerCertificate(r.cert, r.authorized, r.error, r.protocol);
  } catch {
    return null;
  }
}

/** Whether http://<host>/ answers with a redirect to https:// (one HEAD request, no redirects followed). */
export async function probeHttpRedirect(host: string, deps: { fetch?: FetchLike; timeoutMs?: number } = {}): Promise<boolean | null> {
  const url = await assertPublicUrl(`http://${host.toLowerCase()}/`, false);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 6_000);
  try {
    const res = await (deps.fetch ?? guarded())(url.href, { method: "HEAD", redirect: "manual", headers: { "user-agent": BOT_USER_AGENT }, signal: controller.signal });
    await res.body?.cancel().catch(() => {});
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) return new URL(loc, url).protocol === "https:";
    return false;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let guardedFetch: FetchLike | null = null;
const guarded = () => (guardedFetch ??= pinnedFetch((ip) => !isPrivateAddress(ip)));

/** Strict-Transport-Security, read. */
export function parseHsts(v: string | undefined | null): Hsts | null {
  if (!v) return null;
  const age = /max-age\s*=\s*"?(\d{1,10})"?/i.exec(v);
  if (!age) return null;
  return { max_age: Number(age[1]), include_subdomains: /includesubdomains/i.test(v), preload: /\bpreload\b/i.test(v) };
}

/** The CDN in front of a site, from the response headers it adds (null when none is recognisable). */
export function cdnOf(headers: Record<string, string>): string | null {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v);
  const server = (h.server ?? "").toLowerCase();
  const via = (h.via ?? "").toLowerCase();
  if (h["cf-ray"] || server === "cloudflare") return "Cloudflare";
  if (h["x-amz-cf-id"] || via.includes("cloudfront")) return "Amazon CloudFront";
  if (h["x-fastly-request-id"] || h["fastly-debug-digest"] || (h["x-served-by"] ?? "").startsWith("cache-")) return "Fastly";
  if (h["x-akamai-transformed"] || h["akamai-grn"] || server.includes("akamaighost") || server.includes("akamainetstorage")) return "Akamai";
  if (h["x-vercel-id"]) return "Vercel";
  if (h["x-nf-request-id"]) return "Netlify";
  if (h["x-azure-ref"]) return "Azure Front Door";
  if (server.includes("bunnycdn")) return "Bunny CDN";
  if (server.includes("keycdn")) return "KeyCDN";
  if (server.includes("cdn77")) return "CDN77";
  if (h["x-sucuri-id"]) return "Sucuri";
  if (h["x-iinfo"] || (h["x-cdn"] ?? "").toLowerCase().includes("incapsula")) return "Imperva";
  if (h["x-hw"]) return "StackPath";
  if (via.includes("google") || server === "google frontend") return "Google Cloud CDN";
  return null;
}

/** The server header, without anything after a slash version that might be a long list. */
export const serverOf = (headers: Record<string, string>): string | null => {
  const v = Object.entries(headers).find(([k]) => k.toLowerCase() === "server")?.[1];
  return v ? String(v).slice(0, 120) : null;
};

const SUBDOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Subdomains of the company's domain from each source (wildcards and the bare domain left out), sorted. */
export function subdomainsFrom(domain: string, sources: Record<string, readonly string[]>): { name: string; sources: string[] }[] {
  const d = domain.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const out = new Map<string, Set<string>>();
  for (const [source, names] of Object.entries(sources)) {
    for (const raw of names) {
      let n = String(raw).toLowerCase().trim().replace(/\.$/, "");
      if (/^https?:\/\//.test(n)) {
        try {
          n = new URL(n).hostname;
        } catch {
          continue;
        }
      }
      if (n.startsWith("*.") || n === d || !n.endsWith(`.${d}`) || !SUBDOMAIN.test(n)) continue;
      if (!out.has(n)) out.set(n, new Set());
      out.get(n)!.add(source);
    }
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b)).slice(0, 200).map(([name, s]) => ({ name, sources: [...s].sort() }));
}

/** The infrastructure reading from what the home page fetch already gave, plus the TLS check and the http:// probe. */
export function infraFromHome(home: { url: string; status: number; headers: Record<string, string>; redirects?: Hop[] } | null, extra: { tls: TlsInfo | null; httpRedirects: boolean | null; subdomains: { name: string; sources: string[] }[] }): InfraReading {
  const headers = home?.headers ?? {};
  const https = home ? new URL(home.url).protocol === "https:" && !!extra.tls?.authorized : extra.tls ? extra.tls.authorized : null;
  const hsts = home && new URL(home.url).protocol === "https:" ? parseHsts(headers["strict-transport-security"]) : null;
  return {
    url: home?.url ?? null,
    https,
    http_redirects: extra.httpRedirects,
    hsts,
    server: serverOf(headers),
    cdn: cdnOf(headers),
    redirects: [...(home?.redirects ?? []), ...(home ? [{ url: home.url, status: home.status }] : [])].slice(-10),
    tls: extra.tls,
    subdomains: extra.subdomains,
    error: home ? null : "The home page didn't answer.",
  };
}

const daysBetween = (a: string, b: number) => Math.floor((Date.parse(a) - b) / 86_400_000);

/**
 * Signals from a new reading against the last one: a certificate expiring
 * soon (or expired), no HTTPS, a CDN change. The first reading is a baseline
 * for the CDN (nothing changed), but a certificate that is about to expire
 * or a site without HTTPS is news the first time it is seen.
 */
export function infraSignals(prev: { cdn: string | null } | null, now: InfraReading, opts: { at: string }): SignalDraft[] {
  const out: SignalDraft[] = [];
  const at = Date.parse(opts.at);
  const url = now.url && /^https?:\/\//.test(now.url) ? now.url : null;
  const validTo = now.tls?.valid_to ?? null;
  if (validTo) {
    const days = daysBetween(validTo, at);
    if (days <= CERT_SOON_DAYS) {
      out.push({
        kind: "tool_change",
        title: days < 0 ? `Their website's TLS certificate expired on ${validTo.slice(0, 10)}` : `Their website's TLS certificate expires in ${days} day${days === 1 ? "" : "s"} (${validTo.slice(0, 10)})`,
        reason: days < 0 ? "TLS certificate expired" : `TLS certificate expires on ${validTo.slice(0, 10)}`,
        detail: { change: days < 0 ? "certificate_expired" : "certificate_expiring", valid_to: validTo, issuer: now.tls?.issuer ?? null, days },
        strength: days < 0 ? 0.55 : 0.45,
        eventAt: opts.at,
        source: "website",
        sourceUrl: url,
        dedupeKey: `infra:cert:${days < 0 ? "expired" : "expiring"}:${validTo.slice(0, 10)}`,
      });
    }
  }
  // No HTTPS: the home page is served over http:// and nothing on 443 verifies for the host.
  if (now.url && now.url.startsWith("http://") && !(now.tls?.authorized ?? false)) {
    out.push({
      kind: "tool_change",
      title: "Their website has no working HTTPS",
      reason: "Website served without HTTPS",
      detail: { change: "no_https", tls_error: now.tls?.error ?? (now.tls ? null : "no TLS answer on port 443") },
      strength: 0.5,
      eventAt: opts.at,
      source: "website",
      sourceUrl: url,
      dedupeKey: `infra:no-https:${opts.at.slice(0, 7)}`,
    });
  }
  if (prev?.cdn && now.cdn && prev.cdn !== now.cdn) {
    out.push({
      kind: "tool_change",
      title: `Replaced ${prev.cdn} with ${now.cdn} (CDN)`,
      reason: `Switched CDN: ${prev.cdn} to ${now.cdn}`,
      detail: { tool: now.cdn, previous_tool: prev.cdn, group: "cdn", change: "replaced" },
      strength: 0.5,
      eventAt: opts.at,
      source: "website",
      sourceUrl: url,
      // The same key as a tool replacement (tools.ts toolSignals): seen by both, recorded once.
      dedupeKey: `tool:replace:${prev.cdn.toLowerCase()}:${now.cdn.toLowerCase()}`,
    });
  }
  return out;
}

/**
 * The home page's answer for "Check now" (outside the weekly watch): robots.txt first,
 * then one GET of the home page. Null when robots.txt says no, the page doesn't
 * answer, or it redirects to another site.
 */
export async function readHome(website: string, deps: { fetch?: FetchLike; timeoutMs?: number } = {}): Promise<{ url: string; status: number; headers: Record<string, string>; redirects: Hop[] } | null> {
  const start = await assertPublicUrl(normaliseStart(website), false);
  const timeout = deps.timeoutMs ?? 10_000;
  const robots = await loadRobots(start.origin, deps.fetch, timeout);
  if (!robots.isAllowed(start.href)) return null;
  try {
    const home = await safeFetch(start.href, { fetch: deps.fetch, timeoutMs: timeout, maxBytes: 200_000 });
    if (!sameSite(new URL(home.url), start)) return null;
    return { url: home.url, status: home.status, headers: home.headers, redirects: home.redirects ?? [] };
  } catch {
    return null;
  }
}
