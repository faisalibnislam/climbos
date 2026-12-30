// What climbOS shows a website about itself: the key that the website's owner made for it, or else its own signature (sign.ts). An owner handed out the one and the other is a name, so neither is a way around a check.
// A key is as good as a password, so it goes to its one address, over https, and nowhere else: not to another host, not to the page's scripts and not into a log.

import type { Signer } from "./sign.ts";

/** The headers of a key, and the one address (host) they were made for. */
export type Key = { host: string; headers: Record<string, string> };
export type Badge = {
  /** Addresses the runner asks for itself instead of the browser: the website's own, with and without "www." and "https", since a visit that starts on one is often moved to the other. */
  covers: RegExp;
  /** What to send along with a request for this address, or null for nothing. */
  headers(url: string): Record<string, string> | null;
  /** The address the owner's key is for, when there is one. */
  keyFor: string | null;
  /** Takes in what an answer says of the site. True when the same request should be made once more, signed in the form this site reads. */
  heard(url: string, headers: Record<string, string>): boolean;
};

/** An address with "www." and one without it, whichever it is. */
const both = (host: string) => [host, host.startsWith("www.") ? host.slice(4) : `www.${host}`];
const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : null);

const coversOf = (hosts: readonly string[]) => new RegExp(`^https?://(?:${hosts.map(plain).join("|")})(?=[/?#]|$)`, "i");
/** Nothing to show. The runner still asks for this website itself, and so hears where it wants to send a visit before anything is asked of that address. */
export const bareBadge = (url: string): Badge => ({ covers: coversOf(both(new URL(url).host)), headers: () => null, keyFor: null, heard: () => false });

/** The badge for a test of the website at `urls`. Undefined when there is nothing to show, and then everything is as it always was. */
export function badgeFor(urls: readonly string[], key: Key | null | undefined, signer?: Signer | null): Badge | undefined {
  if (!key && !signer) return undefined;
  const hosts = [...new Set([...urls.map(hostOf), key?.host].flatMap((h) => (h ? both(h) : [])))];
  // Both use the same names for their headers, so an owner's key takes the place of the signature at its address.
  const signs = (url: string) => { const u = URL.canParse(url) ? new URL(url) : null; return signer && u?.protocol === "https:" && hosts.includes(u.host) && u.host !== key?.host ? signer : null; };
  return {
    covers: coversOf(hosts),
    headers: (url) => { const u = URL.canParse(url) ? new URL(url) : null; return key && u?.protocol === "https:" && u.host === key.host ? key.headers : (signs(url)?.headers(url) ?? null); },
    keyFor: key?.host ?? null,
    heard: (url, headers) => signs(url)?.heard(url, headers) ?? false,
  };
}

/** Whether a website is a Shopify store, by the headers Shopify puts on its answers or by its address. A page says it as well (see `turnedOut` in audit.ts). */
export const shopifyBy = (url: string, headers: Record<string, string>): boolean => /(^|\.)myshopify\.com$/i.test(URL.canParse(url) ? new URL(url).hostname : "") || ["x-shopid", "x-shopify-stage", "x-sorting-hat-shopid"].some((h) => h in headers) || /shopify/i.test(headers["powered-by"] ?? "");
