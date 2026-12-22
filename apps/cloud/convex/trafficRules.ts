// What a group may keep of a team's real traffic: shares by country and device, never anything about a person. No Convex imports, so the web app checks the same way.

/** The longest summary, and the most countries in one. */
export const MOST_TRAFFIC = 1500, MOST_COUNTRIES = 12;
const KEYS = ["at", "countries", "devices", "returning", "v"];
const share = (n: unknown): boolean => typeof n === "number" && n >= 0 && n <= 1;
const day = (s: unknown): boolean => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const country = (c: unknown): boolean => Array.isArray(c) && c.length === 2 && typeof c[0] === "string" && /^[A-Z]{2}$/.test(c[0]) && share(c[1]);

/**
 * Whether this is a traffic summary and nothing else: JSON of exactly
 * `{ v: 1, countries: [code, share][], devices: [number, number, number], returning: number | null, at: "YYYY-MM-DD" }`, as `JSON.stringify` writes it.
 * Spaces and a key given twice are refused with everything else, because either could carry text that reading it never shows.
 */
export function fitsTraffic(json: string): boolean {
  if (json.length > MOST_TRAFFIC) return false;
  let t: unknown;
  try { t = JSON.parse(json); } catch { return false; }
  if (typeof t !== "object" || t === null || JSON.stringify(t) !== json || Object.keys(t).sort().join() !== KEYS.join()) return false;
  const { v, countries, devices, returning, at } = t as Record<string, unknown>;
  return v === 1 && Array.isArray(countries) && countries.length <= MOST_COUNTRIES && countries.every(country)
    && Array.isArray(devices) && devices.length === 3 && devices.every(share) && (returning === null || share(returning)) && day(at);
}

/**
 * Whether two lists of people, as a group stores them, are the same people in the same countries on the same devices. A new name, age or picture
 * changes nothing. Lists that can't be read aren't the same, so a group never keeps a match by mistake.
 */
export function sameMix(before: string, after: string): boolean {
  if (before === after) return true;
  const read = (json: string) => (JSON.parse(json) as Record<string, unknown>[]).map((p) => JSON.stringify([p.id, String(p.country).trim().toLowerCase(), p.device])).sort().join();
  try { return read(before) === read(after); } catch { return false; }
}
