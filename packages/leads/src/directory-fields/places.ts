// Offline place lookups over the bundled place list (places-data.ts): a
// place by name for the distance filter and smart search, the nearest place
// to coordinates for filling a missing city, region or country, and each
// country's rough box for reading which way round coordinates are written.

import { countryCode } from "../directory";
import { PLACES_DATA } from "./places-data";

export type Place = { name: string; region: string | null; country: string; lat: number; lng: number; pop: number };

let cache: { list: Place[]; grid: Map<string, Place[]>; boxes: Map<string, { s: number; n: number; w: number; e: number }> } | null = null;

const cellOf = (lat: number, lng: number) => `${Math.floor(lat)}:${Math.floor(lng)}`;
export const placeKey = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function load() {
  if (cache) return cache;
  const list: Place[] = [];
  for (const line of PLACES_DATA.split("\n")) {
    const [name, region, country, lat, lng, pop] = line.split("|");
    if (!name || !country) continue;
    list.push({ name, region: region || null, country, lat: Number(lat), lng: Number(lng), pop: Number(pop) || 0 });
  }
  const grid = new Map<string, Place[]>();
  const boxes = new Map<string, { s: number; n: number; w: number; e: number }>();
  for (const p of list) {
    const k = cellOf(p.lat, p.lng);
    grid.set(k, [...(grid.get(k) ?? []), p]);
    const b = boxes.get(p.country);
    boxes.set(p.country, b ? { s: Math.min(b.s, p.lat), n: Math.max(b.n, p.lat), w: Math.min(b.w, p.lng), e: Math.max(b.e, p.lng) } : { s: p.lat, n: p.lat, w: p.lng, e: p.lng });
  }
  cache = { list, grid, boxes };
  return cache;
}

export function allPlaces(): readonly Place[] {
  return load().list;
}

/** "Austin, TX", "London, GB" or "Paris, France". */
export function placeLabel(p: Place): string {
  return `${p.name}, ${p.region ?? p.country}`;
}

const rad = (d: number) => (d * Math.PI) / 180;
const km = (a: number, b: number, c: number, d: number) => {
  const x = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(x)));
};

/** The nearest listed place within `maxKm`, searching outward cell by cell (1° cells; wraps at the antimeridian). */
export function nearestPlace(lat: number, lng: number, maxKm = 30): { place: Place; km: number } | null {
  const { grid } = load();
  let best: { place: Place; km: number } | null = null;
  const ring = Math.min(180, Math.ceil(maxKm / 111 / Math.max(0.05, Math.cos(rad(Math.min(89, Math.abs(lat)))))) + 1);
  const latRing = Math.ceil(maxKm / 111) + 1;
  for (let dy = -latRing; dy <= latRing; dy++) {
    const cy = Math.floor(lat) + dy;
    if (cy < -90 || cy > 89) continue;
    for (let dx = -ring; dx <= ring; dx++) {
      let cx = Math.floor(lng) + dx;
      if (cx < -180) cx += 360;
      if (cx >= 180) cx -= 360;
      for (const p of grid.get(`${cy}:${cx}`) ?? []) {
        const d = km(lat, lng, p.lat, p.lng);
        if (d <= maxKm && (!best || d < best.km)) best = { place: p, km: d };
      }
    }
  }
  return best;
}

/** A country's box from its listed places, padded by 4°: enough to tell lat,lng from lng,lat. */
export function countryBox(country: string): { s: number; n: number; w: number; e: number } | null {
  const code = country.length === 2 ? country.toUpperCase() : countryCode(country);
  const b = code ? load().boxes.get(code) : null;
  return b ? { s: b.s - 4, n: b.n + 4, w: b.w - 4, e: b.e + 4 } : null;
}

/**
 * Places matching what a person typed ("aus", "Austin", "Austin, TX",
 * "Portland, Maine", "London UK"): name prefix first, the larger place first,
 * filtered by a region or country after a comma.
 */
export function findPlaces(query: string, limit = 8): Place[] {
  const raw = query.trim();
  if (!raw) return [];
  const [namePart, ...rest] = raw.split(",");
  const qual = rest.join(",").trim();
  const q = placeKey(namePart ?? "");
  if (!q) return [];
  const qualKey = placeKey(qual);
  const qualCountry = qual ? (qual.length === 2 ? qual.toUpperCase() : countryCode(qual)) : null;
  const regionWords: Record<string, string> = { maine: "ME", oregon: "OR", texas: "TX", california: "CA", "new york": "NY", ontario: "ON", "british columbia": "BC", washington: "WA" };
  const qualRegion = qualKey ? (regionWords[qualKey] ?? qual.toUpperCase()) : null;
  const scored: [number, Place][] = [];
  for (const p of load().list) {
    const k = placeKey(p.name);
    let score = k === q ? 3 : k.startsWith(q) ? 2 : k.includes(` ${q}`) ? 1 : 0;
    if (!score) continue;
    if (qual) {
      const ok = p.region === qualRegion || p.country === qualCountry || placeKey(p.country) === qualKey;
      if (!ok) continue;
      score += 1;
    }
    scored.push([score * 1e9 + p.pop, p]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, p]) => p);
}

/** The single best place for a name in free text ("near Chicago", "within 50 miles of Austin"), when it's clear enough. */
export function placeByName(name: string): Place | null {
  const found = findPlaces(name, 2);
  const top = found[0];
  if (!top) return null;
  const key = placeKey(name.split(",")[0] ?? "");
  // A prefix alone ("San") isn't a place.
  if (placeKey(top.name) !== key && !name.includes(",")) return null;
  return top;
}
