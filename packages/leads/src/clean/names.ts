// People's names in imported contact files: casing ("JOHN SMITH" -> "John
// Smith", keeping McDonald, O'Brien, van der Berg), honorifics ("Dr") and
// suffixes ("Jr.", "PhD") moved out into their own fields, and placeholder
// names ("asdf", "Test Test") recognised as test data.

import { isSingleCase, MOJIBAKE_HINT, repairText } from "./text";

/** Words before a name: the honorific to keep, by its bare lowercase spelling. */
export const HONORIFICS: Readonly<Record<string, string>> = {
  mr: "Mr", mister: "Mr", mrs: "Mrs", ms: "Ms", miss: "Miss", mx: "Mx", dr: "Dr", doctor: "Dr", prof: "Prof", professor: "Prof",
  sir: "Sir", dame: "Dame", lady: "Lady", lord: "Lord", rev: "Rev", revd: "Rev", reverend: "Rev", fr: "Fr", father: "Fr",
  pastor: "Pastor", rabbi: "Rabbi", imam: "Imam", sr: "Sr", sister: "Sister", br: "Br", brother: "Br",
  hon: "Hon", honorable: "Hon", honourable: "Hon", judge: "Judge", justice: "Justice", amb: "Amb", ambassador: "Amb",
  gov: "Gov", governor: "Gov", sen: "Sen", senator: "Sen", rep: "Rep", mayor: "Mayor", cllr: "Cllr", councillor: "Cllr",
  col: "Col", gen: "Gen", lt: "Lt", ret: "Ret", capt: "Capt", cpt: "Capt", captain: "Capt", maj: "Maj", major: "Maj",
  sgt: "Sgt", sergeant: "Sgt", adm: "Adm", admiral: "Adm", cmdr: "Cmdr", cdr: "Cmdr", commander: "Cmdr", cpl: "Cpl", pvt: "Pvt",
  officer: "Officer", det: "Det", detective: "Det", insp: "Insp", inspector: "Insp", chief: "Chief",
};
/** Honorifics also used as given names or surnames ("Major", "Chief", "Officer", "Judge", "Lady", "Lord", "Sister", "Mayor", "Brother", "Father", "Pastor", "Doctor"): only taken out before another two words. */
const AMBIGUOUS_HONORIFICS = new Set(["major", "chief", "officer", "judge", "lady", "lord", "sister", "mayor", "brother", "father", "pastor", "doctor", "sr", "br", "fr", "rep", "sen", "gen", "col", "det", "justice", "captain", "admiral", "commander", "sergeant", "inspector", "detective", "governor", "senator", "mister"]);

/** Letters after a name, by bare lowercase spelling (dots and spaces removed). Generational ones first. */
export const SUFFIXES: Readonly<Record<string, string>> = {
  jr: "Jr.", jnr: "Jr.", junior: "Jr.", sr: "Sr.", snr: "Sr.", senior: "Sr.", ii: "II", iii: "III", iv: "IV", "2nd": "II", "3rd": "III",
  phd: "PhD", dphil: "DPhil", md: "MD", do: "DO", dds: "DDS", dmd: "DMD", dvm: "DVM", od: "OD", pharmd: "PharmD", psyd: "PsyD", edd: "EdD",
  jd: "JD", llm: "LLM", llb: "LLB", esq: "Esq.", cpa: "CPA", cfa: "CFA", cfp: "CFP", cma: "CMA", cia: "CIA", cisa: "CISA", cissp: "CISSP",
  pe: "PE", pmp: "PMP", ra: "RA", aia: "AIA", rn: "RN", np: "NP", pa: "PA", lpn: "LPN", bsn: "BSN", msn: "MSN", dnp: "DNP", crna: "CRNA",
  mba: "MBA", ms: "MS", msc: "MSc", ma: "MA", mph: "MPH", mpa: "MPA", bs: "BS", bsc: "BSc", ba: "BA", bds: "BDS", mbbs: "MBBS",
  frcs: "FRCS", frcp: "FRCP", facs: "FACS", obe: "OBE", mbe: "MBE", cbe: "CBE", kbe: "KBE", qc: "QC", kc: "KC", ret: "Ret.",
  lcsw: "LCSW", lmft: "LMFT", lpc: "LPC", shrm: "SHRM-CP", "shrmcp": "SHRM-CP", "shrmscp": "SHRM-SCP", phr: "PHR", sphr: "SPHR",
};
/** Suffixes safe to take off the end of a name without a comma before them (others need the comma: "Do", "Ma", "Pa", "Ra" are names too). */
const BARE_SUFFIXES = new Set([
  "jr", "jnr", "sr", "snr", "ii", "iii", "iv", "2nd", "3rd", "phd", "dphil", "md", "dds", "dmd", "dvm", "pharmd", "psyd", "edd", "jd",
  "llm", "llb", "esq", "cpa", "cfa", "cfp", "cissp", "pmp", "rn", "lpn", "bsn", "msn", "dnp", "crna", "mba", "msc", "mph", "bsc",
  "bds", "mbbs", "frcs", "frcp", "facs", "obe", "mbe", "cbe", "kbe", "lcsw", "lmft", "sphr",
]);

/** Particles kept lower case inside a surname: van der Berg, de la Cruz, da Silva, von Trapp. */
export const NAME_PARTICLES: ReadonlySet<string> = new Set(["van", "von", "der", "den", "de", "del", "della", "dei", "la", "du", "da", "dos", "das", "ter", "ten", "bin", "ibn", "y", "zu", "vander"]);
/** "Mac" names whose next letter is a capital. Other names starting "Mac" (Mack, Macy, Machado, Macias) keep a small letter. */
export const MAC_NAMES: ReadonlySet<string> = new Set([
  "macadam", "macalister", "macallister", "macarthur", "macaulay", "macbeth", "macbride", "maccabe", "maccallum", "maccarthy",
  "maccormack", "maccormick", "macdermott", "macdonald", "macdonnell", "macdougall", "macdowell", "macduff", "macewan", "macewen",
  "macfadyen", "macfarlane", "macgillivray", "macgowan", "macgregor", "macguire", "machale", "macinnes", "macintosh", "macintyre",
  "macisaac", "maciver", "mackay", "mackenzie", "mackinnon", "mackintosh", "maclachlan", "maclaren", "maclean", "maclennan",
  "macleod", "macmahon", "macmillan", "macnab", "macnamara", "macneil", "macneill", "macnaughton", "macphail", "macpherson",
  "macquarrie", "macqueen", "macrae", "macritchie", "macsween", "mactavish", "macwilliams",
]);

const bare = (w: string) => w.toLowerCase().replace(/\./g, "");

/** One word of a name in proper case: "o'brien" -> "O'Brien", "smith-jones" -> "Smith-Jones", "mcdonald" -> "McDonald". */
export function caseNameWord(word: string): string {
  const low = word.toLowerCase();
  if (/^(ii|iii|iv|vi|vii|viii)$/.test(low)) return low.toUpperCase();
  return low
    .split("-")
    .map((part) => {
      let p = part.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
      // O'Brien, D'Angelo: one letter, an apostrophe, then a capital.
      p = p.replace(/^(\p{Lu})(['’])(\p{Ll})/u, (_, a: string, q: string, b: string) => a + q + b.toUpperCase());
      if (/^Mc\p{Ll}/u.test(p) && p.length > 3) p = `Mc${p[2]!.toUpperCase()}${p.slice(3)}`;
      else if (MAC_NAMES.has(p.toLowerCase())) p = `Mac${p[3]!.toUpperCase()}${p.slice(4)}`;
      return p;
    })
    .join("-");
}

export type NameRole = "full" | "first" | "last";

/**
 * Proper case for a whole name, but only when it's written all upper or all
 * lower case: names already in mixed case ("eBay", "DeShawn", "McKenzie") are
 * left alone. Particles stay small inside a surname (never as a first name).
 */
export function caseName(name: string, role: NameRole): string {
  if (!isSingleCase(name)) return name;
  const words = name.split(" ");
  return words
    .map((w, i) => {
      const particle = NAME_PARTICLES.has(w.toLowerCase()) && i < words.length - 1 && (role === "last" || (role === "full" && i > 0));
      return particle ? w.toLowerCase() : caseNameWord(w);
    })
    .join(" ");
}

export type CleanName = {
  /** The name without honorific or suffix, cased; null when nothing usable is left. */
  value: string | null;
  honorific: string | null;
  suffix: string | null;
  /** Rules that changed something: "text" (garbled or invisible characters), "case", "parts" (honorific or suffix moved out). */
  fixes: ("text" | "case" | "parts")[];
};

/** Emoji and pictographs, which never belong in a name. */
const PICTOGRAPHS = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu;

/**
 * A name column's value cleaned: text repaired, emoji dropped, honorifics and
 * suffixes taken out, casing fixed. "DR. SARAH O'NEILL, BDS" (full) ->
 * { value: "Sarah O'Neill", honorific: "Dr", suffix: "BDS" }.
 * The input has been through tidyField(strict) and collapse() already.
 */
export function cleanPersonName(raw: string, role: NameRole): CleanName {
  const fixes = new Set<CleanName["fixes"][number]>();
  const rep = repairText(raw);
  let s = rep.text;
  const noPics = s.replace(PICTOGRAPHS, "").replace(/\s+/g, " ").trim();
  if (rep.changed || noPics !== s) fixes.add("text");
  s = noPics;
  // Nicknames in brackets or quotes: Tom (Tommy) Lee, Robert "Bob" Smith.
  s = s.replace(/\s*\([^)]*\)/g, "").replace(/\s*"[^"]*"/g, "").replace(/\s+/g, " ").trim();

  const suffixes: string[] = [];
  // Everything after a comma is letters after the name ("Sarah O'Neill, BDS, MSc") when each part is a known suffix.
  // Otherwise a comma means "Last, First" in a full name.
  const comma = s.indexOf(",");
  if (comma >= 0) {
    const head = s.slice(0, comma).trim();
    const tail = s.slice(comma + 1).split(/[,;]/).map((t) => t.trim()).filter(Boolean);
    const tailWords = tail.flatMap((t) => t.split(" "));
    if (tailWords.length && tailWords.every((w) => SUFFIXES[bare(w)] !== undefined)) {
      suffixes.push(...tailWords.map((w) => SUFFIXES[bare(w)]!));
      s = head;
    } else if (role === "full" && tail.length === 1 && head && !head.includes(" ")) {
      // "Smith, John" -> "John Smith".
      s = `${tail[0]} ${head}`;
    } else s = s.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  }

  let words = s.split(" ").filter(Boolean);
  const honorifics: string[] = [];
  // Honorifics at the front ("Dr. Prof. Hans Müller"), keeping at least one word.
  while (words.length > 1) {
    const b = bare(words[0]!);
    const h = HONORIFICS[b];
    if (!h) break;
    if (AMBIGUOUS_HONORIFICS.has(b) && !(words[0]!.endsWith(".") || words.length > 2)) break;
    honorifics.push(h);
    words.shift();
  }
  // Suffixes at the end without a comma ("Bob Smith Jr.", "Jane Doe PhD"), keeping at least one word.
  const trailing: string[] = [];
  while (words.length > 1 && BARE_SUFFIXES.has(bare(words[words.length - 1]!))) trailing.unshift(SUFFIXES[bare(words.pop()!)]!);
  suffixes.unshift(...trailing);
  if (honorifics.length || suffixes.length) fixes.add("parts");

  const joined = words.join(" ");
  const cased = caseName(joined, role);
  if (cased !== joined) fixes.add("case");
  const value = cased && /\p{L}/u.test(cased) ? cased : null;
  if (!value && raw) fixes.add("text");
  return {
    value,
    honorific: honorifics.length ? honorifics.join(" ") : null,
    suffix: suffixes.length ? [...new Set(suffixes)].join(", ") : null,
    fixes: [...fixes],
  };
}

/**
 * Whether DuckDB must send a name value to cleanPersonName(): a superset of
 * the values it would change. Values outside it (mixed case, letters, spaces,
 * apostrophes, dots and hyphens only, no honorific or suffix word) come back
 * unchanged, so the import only asks about the rest. RE2 syntax.
 */
export function nameNeedsWorkSql(col: string): string {
  const words = [...new Set([...Object.keys(HONORIFICS), ...Object.keys(SUFFIXES)])].filter((w) => /^[a-z0-9]+$/.test(w)).join("|");
  return `(${col} = upper(${col}) or ${col} = lower(${col}) or not regexp_full_match(${col}, '[\\p{L} ''’.-]+')
    or regexp_matches(${col}, '[ÃÂâ]') or regexp_matches(${col}, '${MOJIBAKE_HINT}') or regexp_matches(lower(${col}), '(?:^|[ .])(?:${words})(?:[ .]|$)'))`;
}
/** The same test in TypeScript (for tests: values outside it must come back unchanged). */
const MOJIBAKE = new RegExp(MOJIBAKE_HINT.replace(/\\x\{([0-9A-F]+)\}/g, "\\u{$1}"), "u");
export function nameNeedsWork(s: string): boolean {
  const words = [...new Set([...Object.keys(HONORIFICS), ...Object.keys(SUFFIXES)])].filter((w) => /^[a-z0-9]+$/.test(w)).join("|");
  return (
    s === s.toUpperCase() ||
    s === s.toLowerCase() ||
    !/^[\p{L} '’.-]+$/u.test(s) ||
    /[ÃÂâ]/.test(s) ||
    MOJIBAKE.test(s) ||
    new RegExp(`(?:^|[ .])(?:${words})(?:[ .]|$)`).test(s.toLowerCase())
  );
}

/**
 * Names someone typed to get past a form. ("John Doe" and the like are left
 * alone: they are only test data when the email is a placeholder too, and
 * those rows are refused for the email already.)
 */
export const PLACEHOLDER_NAMES: ReadonlySet<string> = new Set([
  "test", "test test", "testing", "test user", "tester", "test name", "test account", "asdf", "asdf asdf", "qwerty", "qwerty qwerty",
  "first last", "firstname lastname", "first name last name", "first name", "last name", "firstname", "lastname", "name surname",
  "name", "your name", "full name", "fname lname", "xxx", "xxx xxx", "xx", "abc", "abc abc", "aaa", "aaa aaa", "zzz", "sample",
  "sample name", "dummy", "fake", "fake name", "no name", "noname", "anonymous", "anon", "user", "user name", "foo bar", "lorem ipsum",
  "mickey mouse", "donald duck",
]);
/** Keyboard mashes at the start of a word. */
export const MASH_SQL = "(?:^| )(?:asdf|qwer|zxcv|hjkl|jkl;|sdfg|dfgh|uiop)";
const MASH = new RegExp(MASH_SQL);

/** True when a person's name (first and last, or full) is a placeholder or a keyboard mash. */
export function isPlaceholderName(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase().replace(/\s+/g, " ").trim();
  return PLACEHOLDER_NAMES.has(n) || MASH.test(n);
}
