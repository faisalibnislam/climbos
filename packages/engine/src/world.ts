// Who to write for a country: rows that follow its public statistics, for people who go online there. No model is asked here.
// Shares become whole people by largest remainder, and the ten traits are spread so that none gives another away.
import list from "../shared/countries.json" with { type: "json" };
import { spreadTraits } from "./spread.ts";
import { ageBand, TRAITS, type Device, type English, type Income, type Life, type Need, type Persona, type Trait } from "./types.ts";

export type Share = [name: string, share: number];
/** Every number is a percentage. `detail` is there for the countries with people of their own in climbOS. */
export type Country = {
  code: string; name: string; /** 18–29, 30–44, 45–59, 60 and over. */ ages: number[]; urban: number; internet: number; languages: Share[];
  detail?: {
    regions: { name: string; share: number; languages?: Share[]; faiths?: Share[] }[]; faiths: Share[]; phone: number; /** Fast, patchy, slow. */ net: number[]; /** Primary, secondary, vocational, degree. */ schooling: number[]; pays: Share[];
    /** Native, fluent, intermediate, basic. */ english: number[]; /** Where residents come from, when most come from elsewhere. Language and religion then follow it, and not the region. */ origins?: { name: string; share: number; languages: Share[]; faiths: Share[] }[]; nonBinary?: number; sources: string[]; notes?: string;
  };
};
/** One person to write. What is here is decided; a name, a job, a home and habits are left to the writer. */
export type Row = {
  age: number; gender: string; place: Life["place"]; region?: string; origin?: string; language: string; english: English; device: Device; need: Need; income: Income; net: Life["net"]; schooling: Life["schooling"]; faith?: string; /** Ways to pay that are common there, most common first. */ pays?: string[];
  traits: Record<Trait, number>;
};
export const countries = list as unknown as Country[];
export const countryOf = (code: string): Country | undefined => countries.find((c) => c.code === code.toLowerCase());

const NEEDS: Share[] = [["none", 80], ["lowVision", 6], ["colorBlind", 4], ["dyslexia", 4], ["limitedMobility", 4], ["keyboardOnly", 2]];
const named = <T extends string>(names: readonly T[], shares: number[]): [T, number][] => names.map((n, i) => [n, Math.max(0, shares[i] ?? 0)]);

/** Religions that go with a first language where nearly everyone who grew up with it shares them. Region and language are drawn apart, so without this a plan holds people nobody would recognize. */
const TOGETHER: Record<string, string[]> = {
  Chakma: ["Buddhist"], Malay: ["Muslim"], Sinhala: ["Buddhist", "Christian"], Turkish: ["Muslim", "No religion"], Tagalog: ["Christian", "No religion"], Cebuano: ["Christian", "No religion"], Tamil: ["Hindu", "Christian", "Muslim"],
  Vietnamese: ["Buddhist", "Christian", "No religion", "Other"],
  Mandarin: ["Buddhist", "Taoist", "Christian", "No religion", "Other"], Hokkien: ["Buddhist", "Taoist", "Christian", "No religion"], Cantonese: ["Buddhist", "Taoist", "Christian", "No religion", "Other"],
};
const goes = (r: { language: string; origin?: string; country: string }) => (r.language === "Urdu" && (r.country === "in" || r.origin === "India") ? ["Muslim"] : TOGETHER[r.language]);

/** How many of `count` people get each name, after `before` others were already shared out. */
export function quota<T extends string>(shares: readonly (readonly [T, number])[], count: number, before = 0): Map<T, number> {
  // A name that comes twice, such as a language written in two scripts, counts once.
  const each = new Map<T, number>(); for (const [name, v] of shares) each.set(name, (each.get(name) ?? 0) + v);
  const total = [...each.values()].reduce((s, v) => s + v, 0) || 1, part = (n: number) => {
    const exact = [...each].map(([name, v]) => ({ name, v: (n * v) / total })), out = new Map(exact.map((x) => [x.name, Math.floor(x.v)]));
    let left = n - [...out.values()].reduce((a, b) => a + b, 0);
    for (const x of [...exact].sort((a, b) => (b.v % 1) - (a.v % 1) || b.v - a.v)) { if (left-- <= 0) break; out.set(x.name, out.get(x.name)! + 1); }
    return out;
  };
  if (!before) return part(count);
  const all = part(before + count), first = part(before), out = new Map([...all].map(([k, v]) => [k, Math.max(0, v - first.get(k)!)]));
  // Rounding can give a name to the first part that the whole doesn't keep: whoever has most gives it back.
  for (let over = [...out.values()].reduce((a, b) => a + b, 0) - count; over > 0; over--) { const [most] = [...out].sort((a, b) => b[1] - a[1])[0]!; out.set(most, out.get(most)! - 1); }
  return out;
}
/** Steady chance from a seed, so a country's plan is the same every time. */
export function seeded(text: string): () => number {
  let a = [...text].reduce((h, c) => Math.imul(h ^ c.codePointAt(0)!, 16777619), 2166136261) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function planPeople(c: Country, count: number, random: () => number = Math.random, before = 0): Row[] {
  const d = c.detail, mix = <T,>(a: T[]) => { const s = [...a]; for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [s[i], s[j]] = [s[j]!, s[i]!]; } return s; };
  const deal = <T extends string>(shares: readonly (readonly [T, number])[]) => mix([...quota(shares, count, before)].flatMap(([name, n]) => Array.from({ length: n }, () => name)));
  // Fewer older people go online where few people do.
  const offline = (100 - c.internet) / 100, ages = deal(named(["0", "1", "2", "3"], c.ages.map((v, i) => v * (1 + offline * [0.3, 0.1, -0.15, -0.6][i]!))));
  const age = (b: string) => { const [from, to] = ([[18, 29], [30, 44], [45, 59], [60, 84]] as const)[Number(b)]!, r = random(); return Math.round(from + (to - from) * (b === "3" ? r * r : r)); };
  const rural = 100 - c.urban, places = deal(named(["metropolis", "city", "town", "village"] as const, [c.urban * 0.35, c.urban * 0.45, c.urban * 0.2 + rural * 0.4, rural * 0.6]));
  const regions = d ? deal(d.regions.map((r) => [r.name, r.share] as const)) : [], origins = d?.origins ? deal(d.origins.map((o) => [o.name, o.share] as const)) : [];
  const at = (i: number): { languages?: Share[]; faiths?: Share[] } | undefined => d?.origins?.find((o) => o.name === origins[i]) ?? d?.regions.find((r) => r.name === regions[i]);
  /** A language or a religion that fits the region each person lives in or comes from, while the whole follows the country. */
  const local = (own: (i: number) => Share[] | undefined, all: Share[]): string[] => {
    if (!regions.some((_, i) => own(i))) return deal(all);
    const want = new Map<string, number>(), share = (i: number) => { const s = own(i) ?? all, t = s.reduce((x, [, v]) => x + v, 0) || 1; return s.map(([k, v]) => [k, v / t] as const); };
    for (let i = 0; i < count; i++) for (const [k, v] of share(i)) want.set(k, (want.get(k) ?? 0) + v);
    const out: string[] = [];
    // Those with the least choice go first, so a small language isn't used up elsewhere.
    for (const i of mix(regions.map((_, n) => n)).sort((a, b) => share(b).reduce((s, [, v]) => s + v * v, 0) - share(a).reduce((s, [, v]) => s + v * v, 0))) {
      const [pick] = [...share(i)].sort((a, b) => b[1] * Math.max(0.01, want.get(b[0])!) - a[1] * Math.max(0.01, want.get(a[0])!))[0]!;
      out[i] = pick; want.set(pick, want.get(pick)! - 1);
    }
    return out;
  };
  const languages = local((i) => at(i)?.languages, c.languages.length ? c.languages : [["English", 100]]), faiths = d ? local((i) => at(i)?.faiths, d.faiths) : [];
  // Two people trade religions when both then fit, within one country of origin where people come from many. Only when nobody can trade does one change.
  const fits = (i: number, faith: string) => goes({ language: languages[i]!, origin: origins[i], country: c.code })?.includes(faith) ?? true, near = (i: number, j: number) => (d?.origins ? origins[i] === origins[j] : regions[i] === regions[j]);
  for (let i = 0; i < faiths.length; i++) if (!fits(i, faiths[i]!)) {
    const may = faiths.flatMap((f, j) => (j !== i && fits(i, f) && fits(j, faiths[i]!) ? [j] : [])), j = may.find((x) => near(i, x)) ?? (d?.origins ? undefined : may[0]);
    if (j === undefined) faiths[i] = goes({ language: languages[i]!, origin: origins[i], country: c.code })![0]!; else [faiths[i], faiths[j]] = [faiths[j]!, faiths[i]!];
  }
  const phone = d?.phone ?? (c.internet >= 85 ? 50 : 70), devices = deal(named(["phone", "desktop"] as const, [phone, 100 - phone])), needs = deal(NEEDS), incomes = deal(named(["low", "middle", "high"] as const, [30, 50, 20]));
  const nets = deal(named(["fast", "patchy", "slow"] as const, d?.net ?? [c.internet * 0.7, 30, 100 - c.internet])), schooling = deal(named(["primary", "secondary", "vocational", "degree"] as const, d?.schooling ?? [35 - c.internet * 0.3, 45, 15, 10 + c.internet * 0.2]));
  const genders = deal(named(["Woman", "Man", "Non-binary"], [50 - (d?.nonBinary ?? 0) / 2, 50 - (d?.nonBinary ?? 0) / 2, d?.nonBinary ?? 0]));
  // English is native to those whose first language it is. The others share out the other levels.
  const others = languages.filter((l) => l !== "English").length, [, fluent = 0, intermediate = 0, basic = 0] = d?.english ?? [0, 20 + c.internet * 0.15, 35, 35 - c.internet * 0.1], levels = mix([...quota(named(["fluent", "intermediate", "basic"] as const, [fluent, intermediate, basic]), others)].flatMap(([k, n]) => Array.from({ length: n }, () => k)));
  const traits = spreadTraits(count, random), pays = d ? [...d.pays].sort((a, b) => b[1] - a[1]).map(([p]) => p) : undefined;
  const rows = traits.map((t, i): Row => ({
    age: age(ages[i]!), gender: genders[i]!, place: places[i]!, ...(d ? { region: regions[i]!, faith: faiths[i]!, pays: pays! } : {}), ...(origins.length ? { origin: origins[i]! } : {}),
    language: languages[i]!, english: languages[i] === "English" ? "native" : levels.pop()!, device: devices[i]!, need: needs[i] as Need, income: incomes[i]!, net: nets[i]!, schooling: schooling[i]!, traits: t,
  }));
  return inOrder(rows, random);
}

/** A test takes the first few of a group, so the first 5, 10 and 20 are as mixed as the whole: the best of many orders. */
function inOrder(rows: Row[], random: () => number): Row[] {
  if (rows.length < 6) return rows;
  const band = (r: Row) => ageBand({ age: r.age } as Persona), of = (part: Row[], f: (r: Row) => boolean) => part.filter(f).length / part.length, bands = [...new Set(rows.map(band))];
  const checks = [(r: Row) => r.device === "phone", (r: Row) => r.gender === "Woman", (r: Row) => r.need !== "none", ...bands.map((b) => (r: Row) => band(r) === b), ...TRAITS.map((t) => (r: Row) => r.traits[t] > 50)], whole = checks.map((f) => of(rows, f));
  const off = (order: Row[]) => [5, 10, 20].filter((n) => n < rows.length).reduce((s, n) => s + checks.reduce((x, f, i) => x + (i < 3 ? 3 : 1) * Math.abs(of(order.slice(0, n), f) - whole[i]!), 0), 0);
  let best = rows, least = off(rows);
  for (let turn = 0; turn < 1500; turn++) { const next = [...best], i = Math.floor(random() * Math.min(20, rows.length)), j = Math.floor(random() * rows.length); [next[i], next[j]] = [next[j]!, next[i]!]; const now = off(next); if (now < least) { best = next; least = now; } }
  return best;
}
