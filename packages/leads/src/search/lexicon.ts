// The words smart search knows (docs/intelligence-reference.md "Search"):
// seniorities, departments, job-title acronyms, industries (the standard list
// and its spellings), countries in a dozen languages (from the platform's own
// region names), US states, Canadian provinces and Australian states, major
// cities with their local spellings, technologies, signal kinds, intent bands
// and trends, company sizes. English first, with German, French, Spanish,
// Italian, Dutch, Portuguese and Swedish for the common words.

import { INDUSTRIES, INDUSTRY_KEYS } from "../clean/industries";
import { DEPARTMENT_LABELS, SENIORITY_LABELS, type Department, type Seniority } from "../clean/titles";
import { stateCode } from "../clean/places";
import { KIND_LABEL, type SignalKind } from "../intent/kinds";
import type { Field } from "./types";

/** Lowercase, accents off, "&" as "and", one space between words. Same as the tokens' `norm`. */
export function norm(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}+#.]+/gu, " ")
    .replace(/(^|\s)\.+|\.+(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A phrase the parser looks for (normalised words), and what it means. */
export type Entry = {
  field: Field;
  values: string[];
  labels: string[];
  /** How sure a bare match is (cues and context move it). */
  conf: number;
  /** What sort of word it is, for the context rules in parse.ts. */
  kind?: "role" | "dept" | "industry" | "group" | "acronym" | "place" | "demonym" | "tech" | "signal" | "size" | "flag";
  /** Only when typed in capitals (US, IT): the lowercase word is too common. */
  upper?: boolean;
};

export class Lexicon {
  readonly map = new Map<string, Entry[]>();
  maxWords = 1;
  add(phrases: string | string[], e: Entry) {
    for (const p of Array.isArray(phrases) ? phrases : [phrases]) {
      const k = norm(p);
      if (!k) continue;
      const list = this.map.get(k) ?? [];
      // One entry per field and value set.
      if (!list.some((x) => x.field === e.field && x.values.join("|") === e.values.join("|"))) list.push(e);
      this.map.set(k, list);
      this.maxWords = Math.max(this.maxWords, k.split(" ").length);
    }
  }
  get(k: string): Entry[] {
    return this.map.get(k) ?? [];
  }
}

const sen = (v: Seniority | Seniority[], label?: string): Entry => {
  const vs = Array.isArray(v) ? v : [v];
  return { field: "seniority", values: vs, labels: label ? [label] : vs.map((x) => SENIORITY_LABELS[x]), conf: 0.9, kind: "role" };
};
const dep = (v: Department): Entry => ({ field: "department", values: [v], labels: [DEPARTMENT_LABELS[v]], conf: 0.85, kind: "dept" });

/** Decision makers: everyone from director up. */
export const DECISION_MAKERS: Seniority[] = ["owner", "founder", "c_suite", "vp", "head", "director"];

const SENIORITY_WORDS: [Seniority | Seniority[], string[], string?][] = [
  ["owner", ["owner", "owners", "business owner", "business owners", "proprietor", "proprietors", "inhaber", "inhaberin", "proprietaire", "proprietaires", "dueno", "duenos", "propietario", "propietarios", "titolare", "titolari", "eigenaar", "eigenaren", "proprietario", "dono", "donos", "agare"]],
  ["founder", ["founder", "founders", "co founder", "co founders", "cofounder", "cofounders", "grunder", "grunderin", "mitgrunder", "fondateur", "fondateurs", "fondatrice", "cofondateur", "fundador", "fundadores", "fundadora", "cofundador", "fondatore", "fondatori", "oprichter", "oprichters", "grundare"]],
  ["c_suite", ["c level", "c suite", "cxo", "cxos", "chief", "chiefs", "chief officers", "geschaftsfuhrer", "geschaftsfuhrerin", "geschaftsfuhrung", "vorstand", "pdg", "directeur general", "directrice generale", "director general", "directora general", "consejero delegado", "amministratore delegato", "direttore generale", "diretor executivo", "verkstallande direktor", "vd"]],
  ["partner", ["partners", "associe", "associes", "socio", "socios", "socia"]],
  ["vp", ["vp", "vps", "vice president", "vice presidents", "svp", "svps", "evp", "evps", "avp", "vizeprasident", "vice president", "vicepresidente", "vicepresidentes", "vice presidente"]],
  ["head", ["head", "heads", "head of", "heads of", "leiter", "leiterin", "abteilungsleiter", "abteilungsleiterin", "bereichsleiter", "chef de", "jefe", "jefa", "jefes", "hoofd", "chefe"]],
  ["director", ["director", "directors", "direktor", "direktorin", "directeur", "directeurs", "directrice", "directores", "directora", "direttore", "direttori", "diretor", "diretores", "diretora", "directeuren", "direkteur"]],
  ["manager", ["manager", "managers", "mgr", "mgrs", "gerente", "gerentes", "gestionnaire", "responsable", "responsables", "responsabile", "responsabili", "gerenti"]],
  ["senior", ["senior", "seniors"]],
  ["staff", ["individual contributor", "individual contributors", "ics"]],
  ["entry", ["entry level", "junior", "juniors", "graduate", "graduates", "grads", "berufseinsteiger", "debutant", "debutants"]],
  ["intern", ["intern", "interns", "internship", "trainee", "trainees", "praktikant", "praktikantin", "werkstudent", "stagiaire", "stagiaires", "becario", "becarios", "practicante", "stagista", "stagiair", "estagiario", "estagiarios", "praktikant"]],
  [DECISION_MAKERS, ["decision maker", "decision makers", "leadership", "senior leadership", "leaders", "executives", "execs", "senior management", "top management", "senior executives", "bosses", "entscheider", "entscheidungstrager", "fuhrungskrafte", "decideurs", "dirigeants", "directivos", "tomadores de decisiones", "decisori", "dirigenti", "beslissers", "decisores", "tomadores de decisao", "beslutsfattare"], "Decision makers"],
];

const DEPARTMENT_WORDS: [Department, string[]][] = [
  ["sales", ["sales", "selling", "commerciaux", "commerciales", "business development", "biz dev", "bizdev", "commercial", "revenue team", "vertrieb", "verkauf", "ventes", "vente", "ventas", "vendite", "verkoop", "vendas", "forsaljning"]],
  ["marketing", ["marketing", "growth", "brand", "branding", "communications", "comms", "demand gen", "demand generation", "mercadotecnia", "kommunikation"]],
  ["engineering", ["engineering", "engineers", "developers", "devs", "software engineers", "software developers", "r and d", "research and development", "entwicklung", "entwickler", "ingenieure", "ingenierie", "ingenieurs", "developpeurs", "ingenieria", "ingenieros", "desarrolladores", "ingegneria", "ingegneri", "sviluppatori", "ontwikkelaars", "engenharia", "engenheiros", "desenvolvedores", "utvecklare"]],
  ["product", ["product", "product management", "produkt", "produit", "producto", "prodotto", "produto"]],
  ["design", ["design", "designers", "ux", "ui", "ux designers", "diseno", "disenadores"]],
  ["operations", ["operations", "ops", "supply chain", "procurement", "purchasing", "facilities", "betrieb", "einkauf", "operationen", "achats", "operaciones", "compras", "operazioni", "acquisti", "inkoop", "operacoes", "inkop"]],
  ["finance", ["finance", "accounting", "accountants", "controllers", "controlling", "treasury", "finanzen", "buchhaltung", "finances", "comptabilite", "comptables", "finanzas", "contabilidad", "contables", "finanza", "contabilita", "financien", "boekhouding", "financas", "contabilidade", "ekonomi"]],
  ["human_resources", ["hr", "human resources", "people ops", "people operations", "people team", "talent", "talent acquisition", "recruiting", "recruiters", "recruitment", "personalabteilung", "personalwesen", "rh", "ressources humaines", "recrutement", "rrhh", "recursos humanos", "risorse umane", "personeelszaken", "personalavdelning"]],
  ["information_technology", ["information technology", "it department", "it team", "it ops", "sysadmins", "edv", "informatique", "dsi", "informatica", "sistemas", "ict"]],
  ["customer_success", ["customer success", "customer support", "support", "customer service", "client services", "account management", "kundenservice", "kundenbetreuung", "service client", "support client", "atencion al cliente", "servicio al cliente", "assistenza clienti", "klantenservice", "atendimento ao cliente", "kundtjanst"]],
  ["legal", ["legal", "lawyers", "counsel", "general counsel", "in house counsel", "rechtsabteilung", "juristen", "juridique", "juristes", "juridico", "abogados", "legale", "avvocati", "juridisch", "juristas"]],
  ["education", ["teachers", "educators", "faculty", "teaching", "lehrer", "enseignants", "professeurs", "profesores", "docentes", "insegnanti", "docenten", "professores"]],
  ["medical", ["doctors", "physicians", "nurses", "clinicians", "medical", "medical staff", "arzte", "pflege", "medecins", "infirmiers", "medicos", "enfermeros", "medici", "infermieri", "artsen", "verpleegkundigen", "enfermeiros"]],
];

/** Job-title acronyms and titles that are best kept as typed (the Directory writes abbreviations out). */
const TITLES: [string, string[]][] = [
  ["CEO", ["ceo", "ceos", "chief executive", "chief executive officer", "chief executive officers"]],
  ["CTO", ["cto", "ctos", "chief technology officer", "chief technical officer"]],
  ["CFO", ["cfo", "cfos", "chief financial officer"]],
  ["CMO", ["cmo", "cmos", "chief marketing officer"]],
  ["COO", ["coo", "coos", "chief operating officer"]],
  ["CIO", ["cio", "cios", "chief information officer"]],
  ["CISO", ["ciso", "cisos", "chief information security officer"]],
  ["CRO", ["cro", "cros", "chief revenue officer"]],
  ["CPO", ["cpo", "cpos", "chief product officer"]],
  ["CHRO", ["chro", "chros", "chief human resources officer", "chief people officer"]],
  ["CDO", ["cdo", "cdos", "chief data officer", "chief digital officer"]],
  ["Managing Director", ["managing director", "managing directors"]],
  ["General Manager", ["general manager", "general managers", "gm", "gms"]],
  ["President", ["president", "presidents"]],
  ["Account Executive", ["account executive", "account executives", "aes", "account execs"]],
  ["Sales Development Representative", ["sdr", "sdrs", "sales development representative", "sales development representatives", "sales development reps", "sales development rep"]],
  ["Business Development Representative", ["bdr", "bdrs"]],
  ["Office Manager", ["office manager", "office managers"]],
  ["Practice Manager", ["practice manager", "practice managers"]],
  ["Recruiter", ["recruiter"]],
  ["Product Manager", ["product manager", "product managers", "pm", "pms"]],
  ["Engineering Manager", ["engineering manager", "engineering managers"]],
  ["Software Engineer", ["software engineer"]],
  ["Store Manager", ["store manager", "store managers"]],
];

/** Common English words that are also a department or industry spelling: only with a cue. */
export const GENERIC_INDUSTRY_WORDS = new Set([
  "it", "data", "design", "marketing", "research", "events", "print", "security", "finance", "legal", "engineering", "technology", "tech",
  "consulting", "education", "health", "internet", "communications", "media", "games", "advertising", "financial", "credit", "trading",
  "audit", "investors", "networking", "hardware", "apps", "print", "travel", "food", "sports", "art", "music", "fashion", "beauty",
  "energy", "government", "nonprofit", "retail", "services", "manufacturing", "construction", "transportation", "logistics", "insurance",
  "banking", "hospitality", "wholesale", "staffing", "recruiting", "recruitment", "outsourcing", "translation", "architecture",
  "photography", "printing", "facilities", "cleaning", "real estate", "automotive", "aviation", "agriculture", "farming", "mining",
  "chemicals", "telecom", "software", "healthcare", "dental", "veterinary", "law", "accounting", "pr", "hr", "ai", "crypto", "vc", "pe",
  "msp", "seo", "bpo", "isp", "dtc", "d2c", "cpa", "legal", "medical", "dentistry", "pharmacy", "fitness", "wellness", "entertainment",
]);

/** Sector names that only ever mean a kind of company: applied without a company word. */
export const SECTOR_JARGON = new Set(["saas", "fintech", "ecommerce", "e commerce", "biotech", "insurtech", "proptech", "edtech", "healthtech", "medtech", "martech", "legaltech", "cleantech", "agritech", "regtech", "pharma"]);

/** Words that mark the next or previous words as kinds of company. */
export const COMPANY_NOUNS = new Set([
  "company", "companies", "firm", "firms", "business", "businesses", "agency", "agencies", "studio", "studios", "shop", "shops", "store",
  "stores", "practice", "practices", "brand", "brands", "startup", "startups", "provider", "providers", "vendor", "vendors", "industry",
  "sector", "organisations", "organizations", "orgs", "unternehmen", "firmen", "betriebe", "entreprises", "societes", "empresas",
  "aziende", "imprese", "bedrijven", "foretag", "consultancies", "manufacturers", "suppliers", "retailers",
]);

/** Words that mark nearby words as people's jobs. */
export const PEOPLE_NOUNS = new Set([
  "people", "person", "persons", "team", "teams", "staff", "folks", "employees", "leaders", "leader", "lead", "leads", "contacts",
  "professionals", "specialists", "experts", "managers", "manager", "directors", "director", "heads", "head", "vps", "vp", "officers",
  "officer", "personen", "leute", "mitarbeiter", "personnes", "equipe", "personas", "equipo", "persone", "mensen", "pessoas",
]);

/** Words that never filter: dropped from the keywords too. */
export const STOPWORDS = new Set([
  "a", "an", "the", "of", "for", "and", "or", "in", "at", "on", "to", "from", "with", "who", "that", "which", "are", "is", "be", "were",
  "was", "me", "my", "our", "us", "we", "i", "show", "find", "list", "get", "give", "all", "any", "some", "please", "looking", "search",
  "searching", "want", "need", "like", "based", "located", "working", "work", "works", "whose", "their", "them", "they", "it", "its",
  "people", "person", "persons", "contacts", "leads", "prospects", "companies", "company", "businesses", "business", "firms", "orgs",
  "organisations", "organizations", "folks", "employees", "staff", "team", "teams", "about", "into", "by", "as", "than", "more", "less",
  "signals", "signal", "alerts", "records", "results", "intent", "opportunities", "opportunity", "lists", "list", "tenders", "tender", "stores", "shops",
  "which", "where", "there", "here", "these", "those", "this", "that", "do", "does", "did", "have", "has", "had", "having",
  // German, French, Spanish, Italian, Dutch, Portuguese, Swedish
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "und", "oder", "in", "im", "bei", "mit", "von", "fur", "aus", "zeige",
  "finde", "alle", "le", "la", "les", "un", "une", "des", "du", "de", "et", "ou", "en", "chez", "avec", "pour", "dans", "trouve", "tous",
  "el", "los", "las", "una", "unos", "y", "o", "en", "con", "para", "del", "busca", "todos", "il", "lo", "gli", "di", "e", "nel", "nella",
  "con", "per", "tutti", "het", "een", "en", "met", "voor", "bij", "alle", "o", "os", "as", "um", "uma", "em", "no", "na", "com", "para",
  "todos", "och", "eller", "med", "hos", "pa", "alla", "som",
]);

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

const LANGS = ["en", "de", "fr", "es", "it", "nl", "pt", "sv", "da", "nb"];
// Region codes that are not countries (European Union, Eurozone, United Nations, pseudo and outlying regions).
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "ZZ", "XA", "XB", "AC", "CP", "DG", "EA", "IC", "TA", "CQ", "AQ", "AN", "HV", "DY", "BU", "ZR", "CS", "YU", "DD", "FX", "UK", "NH", "RH", "SU", "TP", "VD", "YD", "NT", "QU"]);
// Country names that are also given names or everyday words: asked unless a place word comes first ("in", "from").
export const NAMEISH_COUNTRIES = new Set(["jordan", "chad", "georgia", "niger", "mali", "turkey", "guinea", "jersey", "india", "israel", "france", "kenya", "cuba", "panama", "chile", "china", "jamaica", "victoria", "dominica"]);
const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** ISO code -> English name (for chip labels). */
export const COUNTRY_NAME = new Map<string, string>();

const DEMONYMS: Record<string, string> = {
  german: "DE", french: "FR", british: "GB", english: "GB", scottish: "GB", welsh: "GB", american: "US", dutch: "NL", spanish: "ES",
  italian: "IT", swiss: "CH", austrian: "AT", irish: "IE", swedish: "SE", danish: "DK", norwegian: "NO", finnish: "FI", polish: "PL",
  portuguese: "PT", belgian: "BE", canadian: "CA", australian: "AU", japanese: "JP", indian: "IN", brazilian: "BR", mexican: "MX",
  singaporean: "SG", israeli: "IL", czech: "CZ", greek: "GR", turkish: "TR", "new zealand": "NZ", "south african": "ZA",
  deutsche: "DE", deutschen: "DE", francais: "FR", francaises: "FR", espanolas: "ES", espanoles: "ES", italiane: "IT", italiani: "IT",
  nederlandse: "NL", britische: "GB", amerikanische: "US", schweizer: "CH", osterreichische: "AT", svenska: "SE",
};

const COUNTRY_EXTRA: Record<string, string> = {
  usa: "US", "u.s.a": "US", "u.s": "US", america: "US", "united states of america": "US", uk: "GB", "u.k": "GB", britain: "GB",
  "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", holland: "NL", uae: "AE", emirates: "AE",
  "south korea": "KR", korea: "KR", russia: "RU", "czech republic": "CZ", czechia: "CZ", turkiye: "TR", turkey: "TR", vietnam: "VN",
  "ivory coast": "CI", "hong kong": "HK", taiwan: "TW", macedonia: "MK", "bosnia": "BA",
};

/** Regions that mean several countries. */
export const REGIONS: [string[], string, string[]][] = [
  [["dach", "dach region"], "DACH", ["DE", "AT", "CH"]],
  [["nordics", "nordic", "nordic countries", "nordischen lander"], "Nordics", ["SE", "NO", "DK", "FI", "IS"]],
  [["scandinavia", "scandinavian", "skandinavien", "scandinavie"], "Scandinavia", ["SE", "NO", "DK"]],
  [["benelux"], "Benelux", ["BE", "NL", "LU"]],
  [["uk and ireland", "uki", "uk and i", "british isles"], "UK and Ireland", ["GB", "IE"]],
  [["north america", "nordamerika", "amerique du nord", "norteamerica"], "North America", ["US", "CA"]],
  [["latam", "latin america", "lateinamerika", "amerique latine", "latinoamerica", "america latina"], "Latin America", ["MX", "BR", "AR", "CO", "CL", "PE", "UY", "EC", "CR", "PA"]],
  [["gcc", "gulf", "middle east", "naher osten", "moyen orient", "oriente medio"], "Middle East", ["AE", "SA", "QA", "KW", "BH", "OM", "IL", "JO"]],
  [["anz", "australia and new zealand"], "Australia and New Zealand", ["AU", "NZ"]],
  [["eu", "european union", "europaische union", "union europeenne", "union europea"], "EU", ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]],
  [["europe", "europa", "european"], "Europe", ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH", "NO", "IS"]],
];

/** [English name, country, other spellings]. Big business cities; the Directory matches any spelling. */
export const CITIES: [string, string, string[]][] = [
  ["New York", "US", ["nyc", "new york city", "manhattan"]], ["Los Angeles", "US", ["la"]], ["San Francisco", "US", ["sf", "san fran"]],
  ["Chicago", "US", []], ["Boston", "US", []], ["Seattle", "US", []], ["Austin", "US", []], ["Denver", "US", []], ["Atlanta", "US", []],
  ["Miami", "US", []], ["Dallas", "US", []], ["Houston", "US", []], ["Phoenix", "US", []], ["Philadelphia", "US", ["philly"]],
  ["San Diego", "US", []], ["San Jose", "US", []], ["Portland", "US", []], ["Nashville", "US", []], ["Minneapolis", "US", []],
  ["Detroit", "US", []], ["Charlotte", "US", []], ["Raleigh", "US", []], ["Salt Lake City", "US", ["slc"]], ["Las Vegas", "US", ["vegas"]],
  ["Pittsburgh", "US", []], ["Columbus", "US", []], ["Indianapolis", "US", []], ["St. Louis", "US", ["st louis", "saint louis"]],
  ["Kansas City", "US", []], ["Orlando", "US", []], ["Tampa", "US", []], ["Baltimore", "US", []], ["Sacramento", "US", []],
  ["Brooklyn", "US", []], ["Toronto", "CA", []], ["Vancouver", "CA", []], ["Montreal", "CA", ["montreal"]], ["Calgary", "CA", []],
  ["Ottawa", "CA", []], ["Mexico City", "MX", ["ciudad de mexico", "cdmx"]], ["Sao Paulo", "BR", ["sao paulo"]], ["Rio de Janeiro", "BR", []],
  ["Buenos Aires", "AR", []], ["Bogota", "CO", []], ["Santiago", "CL", []], ["Lima", "PE", []], ["London", "GB", ["londres", "londra", "londen"]],
  ["Manchester", "GB", []], ["Birmingham", "GB", []], ["Leeds", "GB", []], ["Bristol", "GB", []], ["Edinburgh", "GB", []], ["Glasgow", "GB", []],
  ["Liverpool", "GB", []], ["Cambridge", "GB", []], ["Oxford", "GB", []], ["Dublin", "IE", []], ["Cork", "IE", []], ["Paris", "FR", ["parigi"]],
  ["Lyon", "FR", []], ["Marseille", "FR", ["marseilles"]], ["Toulouse", "FR", []], ["Nice", "FR", []], ["Bordeaux", "FR", []], ["Lille", "FR", []],
  ["Berlin", "DE", []], ["Munich", "DE", ["munchen", "monaco di baviera", "munique"]], ["Hamburg", "DE", ["hambourg", "hamburgo"]],
  ["Frankfurt", "DE", ["frankfurt am main", "francfort"]], ["Cologne", "DE", ["koln", "colonia"]], ["Stuttgart", "DE", []],
  ["Dusseldorf", "DE", ["duesseldorf"]], ["Leipzig", "DE", []], ["Dresden", "DE", []], ["Hanover", "DE", ["hannover"]], ["Nuremberg", "DE", ["nurnberg"]],
  ["Vienna", "AT", ["wien", "vienne", "viena"]], ["Graz", "AT", []], ["Zurich", "CH", ["zuerich"]], ["Geneva", "CH", ["geneve", "genf", "ginebra"]],
  ["Basel", "CH", ["bale"]], ["Bern", "CH", ["berne"]], ["Lausanne", "CH", []], ["Amsterdam", "NL", []], ["Rotterdam", "NL", []],
  ["The Hague", "NL", ["den haag", "la haye"]], ["Utrecht", "NL", []], ["Eindhoven", "NL", []], ["Brussels", "BE", ["bruxelles", "brussel", "brussel"]],
  ["Antwerp", "BE", ["antwerpen", "anvers"]], ["Ghent", "BE", ["gent", "gand"]], ["Luxembourg", "LU", []], ["Madrid", "ES", []],
  ["Barcelona", "ES", []], ["Valencia", "ES", []], ["Seville", "ES", ["sevilla"]], ["Bilbao", "ES", []], ["Malaga", "ES", []],
  ["Lisbon", "PT", ["lisboa", "lissabon", "lisbonne"]], ["Porto", "PT", ["oporto"]], ["Milan", "IT", ["milano", "mailand"]], ["Rome", "IT", ["roma", "rom"]],
  ["Turin", "IT", ["torino"]], ["Naples", "IT", ["napoli", "neapel"]], ["Florence", "IT", ["firenze", "florenz"]], ["Bologna", "IT", []],
  ["Stockholm", "SE", []], ["Gothenburg", "SE", ["goteborg"]], ["Malmo", "SE", []], ["Copenhagen", "DK", ["kobenhavn", "kopenhagen", "copenhague"]],
  ["Aarhus", "DK", []], ["Oslo", "NO", []], ["Bergen", "NO", []], ["Helsinki", "FI", []], ["Reykjavik", "IS", []], ["Warsaw", "PL", ["warszawa", "warschau", "varsovie"]],
  ["Krakow", "PL", ["krakau", "cracovie"]], ["Prague", "CZ", ["praha", "prag"]], ["Budapest", "HU", []], ["Bucharest", "RO", ["bucuresti", "bukarest"]],
  ["Athens", "GR", ["athen", "athenes", "atenas"]], ["Istanbul", "TR", []], ["Tallinn", "EE", []], ["Riga", "LV", []], ["Vilnius", "LT", []],
  ["Tel Aviv", "IL", []], ["Dubai", "AE", []], ["Abu Dhabi", "AE", []], ["Riyadh", "SA", []], ["Doha", "QA", []], ["Cairo", "EG", []],
  ["Lagos", "NG", []], ["Nairobi", "KE", []], ["Johannesburg", "ZA", ["joburg"]], ["Cape Town", "ZA", []], ["Mumbai", "IN", ["bombay"]],
  ["Bangalore", "IN", ["bengaluru"]], ["Delhi", "IN", ["new delhi"]], ["Hyderabad", "IN", []], ["Pune", "IN", []], ["Chennai", "IN", []],
  ["Singapore", "SG", []], ["Hong Kong", "HK", []], ["Tokyo", "JP", []], ["Osaka", "JP", []], ["Seoul", "KR", []], ["Shanghai", "CN", []],
  ["Beijing", "CN", []], ["Shenzhen", "CN", []], ["Taipei", "TW", []], ["Bangkok", "TH", []], ["Jakarta", "ID", []], ["Kuala Lumpur", "MY", []],
  ["Manila", "PH", []], ["Ho Chi Minh City", "VN", ["saigon"]], ["Sydney", "AU", []], ["Melbourne", "AU", []], ["Brisbane", "AU", []],
  ["Perth", "AU", []], ["Adelaide", "AU", []], ["Auckland", "NZ", []], ["Wellington", "NZ", []],
];

/** Names that are both a US state and a city: asked. */
export const STATE_OR_CITY = new Set(["new york", "washington"]);

// ---------------------------------------------------------------------------
// Technologies, signals, sizes
// ---------------------------------------------------------------------------

/** Industry words in other languages (the standard list is English): [standard name, spellings]. */
const INDUSTRY_WORDS: [string, string[]][] = [
  ["Transportation, Logistics, Supply Chain and Storage", ["logistik", "logistica", "logistique", "logistiek", "spedition", "speditionen", "transporte", "transportes", "trasporti"]],
  ["Software Development", ["softwarehauser", "editeurs de logiciels", "empresas de software", "entreprises de logiciels", "logiciels", "aziende software"]],
  ["Restaurants", ["restaurantes", "ristoranti", "gaststatten", "gastronomie"]],
  ["Hospitality", ["hoteles", "hotels", "hoteis", "alberghi", "hotellerie", "hoteleria"]],
  ["Banking", ["bancos", "banques", "banken", "banche"]],
  ["Insurance", ["seguros", "aseguradoras", "assurances", "versicherungen", "versicherer", "assicurazioni", "verzekeraars"]],
  ["Real Estate", ["inmobiliarias", "immobilier", "immobilien", "immobiliare", "imobiliarias", "makelaars"]],
  ["Construction", ["construccion", "constructoras", "batiment", "bauunternehmen", "baufirmen", "costruzioni", "bouwbedrijven", "construtoras"]],
  ["Law Practice", ["abogados", "despachos de abogados", "kanzleien", "anwaltskanzleien", "avocats", "cabinets d avocats", "studi legali", "advocatenkantoren", "escritorios de advocacia"]],
  ["Business Consulting and Services", ["consultoria", "consultorias", "unternehmensberatung", "beratung", "cabinets de conseil", "conseil", "consulenza", "adviesbureaus"]],
  ["Marketing Services", ["agencias de marketing", "agences marketing", "agences de marketing", "marketingagenturen", "agenzie di marketing", "marketingbureaus"]],
  ["Dentists", ["dentistas", "zahnarzte", "zahnarztpraxen", "dentistes", "cabinets dentaires", "dentisti", "tandartsen", "clinicas dentales"]],
  ["Hospitals and Health Care", ["hospitales", "krankenhauser", "kliniken", "hopitaux", "cliniques", "ospedali", "ziekenhuizen", "hospitais"]],
  ["Higher Education", ["universidades", "universitaten", "hochschulen", "universites", "universita", "universiteiten"]],
  ["Accounting", ["contables", "asesorias", "steuerberater", "wirtschaftsprufer", "experts comptables", "cabinets comptables", "commercialisti", "accountantskantoren", "contabilidade"]],
  ["Manufacturing", ["fabricantes", "hersteller", "fabricants", "produttori", "fabrikanten", "industriels"]],
  ["Retail", ["minoristas", "einzelhandel", "einzelhandler", "detaillants", "commercio al dettaglio", "detailhandel", "varejo"]],
  ["Staffing and Recruiting", ["personalvermittlung", "personaldienstleister", "agences de recrutement", "agencias de empleo", "agenzie per il lavoro", "uitzendbureaus"]],
  ["Veterinary Services", ["veterinary clinic", "veterinary clinics", "vet clinic", "vet clinics", "animal hospital", "animal hospitals", "veterinarios", "tierarzte", "tierarztpraxen", "veterinaires", "veterinari", "dierenartsen"]],
  ["Pharmaceutical Manufacturing", ["farmaceuticas", "pharmaunternehmen", "laboratoires pharmaceutiques", "aziende farmaceutiche"]],
];

/** Common technologies a company's site shows; the workspace's own list is added at run time. */
export const TECHNOLOGIES = [
  "WordPress", "Shopify", "Wix", "Squarespace", "Webflow", "Framer", "Drupal", "Joomla", "Magento", "Adobe Commerce", "WooCommerce", "BigCommerce",
  "PrestaShop", "Salesforce", "HubSpot", "Marketo", "Pardot", "Mailchimp", "Klaviyo", "Braze", "Iterable", "ActiveCampaign", "Intercom",
  "Zendesk", "Freshdesk", "Drift", "LiveChat", "Tawk.to", "Crisp", "Gorgias", "Stripe", "PayPal", "Adyen", "Braintree", "Square", "Klarna", "Paddle", "Chargebee", "Recurly", "Zuora", "Mollie", "GoCardless",
  "Afterpay", "Google Analytics", "Google Tag Manager", "Google Ads", "Meta Pixel", "Facebook Pixel", "LinkedIn Insight Tag", "TikTok Pixel",
  "Hotjar", "Mixpanel", "Amplitude", "Segment", "Heap", "FullStory", "Optimizely", "VWO", "Matomo", "Plausible", "Cloudflare", "Fastly",
  "Akamai", "AWS", "Amazon Web Services", "Google Cloud", "Azure", "Vercel", "Netlify", "Heroku", "React", "Next.js", "Vue.js", "Nuxt",
  "Angular", "Svelte", "jQuery", "Bootstrap", "Tailwind CSS", "Gatsby", "Laravel", "Ruby on Rails", "Django", "Node.js", "PHP", "ASP.NET",
  "Elementor", "Divi", "WPBakery", "Yoast SEO", "Contentful", "Sanity", "Strapi", "Ghost", "Typeform", "Calendly", "Zoom", "Slack",
  "Microsoft 365", "Office 365", "Google Workspace", "G Suite", "Okta", "Auth0", "OneTrust", "Cookiebot", "Usercentrics", "Recharge",
  "Yotpo", "Trustpilot", "Okendo", "Judge.me", "Algolia", "Pipedrive", "Zoho", "Zoho CRM", "Monday.com", "Notion", "Atlassian", "Jira",
  "Confluence", "Workday", "BambooHR", "Greenhouse", "Lever", "Personio", "Workable", "SAP", "Oracle", "NetSuite", "QuickBooks", "Xero",
  "Sage", "Twilio", "SendGrid", "Mailgun", "Postmark", "Outreach", "Salesloft", "Apollo", "Gong", "6sense", "Demandbase", "Clearbit",
  "ZoomInfo", "Bing Ads", "Criteo", "Taboola", "Outbrain", "YouTube", "Vimeo", "Wistia", "Unbounce", "Instapage", "Leadpages", "ClickFunnels",
  "Kajabi", "Teachable", "Thinkific", "Podia", "Gumroad", "Squarespace Commerce", "Ecwid", "OpenCart", "Lightspeed", "Toast", "OpenTable",
];

/** Technology names that are everyday words: only after a cue ("using", "on", "with") or written with capitals. */
export const COMMON_WORD_TECH = new Set(["square", "segment", "drift", "react", "zoom", "slack", "notion", "lever", "sage", "heap", "crisp", "toast", "apollo", "outreach", "ghost", "oracle", "angular", "divi", "jira", "gong", "podia", "lightspeed", "greenhouse", "workable"]);

/** Signal kinds people write about. */
const SIGNAL_WORDS: [SignalKind, string[]][] = [
  ["hiring", ["hiring", "recruiting now", "job openings", "job posts", "job postings", "open roles", "vacancies", "is hiring", "are hiring", "stellen", "stellenanzeigen", "stellenangebote", "recrute", "recrutent", "contratando", "assumono", "assunzioni", "vacatures", "werving", "rekryterar"]],
  ["funding", ["funding", "funding rounds", "rounds of funding", "raised", "raised funding", "raised money", "funding round", "fundraise", "fundraising", "seed round", "series a", "series b", "series c", "series d", "investment round", "got funding", "venture funding", "finanzierung", "finanzierungsrunde", "levee de fonds", "leve des fonds", "financiacion", "ronda de financiacion", "finanziamento", "financiering", "investimento", "financiamento"]],
  ["expansion", ["expansion", "expanding", "new office", "new offices", "opened an office", "opening offices", "new location", "new locations", "expansionen", "expansion", "nouveau bureau", "expansion", "nueva oficina", "espansione", "uitbreiding", "expansao"]],
  ["launch", ["launch", "launched", "launches", "launching", "new product", "product launch", "new products", "produktlaunch", "lancement", "lanzamiento", "lancio", "lancering", "lancamento"]],
  ["leadership", ["new ceo", "new cto", "new cfo", "new cmo", "leadership change", "leadership changes", "new leadership", "appointed", "appointment", "new hire at the top", "new executive", "neuer geschaftsfuhrer", "nouveau directeur", "nuevo director", "nuovo amministratore"]],
  ["tender", ["tender", "tenders", "rfp", "rfps", "rfq", "public contract", "public contracts", "government contract", "government contracts", "ausschreibung", "ausschreibungen", "appel d offres", "appels d offres", "licitacion", "licitaciones", "gara d appalto", "aanbesteding", "licitacao", "upphandling"]],
  ["budget", ["budget", "budgets"]],
  ["advertising", ["advertising", "started advertising", "running ads", "runs ads", "new ads", "ad campaigns", "ads"]],
  ["tool_change", ["tool change", "switched tools", "switching tools", "migrating", "migrated", "replatforming", "new stack", "changed tools"]],
  ["website_change", ["website change", "website changes", "new website", "redesign", "redesigned", "site redesign"]],
  ["news", ["news", "in the news", "press", "press coverage", "nachrichten", "actualites", "noticias", "notizie", "nieuws"]],
  ["registry", ["registry", "filings", "companies house", "registry change", "registry changes", "handelsregister"]],
  ["financials", ["financials", "reported accounts", "annual accounts", "annual report", "earnings"]],
  ["compliance", ["compliance", "regulatory", "regulation", "gdpr"]],
  ["new_in_role", ["new in role", "new in their role", "new in the role", "new in roles", "new in a role", "recently started", "just started", "started recently", "new joiners", "recent joiners"]],
  ["competitor", ["competitor", "competitors", "competition", "competing", "wettbewerber", "concurrents", "competidores", "concorrenti", "concurrenten"]],
];

/** Lowercase -> standard technology name, built once (plus the workspace's own at run time). */
export function techKey(name: string): string {
  return norm(name).replace(/\s+/g, " ");
}

export type SizeWord = { range: { min?: number; max?: number }; label: string; conf: number };

/** Company-size words. "Startups" are asked (size or age?), in parse.ts. */
export const SIZE_WORDS: [string[], SizeWord][] = [
  [["small business", "small businesses", "small companies", "small company", "smb", "smbs", "smes", "sme", "kleine unternehmen", "kmu", "petites entreprises", "pme", "pequenas empresas", "pymes", "piccole imprese", "pmi", "kleine bedrijven", "mkb", "sma foretag"], { range: { min: 1, max: 50 }, label: "1–50", conf: 0.85 }],
  [["mid sized", "midsized", "mid size", "midsize", "mid market", "midmarket", "medium sized", "medium businesses", "medium companies", "mittelstand", "mittelstandische", "eti", "medianas empresas", "medie imprese", "middelgrote bedrijven"], { range: { min: 51, max: 1000 }, label: "51–1k", conf: 0.85 }],
  [["large companies", "large company", "big companies", "large enterprises", "enterprises", "corporations", "corporates", "enterprise companies", "fortune 500", "konzerne", "grossunternehmen", "grandes entreprises", "grandes empresas", "grandi aziende", "grote bedrijven"], { range: { min: 1001 }, label: "1k+", conf: 0.85 }],
];

// ---------------------------------------------------------------------------
// Building it
// ---------------------------------------------------------------------------

let built: Lexicon | null = null;

/** The lexicon without the workspace's own values, built once. */
export function baseLexicon(): Lexicon {
  if (built) return built;
  const lx = new Lexicon();
  for (const [v, words, label] of SENIORITY_WORDS) lx.add(words, Array.isArray(v) ? { ...sen(v, label), conf: 0.85, kind: "group" } : sen(v));
  for (const [d, words] of DEPARTMENT_WORDS) lx.add(words, dep(d));
  // "IT" only in capitals ("it" is a pronoun).
  lx.add("it", { ...dep("information_technology"), upper: true });
  for (const [title, words] of TITLES) lx.add([title, ...words], { field: "title", values: [title], labels: [title], conf: 0.9, kind: "acronym" });
  // Industries: every standard name and spelling. How sure depends on cues (parse.ts).
  const industryName = new Map(INDUSTRIES.map((i) => [i.name, i.name]));
  for (const [k, name] of INDUSTRY_KEYS) lx.add(k, { field: "industry", values: [industryName.get(name) ?? name], labels: [name], conf: 0.85, kind: "industry" });
  // Countries in a dozen languages, from the platform's region names.
  for (const lang of LANGS) {
    let dn: Intl.DisplayNames | null = null;
    try {
      dn = new Intl.DisplayNames([lang], { type: "region" });
    } catch {
      dn = null;
    }
    if (!dn) continue;
    for (const a of A)
      for (const b of A) {
        const code = a + b;
        let name: string | undefined;
        try {
          name = dn.of(code);
        } catch {
          name = undefined;
        }
        if (!name || name === code || NOT_COUNTRIES.has(code) || /\d|unknown|pseudo/i.test(name)) continue;
        if (lang === "en") COUNTRY_NAME.set(code, name);
        lx.add(name, { field: "country", values: [code], labels: [code], conf: 0.9, kind: "place" });
      }
  }
  const countryEntry = (code: string, conf = 0.9, kind: Entry["kind"] = "place"): Entry => ({ field: "country", values: [code], labels: [COUNTRY_NAME.get(code) ?? code], conf, kind });
  for (const [k, code] of Object.entries(COUNTRY_EXTRA)) lx.add(k, countryEntry(code));
  // "US" and "U.S." only in capitals.
  lx.add("us", { ...countryEntry("US"), upper: true });
  for (const [k, code] of Object.entries(DEMONYMS)) lx.add(k, countryEntry(code, 0.85, "demonym"));
  for (const [words, label, codes] of REGIONS) lx.add(words, { field: "country", values: codes, labels: [label], conf: 0.85, kind: "place" });
  // Fix labels now the English names are known.
  for (const list of lx.map.values()) for (const e of list) if (e.field === "country" && e.values.length === 1 && e.labels[0] === e.values[0]) e.labels = [COUNTRY_NAME.get(e.values[0]!) ?? e.values[0]!];
  // States and provinces by name (codes alone are too ambiguous: "in" is Indiana).
  for (const name of US_STATE_NAMES) {
    const s = stateCode(name);
    if (s) lx.add(name, { field: "state", values: [`${s.country ?? "US"}:${s.code}`], labels: [titleCase(name)], conf: 0.9, kind: "place" });
  }
  for (const [name, country, alts] of CITIES) lx.add([name, ...alts], { field: "city", values: [`${country}:${name}`], labels: [name], conf: 0.9, kind: "place" });
  for (const [name, words] of INDUSTRY_WORDS) lx.add(words, { field: "industry", values: [name], labels: [name], conf: 0.85, kind: "industry" });
  for (const t of TECHNOLOGIES) lx.add(t, { field: "technology", values: [t], labels: [t], conf: 0.85, kind: "tech" });
  for (const [kind, words] of SIGNAL_WORDS) lx.add(words, { field: "signal_kind", values: [kind], labels: [KIND_LABEL[kind]], conf: 0.85, kind: "signal" });
  for (const [words, s] of SIZE_WORDS) lx.add(words, { field: "employees", values: [], labels: [s.label], conf: s.conf, kind: "size" });
  built = lx;
  return lx;
}

/** A size word's range (SIZE_WORDS), by its normalised phrase. */
export function sizeWord(k: string): SizeWord | null {
  for (const [words, s] of SIZE_WORDS) if (words.some((w) => norm(w) === k)) return s;
  return null;
}

const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

const US_STATE_NAMES = [
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho",
  "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota",
  "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico", "new york", "north carolina",
  "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah",
  "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming", "ontario", "quebec", "british columbia", "alberta",
  "manitoba", "saskatchewan", "nova scotia", "new brunswick", "new south wales", "victoria", "queensland", "western australia",
  "south australia", "tasmania",
];
