// A group of people matched to a team's real traffic. A summary exported from an analytics tool, or typed percentages, becomes shares by
// country and device, and people are picked to fit them. Nothing about a single visitor is read, and gender, age and income never are.
import { cutText } from "./post.ts";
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

const simple = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^the | the$/g, "").replace(/\bsaint\b/g, "st");
/** Regions that aren't a country. */
const NOT_COUNTRIES = new Set([REST, "EU", "EZ", "UN", "QO", "XA", "XB"]);
/** Other names people and exports use, the long ones of ISO 3166 among them, in both of the orders they are written in. */
const ALIASES: [code: string, names: string[]][] = [
  ["US", ["U.S.", "U.S.A.", "United States of America"]], ["GB", ["UK", "U.K.", "Great Britain", "Britain", "England", "Scotland", "Wales", "Northern Ireland", "United Kingdom of Great Britain and Northern Ireland"]],
  ["TR", ["Turkey", "Türkiye"]], ["CZ", ["Czech Republic", "Czechia"]], ["KR", ["South Korea", "Republic of Korea", "Korea, Republic of"]], ["KP", ["North Korea", "Democratic People's Republic of Korea", "Korea, Democratic People's Republic of"]],
  ["RU", ["Russia", "Russian Federation"]], ["VN", ["Viet Nam", "Vietnam"]], ["AE", ["UAE"]], ["HK", ["Hong Kong"]], ["MO", ["Macau", "Macao"]], ["PS", ["Palestine", "Palestine, State of", "State of Palestine"]], ["MM", ["Myanmar", "Burma"]],
  ["CI", ["Ivory Coast"]], ["CV", ["Cabo Verde", "Cape Verde"]], ["NL", ["Holland", "Netherlands, Kingdom of the", "Kingdom of the Netherlands"]], ["SZ", ["Swaziland"]], ["MK", ["Macedonia", "Republic of North Macedonia"]],
  ["IR", ["Iran", "Iran, Islamic Republic of", "Islamic Republic of Iran"]], ["SY", ["Syria", "Syrian Arab Republic"]], ["TZ", ["Tanzania, United Republic of", "United Republic of Tanzania"]], ["BO", ["Bolivia, Plurinational State of", "Plurinational State of Bolivia"]],
  ["VE", ["Venezuela, Bolivarian Republic of", "Bolivarian Republic of Venezuela"]], ["LA", ["Lao People's Democratic Republic"]], ["MD", ["Moldova, Republic of", "Republic of Moldova"]], ["TW", ["Taiwan, Province of China"]], ["BN", ["Brunei Darussalam"]],
  ["CD", ["Congo, Democratic Republic of the", "Congo, The Democratic Republic of the", "Democratic Republic of the Congo", "DR Congo"]], ["CG", ["Republic of the Congo"]], ["FM", ["Micronesia, Federated States of", "Federated States of Micronesia"]], ["VA", ["Holy See"]], ["TL", ["East Timor"]],
];
/** Every country's three-letter code. */
export const THREE: Record<string, string> = Object.fromEntries(("AFGAF ALBAL DZADZ ANDAD AGOAO ATGAG ARGAR ARMAM ABWAW AUSAU AUTAT AZEAZ BHSBS BHRBH BGDBD BRBBB BLRBY BELBE BLZBZ BENBJ BMUBM BTNBT BOLBO BIHBA BWABW BRABR BRNBN BGRBG BFABF BDIBI CPVCV KHMKH CMRCM CANCA CYMKY CAFCF TCDTD CHLCL CHNCN "
  + "COLCO COMKM COGCG CODCD CRICR CIVCI HRVHR CUBCU CUWCW CYPCY CZECZ DNKDK DJIDJ DMADM DOMDO ECUEC EGYEG SLVSV GNQGQ ERIER ESTEE SWZSZ ETHET FJIFJ FINFI FRAFR GABGA GMBGM GEOGE DEUDE GHAGH GIBGI GRCGR GRLGL GRDGD GLPGP GUMGU GTMGT GGYGG GINGN GNBGW GUYGY HTIHT HNDHN HKGHK HUNHU ISLIS INDIN IDNID IRNIR IRQIQ IRLIE "
  + "IMNIM ISRIL ITAIT JAMJM JPNJP JEYJE JORJO KAZKZ KENKE KIRKI PRKKP KORKR KWTKW KGZKG LAOLA LVALV LBNLB LSOLS LBRLR LBYLY LIELI LTULT LUXLU MACMO MDGMG MWIMW MYSMY MDVMV MLIML MLTMT MHLMH MTQMQ MRTMR MUSMU MEXMX FSMFM MDAMD MCOMC MNGMN MNEME MARMA MOZMZ MMRMM NAMNA NRUNR NPLNP NLDNL NCLNC NZLNZ NICNI NERNE NGANG "
  + "MKDMK NORNO OMNOM PAKPK PLWPW PSEPS PANPA PNGPG PRYPY PERPE PHLPH POLPL PRTPT PRIPR QATQA REURE ROURO RUSRU RWARW KNAKN LCALC VCTVC WSMWS SMRSM STPST SAUSA SENSN SRBRS SYCSC SLESL SGPSG SVKSK SVNSI SLBSB SOMSO ZAFZA SSDSS ESPES LKALK SDNSD SURSR SWESE CHECH SYRSY TWNTW TJKTJ TZATZ THATH TLSTL TGOTG TONTO TTOTT "
  + "TUNTN TURTR TKMTM TUVTV UGAUG UKRUA AREAE GBRGB USAUS URYUY UZBUZ VUTVU VATVA VENVE VNMVN YEMYE ZMBZM ZWEZW").split(" ").map((w) => [w.slice(0, 3), w.slice(3)]));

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
  for (const [word, code] of Object.entries(THREE)) names.set(word.toLowerCase(), code);
  for (const [code, words] of ALIASES) for (const word of words) names.set(simple(word), code);
  return (known = { names, codes });
}
/** The two-letter code of a country written as a name or a code. Null for anything else. */
export function countryCode(name: string): string | null {
  const { names, codes } = countries(), word = simple(name), upper = word.toUpperCase();
  return names.get(word) ?? (codes.has(upper) ? upper : null);
}
export const countryName = (code: string): string => (code === REST ? "Other countries" : countries().codes.get(code) ?? code);
/** A country as it stands after "in". */
export function inCountry(code: string): string {
  if (code === REST) return "other countries";
  const name = countryName(code);
  return /^(United |Netherlands|Philippines|Bahamas|Gambia|Dominican |Central African |Maldives|Seychelles|Comoros|Isle )| Islands$/.test(name) ? `the ${name}` : name;
}
/** Every country's code, by name. */
export const countryCodes = (): string[] => [...countries().codes].sort((a, b) => a[1].localeCompare(b[1], "en")).map(([code]) => code);

// Reading an export

const DIMENSIONS: [Table["kind"], string[]][] = [
  ["country", ["country", "country/region", "country id", "country name", "country code", "$geoip_country_name", "$geoip_country_code"]],
  ["device", ["device category", "device", "device type", "$device_type"]],
  ["returning", ["new/returning", "new vs returning", "new/established", "user type", "visitor type"]],
];
const NUMBERS = ["active users", "total users", "users", "sessions", "visitors", "unique visitors", "unique users", "visits", "clicks", "count", "total count", "views", "event count"];
/** Headings that can stand over anything, so what is under them decides. */
const ANYTHING = ["name", "label", "series"];
const PERSONAL = /e-?mail|user.?id|client.?id|distinct.?id|session.?id|\bip\b|phone.?(?:number|no\b)|telephone|full name/;
const LEFT_OUT = new Set(["", "total", "totals", "grand total", "(not set)", "unknown"]);
const failed = (error: string): Failed => ({ error });

/** A file's text, by the byte-order mark some spreadsheets save with. */
export function decodeText(bytes: Uint8Array): string {
  const mark = `${bytes[0]} ${bytes[1]}`;
  return new TextDecoder(mark === "255 254" ? "utf-16le" : mark === "254 255" ? "utf-16be" : "utf-8").decode(bytes);
}
function* linesOf(text: string) {
  const end = /\r*\n|\r/g;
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

const DEVICE_WORDS = [["desktop", "computer", "laptop"], ["mobile", "phone", "smartphone", "phablet"], ["tablet"]];
const deviceOf = (name: string) => DEVICE_WORDS.findIndex((words) => words.includes(name.trim().toLowerCase()));
/** What rows under a heading such as "name" are: countries or devices when most are. A small "de" is more likely a language than Germany. */
function kindOfRows(rows: Table["rows"]): Table["kind"] | null {
  const most = (fits: (name: string) => boolean) => rows.filter(([name]) => fits(name)).length > rows.length / 2;
  return most((n) => deviceOf(n) >= 0) ? "device" : most((n) => countryCode(n) !== null && !/^[a-z]{2}$/.test(n)) ? "country" : null;
}
const FOUND = { country: "countries", device: "devices", returning: "new and returning visitors" };
const names = (t: Table) => new Set(t.rows.map(([n]) => n)).size;

/**
 * Reads the tables of a CSV export that count countries, devices, or new and returning visitors. Every other column is left unread.
 * An export can hold several tables, such as a chart's and the full one: each ends at an empty line, a comment or a new header, and none are
 * added together. Of two on the same thing, the one that names the most is kept, and of two that name as many the shorter one: the other splits them up, such as by day.
 * An empty line after the header and after each row belongs to the table.
 */
export function readTables(text: string): Table[] | Failed {
  type Head = { by: string; kind: Table["kind"] | null; name: number; number: number; counted: string };
  const found: Table[] = [], start = text.slice(0, 1000);
  if (start.split("\0").length - 1 > start.length * 0.3) return failed("climbOS can’t read how this file was saved. Save it as CSV UTF-8 and add it again.");
  let head: Head | null = null, rows: Table["rows"] = [], shares = false, first = true, lines = 0, cut = false, headers = 0, spaced = false, since = 0, without: Table["kind"] | null = null;
  const end = () => {
    const kind = head && rows.length ? head.kind ?? kindOfRows(rows) : null;
    if (kind) { headers++; found.push({ kind, rows, counted: shares ? "" : head!.counted }); } else if (head?.kind) headers++;
    head = null; rows = []; shares = false;
  };
  for (const line of linesOf(text)) {
    if (++lines > MOST_LINES) { cut = true; break; }
    if (!line.trim() || line.startsWith("#")) {
      if (head && !since && !rows.length && !line.trim()) spaced = true;
      else if (rows.length && !(spaced && since === 1 && !line.trim())) end();
      since = 0;
      continue;
    }
    since++;
    // A line that names a number climbOS knows is a header, whatever its other columns are.
    let header = false;
    const marks: string[] = head ? [(head as Head).by] : [",", ";", "\t"];
    for (const by of marks) {
      const cells = cellsOf(line, by).map((c) => c.toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ")), counted = NUMBERS.find((n) => cells.includes(n));
      header = counted !== undefined && cells.length > 1;
      // Without one, only the first line with columns can be a header: a value such as "Email" further down is no person.
      if ((header || (first && cells.length > 1)) && cells.some((c) => PERSONAL.test(c))) return failed("This file lists individual people. Export a summary by country or by device instead. Nothing was kept.");
      const name = cells.findIndex((c) => DIMENSIONS.some(([, words]) => words.includes(c))), kind = name < 0 ? null : DIMENSIONS.find(([, words]) => words.includes(cells[name]!))![0], any = cells.findIndex((c) => ANYTHING.includes(c));
      if (header) {
        end(); spaced = false; since = 0;
        if (kind || any >= 0) head = { by, kind, name: kind ? name : any, number: cells.indexOf(counted!), counted: counted! };
        break;
      }
      if (first && cells.length > 1) without ??= kind;
    }
    if (/[,;\t]/.test(line)) first = false;
    if (header || !head) continue;
    const { by, name: at, number }: Head = head, cells = cellsOf(line, by), name = cells[at] ?? "", cell = cells[number] ?? "", n = numberOf(cell);
    if (n === null || LEFT_OUT.has(name.toLowerCase())) continue;
    shares ||= cell.includes("%");
    rows.push([name, n]);
  }
  end();
  const best = (["country", "device", "returning"] as const).flatMap((kind) => found.filter((t) => t.kind === kind).sort((a, b) => names(b) - names(a) || a.rows.length - b.rows.length).slice(0, 1));
  if (best.length) return best.map((t) => (cut ? { ...t, cut: true as const } : t));
  if (headers) return failed("This file has no numbers climbOS can use.");
  if (without) return failed(`climbOS found ${FOUND[without]} here but no column of users, sessions, visits or clicks.`);
  return failed("This file has no country, device or new-versus-returning column climbOS knows. If it is in another language, export it in English.");
}
/** How much of a table is in names climbOS doesn't know. An export's own "(other)" isn't one of them. */
export function unknownShare(t: Table): number {
  const known = (n: string) => /^\(?other\)?$/i.test(n) || (t.kind === "country" ? countryCode(n) !== null : t.kind === "device" ? deviceOf(n) >= 0 : /^(new|returning|established)\b/i.test(n));
  return share(sum(t.rows.filter(([n]) => !known(n)).map(([, n]) => n)), sum(t.rows.map(([, n]) => n)));
}

// The shares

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
    else if (kind === "device") { const d = deviceOf(name); if (d >= 0) devices[d]! += n; }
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
/** The same people with devices changed to fit the traffic, wherever they live: for people written for it. */
export const onDevices = (people: Persona[], shape: Shape) => matchPeople(people, { ...shape, countries: [] }, people.length);
/** Where each person lives: one of the traffic's named countries, or the rest. */
const homes = (people: Persona[], shape: Shape) => people.map((p) => { const c = countryCode(p.country); return c && shape.countries.some(([n]) => n === c) ? c : REST; });
export type Fit = { code: string; share: number; /** How many of these people should live there. */ places: number; /** How many do. */ got: number };
/** Country by country, how many people the traffic asks for and how many there are. */
export function fitOf(people: Persona[], shape: Shape): Fit[] {
  const home = homes(people, shape), seats = places(shape.countries.map(([, s]) => s), people.length);
  return shape.countries.map(([code, share], i) => ({ code, share, places: seats[i]!, got: home.filter((h) => h === code).length }));
}
/** How many of this many people use a phone. Null when devices aren't known. */
const phonesOf = (shape: Shape, count: number) => { const p = phoneShare(shape); return p === null ? null : places([1 - p, p], count)[1]!; };
/** Phones and tablets together, since a person is on a computer or a phone. Null when devices aren't known. */
export const phoneShare = (s: Shape) => { const all = sum(s.devices); return all > 0 ? (s.devices[1] + s.devices[2]) / all : null; };

/**
 * The people of a pool who fit a traffic's countries, with devices changed for as few of them as it takes. Their order stays the pool's.
 * Places a country can't fill go to the rest of the pool; `fitOf` tells which. Gender, age and income play no part.
 */
export function matchPeople(pool: Persona[], shape: Shape, count: number): Persona[] {
  const home = homes(pool, shape);
  const taken = new Set<number>(), size = Math.min(count, pool.length);
  const take = (n: number, fits: (i: number) => boolean) => { for (let i = 0; i < pool.length && n > 0; i++) if (!taken.has(i) && fits(i)) { taken.add(i); n--; } };
  const seats = places(shape.countries.map(([, s]) => s), size);
  shape.countries.forEach(([code], i) => take(seats[i]!, (at) => home[at] === code));
  take(size - taken.size, () => true);
  const people = pool.filter((_, i) => taken.has(i)).map((p) => ({ ...p })), want = phonesOf(shape, people.length);
  if (want !== null) {
    const have = people.filter((p) => p.device === "phone").length, to = have < want ? "phone" as const : "desktop" as const;
    // Someone with an access need keeps their device while anyone else can change.
    const able = people.filter((p) => p.device !== to).sort((a, b) => Number(a.need !== "none") - Number(b.need !== "none"));
    for (const p of able.slice(0, Math.abs(want - have))) p.device = to;
  }
  return people;
}
// In words

export const percent = (n: number) => (n > 0 && n < 0.005 ? "under 1%" : `${Math.round(n * 100)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** What a group picked for a traffic is based on, from the people in it: one line of at most 200 characters. It says matched only when every country's places are filled. */
export function groupLine(people: Persona[], shape: Shape): string {
  const [year, month, day] = shape.at.split("-").map(Number), date = `${day} ${MONTHS[month! - 1]} ${year}`, fit = fitOf(people, shape), short = fit.filter((f) => f.got < f.places).sort((a, b) => b.places - b.got - (a.places - a.got));
  const of = (n: number) => percent(people.length ? n / people.length : 0);
  if (phoneShare(shape) === null && !fit.some((f) => f.code !== REST)) return `Picked on ${date}. No country or device in your traffic was recognised.`;
  if (!short.length) {
    const phones = phoneShare(shape) === null ? "" : `${of(people.filter((p) => p.device === "phone").length)} on phones`, named = fit.filter((f) => f.code !== REST && f.got), top = (named.length ? named : fit).slice(0, 3).map((f) => `${countryName(f.code)} ${of(f.got)}`).join(", ");
    return cutText(`Matched to your traffic on ${date}. This group: ${[phones, top].filter(Boolean).join("; ")}`, 200);
  }
  const parts = short.map((f, i) => `${f.got} of ${people.length} in ${inCountry(f.code)} (${percent(f.share)}${i ? "" : " of your traffic"})`);
  for (let kept = parts.length; ; kept--) {
    const line = `Picked for your traffic on ${date}: ${parts.slice(0, kept).join(", ")}${kept < parts.length ? `, and ${parts.length - kept} more` : ""}`;
    if (line.length <= 200 || kept === 1) return cutText(line, 200);
  }
}
/** The audience Claude writes people for: the person's own words, then how many of them live where and use what. */
export function shapeAudience(shape: Shape, about: string, count: number): string {
  const seats = places(shape.countries.map(([, s]) => s), count), phones = phonesOf(shape, count);
  const live = shape.countries.flatMap(([c], i) => (seats[i] ? [`${seats[i]} in ${inCountry(c)}`] : []));
  return [about.trim(), live.length ? `Where they live, ${count} people in all: ${live.join(", ")}. Give only the name of the country.` : "", phones === null ? "" : `What they use: ${count - phones} a computer, ${phones} a phone`].filter(Boolean).join("\n");
}
/** Whether half or more of a saved traffic's visitors had been before. */
export function mostlyReturning(traffic?: string): boolean {
  if (!traffic) return false;
  try { return ((JSON.parse(traffic) as Partial<Shape> | null)?.returning ?? 0) >= 0.5; } catch { return false; }
}
