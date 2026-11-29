/*
 * Copyright (c) 2026 Ben Senescu. MIT License (see packages/seo/LICENSE-OpenSEO).
 * Ported from OpenSEO src/server/lib/audit/url-utils.ts.
 * Adapted for climbOS: dropped URL templates, the canonical key and the
 * Shopify path rules.
 */

/**
 * Click and campaign tracking params. They never change the document and every
 * variant canonicalises to the clean URL, so keeping them makes the crawler
 * fetch the same page again and spend its page budget on duplicates.
 */
const TRACKING_PARAMS = new Set([
  "_pos",
  "_sid",
  "_ss",
  "_kx",
  "srsltid",
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
]);

/**
 * Normalize a URL for deduplication: resolve against a base, strip the
 * fragment, drop tracking params (unless `keepTrackingParams`), sort the
 * query and lowercase the hostname. Trailing slashes are preserved: many CMSs
 * 301 /path to /path/, and collapsing them would loop.
 */
export function normalizeUrl(
  url: string,
  base?: string,
  { keepTrackingParams = false } = {},
): string | null {
  try {
    const parsed = new URL(url, base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = "";
    if (!keepTrackingParams) {
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (TRACKING_PARAMS.has(key) || key.startsWith("utm_")) {
          parsed.searchParams.delete(key);
        }
      }
    }
    parsed.searchParams.sort();
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return null;
  }
}

function getEffectivePort(parsed: URL): string {
  if (parsed.port) return parsed.port;
  return parsed.protocol === "https:" ? "443" : "80";
}

function areEquivalentHostnames(a: string, b: string): boolean {
  const hostA = a.toLowerCase();
  const hostB = b.toLowerCase();
  if (hostA === hostB) return true;
  return hostA === `www.${hostB}` || hostB === `www.${hostA}`;
}

/**
 * Whether a URL belongs to the same crawl boundary as the crawl target:
 * same hostname (www and non-www count as one), same protocol and port, or an
 * http -> https upgrade on default ports.
 */
export function isSameOrigin(url: string, origin: string): boolean {
  try {
    const parsedUrl = new URL(url);
    const parsedOrigin = new URL(origin);
    if (!areEquivalentHostnames(parsedUrl.hostname, parsedOrigin.hostname)) {
      return false;
    }
    const originProtocol = parsedOrigin.protocol.toLowerCase();
    const urlProtocol = parsedUrl.protocol.toLowerCase();
    const originPort = getEffectivePort(parsedOrigin);
    const urlPort = getEffectivePort(parsedUrl);
    if (originProtocol === urlProtocol) {
      return originPort === urlPort;
    }
    return (
      originProtocol === "http:" &&
      urlProtocol === "https:" &&
      originPort === "80" &&
      urlPort === "443"
    );
  } catch {
    return false;
  }
}

/** Files a crawl can follow a link to but cannot audit as a page. */
const NON_DOCUMENT_EXTENSIONS =
  /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot|mp4|webm|m4v|mov|avi|mp3|wav|ogg|m4a|flac|css|js|mjs|json|xml|txt|map|zip|gz|tgz|tar|rar|7z|dmg|exe|pdf|docx?|xlsx?|pptx?)$/i;

/**
 * Whether a same-origin URL is worth a page fetch. Links to images, fonts,
 * scripts and other files are not pages. Cloudflare's reserved `/cdn-cgi/`
 * paths are skipped too: its email obfuscation rewrites mailto links to
 * `/cdn-cgi/l/email-protection`, which answers crawlers with a 404.
 */
export function isAuditablePageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (NON_DOCUMENT_EXTENSIONS.test(parsed.pathname)) return false;
  return !parsed.pathname.startsWith("/cdn-cgi/");
}
