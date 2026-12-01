import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { countryCode } from "@climbos/leads/directory";
import {
  AU_STATES,
  CA_PROVINCES,
  CITY_ALIASES,
  cleanCity,
  cleanCompanyName,
  cleanPersonName,
  cleanState,
  cleanTitle,
  COMPANY_ACRONYMS,
  companyKey,
  departmentOfTitle,
  fixMojibake,
  HONORIFICS,
  INDUSTRIES,
  INDUSTRY_KEYS,
  LEGAL_SUFFIXES,
  MAC_NAMES,
  matchKey,
  NAME_PARTICLES,
  nameNeedsWorkSql,
  parseEmployees,
  parseRevenue,
  repairText,
  seniorityOfTitle,
  standardIndustry,
  stateCode,
  SUFFIXES,
  TITLE_ABBREVIATIONS,
} from "@climbos/leads/clean";
import { US_STATES } from "../../../../../packages/leads/src/us-states";
import { dirHost } from "./host";

// The clean-up rules in Rust (src-tauri/directory/src/clean) must answer
// exactly as the TypeScript rules they port (packages/leads/src/clean): the
// same values go through both, every function, and the answers must be equal.
// Values: every string in the TypeScript rules' tests and the import's tests,
// and a few thousand generated ones written the many ways files write them.

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../../..");

/** Every string literal in a test file. */
function literalsOf(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(join(repo, file), "utf8"), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) out.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text));
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}

// A seeded generator, so a failure always comes back the same.
let seed = 20261201;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const maybe = (p: number, s: string) => (rand() < p ? s : "");
/** UTF-8 read as Windows-1252, as a file opened with the wrong encoding shows it ("José" -> "JosÃ©"). */
const garble = (s: string) => new TextDecoder("windows-1252").decode(new TextEncoder().encode(s));
const title = (s: string) => s.replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
/** The ways files write a value: as given, shouting, whispering, title case, garbled, with stray spaces or invisible characters. */
function vary(s: string): string {
  const r = rand();
  let v = r < 0.25 ? s.toUpperCase() : r < 0.45 ? s.toLowerCase() : r < 0.65 ? title(s) : s;
  if (rand() < 0.06) v = garble(v);
  if (rand() < 0.01) v = garble(garble(v));
  if (rand() < 0.04) v = pick([` ${v}  `, v.replace(" ", "  "), v.replace(" ", " "), `${v}​`, v.replace("a", "a­"), `﻿${v}`]);
  return v;
}

const FIRST = [
  "john", "mary", "josé", "zoë", "chloé", "søren", "björn", "łukasz", "ana maría", "jean-luc", "mary ann", "deshawn", "o'neil", "françois",
  "renée", "ðórr", "þóra", "ışıl", "İsmail", "Øyvind", "Ægir", "bob j.", "a.j.", "li", "wei", "李", "ИВАН", "ΟΔΥΣΣΕΑΣ", "straße", "x", "jo-ann",
  "mack", "macy", "machado", "dr", "major", "chief", "sister", "do", "ma", "rep", "sen", "na", "ii", "ébène", "Núñez", "ñandú",
];
const LAST = [
  "smith", "o'brien", "o’reilly", "mcdonald", "mcKenzie", "macdonald", "mackay", "mackenzie", "macleod", "van der berg", "de la cruz", "da silva",
  "von trapp", "müller", "garcía", "d'angelo-smith", "smith-jones", "nguyễn", "bin laden", "ibn saud", "del toro", "della robbia", "le blanc",
  "van", "de", "mcc", "mc", "mcdonald-o'neill", "ÆRØ", "Śliwińska", "ΣΟΦΟΚΛΗΣ", "Петров", "王", "ter horst", "vander zalm", "y gasset", "iii", "iv",
];
const NAME_SUFFIX = [", PhD", " Jr.", " jr", " III", ", MBA, CPA", " Esq.", ", Sr.", " MD", ", BDS", " 2nd", ", DDS; MSc", ", CISSP", ", Ret.", " PE", ", Do", " phd", ", shrm-cp"];
const NICK = [' (Bobby)', ' "Bob"', " (née Smith)", ' "the rock"', " ()"];
const EMOJI = [" 🚀", "👍🏽 ", " 🇬🇧", " ❤️", "™", " ©", " ☕"];

function names(n: number): string[] {
  const out: string[] = [];
  const honor = Object.keys(HONORIFICS);
  for (let i = 0; i < n; i++) {
    const r = rand();
    let v: string;
    if (r < 0.15) v = pick(FIRST);
    else if (r < 0.3) v = pick(LAST);
    else if (r < 0.4) v = `${pick(LAST)}, ${pick(FIRST)}`;
    else v = `${pick(FIRST)} ${maybe(0.2, `${pick(FIRST)} `)}${pick(LAST)}`;
    if (rand() < 0.3) v = `${pick(honor)}${maybe(0.5, ".")} ${maybe(0.15, `${pick(honor)} `)}${v}`;
    if (rand() < 0.25) v += pick(NAME_SUFFIX);
    if (rand() < 0.05) v = v.replace(" ", pick(NICK) + " ");
    if (rand() < 0.05) v = rand() < 0.5 ? v + pick(EMOJI) : pick(EMOJI) + v;
    if (rand() < 0.04) v = `${pick([...MAC_NAMES])} ${pick([...NAME_PARTICLES])} ${pick(LAST)}`;
    out.push(vary(v));
  }
  return out;
}

const TITLE_RANK = ["Sr.", "SR", "Senior", "Jr", "Junior", "VP", "V.P.", "S.V.P.", "EVP", "Head of", "Director of", "Dir.", "Chief", "Lead", "Principal", "Asst.", "Assoc", "Exec", "Global", "Natl", "Intl", "Staff", ""];
const TITLE_AREA = ["Mktg", "Marketing", "Eng", "Engineering", "Sales", "Ops", "HR", "IT", "Product", "Finance", "Customer Success", "Legal", "Design", "Dev", "Admin", "Acct", "Biz Dev", "R&D", "QA", "UX/UI", "eCommerce", "DevOps", "Cust Svc", "Purch", "Mfg", "Tech", "Prog", "Proj"];
const TITLE_JOB = ["Engineer", "Developer", "Rep", "Coordinator", "Spec", "Mgr", "Manager", "Mngr", "Supv", "AE", "BD", "ae", "bd", "Analyst", "Intern", "Partner", "Owner", "Officer", "Eng", "Dev", "Admin", "Tech", "Acct", ""];
const TITLE_WHOLE = [
  "CEO", "CFO", "Co-Founder & CEO", "Founder and CEO", "Owner/Operator", "Partner Manager", "Managing Partner", "Executive Assistant to the CEO",
  "Dentist", "RN", "Registered Nurse", "Teacher", "Professor of Physics", "Self-employed", "Product Owner", "Lead Gen Specialist", "Chief of Staff",
  "Account Executive", "SDR", "BDR", "CSM", "HRBP", "GM", "Board Member", "Chairman", "Realtor", "Software Eng", "VP Eng", "Eng Manager",
  "Head of Eng", "Sr Dev", "it/ot manager", "K-12 Teacher", "Directeur Général", "Gerente", "Geschäftsführer", "президент", "技术总监",
];

function titles(n: number): string[] {
  const out: string[] = [];
  const abbr = Object.keys(TITLE_ABBREVIATIONS);
  for (let i = 0; i < n; i++) {
    const r = rand();
    let v: string;
    if (r < 0.25) v = pick(TITLE_WHOLE);
    else if (r < 0.35) v = `${pick(abbr)} ${pick(abbr)}${maybe(0.5, ` ${pick(abbr)}`)}`;
    else v = [pick(TITLE_RANK), pick(TITLE_AREA), pick(TITLE_JOB)].filter(Boolean).join(" ");
    if (rand() < 0.1) v += pick([", EMEA", " - APAC", " (Remote)", " | SaaS", " & Partnerships", " of North America", " II", " iii", "."]);
    out.push(vary(v));
  }
  return out;
}

const COMPANY_BASE = [
  "acme", "globex", "initech", "umbrella", "stark industries", "wayne enterprises", "o'reilly media", "mcdonald's", "at&t", "h&m", "3m", "kpmg", "ibm",
  "the coca-cola", "ben & jerry's", "société générale", "müller", "zürich", "joe's plumbing", "smith-jones", "bmw of north america", "rbc", "td bank",
  "21st century", "7eleven", "xyz", "crwd", "nyc health", "abc and sons", "the company", "limited", "co", "st. jude", "a.b. dick", "l'oréal", "über",
  "dr. pepper", "b2b saas", "it solutions", "pwc", "ey", "procter & gamble", "ihop", "tjx", "byu", "(the) bakery", "sp. z o.o.", "ŁÓDŹ", "ΑΘΗΝΑ",
];
const COMPANY_MIDDLE = ["", "", "", " holdings", " group", " of america", " and sons", " for kids", " de la mer", " international", " USA", " UK"];
const COMPANY_SUFFIX = [
  "", "", " Inc", " Inc.", ", Inc.", " LLC", " L.L.C.", " Ltd", " Ltd.", " Limited", " GmbH", " S.A.", " SA", " Pty Ltd", " & Co.", " and Company", " Corp.",
  " Corporation", " PLC", " s.r.o.", " Sp. z o.o.", " AG", " BV", " N.V.", " SpA", " Oy", " ApS", " K.K.", " Pte. Ltd.", " Sdn Bhd", ", LLP", " co", " CO.",
];

function companies(n: number): string[] {
  const out: string[] = [];
  const legal = Object.keys(LEGAL_SUFFIXES);
  const acr = [...COMPANY_ACRONYMS];
  for (let i = 0; i < n; i++) {
    let v = `${maybe(0.08, "The ")}${pick(COMPANY_BASE)}${pick(COMPANY_MIDDLE)}${pick(COMPANY_SUFFIX)}`;
    if (rand() < 0.1) v = `${pick(acr)} ${pick(COMPANY_BASE)} ${pick(legal)}`;
    out.push(vary(v));
  }
  return out;
}

const CITIES = [
  "san jose", "STRATFORD-UPON-AVON", "saint-jean-sur-richelieu", "new york city", "Ft. Worth", "st. louis", "montréal", "Zürich", "o'fallon",
  "winston-salem", "LAS VEGAS", "los angeles", "rio de janeiro", "frankfurt am main", "newcastle upon tyne", "la paz", "le mans", "des moines",
  "salt lake city", "McAllen", "MCALLEN", "macon", "mackinaw city", "são paulo", "méxico", "köln", "москва", "東京", "n.y.c.", "L.A.", "s.f.",
  "washington, d.c.", "chi-town", "t.o.", "ldn", "berlin", "the bronx", "in", "by", "upon",
];
const COUNTRIES = [
  "United States", "USA", "U.S.A.", "us", "america", "United Kingdom", "UK", "uk", "England", "GB", "gbr", "Deutschland", "Germany", "DEU", "de",
  "Berlin, Germany", "Paris (France)", "Spain / España", "Österreich", "Ελλάδα", "EL", "eu", "Europe", "Türkiye", "Côte d'Ivoire", "Brasil", "N/A",
  "Holland", "the netherlands", "Republic of Ireland", "Viet Nam", "Hong Kong SAR", "XX", "zz", "Česko", "България", "Κύπρος", "Suisse", "Canada; US",
];

function places(n: number): string[] {
  const out: string[] = [];
  const stateNames = [...Object.keys(US_STATES), ...Object.keys(CA_PROVINCES), ...Object.keys(AU_STATES)];
  const codes = [...new Set([...Object.values(US_STATES), ...Object.values(CA_PROVINCES), ...Object.values(AU_STATES)])];
  const shorts = ["calif.", "Calif", "W. Va.", "N.Y.", "Mass.", "Penn.", "Que.", "P.E.I.", "N.S.W.", "Vic.", "Ont", "B.C.", "D.C.", "Wash. D.C.", "Tex", "fla.", "Okla", "nfld", "N.W.T.", "A.C.T.", "Québec", "QUÉBEC", "nt", "wa"];
  const aliases = Object.keys(CITY_ALIASES);
  for (let i = 0; i < n; i++) {
    const r = rand();
    let v: string;
    if (r < 0.2) v = pick(stateNames);
    else if (r < 0.35) v = pick(codes).split("").join(pick(["", "", ".", ". ", " "]));
    else if (r < 0.45) v = pick(shorts);
    else if (r < 0.6) v = pick(aliases);
    else if (r < 0.8) v = pick(CITIES);
    else v = pick(COUNTRIES);
    out.push(vary(v));
  }
  return out;
}

function industries(n: number): string[] {
  const out: string[] = [];
  const keys = [...INDUSTRY_KEYS.keys()];
  const words = ["plumbing", "heating", "dental", "boutique hotel", "family-owned", "roofing", "saas platform", "cyber security", "law firm", "bank", "church",
    "pizza", "yoga studio", "auto repair", "trucking", "solar", "e-commerce", "consulting", "non-profit", "university", "school", "media", "pet grooming"];
  for (let i = 0; i < n; i++) {
    const r = rand();
    let v: string;
    if (r < 0.25) v = pick(INDUSTRIES).name;
    else if (r < 0.55) v = pick(keys);
    else if (r < 0.7) v = `${pick(keys)}${pick(["s", " industry", " services", " sector", " company", " business", "es", ""])}`;
    else v = `${pick(words)}${pick([" & ", " and ", ", ", " / ", " "])}${pick(words)}${maybe(0.4, ` ${pick(["company", "services", "co.", "inc", "ltd"])}`)}`;
    if (rand() < 0.1) v = v.replace(/ and /g, " & ");
    out.push(vary(v));
  }
  return out;
}

function sizes(n: number): string[] {
  const out = [
    "1-10", "11 - 50", "51 to 200", "1k-5k", "1-5k", "10,000+", "10.000", "10 000", "5000+", "over 500", "less than 10", "up to 50", "$10M", "£2.5m",
    "€1bn", "1B", "10 million", "$1M-$10M", "USD 5,000,000", "2.5 billion", "500K", "Self-employed", "just me", "N/A", "approx 120 employees",
    "120 ppl", "1,2", "3,5m", "1.000.000", " 7 ", "0", "-5", "1e6", "100k+", "10-50 million", "50m - 100m", "1 – 10", "1—10", "5mx", "10 mm", "2 t",
    "1 trillion", "GBP 3.2M", "cad 40k", "aud1.5b", "at least 1000", "fewer than 5", "< 10", "> 5000", "and above 200", "500 or more", "10,5",
    "12.345,67", "1.5k-2.5k", "freelance", "sole trader", "myselfonly", "9".repeat(400), "1 2 3", "1-2-3", "", " ",
  ];
  const units = ["", "", "k", "K", " thousand", "m", "M", " million", "mm", "mn", " mil", "b", "bn", " billion", "t", " trillion", " millions"];
  const cur = ["", "", "", "$", "£", "€", "¥", "USD ", "gbp", "EUR "];
  const num = () => {
    const r = rand();
    if (r < 0.4) return String(Math.floor(rand() * 1000));
    if (r < 0.6) return (rand() * 100).toFixed(1 + Math.floor(rand() * 2)).replace(".", pick([".", ","]));
    return Math.floor(rand() * 1e7).toLocaleString("en-US").replace(/,/g, pick([",", ".", " ", " "]));
  };
  for (let i = 0; i < n; i++) {
    const r = rand();
    let v: string;
    if (r < 0.5) v = `${pick(cur)}${num()}${pick(units)}${pick(["", "", "+", " plus", " or more"])}`;
    else v = `${pick(cur)}${num()}${pick(units)}${pick(["-", " - ", " to ", "–", "—", " – "])}${pick(cur)}${num()}${pick(units)}`;
    if (rand() < 0.1) v = `${pick(["over ", "under ", "less than ", "more than ", "up to ", "approx. ", ">", "<"])}${v}`;
    if (rand() < 0.05) v += pick([" employees", " staff", " people", " in revenue", " per year", "/yr"]);
    out.push(v);
  }
  return out;
}

/** Random text from the characters the rules treat specially: separators, quotes, digits, accents, garbling, emoji, odd spaces. */
function fuzz(n: number): string[] {
  const chars = [
    ..."aeiouybcdmnstAEIOUYBCDMNST0123456789 ,;.'’-&()\"/|+<>$£€", "Ã", "Â", "â", "€", "©", "™", "ß", "ø", "Æ", "İ", "ı", "Σ", "ς", "ŉ", "ǅ",
    "é", "ü", "ñ", "\u0301", "\u00a0", "\u2009", "\u3000", "\ufeff", "\u200b", "\u0085", "\u0092", "\u00ad", "\u2028", "😀", "🇬", "🏽", "\u{10428}",
  ];
  const words = ["mc", "mac", "van", "de", "jr", "phd", "dr", "sr", "inc", "llc", "co", "the", "and", "vp", "eng", "mgr", "nyc", "k", "m", "bn", "ii", "o'"];
  // Now and then any character at all (new scripts and symbols included), surrogates aside.
  const any = () => String.fromCodePoint(rand() < 0.5 ? 0x80 + Math.floor(rand() * 0xd780) : 0xe000 + Math.floor(rand() * 0x22000));
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    let v = "";
    const len = 1 + Math.floor(rand() * 24);
    for (let j = 0; j < len; j++) {
      const r = rand();
      v += r < 0.15 ? `${pick(words)} ` : r < 0.22 ? any() : pick(chars);
    }
    out.push(rand() < 0.3 ? v.toUpperCase() : v);
  }
  return out;
}

// JavaScript objects look up "constructor" and "__proto__" on Object.prototype, so the TypeScript rules answer
// nonsense for a word spelled that way (a function as an honorific, a crash for a company); the Rust treats them
// as the words they are. Kept out of the comparison.
const PROTOTYPE_WORD = /constructor|__proto__/i;

// Long values cut at 100 or 200 UTF-16 units, some through the middle of an emoji; and case mappings that change length.
const EDGES = [
  `${"a".repeat(199)}😀 INC`, `${"A".repeat(198)}😀😀`, `${"x".repeat(99)}😀`, `${"NEW YORK ".repeat(12)}😀`, `${"SR MGR ".repeat(40)}`, "ß".repeat(120),
  "ŉ".repeat(3), "İSTANBUL", "ΟΔΥΣΣΕΥΣ ΣΣ", "ǅungla", "ﬁnance", "Ⅳ", "ǈ", "\u0085", "a\u2028b", "MC\u{10428}X", "mac\u{1F600}", "\u{1D400}\u{1D401}",
];
const literals = [...EDGES, ...literalsOf("packages/leads/src/clean/clean.test.ts"), ...literalsOf("apps/mac/src/engine/directory/normalise.test.ts")];
// CLEAN_PARITY_SCALE=20 generates twenty times as many (a deeper search after changing a rule).
const k = Math.max(1, Number(process.env.CLEAN_PARITY_SCALE) || 1);
const generated = [...names(2500 * k), ...titles(900 * k), ...companies(900 * k), ...places(1000 * k), ...industries(700 * k), ...sizes(600 * k), ...fuzz(1500 * k)];
const VALUES = [...new Set([...literals, ...generated])].filter((v) => !PROTOTYPE_WORD.test(v));

/** What the TypeScript gives, as it reaches DuckDB or JSON: undefined as null, a cut-off half emoji as U+FFFD. */
function plain(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "string") return v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

type Fn = (v: string) => unknown;
const FUNCTIONS: [string, Fn, string?][] = [
  ["countryCode", countryCode],
  ["cleanState", cleanState],
  ["cleanCity", cleanCity],
  ["cleanPersonName", (v) => cleanPersonName(v, "full"), "full"],
  ["cleanPersonName", (v) => cleanPersonName(v, "first"), "first"],
  ["cleanPersonName", (v) => cleanPersonName(v, "last"), "last"],
  ["cleanTitle", cleanTitle],
  ["cleanCompanyName", cleanCompanyName],
  ["standardIndustry", standardIndustry],
  ["parseEmployees", parseEmployees],
  ["parseRevenue", parseRevenue],
  ["matchKey", matchKey],
  ["companyKey", companyKey],
  ["stateCode", stateCode],
  ["seniorityOfTitle", seniorityOfTitle],
  ["departmentOfTitle", departmentOfTitle],
  ["fixMojibake", fixMojibake],
  ["repairText", repairText],
];

describe("clean-up rules in Rust", () => {
  it("has data.rs up to date with the TypeScript rules", async () => {
    const script = join(repo, "apps/mac/src-tauri/directory/scripts/clean-data.mjs");
    const gen = (await import(pathToFileURL(script).href)) as { dataFile(): string; DATA_FILE: string };
    expect(readFileSync(gen.DATA_FILE, "utf8") === gen.dataFile(), "run node apps/mac/src-tauri/directory/scripts/clean-data.mjs").toBe(true);
  });

  it(`answers as the TypeScript does for ${VALUES.length} values`, { timeout: 900_000 }, async () => {
    expect(VALUES.length).toBeGreaterThan(5000);
    const host = dirHost();
    const diffs: { fn: string; role?: string; value: string; ts: unknown; rust: unknown }[] = [];
    let compared = 0;
    for (const [fn, f, role] of FUNCTIONS) {
      const rust = await host.request<unknown[]>("dir.clean.run", { fn, values: VALUES, role });
      expect(rust.length).toBe(VALUES.length);
      VALUES.forEach((value, i) => {
        let want: unknown;
        try {
          want = plain(f(value));
        } catch (e) {
          want = `threw: ${(e as Error).message}`;
        }
        compared++;
        if (JSON.stringify(want) !== JSON.stringify(plain(rust[i])) && !sameShape(want, rust[i])) diffs.push({ fn, role, value, ts: want, rust: rust[i] });
      });
    }
    expect(compared).toBe(VALUES.length * FUNCTIONS.length);
    expect(diffs.length, JSON.stringify(diffs.slice(0, 15), null, 1)).toBe(0);
  });

  it("builds the same SQL filter for names", async () => {
    const [sql] = await dirHost().request<string[]>("dir.clean.run", { fn: "nameNeedsWorkSql", values: ["$v"] });
    expect(sql).toBe(nameNeedsWorkSql("$v"));
  });
});

/** Deep equality without caring about key order (JSON.stringify does). */
function sameShape(a: unknown, b: unknown): boolean {
  try {
    expect(b).toEqual(a);
    return true;
  } catch {
    return false;
  }
}
