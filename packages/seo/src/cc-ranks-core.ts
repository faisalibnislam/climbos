// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Common Crawl ranks: names, types and the pure helpers (cc-ranks.ts adds the
// rank file on disk). Kept apart so code without a filesystem (the Mac app's
// background window) can share them.

export const WEBGRAPH_PAGE = "https://commoncrawl.org/web-graphs";
export const WEBGRAPH_DATA = "https://data.commoncrawl.org/projects/hyperlinkgraph";
/** Used when the web graph page can't be read. */
export const DEFAULT_WEBGRAPH_RELEASE = "cc-main-2026-sep-oct-nov";
export type RankLevel = "domain" | "host";

export const BUCKETS = 65_536;
export const PARTITIONS = 256;
export const TEMP_RECORD = 12;
export const RECORD = 8;
export const INDEX_VERSION = 1;
/** A release is looked for at most once a week. */
export const RELEASE_CHECK_MS = 7 * 24 * 3_600_000;

export type HostRank = {
  source: "Common Crawl";
  release: string;
  level: RankLevel;
  /** The name that matched (the registered domain for "shop.acme.com" at the domain level). */
  name: string;
  /** Harmonic centrality rank, 1 is the best linked. */
  rank: number;
  of: number;
  /** Share of all domains ranked above it, as a percentage (0.01 = the top 0.01%). */
  topPercent: number;
};

export type RankStatus =
  | { state: "ready"; release: string; level: RankLevel; count: number; indexBytes: number; builtAt: string; tookSeconds?: number }
  | { state: "downloading" | "building"; release: string; percent: number; detail: string; updatedAt: string; startedAt: string }
  | { state: "failed"; release: string; error: string; updatedAt: string }
  | { state: "missing" };

/** A lookup never downloads: until an Owner or Admin downloads the rank file (Admin › Settings), it's "missing". */
export type RankLookup = { state: "ready"; rank: HostRank | null } | { state: "missing" } | { state: "off"; reason: string };

// ---- names and hashing ----

/** "www.acme.com" -> "com.acme.www", the form the rank files use. */
export const reverseHost = (host: string) => host.split(".").reverse().join(".");

/** The names to try for a site, longest first: "shop.acme.co.uk" -> shop.acme.co.uk, acme.co.uk (domain) or the host and its www twin (host). */
export function rankCandidates(site: string, level: RankLevel): string[] {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(site.trim()) ? site.trim() : `https://${site.trim()}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return [];
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return [];
  if (level === "host") return host.startsWith("www.") ? [host, host.slice(4)] : [host, `www.${host}`];
  const labels = host.replace(/^www\./, "").split(".");
  const out: string[] = [];
  for (let i = 0; labels.length - i >= 2; i++) out.push(labels.slice(i).join("."));
  return out;
}

/** Two independent 32-bit hashes (FNV-1a and a murmur-mixed djb2) of a byte string. */
export function fingerprint(bytes: Uint8Array, start = 0, end = bytes.length): [number, number] {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = start; i < end; i++) {
    const c = bytes[i]!;
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) ^ c) | 0;
  }
  b ^= b >>> 16;
  b = Math.imul(b, 0x85ebca6b);
  b ^= b >>> 13;
  b = Math.imul(b, 0xc2b2ae35);
  b ^= b >>> 16;
  return [a >>> 0, b >>> 0];
}

const enc = new TextEncoder();

// ---- building the index ----


const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The newest release named in the web graph page's HTML ("cc-main-2026-sep-oct-nov"). */
export function newestRelease(html: string): string | null {
  const found = [...new Set(html.match(/cc-main-\d{4}-[a-z]{3}-[a-z]{3}-[a-z]{3}/g) ?? [])];
  const order = (r: string) => {
    const [, , y, , , last] = r.split("-");
    const m = MONTHS.indexOf(last ?? "");
    return Number(y) * 12 + (m < 0 ? 0 : m);
  };
  return found.sort((a, b) => order(b) - order(a))[0] ?? null;
}

export function rankFileUrl(release: string, level: RankLevel): string {
  return `${WEBGRAPH_DATA}/${release}/${level}/${release}-${level}-ranks.txt.gz`;
}

// ---- the store: download once, on demand ----
