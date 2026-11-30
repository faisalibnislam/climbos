// Company names: casing fixed when a file shouts or whispers ("ACME
// HOLDINGS INC" -> "Acme Holdings Inc", keeping IBM and AT&T), and a key for
// matching that ignores legal endings, punctuation, accents and "The".

import { isSingleCase, matchKey, repairText } from "./text";

/** Legal endings, by lowercase spelling without dots, with the way to write them. */
export const LEGAL_SUFFIXES: Readonly<Record<string, string>> = {
  inc: "Inc", incorporated: "Incorporated", llc: "LLC", "l l c": "LLC", llp: "LLP", lp: "LP", ltd: "Ltd", limited: "Limited",
  plc: "PLC", corp: "Corp", corporation: "Corporation", co: "Co", company: "Company", gmbh: "GmbH", ag: "AG", kg: "KG", ug: "UG",
  sa: "SA", sas: "SAS", sarl: "SARL", sl: "SL", spa: "SpA", srl: "Srl", bv: "BV", nv: "NV", pty: "Pty", "pty ltd": "Pty Ltd",
  pc: "PC", pllc: "PLLC", pa: "PA", ab: "AB", as: "AS", asa: "ASA", oy: "Oy", oyj: "Oyj", aps: "ApS", kk: "KK", pte: "Pte", "pte ltd": "Pte Ltd",
  "sdn bhd": "Sdn Bhd", bhd: "Bhd", lda: "Lda", sro: "s.r.o.", kft: "Kft", zrt: "Zrt", "sp z oo": "Sp. z o.o.", ulc: "ULC", lllp: "LLLP",
};
/** Endings left out of the matching key, in their lowercase, dotless, ampersand-as-"and" spelling. Longest first. */
const KEY_SUFFIXES = [
  "and company", "and co", "pty ltd", "pte ltd", "sdn bhd", "sp z oo", "l l c", "incorporated", "corporation", "company", "limited",
  "gmbh", "sarl", "pllc", "lllp", "inc", "llc", "llp", "ltd", "plc", "corp", "co", "lp", "ag", "kg", "ug", "sa", "sas", "sl", "spa", "srl",
  "bv", "nv", "pty", "pc", "ab", "as", "asa", "oy", "oyj", "aps", "kk", "pte", "bhd", "lda", "sro", "kft", "zrt", "ulc",
];
/** Legal endings at the end of a matching key, as a RE2-compatible pattern (DuckDB builds the same key). */
export const COMPANY_KEY_SUFFIX = `(?:\\s+(?:${KEY_SUFFIXES.map((s) => s.replace(/ /g, "\\s+")).join("|")}))+$`;
const KEY_SUFFIX_RE = new RegExp(COMPANY_KEY_SUFFIX);

/** Names kept in capitals when a whole name is written in one case. */
export const COMPANY_ACRONYMS: ReadonlySet<string> = new Set([
  "ibm", "at&t", "hp", "hpe", "3m", "bmw", "ups", "usps", "cvs", "kpmg", "pwc", "ey", "ge", "aig", "hsbc", "ubs", "bnp", "abb", "sap",
  "amd", "nec", "lg", "tcs", "dhl", "tnt", "ikea", "nasa", "nba", "nfl", "mlb", "nhl", "ymca", "ywca", "aarp", "cbs", "nbc", "abc",
  "bbc", "cnn", "espn", "hbo", "mtv", "usa", "us", "uk", "nyc", "dc", "ny", "nj", "llc", "llp", "lp", "plc", "it", "hr", "ai", "pr",
  "seo", "cpa", "dds", "rv", "hvac", "tv", "cbre", "jll", "cbiz", "rsm", "bdo", "csx", "gm", "gmc", "bp", "aws", "cdw", "ihs", "jbs",
  "kfc", "nrg", "ppg", "rbc", "td", "tjx", "unfi", "usaa", "wwe", "xpo", "adp", "aep", "aes", "dte", "fmc", "hca", "ihg", "itt", "mgm",
  "nvr", "pnc", "qvc", "tdk", "trw", "uhs", "vf", "wpp", "ihop", "byu", "ucla", "usc", "mit", "nyu", "lsu", "smu", "tcu", "unc", "ibm",
  "sas", "saas", "b2b", "llc.", "inc.", "rx", "atm", "gps", "dj", "pc", "ac", "ems", "emt", "cpr", "diy", "bbq", "pt",
]);
const SMALL = new Set(["of", "and", "the", "for", "in", "on", "at", "by", "to", "a", "an", "de", "la", "du", "des", "del", "y", "und", "et"]);

function caseCompanyWord(w: string, i: number, n: number): string {
  const low = w.toLowerCase();
  const bareWord = low.replace(/[.,]$/, "");
  const legal = LEGAL_SUFFIXES[bareWord.replace(/\./g, "")];
  if (legal && i > 0) return w.endsWith(".") && !legal.endsWith(".") ? `${legal}.` : w.endsWith(",") ? `${legal},` : legal;
  if (COMPANY_ACRONYMS.has(bareWord)) return w.toUpperCase();
  // Short words with no vowels are initials (KPMG, HSBC, CVS); so are words with "&" or a digit and a letter (AT&T, 3M, H&M).
  if (/^[\p{L}]{2,5}$/u.test(bareWord) && !/[aeiouy]/.test(bareWord)) return w.toUpperCase();
  if (/&/.test(bareWord) && bareWord.length <= 6) return w.toUpperCase();
  if (/^\d+[a-z]{1,2}$/.test(bareWord) && !/^\d+(st|nd|rd|th)$/.test(bareWord)) return w.toUpperCase();
  if (i > 0 && i < n - 1 && SMALL.has(bareWord)) return low;
  // Title case each part: Smith-Jones, O'Reilly, Mcdonald's stays "Mcdonald's" (left for the source to spell).
  return low.replace(/(^|[-/(])(\p{Ll})/gu, (_, a: string, b: string) => a + b.toUpperCase()).replace(/^(\p{Lu})(['’])(\p{Ll})(?=\p{Ll})/u, (_, a: string, q: string, b: string) => a + q + b.toUpperCase());
}

export type CleanCompany = { name: string | null; key: string | null; fixes: ("text" | "case")[] };

/**
 * "ACME HOLDINGS, INC." -> { name: "Acme Holdings, Inc.", key: "acme holdings" }.
 * Mixed-case names are kept as written. The input has been through tidyField() and collapse().
 * Plain-ASCII names in mixed case come back as they are (DuckDB only asks about the others).
 */
export function cleanCompanyName(raw: string): CleanCompany {
  const fixes = new Set<CleanCompany["fixes"][number]>();
  const rep = repairText(raw);
  if (rep.changed) fixes.add("text");
  let name = rep.text.slice(0, 200);
  if (isSingleCase(name)) {
    const words = name.split(" ");
    const cased = words.map((w, i) => caseCompanyWord(w, i, words.length)).join(" ");
    if (cased !== name) fixes.add("case");
    name = cased;
  }
  return { name: name || null, key: companyKey(name), fixes: [...fixes] };
}

/** The matching key: "The Acme Company, Inc." = "ACME CO" = "Acme & Co." = "acme". Null when nothing is left. */
export function companyKey(name: string | null | undefined): string | null {
  if (!name) return null;
  let k = name.toLowerCase().replace(/&/g, " and ").replace(/[.,'’]/g, "");
  k = (matchKey(k) ?? "").replace(/^the\s+/, "");
  const stripped = k.replace(KEY_SUFFIX_RE, "").trim();
  // Keep the name when it is only a legal ending ("Company", "Limited").
  return (stripped || k) || null;
}
