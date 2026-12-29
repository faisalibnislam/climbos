// Visitors' pictures: portraits of people who don't exist, sorted by gender, age, appearance and clothes.
// `faces/make.mjs` makes the files from the originals and gives each one the background below.
// A visitor keeps one picture, stored with them as `face`. How someone looks is never part of their prompt, like gender and income.
import list from "../shared/faces.json" with { type: "json" };
import type { Persona } from "./types.ts";

export const LOOKS = ["white", "black", "east_asian", "southeast_asian", "south_asian", "middle_eastern", "latino", "mixed"] as const;
export type Look = (typeof LOOKS)[number];
type Person = Pick<Persona, "id" | "name" | "age" | "gender" | "country" | "occupation"> & { face?: string; life?: { faith?: string } };

// "w30.black" → people in everyday clothes, three characters each; "w30.black.medical" → those dressed for a job;
// "w30.south_asian.muslim" → those wearing something of a religion, who are only for people of that religion.
const groups = list as Record<string, string>;
const ids = (key: string): string[] => (groups[key]?.match(/.{3}/g) ?? []).map((x) => String(parseInt(x, 36)).padStart(5, "0"));

const BANDS = [18, 30, 45, 60, 75];
const band = (age: number) => (age < 27 ? 0 : age < 40 ? 1 : age < 56 ? 2 : age < 68 ? 3 : 4);
const JOBS: [string, RegExp][] = [
  ["medical", /\b(nurs|doctor|physician|surgeon|pharmac|dentist|paramedic|midwife|physio|carer|caregiver|veterinar)/i],
  ["chef", /\b(chef|cook|baker|barista|butcher|caterer)/i],
  ["site", /\b(construction|builder|electrician|plumber|bricklayer|roofer|welder|warehouse|road worker|scaffold)/i],
  ["uniform", /\b(pilot|police|security guard|firefighter|park ranger|flight attendant)/i],
  ["business", /\b(lawyer|banker|executive|director|chief|consultant|accountant|civil servant|broker|realtor|estate agent|auditor)/i],
];

/** Where most people share an appearance, the country says it. Elsewhere it's a weighted draw. */
const COUNTRIES: [RegExp, Partial<Record<Look, number>>][] = [
  [/^(united states|usa|us$|america)/i, { white: 58, black: 14, latino: 16, east_asian: 4, south_asian: 3, mixed: 5 }],
  [/^canada/i, { white: 68, east_asian: 11, south_asian: 8, black: 5, middle_eastern: 4, mixed: 4 }],
  [/^(united kingdom|uk$|england|scotland|wales)/i, { white: 80, south_asian: 8, black: 5, mixed: 4, east_asian: 3 }],
  [/^(australia|new zealand)/i, { white: 76, east_asian: 10, south_asian: 5, southeast_asian: 5, mixed: 4 }],
  [/^(brazil|colombia|venezuela|cuba|dominican|panama|puerto rico)/i, { latino: 50, mixed: 30, black: 15, white: 5 }],
  [/^(mexico|argentina|chile|peru|ecuador|bolivia|paraguay|uruguay|guatemala|honduras|el salvador|nicaragua|costa rica)/i, { latino: 1 }],
  [/^(china|japan|south korea|korea|north korea|taiwan|hong kong|macau|mongolia)/i, { east_asian: 1 }],
  [/^singapore/i, { east_asian: 75, southeast_asian: 15, south_asian: 10 }],
  [/^malaysia/i, { southeast_asian: 65, east_asian: 25, south_asian: 10 }],
  [/^(vietnam|viet nam|thailand|philippines|indonesia|cambodia|laos|myanmar|brunei|timor)/i, { southeast_asian: 1 }],
  [/^(india$|pakistan|bangladesh|sri lanka|nepal|bhutan|maldives)/i, { south_asian: 1 }],
  [/^(united arab emirates|uae|saudi arabia|qatar|kuwait|bahrain|oman|yemen|iraq|iran|syria|lebanon|jordan|palestin|israel|turkey|türkiye|egypt|libya|tunisia|algeria|morocco|afghanistan|azerbaijan|armenia)/i, { middle_eastern: 1 }],
  [/^(nigeria|ghana|kenya|uganda|tanzania|rwanda|burundi|ethiopia|eritrea|somalia|sudan|south sudan|senegal|mali|guinea|ivory coast|côte d|cameroon|congo|democratic republic|angola|zambia|zimbabwe|mozambique|malawi|botswana|namibia|lesotho|eswatini|togo|benin|burkina|niger|chad|gabon|gambia|sierra leone|liberia|madagascar|jamaica|haiti|barbados|trinidad|bahamas)/i, { black: 1 }],
  [/^south africa/i, { black: 80, mixed: 10, white: 8, south_asian: 2 }],
  [/^(fiji|samoa|tonga|papua)/i, { mixed: 1 }],
];
/** The closest appearances to try when nobody of about the right age is left. */
const NEXT: Record<Look, Look[]> = {
  white: [], black: ["mixed"], east_asian: ["southeast_asian"], southeast_asian: ["east_asian"], south_asian: ["middle_eastern"], middle_eastern: ["latino", "south_asian"], latino: ["mixed", "middle_eastern"], mixed: ["latino", "black"],
};

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}
function drawn(p: Person): Look {
  const odds = Object.entries(COUNTRIES.find(([c]) => c.test(p.country.trim()))?.[1] ?? { white: 1 }) as [Look, number][];
  let n = hash(`look ${p.id} ${p.name}`) % odds.reduce((a, [, w]) => a + w, 0);
  return odds.find(([, w]) => (n -= w) < 0)![0];
}

/** A light background in OKLCH. It steps by irrational numbers, so every picture gets its own. */
export function background(face: string): { l: number; c: number; h: number } {
  const n = Number(face), part = (k: number) => (n * k) % 1;
  return { l: 0.895 + 0.05 * part(0.7548776662466927), c: 0.03 + 0.036 * part(0.5698402909980532), h: 360 * part(0.6180339887498949) };
}
function apart(a: string, b: string): number {
  const at = (f: string) => { const { l, c, h } = background(f), r = (h * Math.PI) / 180; return [l, c * Math.cos(r), c * Math.sin(r)] as const; }, x = at(a), y = at(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** A picture for someone new: nobody else's in the set, on a background unlike the others'. A higher `skip` gives other choices. */
export function chooseFace(p: Person, others: string[] = [], look: Look = drawn(p), skip = 0): string {
  const g = /^(wom|fem|girl|lady)/i.test(p.gender.trim()) ? "w" : /^(man|male|boy)/i.test(p.gender.trim()) ? "m" : hash(`gender ${p.id}`) % 2 ? "w" : "m";
  const at = band(p.age), job = /retired|student|former/i.test(p.occupation) ? undefined : JOBS.find(([, r]) => r.test(p.occupation))?.[0];
  const ages = [at, at + 1, at - 1].filter((i) => i >= 0 && i < BANDS.length), used = new Set(others), free = (key: string) => ids(key).filter((f) => !used.has(f)), worn = (key: string) => (p.life?.faith ? free(`${key}.${p.life.faith.toLowerCase()}`) : []);
  let from: string[] = [];
  for (const l of [look, ...NEXT[look]]) for (const i of ages) {
    if (from.length) break;
    const key = `${g}${BANDS[i]}.${l}`, dressed = job ? free(`${key}.${job}`) : [];
    from = dressed.length > 2 ? dressed : [...free(key), ...worn(key)];
  }
  if (!from.length) from = LOOKS.flatMap((l) => free(`${g}${BANDS[at]}.${l}`));
  const order = from.map((f) => [hash(`${p.id} ${f}`), f] as const).sort((a, b) => a[0] - b[0]).map(([, f]) => f);
  // Twenty-four at a time: the one whose background differs most from the others' comes first. `skip` goes through everyone before it repeats.
  const pages = Math.ceil(order.length / 24), page = skip % pages, gap = (f: string) => Math.min(1, ...others.slice(-49).map((o) => apart(f, o)));
  const near = order.slice(page * 24, (page + 1) * 24).map((f) => [gap(f), f] as const).sort((a, b) => b[0] - a[0]);
  return near[Math.floor(skip / pages) % near.length]![1];
}

/** Gives a picture to everyone in a set who has none. */
export function withFaces<P extends Person>(people: P[], looks: (Look | undefined)[] = []): (P & { face: string })[] {
  const taken = people.flatMap((p) => p.face ?? []);
  return people.map((p, i) => { const face = p.face ?? chooseFace(p, taken, looks[i]); if (!p.face) taken.push(face); return { ...p, face }; });
}
let known: Set<string> | undefined;
/** Whether there is a picture with this number. */
export const isFace = (face: string): boolean => (known ??= new Set(Object.keys(groups).flatMap(ids))).has(face);
/** How the person in a picture looks, so another picture can be like it. */
export const lookOf = (face: string): Look | undefined => Object.keys(groups).find((k) => ids(k).includes(face))?.split(".")[1] as Look | undefined;
export const faceOf = (p: Person): string => p.face ?? chooseFace(p);
