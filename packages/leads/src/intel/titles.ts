// Matching a person's job title to the titles that usually buy an offer ("Who usually decides").
// A title is a level ("Head of", "Director", "Manager", "Leiter") and a function ("People", "HR",
// "Marketing"). Matching by function across synonyms, industries and a few languages: "Head of
// People" fits an "HR Manager" or a "Personalleiterin", not a "Head of Marketing" (the offer matcher's
// stop list used to drop "people", leaving "head", which matched every Head of anything).
// Safe in the browser.

import { stem } from "../intent/terms";

/** Business functions and the words titles use for them (English, French, German, Spanish). */
const FUNCTION_WORDS: Readonly<Record<string, readonly string[]>> = {
  people: [
    "hr", "human resources", "people", "people and culture", "personnel", "talent", "talent acquisition", "recruitment", "recruiting", "workforce", "chro",
    "rh", "drh", "ressources humaines", "personalleiter", "personalleiterin", "personalleitung", "personalwesen", "personalabteilung", "leiter personal", "leiterin personal",
    "recursos humanos", "rrhh", "jefe de personal", "director de personal", "directora de personal",
  ],
  marketing: ["marketing", "brand", "cmo", "growth", "communications", "comms", "digital marketing", "marketingleiter", "marketingleiterin", "mercadotecnia", "communication"],
  sales: ["sales", "commercial", "business development", "revenue", "account management", "cro", "ventes", "vertrieb", "vertriebsleiter", "vertriebsleiterin", "ventas", "comercial"],
  finance: ["finance", "financial", "cfo", "accounts", "accounting", "controller", "controlling", "treasurer", "finances", "finanzen", "finanzas", "financiero", "financiera", "comptabilité", "daf"],
  it: ["it", "ict", "information technology", "technology", "cto", "cio", "systems", "infrastructure", "informatique", "dsi", "edv", "it-leiter", "it-leiterin", "informática", "sistemas", "tecnología"],
  security: ["security", "ciso", "information security", "cyber", "cybersecurity", "sécurité", "sicherheit", "seguridad"],
  operations: ["operations", "ops", "coo", "operational", "opérations", "betrieb", "betriebsleiter", "operaciones"],
  procurement: ["procurement", "purchasing", "buyer", "buying", "supply chain", "achats", "einkauf", "einkaufsleiter", "compras"],
  facilities: ["facilities", "facility", "estates", "premises", "workplace", "services généraux", "gebäudemanagement", "instalaciones"],
  legal: ["legal", "compliance", "risk", "general counsel", "counsel", "juridique", "conformité", "recht", "rechtsabteilung", "jurídico", "cumplimiento"],
  customer: ["customer service", "customer success", "customer experience", "customer support", "client services", "guest experience", "service client", "kundenservice", "atención al cliente"],
  product: ["product", "produit", "produkt", "producto"],
  engineering: ["engineering", "r&d", "research and development", "ingénierie", "entwicklung", "ingeniería"],
  production: ["production", "manufacturing", "plant", "factory", "werk", "werksleiter", "fertigung", "producción", "usine"],
  learning: ["learning", "training", "learning and development", "l&d", "formation", "weiterbildung", "formación"],
};

/** Running the whole business: these fit each other, not a function's head ("CEO" fits "Managing Director"). */
const GENERAL =
  /\b(owner|co-?owner|founder|co-?founder|ceo|chief executive|president|managing director|general manager|proprietor|managing partner|geschäftsführer(in)?|inhaber(in)?|gérant(e)?|pdg|directeur général|directrice générale|director general|directora general|gerente general|propietario|propietaria)\b/iu;

/** Words for a title's level, not its function. */
const LEVEL = new Set(
  "head heads director directors directeur directrice directora manager managers gerente leiter leiterin leitung responsable jefe jefa chief officer lead leader vp vice president senior sr junior deputy assistant associate principal global group regional interim acting executive of and the for de des du la le el los las der die für y et und".split(" "),
);

const TOKEN = /[\p{L}\p{N}&][\p{L}\p{N}&+-]*/gu;
const tokens = (s: string) => (s.toLowerCase().match(TOKEN) ?? []).map((t) => t.replace(/-+$/, ""));

/** True when the phrase's words appear in the title in order and next to each other. */
function phraseIn(phrase: readonly string[], words: readonly string[]): boolean {
  outer: for (let i = 0; i + phrase.length <= words.length; i++) {
    for (let j = 0; j < phrase.length; j++) if (words[i + j] !== phrase[j]) continue outer;
    return true;
  }
  return false;
}

const FUNCTION_PHRASES: readonly { fn: string; words: string[] }[] = Object.entries(FUNCTION_WORDS).flatMap(([fn, list]) => list.map((w) => ({ fn, words: tokens(w).map(stem) })));

/** The functions a title names ("Head of People and Culture" → people), or "general" for running the business. */
export function titleFunctions(title: string): Set<string> {
  const raw = tokens(title);
  // A hyphenated word also counts as its parts ("IT-Leiter" is IT).
  const words = raw.flatMap((t) => (t.includes("-") ? [t, ...t.split("-").filter(Boolean)] : [t])).map(stem);
  const out = new Set<string>();
  for (const p of FUNCTION_PHRASES) if (phraseIn(p.words, words)) out.add(p.fn);
  if (!out.size && GENERAL.test(title)) out.add("general");
  return out;
}

/** The words that say what a title does, without its level ("Head of Fleet" → fleet). */
function contentWords(title: string): string[] {
  return tokens(title)
    .filter((t) => !LEVEL.has(t))
    .map(stem);
}

/**
 * Whether a person's title fits a buyer title. By function when the buyer
 * title names one (any of its words in any listed language), by running the
 * business for "Managing Director", "Owner" and the like, otherwise by the
 * buyer title's own words without its level ("Practice Manager" fits a
 * "Practice Director").
 */
export function titleFits(buyerTitle: string, role: string): boolean {
  if (!buyerTitle.trim() || !role.trim()) return false;
  const want = titleFunctions(buyerTitle);
  if (want.size) {
    const have = titleFunctions(role);
    return [...want].some((f) => have.has(f));
  }
  const words = contentWords(buyerTitle);
  if (!words.length) return false;
  const have = new Set(contentWords(role));
  return words.every((w) => have.has(w));
}

/** The offer's buyer title a person's title fits best: the one sharing most words with it ("HR Manager" over "HR Director"), else the first. */
export function matchBuyerTitle(buyerTitles: readonly string[], role: string): string | undefined {
  const have = new Set(tokens(role).map(stem));
  let best: { title: string; shared: number } | undefined;
  for (const b of buyerTitles) {
    if (!titleFits(b, role)) continue;
    const shared = new Set(tokens(b).map(stem).filter((w) => have.has(w))).size;
    if (!best || shared > best.shared) best = { title: b, shared };
  }
  return best?.title;
}
