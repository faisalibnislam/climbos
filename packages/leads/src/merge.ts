// Merges businesses found by several sources (OpenStreetMap, Overture) into
// one list: the same business found twice is kept once, with the record that
// has a website preferred and its gaps filled from the other.

import { boxIndex, shareBetweenBoxes, type Bbox } from "./osm";
import type { Company } from "./types";

/** Hosts many unrelated businesses share; the same one of these doesn't mean the same business. */
const SHARED_HOSTS = new Set([
  "facebook.com", "m.facebook.com", "business.facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "linktr.ee",
  "google.com", "sites.google.com", "maps.google.com", "g.page", "goo.gl", "business.site", "yell.com", "yelp.com", "nhs.uk",
  "tripadvisor.com", "tripadvisor.co.uk", "booksy.com", "fresha.com", "treatwell.co.uk", "wixsite.com", "squarespace.com",
  "wordpress.com", "blogspot.com", "youtube.com", "tiktok.com", "whatsapp.com", "wa.me", "bit.ly",
]);

const sharedHost = (domain: string) => SHARED_HOSTS.has(domain) || [...SHARED_HOSTS].some((h) => domain.endsWith(`.${h}`));

const NAME_NOISE = /\b(the|and|ltd|limited|llc|inc|plc|co|company|llp|pllc|corp|corporation|gmbh|srl|pty)\b/g;

/** "The Smile Dental Co. Ltd" and "smile dental" are the same name. */
export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(NAME_NOISE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Metres between two points (haversine). */
export function distanceM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const SAME_PLACE_M = 150;

/** True when two records are very likely the same business. */
export function sameBusiness(a: Company, b: Company): boolean {
  if (a.domain && b.domain && a.domain === b.domain && !sharedHost(a.domain)) return true;
  const na = normaliseName(a.name);
  if (!na || na !== normaliseName(b.name)) return false;
  if (a.lat !== null && a.lon !== null && b.lat !== null && b.lon !== null) return distanceM(a.lat, a.lon, b.lat, b.lon) <= SAME_PLACE_M;
  const pa = a.postcode?.replace(/\s+/g, "").toLowerCase();
  return Boolean(pa && pa === b.postcode?.replace(/\s+/g, "").toLowerCase());
}

/** Keeps the record with a website (else the first), filling its empty fields from the other. */
export function combine(a: Company, b: Company): Company {
  const [keep, other] = !a.website && b.website ? [b, a] : [a, b];
  const out = { ...keep };
  for (const k of ["website", "domain", "phone", "email", "address", "city", "postcode", "country", "lat", "lon", "category"] as const) {
    if (out[k] === null && other[k] !== null) (out as Record<string, unknown>)[k] = other[k];
  }
  return out;
}

/**
 * Merges the lists (each in its own best-first order), de-duplicates, and
 * shares the limit between the boxes; within a box, records with a website
 * come first and the sources take turns.
 */
export function mergeCompanies(lists: readonly (readonly Company[])[], boxes: readonly Bbox[], limit: number): Company[] {
  // Take the sources in turn, so neither crowds out the other.
  const interleaved: Company[] = [];
  for (let i = 0; lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i]) interleaved.push(l[i]!);

  const merged: Company[] = [];
  const byDomain = new Map<string, number>();
  for (const c of interleaved) {
    let at = c.domain && !sharedHost(c.domain) ? byDomain.get(c.domain) : undefined;
    if (at === undefined) {
      const idx = merged.findIndex((m) => sameBusiness(m, c));
      at = idx === -1 ? undefined : idx;
    }
    if (at === undefined) {
      merged.push(c);
      if (c.domain) byDomain.set(c.domain, merged.length - 1);
      continue;
    }
    merged[at] = combine(merged[at]!, c);
    if (merged[at]!.domain) byDomain.set(merged[at]!.domain!, at);
  }

  const byBox: Company[][] = (boxes.length ? boxes : [[0, 0, 0, 0] as Bbox]).map(() => []);
  for (const c of merged) byBox[boxIndex(boxes, c.lat, c.lon)]!.push(c);
  // Stable: records with a website first, otherwise the interleaved order.
  for (const b of byBox) b.sort((x, y) => Number(!x.website) - Number(!y.website));
  return shareBetweenBoxes(byBox, limit);
}
