/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/server/lib/audit/url-policy.ts.
 * Adapted for climbOS: DNS checks use Node's resolver instead of DNS over
 * HTTPS, start-URL parsing returns the site origin, and the Cloudflare,
 * Shopify and crawler-access code is gone.
 */
import { lookup } from "@climbos/platform/dns";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
  "100.100.100.200",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
];

function normalizeHost(hostname: string): string {
  let host = hostname.toLowerCase().trim();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host.includes("%")) {
    host = host.split("%", 1)[0] ?? "";
  }
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

export function isPrivateIpv4(host: string): boolean {
  const parts = normalizeHost(host)
    .split(".")
    .map((x) => Number(x));
  if (
    parts.length !== 4 ||
    parts.some((x) => !Number.isInteger(x) || x < 0 || x > 255)
  ) {
    return false;
  }
  const a = parts[0]!;
  const b = parts[1]!;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function parseMappedIpv4FromIpv6(host: string): string | null {
  const normalized = normalizeHost(host);
  if (!normalized.startsWith("::ffff:")) return null;
  const mapped = normalized.slice("::ffff:".length);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(mapped)) {
    return mapped;
  }
  const segments = mapped.split(":").filter(Boolean);
  if (segments.length !== 2) return null;
  const high = Number.parseInt(segments[0]!, 16);
  const low = Number.parseInt(segments[1]!, 16);
  if (
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    high < 0 ||
    high > 0xffff ||
    low < 0 ||
    low > 0xffff
  ) {
    return null;
  }
  const a = (high >> 8) & 0xff;
  const b = high & 0xff;
  const c = (low >> 8) & 0xff;
  const d = low & 0xff;
  return `${a}.${b}.${c}.${d}`;
}

export function isPrivateIpv6(host: string): boolean {
  const value = normalizeHost(host);
  if (value === "::1" || value === "::") return true;
  if (value.startsWith("fc") || value.startsWith("fd")) return true;
  if (
    value.startsWith("fe8") ||
    value.startsWith("fe9") ||
    value.startsWith("fea") ||
    value.startsWith("feb")
  ) {
    return true;
  }
  const mappedIpv4 = parseMappedIpv4FromIpv6(value);
  return mappedIpv4 !== null && isPrivateIpv4(mappedIpv4);
}

function isIpLiteral(host: string): boolean {
  const normalized = normalizeHost(host);
  return /^\d+\.\d+\.\d+\.\d+$/.test(normalized) || normalized.includes(":");
}

export function isBlockedHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  if (isIpLiteral(host)) {
    return isPrivateIpv4(host) || isPrivateIpv6(host);
  }
  return false;
}

/**
 * Synchronous SSRF check for every URL the crawler is about to request
 * (links, redirect targets, sitemap entries): http(s) only, no credentials,
 * no private or loopback IP literals, no internal hostnames.
 */
export function isCrawlableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (!isStandardPort(parsed)) return false;
  return !isBlockedHost(parsed.hostname);
}

/** Only the default web ports: no probing other services on a host. */
function isStandardPort(url: URL): boolean {
  return url.port === "" || url.port === "80" || url.port === "443";
}

/** True for addresses the crawler may connect to (used by the pinned DNS lookup). */
export function isPublicAddress(ip: string): boolean {
  return !isBlockedHost(ip) && isIpLiteral(ip);
}

/**
 * Turn what an owner pastes ("acme.com", "https://www.acme.com/about?x=1")
 * into the site's origin ("https://acme.com", "https://www.acme.com").
 * Returns null for anything that is not a public http(s) website.
 */
export function normaliseSiteUrl(input: string): string | null {
  let raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (!/^https?:\/\//i.test(raw)) return null;
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw)) {
    // "mailto:x", "javascript:..." (but not "acme.com:8080")
    return null;
  } else {
    raw = `https://${raw.replace(/^\/+/, "")}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (!isStandardPort(parsed)) return null;
  const host = normalizeHost(parsed.hostname);
  if (isBlockedHost(host)) return null;
  // A public website needs a dotted name or a public IP address.
  if (!host.includes(".") && !isIpLiteral(host)) return null;
  return parsed.origin;
}

export type HostCheck = (hostname: string) => Promise<boolean>;

/**
 * DNS check: false when the hostname resolves to a private address or can't
 * be resolved at all (fail closed). Cached per hostname. The fetch itself is
 * pinned too (see pinned-fetch.ts), so a later DNS answer can't differ.
 */
export function createDnsHostCheck(): HostCheck {
  const cache = new Map<string, Promise<boolean>>();
  return (hostname: string) => {
    const host = normalizeHost(hostname);
    if (isIpLiteral(host)) return Promise.resolve(!isBlockedHost(host));
    let pending = cache.get(host);
    if (!pending) {
      pending = lookup(host, { all: true, verbatim: true })
        .then(
          (addresses) =>
            addresses.length > 0 &&
            !addresses.some(
              ({ address }) => isPrivateIpv4(address) || isPrivateIpv6(address),
            ),
        )
        .catch(() => false);
      cache.set(host, pending);
    }
    return pending;
  };
}
