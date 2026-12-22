// A group of people matched to a team's real traffic. A summary exported from an analytics tool, or typed percentages, becomes shares by
// country and device, and people are picked to fit them. Nothing about a single visitor is read, and gender, age and income never are.
import type { Persona } from "./types.ts";

/** What is kept of a team's traffic. Countries are two-letter codes, the 8 largest and "ZZ" for the rest; devices are computer, phone and tablet, all 0 when not known. */
export type Shape = { v: 1; countries: [string, number][]; devices: [number, number, number]; returning: number | null; at: string };
export type Table = {
  kind: "country" | "device" | "returning"; rows: [string, number][];
  /** What the numbers count, such as "active users". Empty when they are percentages. */ counted: string;
  /** The file was longer than what is read. */ cut?: true;
};
type Failed = { error: string };

/** The most lines read of a file, and the most countries kept by name. */
export const MOST_LINES = 5000, MOST_NAMED = 8;
/** The code for every country not kept by name. */
export const REST = "ZZ";

// Countries

const simple = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Regions that aren't a country. */
const NOT_COUNTRIES = new Set([REST, "EU", "EZ", "UN", "QO", "XA", "XB"]);
const ALIASES: Record<string, string> = {
  usa: "US", "u s": "US", "u s a": "US", "united states of america": "US", uk: "GB", "great britain": "GB", britain: "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  turkey: "TR", turkiye: "TR", "czech republic": "CZ", czechia: "CZ", "south korea": "KR", "republic of korea": "KR", "korea republic of": "KR", russia: "RU", "russian federation": "RU", "viet nam": "VN", vietnam: "VN",
  uae: "AE", "hong kong": "HK", macau: "MO", macao: "MO", palestine: "PS", myanmar: "MM", burma: "MM", "ivory coast": "CI", "cape verde": "CV", "the netherlands": "NL", holland: "NL", swaziland: "SZ", macedonia: "MK", iran: "IR", syria: "SY",
};
const THREE: Record<string, string> = {
  are: "AE", arg: "AR", aus: "AU", aut: "AT", bel: "BE", bgd: "BD", bgr: "BG", bra: "BR", can: "CA", che: "CH", chl: "CL", chn: "CN", col: "CO", cze: "CZ", deu: "DE", dnk: "DK", egy: "EG", esp: "ES", est: "EE", fin: "FI", fra: "FR",
  gbr: "GB", gha: "GH", grc: "GR", hkg: "HK", hrv: "HR", hun: "HU", idn: "ID", ind: "IN", irl: "IE", isr: "IL", ita: "IT", jam: "JM", jor: "JO", jpn: "JP", ken: "KE", kor: "KR", ltu: "LT", lux: "LU", lva: "LV", mar: "MA", mex: "MX",
  mys: "MY", nga: "NG", nld: "NL", nor: "NO", npl: "NP", nzl: "NZ", pak: "PK", per: "PE", phl: "PH", pol: "PL", prt: "PT", rou: "RO", rus: "RU", sau: "SA", sgp: "SG", srb: "RS", svk: "SK", svn: "SI", swe: "SE", tha: "TH", tur: "TR",
  twn: "TW", tza: "TZ", ukr: "UA", ven: "VE", vnm: "VN", zaf: "ZA",
};

let known: { names: Map<string, string>; codes: Map<string, string> } | null = null;
/** Every country, by name and by code, from what the browser or server knows. */
function countries() {
  if (known) return known;
  const display = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }), names = new Map<string, string>(), codes = new Map<string, string>(), letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  for (const a of letters) for (const b of letters) {
    // A retired code, such as DD, would give a country's name a second code.
    const code = a + b, name = NOT_COUNTRIES.has(code) || new Intl.Locale(`und-${code}`).region !== code ? undefined : display.of(code);
    if (name) { codes.set(code, name); names.set(simple(name), code); }
  }
  for (const [word, code] of [...Object.entries(THREE), ...Object.entries(ALIASES)]) names.set(word, code);
  return (known = { names, codes });
}
/** The two-letter code of a country written as a name or a code. Null for anything else. */
export function countryCode(name: string): string | null {
  const { names, codes } = countries(), word = simple(name), upper = word.toUpperCase();
  return names.get(word) ?? (codes.has(upper) ? upper : null);
}
export const countryName = (code: string): string => (code === REST ? "Other countries" : countries().codes.get(code) ?? code);
/** Every country's code, by name. */
export const countryCodes = (): string[] => [...countries().codes].sort((a, b) => a[1].localeCompare(b[1], "en")).map(([code]) => code);

// Reading an export

const DIMENSIONS: [Table["kind"], string[]][] = [
  ["country", ["country", "country/region", "country id", "country name", "country code", "$geoip_country_name", "$geoip_country_code"]],
  ["device", ["device category", "device", "device type", "$device_type"]],
  ["returning", ["new/returning", "new vs returning", "new/established", "user type", "visitor type"]],
];
const NUMBERS = ["active users", "total users", "users", "sessions", "visitors", "unique visitors", "unique users", "count", "views", "event count"];
const PERSONAL = /e-?mail|user.?id|client.?id|distinct.?id|session.?id|\bip\b|phone|full name/;
const LEFT_OUT = new Set(["", "total", "totals", "grand total", "(not set)", "unknown"]);
const failed = (error: string): Failed => ({ error });

function* linesOf(text: string) {
  const end = /\r\n|\n|\r/g;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (at < text.length) {
    end.lastIndex = at;
    const m = end.exec(text);
    yield text.slice(at, m?.index);
    if (!m) return;
    at = end.lastIndex;
  }
}
function cellsOf(line: string, by: string): string[] {
  const cells: string[] = [];
  for (let at = 0; ;) {
    let start = at, cell = "", from = at;
    while (line[start] === " ") start++;
    const quoted = line[start] === '"';
    if (quoted) {
      let i = start + 1;
      for (; i < line.length; i++) {
        if (line[i] !== '"') cell += line[i];
        else if (line[i + 1] === '"') { cell += '"'; i++; } else break;
      }
      from = i + 1;
    }
    const next = line.indexOf(by, from);
    cells.push((quoted ? cell : line.slice(at, next < 0 ? undefined : next)).trim());
    if (next < 0) return cells;
    at = next + 1;
  }
}
/** A number as an export writes it, or null. A dot or comma before exactly three digits separates thousands, unless it is a percentage or starts with 0. */
function numberOf(cell: string): number | null {
  const text = cell.replace(/[%\s'’]/g, "");
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(",")), mark = text[last]!;
  const repeated = last >= 0 && text.indexOf(mark) !== last, single = !cell.includes("%") && /^[1-9]\d{0,2}[.,]\d{3}$/.test(text);
  const n = Number(last < 0 || repeated || single ? text.replace(/[.,]/g, "") : `${text.slice(0, last).replace(/[.,]/g, "")}.${text.slice(last + 1)}`);
  return n > 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/** Reads one table of a CSV export: a dimension climbOS knows and how many it counted. Every other column is left unread. */
export function readTable(text: string): Table | Failed {
  let head: { by: string; kind: Table["kind"]; name: number; number: number; counted: string } | null = null, first = true, lines = 0, cut = false, shares = false;
  const rows: [string, number][] = [];
  for (const line of linesOf(text)) {
    if (++lines > MOST_LINES) { cut = true; break; }
    if (!line.trim() || line.startsWith("#")) continue;
    if (head) {
      const cells = cellsOf(line, head.by), name = cells[head.name] ?? "", cell = cells[head.number] ?? "", n = numberOf(cell);
      if (n === null || LEFT_OUT.has(name.toLowerCase())) continue;
      shares ||= cell.includes("%");
      rows.push([name, n]);
      continue;
    }
    for (const by of [",", ";", "\t"]) {
      const cells = cellsOf(line, by).map((c) => c.toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s+/g, " "));
      const name = cells.findIndex((c) => DIMENSIONS.some(([, words]) => words.includes(c))), counted = NUMBERS.find((n) => cells.includes(n)), header = name >= 0 && counted !== undefined;
      // Without columns climbOS knows, only the first line with columns can be a header: a value such as "Email" further down is no person.
      if ((header || (first && cells.length > 1)) && cells.some((c) => PERSONAL.test(c))) return failed("This file lists individual people. Export a summary by country or by device instead. Nothing was kept.");
      if (header) { head = { by, kind: DIMENSIONS.find(([, words]) => words.includes(cells[name]!))![0], name, number: cells.indexOf(counted), counted }; break; }
    }
    if (/[,;\t]/.test(line)) first = false;
  }
  if (!head) return failed("This file has no country, device or new-versus-returning column.");
  if (!rows.length) return failed("This file has no numbers climbOS can use.");
  return { kind: head.kind, rows, counted: shares ? "" : head.counted, ...(cut ? { cut: true as const } : {}) };
}

// The shares

const DEVICE_WORDS = [["desktop", "computer", "laptop"], ["mobile", "phone", "smartphone"], ["tablet"]];
const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0), share = (n: number, all: number) => (all > 0 ? Math.round((n / all) * 10_000) / 10_000 : 0);
/** Shares by country, largest first: those kept by name, then everyone else. */
function countryShares(by: Map<string, number>): [string, number][] {
  const all = sum([...by.values()]), named = [...by].filter(([c]) => c !== REST).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MOST_NAMED), rest = all - sum(named.map(([, n]) => n));
  return [...named, [REST, rest] as [string, number]].map(([c, n]): [string, number] => [c, share(n, all)]).filter(([, n]) => n > 0);
}
const deviceShares = (counts: number[]) => counts.map((n) => share(n, sum(counts))) as Shape["devices"];

export function trafficShape(tables: Table[], today: string): Shape | Failed {
  const by = new Map<string, number>(), devices = [0, 0, 0];
  let back = 0, fresh = 0;
  for (const { kind, rows } of tables) for (const [name, n] of rows) {
    const word = name.trim().toLowerCase();
    if (kind === "country") { const code = countryCode(name) ?? REST; by.set(code, (by.get(code) ?? 0) + n); }
    else if (kind === "device") { const d = DEVICE_WORDS.findIndex((words) => words.includes(word)); if (d >= 0) devices[d]! += n; }
    else if (/^(returning|established)\b/.test(word)) back += n;
    else if (/^new\b/.test(word)) fresh += n;
  }
  if (!by.size && !sum(devices)) return failed("Add countries or devices.");
  return { v: 1, countries: countryShares(by), devices: deviceShares(devices), returning: back + fresh > 0 ? share(back, back + fresh) : null, at: today };
}
/** The same from typed percentages, scaled to add up to 100. Devices all at 0 aren't known. */
export function typedShape(rows: { code: string; percent: number }[], devices: [number, number, number], returning: number | null, today: string): Shape | Failed {
  if (rows.some((r) => !(r.percent > 0)) || devices.some((d) => !(d >= 0)) || (!rows.length && !(sum(devices) > 0)) || (returning !== null && !(returning >= 0 && returning <= 100))) return failed("The percentages must be above zero.");
  const by = new Map<string, number>();
  for (const { code, percent } of rows) by.set(code, (by.get(code) ?? 0) + percent);
  return { v: 1, countries: countryShares(by), devices: deviceShares(devices), returning: returning === null ? null : share(returning, 100), at: today };
}

// Who is picked

/** Places for each share, whole numbers that add up to `count`: the largest remainders get what is left. */
function places(shares: number[], count: number): number[] {
  const all = sum(shares);
  if (!(all > 0)) return shares.map(() => 0);
  const exact = shares.map((s) => (s / all) * count), out = exact.map((n) => Math.floor(n + 1e-9)), over = exact.map((n, i) => n - out[i]!);
  const order = shares.map((_, i) => i).sort((a, b) => (Math.abs(over[a]! - over[b]!) > 1e-9 ? over[b]! - over[a]! : a - b));
  for (const i of order.slice(0, count - sum(out))) out[i]!++;
  return out;
}
/** Phones and tablets together, since a person is on a computer or a phone. Null when devices aren't known. */
export const phoneShare = (s: Shape) => { const all = sum(s.devices); return all > 0 ? (s.devices[1] + s.devices[2]) / all : null; };

/**
 * The people of a pool who fit a traffic's countries, with devices changed for as few of them as it takes. Their order stays the pool's.
 * `missing` are countries nobody in the pool lives in; their places go to the rest of the pool. Gender, age and income play no part.
 */
export function matchPeople(pool: Persona[], shape: Shape, count: number): { people: Persona[]; missing: { code: string; share: number }[] } {
  const named = new Set(shape.countries.map(([c]) => c)), home = pool.map((p) => { const c = countryCode(p.country); return c && named.has(c) ? c : REST; });
  const taken = new Set<number>(), size = Math.min(count, pool.length);
  const take = (n: number, fits: (i: number) => boolean) => { for (let i = 0; i < pool.length && n > 0; i++) if (!taken.has(i) && fits(i)) { taken.add(i); n--; } };
  const seats = places(shape.countries.map(([, s]) => s), size);
  shape.countries.forEach(([code], i) => take(seats[i]!, (at) => home[at] === code));
  take(size - taken.size, () => true);
  const people = pool.filter((_, i) => taken.has(i)).map((p) => ({ ...p })), phones = phoneShare(shape);
  if (phones !== null) {
    const want = places([1 - phones, phones], people.length)[1]!, have = people.filter((p) => p.device === "phone").length, to = have < want ? "phone" as const : "desktop" as const;
    // Someone with an access need keeps their device while anyone else can change.
    const able = people.filter((p) => p.device !== to).sort((a, b) => Number(a.need !== "none") - Number(b.need !== "none"));
    for (const p of able.slice(0, Math.abs(want - have))) p.device = to;
  }
  return { people, missing: shape.countries.filter(([code]) => code !== REST && !home.includes(code)).map(([code, share]) => ({ code, share })) };
}
/** Whether a changed group still has the people, countries and devices its traffic was matched with. A new name or age changes nothing. */
export function sameMix(before: Persona[], after: Persona[]): boolean {
  const key = (p: Persona) => `${p.id} ${countryCode(p.country) ?? p.country} ${p.device}`, had = new Set(before.map(key));
  return before.length === after.length && after.every((p) => had.has(key(p)));
}

// In words

export const percent = (n: number) => (n > 0 && n < 0.005 ? "under 1%" : `${Math.round(n * 100)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** What a matched group says it is based on: one line of at most 200 characters. */
export function shapeLine(shape: Shape): string {
  const [year, month, day] = shape.at.split("-").map(Number), phones = phoneShare(shape), start = `Matched to your traffic on ${day} ${MONTHS[month! - 1]} ${year}: `;
  const named = shape.countries.filter(([c]) => c !== REST), top = (named.length ? named : shape.countries).slice(0, 3).map(([c, s]) => `${countryName(c)} ${percent(s)}`);
  for (;;) {
    const line = start + [...(phones === null ? [] : [`${percent(phones)} ${shape.devices[2] > 0 ? "phone or tablet" : "phone"}`]), ...(top.length ? [top.join(", ")] : [])].join("; ");
    if (line.length <= 200 || !top.length) return line;
    top.pop();
  }
}
/** The audience Claude writes people for: the person's own words, then countries and devices by share. */
export function shapeAudience(shape: Shape, about: string): string {
  const phones = phoneShare(shape);
  return [about.trim(), shape.countries.length ? `Where they live, by share: ${shape.countries.map(([c, s]) => `${countryName(c)} ${percent(s)}`).join(", ")}` : "",
    phones === null ? "" : `Devices: ${percent(1 - phones)} computer, ${percent(phones)} phone or tablet`].filter(Boolean).join("\n");
}
/** Whether half or more of a saved traffic's visitors had been before. */
export function mostlyReturning(traffic?: string): boolean {
  if (!traffic) return false;
  try { return ((JSON.parse(traffic) as Partial<Shape> | null)?.returning ?? 0) >= 0.5; } catch { return false; }
}
