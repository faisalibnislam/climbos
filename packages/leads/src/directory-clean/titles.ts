import { countryCode } from "../directory";
import { departmentOfTitle, seniorityOfTitle, type Department, type Seniority } from "../clean/titles";
import { distinct, fold, phraseMatcher } from "./text";
import type { TitleSuggestion } from "./types";

// Titles the import's rules left without a department (or with a region in
// them), worked on once per distinct title:
//   1. the region taken out: "VP, Eng & Ops (EMEA)" -> EMEA; "Head of Sales - France" -> FR;
//   2. the English rules on what is left;
//   3. then German, French and Spanish words for levels and areas, including
//      German compounds ("Vertriebsleiterin" = head of sales).
// What these can't place goes to e5 (models.ts).

/** Regions written in titles, folded, to the label kept. */
const REGIONS: Readonly<Record<string, string>> = {
  emea: "EMEA", apac: "APAC", apj: "APJ", "asia pacific": "APAC", "asia-pacific": "APAC", "asie-pacifique": "APAC", "asia-pacifico": "APAC",
  latam: "LATAM", "latin america": "LATAM", lateinamerika: "LATAM", "amerique latine": "LATAM", latinoamerica: "LATAM",
  amer: "Americas", americas: "Americas", "north america": "North America", nordamerika: "North America", "amerique du nord": "North America",
  norteamerica: "North America", na: "North America", noam: "North America", europe: "Europe", europa: "Europe", dach: "DACH",
  nordics: "Nordics", nordic: "Nordics", nordeuropa: "Nordics", benelux: "Benelux", "uk&i": "UK & Ireland", uki: "UK & Ireland",
  "uk & ireland": "UK & Ireland", "uk and ireland": "UK & Ireland", anz: "ANZ", mena: "MENA", "middle east": "Middle East", cee: "CEE",
  "central europe": "CEE", "eastern europe": "CEE", asia: "Asia", africa: "Africa", afrika: "Africa", "southern europe": "Southern Europe",
  "western europe": "Western Europe", iberia: "Iberia", "western region": "Western region", "eastern region": "Eastern region",
};
/** Regions that stand out as words wherever they are (the others only in brackets or after a dash or comma). */
const LOOSE_REGIONS = new Set(["emea", "apac", "apj", "latam", "dach", "benelux", "anz", "mena", "uk&i", "nordics"]);
/** Two-letter words that are areas, not countries, in titles. */
const NOT_COUNTRIES = new Set(["it", "hr", "pr", "ai", "qa", "ux", "ui", "ir", "cs", "se", "pa", "ea", "md", "bd", "ae", "am", "pm", "gm", "ml", "bi", "cx", "ar", "ap", "ot", "rn", "np", "do", "is", "be", "in", "at", "to", "no", "co", "ma", "me", "my", "so", "us"]);

/** The region a title names and the title without it. */
export function titleRegion(raw: string): { region: string | null; rest: string } {
  const t = raw.trim();
  const tail = (piece: string) => {
    const f = fold(piece).replace(/[.]/g, "").trim();
    if (!f) return null;
    const named = REGIONS[f];
    if (named) return named;
    if (/^[a-z]{2}$/i.test(piece.trim())) {
      const up = piece.trim();
      // Only a code written in capitals that isn't a working area ("IT", "HR").
      if (up === up.toUpperCase() && !NOT_COUNTRIES.has(f)) return countryCode(up);
      if (f === "us" && up === "US") return "US";
      return null;
    }
    if (f.length >= 4 && !/\d/.test(f)) return countryCode(piece);
    return null;
  };
  // (EMEA), [DACH]
  const br = /\s*[([]([^)\]]{2,40})[)\]]\s*/.exec(t);
  if (br) {
    const r = tail(br[1]!);
    if (r) return { region: r, rest: (t.slice(0, br.index) + " " + t.slice(br.index + br[0].length)).replace(/\s+/g, " ").replace(/[\s,–-]+$/, "").trim() };
  }
  // "Head of Sales - France", "Country Manager, Spain", "VP Sales | EMEA"
  const sep = /\s*(?:\s[-–—|/]\s|,\s*)([^,–—|/-]{2,40})$/.exec(t);
  if (sep) {
    const r = tail(sep[1]!);
    if (r) return { region: r, rest: t.slice(0, sep.index).trim() };
  }
  // "EMEA Sales Director", "Head of Marketing DACH"
  const f = fold(t);
  for (const word of LOOSE_REGIONS) {
    const re = new RegExp(`(^|[^a-z&])${word}([^a-z&]|$)`);
    const m = re.exec(f);
    if (m) {
      const at = m.index + m[1]!.length;
      return { region: REGIONS[word]!, rest: (t.slice(0, at) + t.slice(at + word.length)).replace(/\s+/g, " ").replace(/^[\s,–-]+|[\s,–-]+$/g, "").trim() };
    }
  }
  // "Country Manager Germany": a whole country name as the last word or two.
  const words = t.split(/\s+/);
  for (const n of [2, 1]) {
    if (words.length <= n) continue;
    const last = words.slice(-n).join(" ");
    if (fold(last).length >= 4 && !/\d/.test(last) && /^\p{Lu}/u.test(last)) {
      const c = countryCode(last);
      if (c && c !== "EU") return { region: c, rest: words.slice(0, -n).join(" ") };
    }
  }
  return { region: null, rest: t };
}

type Level = Seniority;
type Area = Department;

// Levels in German, French and Spanish, folded. Checked in this order: the first group that matches gives the level.
const LEVELS: { level: Level; words: string[]; stems?: string[] }[] = [
  { level: "intern", words: ["stagiaire", "alternant", "alternante", "apprenti", "apprentie", "becario", "becaria", "practicas", "practicante", "pasante", "azubi", "praktikum"], stems: ["praktikant", "werkstudent", "auszubild"] },
  { level: "founder", words: ["fondateur", "fondatrice", "cofondateur", "cofondatrice", "co-fondateur", "co-fondatrice", "fundador", "fundadora", "cofundador", "cofundadora", "co-fundador"], stems: ["grunder", "mitgrunder"] },
  { level: "owner", words: ["inhaber", "inhaberin", "eigentumer", "eigentumerin", "proprietaire", "propietario", "propietaria", "dueno", "duena"] },
  {
    level: "c_suite",
    words: ["pdg", "president directeur general", "presidente directeur general", "directeur general", "directrice generale", "director general", "directora general",
      "consejero delegado", "consejera delegada", "director ejecutivo", "directora ejecutiva", "gerant", "gerante", "presidente", "vorstand", "vorstandsvorsitzender",
      "vorstandsvorsitzende", "generaldirektor", "geschaftsleitung", "directeur general delegue"],
    stems: ["geschaftsfuhr", "geschaeftsfuehr"],
  },
  { level: "vp", words: ["vizeprasident", "vizeprasidentin", "vice-president", "vice-presidente", "vicepresidente", "vicepresidenta", "vp"] },
  { level: "partner", words: ["associe", "associee", "socio", "socia", "teilhaber", "teilhaberin", "gesellschafter", "gesellschafterin", "socio director", "socia directora"] },
  { level: "manager", words: ["chef d'equipe", "chef de projet", "cheffe de projet", "chef de projets", "responsable", "gerente", "encargado", "encargada", "jefe de equipo", "jefa de equipo", "supervisor", "supervisora", "supervisorin"], stems: ["teamleit", "gruppenleit", "projektleit", "schichtleit", "filialleit", "teamlead"] },
  { level: "head", words: ["jefe", "jefa", "chef de service", "cheffe de service", "chef du service"], stems: ["leiter", "leitung"] },
  { level: "director", words: ["directeur", "directrice", "director", "directora", "direktor", "direktorin"] },
  { level: "senior", words: ["senior", "sénior", "confirme", "confirmee"] },
  { level: "entry", words: ["assistant", "assistante", "asistente", "auxiliar", "junior", "aide", "ayudante"], stems: ["assistent", "assistenz"] },
];

// Areas in German, French and Spanish, folded.
const AREAS: { area: Area; words: string[]; stems?: string[] }[] = [
  {
    area: "executive",
    words: ["pdg", "directeur general", "directrice generale", "director general", "directora general", "consejero delegado", "consejera delegada", "gerente general",
      "director ejecutivo", "directora ejecutiva", "gerant", "gerante", "fondateur", "fondatrice", "cofondateur", "fundador", "fundadora", "cofundador",
      "proprietaire", "propietario", "propietaria", "dueno", "duena", "inhaber", "inhaberin", "vorstand", "vorstandsvorsitzender", "vorstandsvorsitzende",
      "geschaftsleitung", "unternehmensleitung", "direction generale", "direccion general", "gesellschafter", "gesellschafterin", "generaldirektor", "presidente"],
    stems: ["geschaftsfuhr", "geschaeftsfuehr", "grunder"],
  },
  {
    area: "sales",
    words: ["commercial", "commerciale", "commerciaux", "ventes", "vente", "ventas", "venta", "comercial", "comerciales", "vendedor", "vendedora", "representante",
      "ingenieur commercial", "ingenieure commerciale", "ingeniero comercial", "charge d'affaires", "chargee d'affaires", "agent commercial", "agente comercial",
      "key account", "aussendienst", "innendienst", "kundenberater", "kundenberaterin", "verkaufer", "verkauferin", "attache commercial", "delegado comercial",
      "asesor comercial", "asesora comercial", "business developer"],
    stems: ["vertrieb", "verkauf", "aussendienst"],
  },
  {
    area: "marketing",
    words: ["communication", "communications", "comunicacion", "comunicaciones", "kommunikation", "relations publiques", "relaciones publicas", "mercadotecnia",
      "publicidad", "publicite", "redacteur", "redactrice", "redactor", "redactora", "contenidos", "werbung", "redakteur", "redakteurin", "pressesprecher",
      "pressesprecherin", "offentlichkeitsarbeit", "charge de communication", "chargee de communication", "community manager"],
    stems: ["marketing", "werbe"],
  },
  {
    area: "product",
    words: ["chef de produit", "cheffe de produit", "responsable produit", "gerente de producto", "jefe de producto", "jefa de producto", "product owner"],
    stems: ["produktmanag", "produktverantwort", "produktown"],
  },
  {
    area: "design",
    words: ["graphiste", "disenador", "disenadora", "grafiker", "grafikerin", "designerin", "concepteur graphique", "directeur artistique", "directora de arte", "director de arte"],
    stems: ["gestalter", "mediengestalt"],
  },
  {
    area: "information_technology",
    words: ["informatique", "informatica", "informatico", "informatica", "sistemas", "systemes d'information", "dsi", "administrateur systeme", "administrateur systemes",
      "administrateur reseau", "administrador de sistemas", "tecnico informatico", "technicien informatique", "edv", "it-leiter", "it-leiterin", "responsable informatique"],
    stems: ["informatik", "systemadministrat", "netzwerkadministrat", "systembetreu"],
  },
  {
    area: "engineering",
    words: ["ingenieur", "ingenieure", "ingeniero", "ingeniera", "developpeur", "developpeuse", "desarrollador", "desarrolladora", "programmeur", "programmeuse",
      "programador", "programadora", "konstrukteur", "konstrukteurin", "bureau d'etudes", "oficina tecnica", "i+d", "r&d", "recherche et developpement", "investigacion y desarrollo"],
    stems: ["entwickl", "programmier", "ingenieur", "maschinenbau"],
  },
  {
    area: "operations",
    words: ["logistique", "logistica", "achats", "achat", "acheteur", "acheteuse", "compras", "comprador", "compradora", "production", "produccion", "operations",
      "operaciones", "exploitation", "qualite", "calidad", "entrepot", "almacen", "supply chain", "approvisionnement", "abastecimiento", "mantenimiento", "maintenance",
      "disponent", "disponentin", "chef d'atelier", "jefe de planta", "jefe de obra", "chef de chantier", "conducteur de travaux", "planificacion", "planification"],
    stems: ["logistik", "einkauf", "produktion", "fertigung", "lager", "betriebsleit", "qualitat", "fuhrpark", "werksleit", "bauleit"],
  },
  {
    area: "finance",
    words: ["comptable", "comptabilite", "finances", "financier", "financiere", "tresorier", "tresoriere", "tresorerie", "contable", "contabilidad", "contador",
      "contadora", "finanzas", "financiero", "financiera", "tesorero", "tesorera", "tesoreria", "auditeur", "auditrice", "controleur de gestion", "controleuse de gestion",
      "controller", "controlling", "expert-comptable", "experte-comptable", "paie", "nomina", "nominas", "wirtschaftsprufer", "wirtschaftsprueferin"],
    stems: ["finanz", "buchhalt", "steuerberat", "lohnbuchhalt", "bilanzbuchhalt", "kreditor", "debitor"],
  },
  {
    area: "human_resources",
    words: ["recursos humanos", "rrhh", "ressources humaines", "rh", "drh", "recrutement", "recruteur", "recruteuse", "reclutamiento", "reclutador", "reclutadora",
      "seleccion de personal", "gestion du personnel", "charge de recrutement", "chargee de recrutement", "talentos", "personaler", "personalerin"],
    stems: ["personalleit", "personalrefer", "personalabteil", "personalwesen", "personalentwickl", "personalsachbearb", "personalmanag", "personalberat"],
  },
  {
    area: "customer_success",
    words: ["service client", "relation client", "relations clients", "relation clientele", "atencion al cliente", "servicio al cliente", "soporte", "soporte tecnico",
      "support technique", "charge de clientele", "chargee de clientele", "conseiller clientele", "conseillere clientele"],
    stems: ["kundenservice", "kundendienst", "kundenbetreu", "kundensupport"],
  },
  {
    area: "legal",
    words: ["avocat", "avocate", "juriste", "notaire", "abogado", "abogada", "juridico", "juridica", "juridique", "asesor juridico", "asesora juridica", "notario",
      "notaria", "jurist", "juristin", "justiziar", "justiziarin", "syndikus", "syndikusrechtsanwalt", "notar", "notarin", "rechtsabteilung", "compliance"],
    stems: ["rechtsanwalt", "anwalt"],
  },
  {
    area: "education",
    words: ["professeur", "professeure", "enseignant", "enseignante", "profesor", "profesora", "maestro", "maestra", "docente", "dozent", "dozentin", "lehrer",
      "lehrerin", "educateur", "educatrice", "educador", "educadora", "erzieher", "erzieherin", "formateur", "formatrice", "formador", "formadora"],
  },
  {
    area: "medical",
    words: ["arzt", "arztin", "medecin", "medico", "medica", "infirmier", "infirmiere", "krankenschwester", "zahnarzt", "zahnarztin", "dentiste", "dentista",
      "pharmacien", "pharmacienne", "farmaceutico", "farmaceutica", "kinesitherapeute", "fisioterapeuta", "tierarzt", "tierarztin", "veterinaire", "veterinario",
      "veterinaria", "sage-femme", "matrona", "hebamme", "aide-soignant", "aide-soignante", "auxiliar de enfermeria", "chirurgien", "cirujano", "cirujana"],
    stems: ["enfermer", "krankenpfleg", "altenpfleg", "pflegekraft", "pflegefach", "apothek", "physiotherap", "psycholog", "psicolog", "chirurg"],
  },
];

const levelOf = phraseMatcher<Level>(
  LEVELS.flatMap((l) => l.words.map((w) => [w, l.level] as const)),
  LEVELS.flatMap((l) => (l.stems ?? []).map((w) => [w, l.level] as const)),
);
const areaOf = phraseMatcher<Area>(
  AREAS.flatMap((a) => a.words.map((w) => [w, a.area] as const)),
  AREAS.flatMap((a) => (a.stems ?? []).map((w) => [w, a.area] as const)),
);
const LEVEL_ORDER = LEVELS.map((l) => l.level);

/** The level and area German, French and Spanish words give (null where none). */
export function foreignTitle(title: string): { seniority: Level | null; department: Area | null; areas: Area[] } {
  const f = fold(title);
  const levels = levelOf(f).map((h) => h.value);
  // The first level in the list's order: "Teamleiter" is a manager though it ends in "leiter".
  const seniority = levels.length ? LEVEL_ORDER.find((l) => levels.includes(l)) ?? null : null;
  const areas = distinct(areaOf(f).map((h) => h.value));
  // A general manager's title names no area: the executive.
  const department = areas[0] ?? null;
  return { seniority, department, areas };
}

/** The rules' answer for a title the import couldn't place, or null when they add nothing. */
export function titleByRules(raw: string): { suggestion: TitleSuggestion; confidence: number; reason: string; complete: boolean } | null {
  const { region, rest } = titleRegion(raw);
  const body = rest || raw;
  const enDept = departmentOfTitle(body);
  const enLevel = seniorityOfTitle(body);
  const foreign = foreignTitle(body);
  const reasons: string[] = [];
  let department: Department | null = enDept && enDept !== "other" ? enDept : null;
  let seniority: Seniority | null = enLevel ?? null;
  let confidence = 0;
  if (department && department !== departmentOfTitle(raw)) reasons.push("area once the region is out");
  if (!department && foreign.department) {
    department = foreign.department;
    confidence = foreign.areas.length > 1 ? 0.8 : 0.93;
    reasons.push(foreign.areas.length > 1 ? `words for ${foreign.areas.join(" and ")}` : "area word in another language");
  }
  if ((!seniority || seniority === "staff") && foreign.seniority) {
    seniority = foreign.seniority;
    reasons.push("level word in another language");
  }
  if (region) reasons.push(`region ${region}`);
  if (!reasons.length) return null;
  // Nothing but a region: the import's own answer stands, with the region added.
  if (!confidence) confidence = department ? 0.96 : 0.9;
  return { suggestion: { seniority, department, region }, confidence, reason: reasons.join(", "), complete: department !== null };
}
