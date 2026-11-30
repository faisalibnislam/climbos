// Merges businesses found by several sources (OpenStreetMap, Overture, web
// search, the NPI registry, city licences) into one list: the same business
// found twice is kept once, with the record that has a website preferred and
// its gaps filled from the other.

import { flagProspects } from "./prospect-flags";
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

const NAME_NOISE = /\b(the|and|ltd|limited|llc|inc|plc|co|company|llp|pllc|corp|corporation|gmbh|srl|pty|pa|pc|psc|apc|dds|dmd|md|dba)\b/g;

/** "The Smile Dental Co. Ltd" and "smile dental" are the same name. */
export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    // "P.A." and "L.L.C." are one word each.
    .replace(/\b(?:[a-z]\.){2,}/g, (m) => m.replace(/\./g, ""))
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

/** The last 10 digits of a phone number ("+1 (512) 327-3631" -> "5123273631"), or null when too short. */
export function phoneKey(phone: string | null): string | null {
  const d = (phone ?? "").replace(/\D+/g, "");
  return d.length >= 9 ? d.slice(-10) : null;
}

/** "3660 Stoneridge Rd Ste B101, Austin" -> "3660 stoneridge": the street number and first street word. */
export function streetKey(address: string | null): string | null {
  const m = (address ?? "").toLowerCase().match(/^\s*(\d+[a-z]?)\s+(?:(?:n|s|e|w|north|south|east|west)\.?\s+)?([a-z0-9]+)/);
  return m ? `${m[1]} ${m[2]}` : null;
}

/** True when two records are very likely the same business. */
export function sameBusiness(a: Company, b: Company): boolean {
  if (a.domain && b.domain && a.domain === b.domain && !sharedHost(a.domain)) return true;
  const na = normaliseName(a.name);
  const nb = normaliseName(b.name);
  if (!na || !nb) return false;
  const pa = phoneKey(a.phone);
  // Registers often list the legal name ("Smile Dental of Austin") where the map has the
  // shop sign ("Smile Dental"): one name inside the other, with the same phone, is the same place.
  if (na !== nb) return Boolean(pa && pa === phoneKey(b.phone) && (na.includes(nb) || nb.includes(na)));
  if (a.lat !== null && a.lon !== null && b.lat !== null && b.lon !== null) return distanceM(a.lat, a.lon, b.lat, b.lon) <= SAME_PLACE_M;
  // Records without coordinates (the NPI registry, most licences): the same postcode, phone or street.
  const za = a.postcode?.replace(/\s+/g, "").toLowerCase();
  if (za && za === b.postcode?.replace(/\s+/g, "").toLowerCase()) return true;
  if (pa && pa === phoneKey(b.phone)) return true;
  const sa = streetKey(a.address);
  return Boolean(sa && sa === streetKey(b.address));
}

/**
 * Keeps the record with a website (else the one with coordinates, a map's
 * rather than a register's; else the first), filling its empty fields from the other.
 */
export function combine(a: Company, b: Company): Company {
  const worth = (c: Company) => (c.website ? 2 : 0) + (c.lat !== null && c.lon !== null ? 1 : 0);
  const [keep, other] = worth(b) > worth(a) ? [b, a] : [a, b];
  const out = { ...keep };
  for (const k of ["website", "domain", "phone", "email", "address", "city", "postcode", "country", "lat", "lon", "category"] as const) {
    if (out[k] === null && other[k] !== null) (out as Record<string, unknown>)[k] = other[k];
  }
  // A chain or public-body flag from either record sticks (map data knows brands, registers don't).
  if (!out.prospectFlag && other.prospectFlag) out.prospectFlag = other.prospectFlag;
  return out;
}

/** Records from an official register: no website, but a business that exists (often a new one). */
const fromRegister = (c: Company) => c.source.kind === "npi" || c.source.kind === "licence";

/**
 * Merges the lists (each in its own best-first order), de-duplicates, and
 * shares the limit between the boxes; within a box, records with a website
 * (or from an official register, which never has one) come first and the
 * sources take turns. Records without coordinates go to the box of the city
 * they name, when `areas` (the boxes' city names) is given.
 */
export function mergeCompanies(
  lists: readonly (readonly Company[])[],
  boxes: readonly Bbox[],
  limit: number,
  areas?: readonly string[],
): Company[] {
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
  const cityBox = (c: Company) => {
    if (c.lat !== null || !areas?.length || !c.city) return -1;
    const city = c.city.toLowerCase();
    return areas.findIndex((a) => a.toLowerCase() === city);
  };
  for (const c of flagProspects(merged)) {
    const i = cityBox(c);
    byBox[i >= 0 && i < byBox.length ? i : boxIndex(boxes, c.lat, c.lon)]!.push(c);
  }
  // Stable: records with a website (or from a register) first, chains' branches and
  // public bodies last, otherwise the interleaved order.
  const rank = (c: Company) => (c.prospectFlag ? 2 : c.website || fromRegister(c) ? 0 : 1);
  for (const b of byBox) b.sort((x, y) => rank(x) - rank(y));
  return shareBetweenBoxes(byBox, limit);
}
