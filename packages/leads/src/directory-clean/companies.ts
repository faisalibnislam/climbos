import { companyKey } from "../clean/companies";
import { countryCode } from "../directory";
import { fold } from "./text";
import type { CleanItem, CompanySuggestion } from "./types";

// Company names: legal endings and noise taken off, and the ways one company
// is written grouped under one name, only where the Directory has evidence
// that they are the same company: the same domain, or the same city and
// country. A similar name alone never groups two companies, and evidence
// alone isn't enough either: the names must agree too (the same name without
// its legal ending and noise, one name inside the other, or initials). Pairs
// with the same domain whose names don't agree can be judged by e5
// (models.ts), still never across domains.

const LEGAL = [
  "and company", "and co", "& co", "& cie", "pty ltd", "pte ltd", "sdn bhd", "sp z o o", "sp z oo", "s a r l", "s r l", "s p a", "s a", "s l", "b v", "n v",
  "l l c", "se", "incorporated", "corporation", "company", "limited", "gmbh & co kg", "gmbh & co. kg", "gmbh", "mbh", "ag & co kg", "kgaa", "sarl", "sas", "sasu", "eurl", "sa",
  "pllc", "lllp", "inc", "llc", "llp", "ltd", "plc", "corp", "co", "lp", "ag", "kg", "ug", "ohg", "gbr", "e k", "ek", "ev", "e v", "sl", "slu", "sau", "spa", "srl", "bv", "nv",
  "pty", "pc", "ab", "as", "asa", "oy", "oyj", "aps", "kk", "pte", "bhd", "lda", "sro", "kft", "zrt", "ulc", "sc", "scp", "scop",
];
/** Words that describe the company's form or reach, not which company it is. */
const NOISE = ["holdings", "holding", "group", "groupe", "gruppe", "grupo", "international", "intl", "global", "worldwide", "enterprises", "ventures", "the", "hq", "headquarters", "head office", "corporate"];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LEGAL_END = new RegExp(`[\\s,]+(?:${LEGAL.sort((a, b) => b.length - a.length).map((l) => l.split(" ").map(esc).join("[.\\s]*")).join("|")})\\.?$`, "i");
const PAREN = /\s*\((?:formerly|previously|anciennement|ehemals|antes|before|fka|f\/k\/a|a\.?k\.?a\.?|dba|d\/b\/a|uk|usa|us|eu|europe|deutschland|france|españa|espana)\b[^)]*\)/gi;
const DASH_NOISE = /\s+[-–|]\s+(?:head office|hq|headquarters|corporate|main office|siège|siege|zentrale|sede central|oficina central)$/i;

/** A name as shown without legal endings and noise in brackets: "Acme Holdings Ltd." -> "Acme Holdings". Never empty. */
export function companyDisplay(name: string): string {
  let s = name.replace(PAREN, "").replace(DASH_NOISE, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(LEGAL_END, "").replace(/[\s,]+$/, "").trim();
    if (next === s || !next) break;
    s = next;
  }
  return s || name.trim();
}

/** What says which company a name is: folded, no legal endings, noise words or a trailing country. "The Acme Holdings Ltd. (UK)" -> "acme". */
export function companyCore(name: string): string {
  const base = companyKey(fold(companyDisplay(name))) ?? fold(name);
  let words = base.split(" ").filter((w) => w && !NOISE.includes(w));
  // "Acme Deutschland", "Acme UK"
  for (const n of [2, 1]) {
    if (words.length > n) {
      const last = words.slice(-n).join(" ");
      if ((last.length >= 4 || ["uk", "us", "usa"].includes(last)) && countryCode(last) && countryCode(last) !== "EU") {
        words = words.slice(0, -n);
        break;
      }
    }
  }
  return (words.length ? words : base.split(" ")).join(" ").trim();
}

const initials = (name: string) => name.split(" ").filter((w) => !["and", "of", "for", "und", "et", "y", "de", "der"].includes(w)).map((w) => w[0]).join("");

/** How two names of one group agree, or null when they don't. */
export function namesAgree(a: string, b: string): { how: "same" | "inside" | "initials"; score: number } | null {
  const ca = companyCore(a);
  const cb = companyCore(b);
  if (!ca || !cb) return null;
  if (ca === cb) return { how: "same", score: 1 };
  if (ca.replace(/ /g, "") === cb.replace(/ /g, "")) return { how: "same", score: 0.98 };
  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  // One inside the other as whole words at the start: "acme" and "acme widgets". A one-word name of 3 letters or less is too thin.
  if (short.length >= 4 && (long.startsWith(`${short} `) || long === short)) return { how: "inside", score: 0.9 };
  // Initials of the whole name, noise words included ("International Business Machines" -> "ibm").
  const fullOf = (n: string) => companyKey(fold(companyDisplay(n))) ?? "";
  const [sn, ln] = ca.length <= cb.length ? [a, b] : [b, a];
  if (/^[a-z0-9]{2,6}$/.test(short) && !short.includes(" ") && initials(fullOf(ln)) === fullOf(sn).replace(/ /g, "")) return { how: "initials", score: 0.88 };
  return null;
}

export type CompanyRuling = { key: string; suggestion: CompanySuggestion; confidence: number; reason: string };

/**
 * The names of one group (one domain, or one city and country) to the name
 * they are variants of: the most used one, without its legal ending. Names
 * that don't agree with it are returned in `unsure` for e5 (domain groups
 * only); names already written as the group's name are left out.
 */
export function companyGroupByRules(item: CleanItem): { rulings: CompanyRuling[]; unsure: { key: string; value: string; canonical: string }[] } {
  const g = item.company;
  if (!g || g.names.length < 2) return { rulings: [], unsure: [] };
  const sorted = [...g.names].sort((a, b) => b.rows - a.rows || a.value.length - b.value.length || (a.value < b.value ? -1 : 1));
  const top = sorted[0]!;
  const canonical = companyDisplay(top.value);
  const rulings: CompanyRuling[] = [];
  const unsure: { key: string; value: string; canonical: string }[] = [];
  const domain = g.evidence === "domain";
  const where = domain ? `the same domain (${g.group})` : "the same city and country";
  for (const n of sorted) {
    if (n.value === canonical) continue;
    const agree = n === top ? { how: "same" as const, score: 1 } : namesAgree(n.value, top.value);
    // A place is weaker evidence than a domain: only the very same name groups there.
    if (!agree || (!domain && agree.how !== "same")) {
      if (domain) unsure.push({ key: n.key, value: n.value, canonical });
      continue;
    }
    const how = n === top ? "legal ending taken off" : agree.how === "same" ? "same name without legal ending and noise" : agree.how === "inside" ? "one name inside the other" : "initials of the other";
    // Same domain and the same name: sure. One name inside the other or initials: less so. A place alone: lower still.
    const confidence = domain ? (agree.how === "same" ? 0.97 : 0.86) : 0.9;
    rulings.push({ key: n.key, suggestion: { name: canonical, evidence: `${how}; ${where}` }, confidence, reason: `${how}, ${where}` });
  }
  return { rulings, unsure };
}
