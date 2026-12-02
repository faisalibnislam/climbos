// Geo location (owner, 2026-12-02): a person's coordinates from a file, as a
// point ("40.71, -74.01" or "-74.01, 40.71"), an area's two corners
// ("-74.26,40.92; -73.70,40.48", Apollo's person_location_geojson) or real
// GeoJSON (Point, Polygon, MultiPolygon, a Feature). Stored rounded to two
// decimal places (about 1 km) and never more precise; never shown raw in the
// interface. Used for the distance filter and to fill a missing city, region
// or country from the offline place list (places.ts).

import { countryBox, nearestPlace } from "./places";

export type Geo = { lat: number; lng: number; s: number; w: number; n: number; e: number };
export type GeoParse = { ok: true; geo: Geo; order: "lat,lng" | "lng,lat" | "geojson" } | { ok: false };

/** Two decimal places: about 1.1 km of latitude. Nothing more precise is ever stored. */
export const GEO_DECIMALS = 2;
export const roundCoord = (x: number) => {
  const r = Math.round(x * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};

const okLat = (x: number) => Number.isFinite(x) && Math.abs(x) <= 90;
const okLng = (x: number) => Number.isFinite(x) && Math.abs(x) <= 180;

function fromBox(s: number, w: number, n: number, e: number, lat?: number, lng?: number): Geo {
  const S = roundCoord(Math.min(s, n)), N = roundCoord(Math.max(s, n));
  const W = roundCoord(Math.min(w, e)), E = roundCoord(Math.max(w, e));
  return { lat: roundCoord(lat ?? (s + n) / 2), lng: roundCoord(lng ?? (w + e) / 2), s: S, w: W, n: N, e: E };
}
const point = (lat: number, lng: number): Geo => fromBox(lat, lng, lat, lng, lat, lng);

export type GeoHint = { country?: string | null };

/** How well a (lat, lng) reading fits: inside the hinted country's box, then the distance to the nearest known place. */
function fit(lat: number, lng: number, hint: GeoHint): { inCountry: boolean | null; km: number } {
  const box = hint.country ? countryBox(hint.country) : null;
  const inCountry = box ? lat >= box.s && lat <= box.n && lng >= box.w && lng <= box.e : null;
  const near = nearestPlace(lat, lng, 2000);
  return { inCountry, km: near ? near.km : Infinity };
}

/** Which order pairs of two numbers are in: decided by range, then the country column, then the nearest known place. */
function chooseOrder(pairs: [number, number][], hint: GeoHint, fallback: "lat,lng" | "lng,lat"): "lat,lng" | "lng,lat" | null {
  const canLatLng = pairs.every(([a, b]) => okLat(a) && okLng(b));
  const canLngLat = pairs.every(([a, b]) => okLng(a) && okLat(b));
  if (canLatLng && !canLngLat) return "lat,lng";
  if (canLngLat && !canLatLng) return "lng,lat";
  if (!canLatLng && !canLngLat) return null;
  const [a, b] = pairs.reduce(([x, y], [p, q]) => [x + p / pairs.length, y + q / pairs.length], [0, 0]);
  const asLatLng = fit(a, b, hint);
  const asLngLat = fit(b, a, hint);
  if (asLatLng.inCountry !== null && asLatLng.inCountry !== asLngLat.inCountry) return asLatLng.inCountry ? "lat,lng" : "lng,lat";
  if (asLatLng.km < 300 && asLatLng.km * 3 < asLngLat.km) return "lat,lng";
  if (asLngLat.km < 300 && asLngLat.km * 3 < asLatLng.km) return "lng,lat";
  return fallback;
}

type Pos = [number, number];
function positions(geom: unknown): Pos[] {
  if (!geom || typeof geom !== "object") return [];
  const g = geom as { type?: string; coordinates?: unknown; geometry?: unknown; features?: unknown[]; geometries?: unknown[] };
  if (g.type === "Feature") return positions(g.geometry);
  if (g.type === "FeatureCollection") return (g.features ?? []).flatMap(positions);
  if (g.type === "GeometryCollection") return (g.geometries ?? []).flatMap(positions);
  const out: Pos[] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && c.length >= 2 && typeof c[0] === "number" && typeof c[1] === "number") out.push([c[0], c[1]]);
    else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return out;
}

const NUM = String.raw`[-+]?\d{1,3}(?:\.\d+)?`;
const PAIR = new RegExp(String.raw`^\s*\(?\s*(${NUM})\s*[,\s]\s*(${NUM})\s*\)?\s*$`);

/**
 * A geo location cell: a point, two corners of an area ("lng,lat; lng,lat"),
 * GeoJSON, or a "LL:<lat>,<lng>" pair from separate latitude and longitude
 * columns. Null for an empty cell; { ok: false } for one that can't be read.
 */
export function parseGeo(raw: string | null | undefined, hint: GeoHint = {}): GeoParse | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || /^(null|n\/?a|none|-+|\[\]|\{\})$/i.test(s)) return null;
  // Separate latitude and longitude columns, joined by the import.
  if (s.startsWith("LL:")) {
    const [la, ln] = s.slice(3).split(",").map((x) => Number(x.trim()));
    return okLat(la!) && okLng(ln!) && !(la === 0 && ln === 0) ? { ok: true, geo: point(la!, ln!), order: "lat,lng" } : { ok: false };
  }
  if (s.startsWith("{")) {
    let j: unknown;
    try {
      j = JSON.parse(s);
    } catch {
      return { ok: false };
    }
    const pos = positions(j).filter(([lng, lat]) => okLng(lng) && okLat(lat));
    if (!pos.length) return { ok: false };
    if (pos.length === 1) return { ok: true, geo: point(pos[0]![1], pos[0]![0]), order: "geojson" };
    const lats = pos.map((p) => p[1]), lngs = pos.map((p) => p[0]);
    const lat = lats.reduce((a, b) => a + b, 0) / lats.length, lng = lngs.reduce((a, b) => a + b, 0) / lngs.length;
    return { ok: true, geo: fromBox(Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs), lat, lng), order: "geojson" };
  }
  // "POINT(lng lat)" (WKT) reads as GeoJSON order.
  const wkt = s.match(new RegExp(String.raw`^POINT\s*\(\s*(${NUM})\s+(${NUM})\s*\)$`, "i"));
  if (wkt) {
    const lng = +wkt[1]!, lat = +wkt[2]!;
    return okLat(lat) && okLng(lng) ? { ok: true, geo: point(lat, lng), order: "lng,lat" } : { ok: false };
  }
  const parts = s.split(/\s*[;|]\s*/).filter(Boolean);
  const pairs: Pos[] = [];
  for (const p of parts) {
    const m = p.match(PAIR);
    if (!m) return { ok: false };
    pairs.push([+m[1]!, +m[2]!]);
  }
  // A list of four numbers ("w,s,e,n" bbox) isn't guessed at: too many orders.
  if (!pairs.length || pairs.length > 2) return { ok: false };
  if (pairs.every(([a, b]) => a === 0 && b === 0)) return { ok: false };
  // A single point is usually written lat, lng; an area's corners lng,lat (GeoJSON's order, as Apollo writes them).
  const order = chooseOrder(pairs, hint, pairs.length === 1 ? "lat,lng" : "lng,lat");
  if (!order) return { ok: false };
  const ll = pairs.map(([a, b]) => (order === "lat,lng" ? [a, b] : [b, a]) as Pos);
  if (ll.length === 1) return { ok: true, geo: point(ll[0]![0], ll[0]![1]), order };
  const [p, q] = ll as [Pos, Pos];
  return { ok: true, geo: fromBox(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])), order };
}

/** The stored form: "lat,lng" for a point, "lat,lng;s,w,n,e" for an area. */
export function formatGeoValue(g: Geo): string {
  const c = `${roundCoord(g.lat)},${roundCoord(g.lng)}`;
  return g.s === g.n && g.w === g.e ? c : `${c};${roundCoord(g.s)},${roundCoord(g.w)},${roundCoord(g.n)},${roundCoord(g.e)}`;
}

/** A stored value back to numbers (rounded again, so nothing more precise ever leaves). */
export function readGeoValue(v: string | null | undefined): Geo | null {
  if (!v) return null;
  const [c, b] = v.split(";");
  const [lat, lng] = (c ?? "").split(",").map(Number);
  if (!okLat(lat!) || !okLng(lng!)) return null;
  if (!b) return point(lat!, lng!);
  const [s, w, n, e] = b.split(",").map(Number);
  if (![s, n].every((x) => okLat(x!)) || ![w, e].every((x) => okLng(x!))) return point(lat!, lng!);
  return fromBox(s!, w!, n!, e!, lat!, lng!);
}

// ---------------------------------------------------------------------------
// Distance
// ---------------------------------------------------------------------------

export const EARTH_KM = 6371.0088;
export const KM_PER_MILE = 1.609344;
export type DistanceUnit = "km" | "mi";
export const DISTANCE_CHOICES = [25, 50, 100] as const;

const rad = (d: number) => (d * Math.PI) / 180;
/** Great-circle distance in km. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}
/** The same in SQL (DuckDB and Postgres), for columns or literals. */
export const haversineSql = (lat1: string, lng1: string, lat2: string, lng2: string) =>
  `(2 * ${EARTH_KM} * asin(least(1, sqrt(power(sin(radians(${lat2} - ${lat1}) / 2), 2) + cos(radians(${lat1})) * cos(radians(${lat2})) * power(sin(radians(${lng2} - ${lng1}) / 2), 2)))))`;

export const toKm = (value: number, unit: DistanceUnit) => (unit === "mi" ? value * KM_PER_MILE : value);
export const fromKm = (km: number, unit: DistanceUnit) => (unit === "mi" ? km / KM_PER_MILE : km);

/** Miles where the Mac's region uses them (the US, the UK, Liberia, Myanmar), kilometres elsewhere. */
export function unitForRegion(region: string | null | undefined): DistanceUnit {
  return ["US", "GB", "LR", "MM", "PR", "GU", "VI", "AS", "MP"].includes((region ?? "").toUpperCase()) ? "mi" : "km";
}
/** The region of a locale ("en-US" -> "US"). */
export function regionOfLocale(locale: string | null | undefined): string | null {
  if (!locale) return null;
  try {
    return new Intl.Locale(locale).maximize().region ?? null;
  } catch {
    return locale.match(/[-_]([A-Z]{2})\b/)?.[1] ?? null;
  }
}

export type GeoBox = { s: number; n: number; w: number; e: number; wraps: boolean };
/**
 * A box around a point holding every point within `km` (the prefilter before
 * the exact distance). Across the antimeridian `wraps` is true and w > e:
 * longitude is then lng >= w or lng <= e. Near a pole the box spans every longitude.
 */
export function boxAround(lat: number, lng: number, km: number): GeoBox {
  const dLat = (km / EARTH_KM) * (180 / Math.PI);
  const s = Math.max(-90, lat - dLat), n = Math.min(90, lat + dLat);
  const cos = Math.cos(rad(Math.max(Math.abs(s), Math.abs(n))));
  if (cos < 1e-6 || n >= 89.9 || s <= -89.9) return { s, n, w: -180, e: 180, wraps: false };
  const dLng = Math.min(180, dLat / cos);
  if (dLng >= 180) return { s, n, w: -180, e: 180, wraps: false };
  let w = lng - dLng, e = lng + dLng;
  if (w < -180) w += 360;
  if (e > 180) e -= 360;
  return { s, n, w, e, wraps: w > e };
}

/** A distance filter: within `km` of a point (a place picked from the list); `unit` is how it was asked for. */
export type Near = { lat: number; lng: number; km: number; label: string; unit?: DistanceUnit };

/** A distance filter from untrusted input, or null. The radius stays between 1 and 500 km. */
export function cleanNear(v: unknown): Near | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const lat = Number(o.lat), lng = Number(o.lng), km = Number(o.km);
  if (!okLat(lat) || !okLng(lng) || !Number.isFinite(km) || km <= 0) return null;
  const label = typeof o.label === "string" ? o.label.slice(0, 80) : "";
  return { lat: roundCoord(lat), lng: roundCoord(lng), km: Math.min(500, Math.max(1, Math.round(km * 10) / 10)), label, ...(o.unit === "mi" || o.unit === "km" ? { unit: o.unit } : {}) };
}

/** SQL for "within km of" over rounded lat/lng columns: a box prefilter (cheap, prunes row groups), then the exact distance. */
export function nearSql(near: Near, latCol: string, lngCol: string): string {
  const b = boxAround(near.lat, near.lng, near.km);
  const lngCond = b.wraps ? `(${lngCol} >= ${b.w} or ${lngCol} <= ${b.e})` : `${lngCol} between ${b.w} and ${b.e}`;
  return `(${latCol} between ${b.s} and ${b.n} and ${lngCond} and ${haversineSql(String(near.lat), String(near.lng), latCol, lngCol)} <= ${near.km})`;
}

/** "Within 50 km of Austin, TX" / "Within 30 mi of Austin, TX" in the unit it was asked for. */
export function nearLabel(near: Near, unit: DistanceUnit = near.unit ?? "km"): string {
  const d = Math.round(fromKm(near.km, unit));
  return `Within ${d} ${unit} of ${near.label || "a place"}`;
}

/** Address form: "30.27,-97.74,80.5,Austin, TX" (km); unit after a pipe. */
export function nearToParam(n: Near): string {
  return `${n.lat},${n.lng},${n.km}${n.unit ? `|${n.unit}` : ""},${n.label}`;
}
export function nearFromParam(s: string | null | undefined): Near | null {
  if (!s) return null;
  const m = s.match(/^(-?[\d.]+),(-?[\d.]+),([\d.]+)(?:\|(km|mi))?,?(.*)$/);
  return m ? cleanNear({ lat: m[1], lng: m[2], km: m[3], unit: m[4], label: m[5] }) : null;
}
