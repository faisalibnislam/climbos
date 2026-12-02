//! directory-clean/titles.ts: titles the import's rules left without a department (or with a region in them), worked
//! on once per distinct title:
//!   1. the region taken out: "VP, Eng & Ops (EMEA)" -> EMEA; "Head of Sales - France" -> FR;
//!   2. the English rules on what is left;
//!   3. then German, French and Spanish words for levels and areas, including German compounds.
//!
//! What these can't place goes to e5 (models.rs).

use std::sync::OnceLock;

use serde_json::{json, Value};

use super::text::{distinct, fold, PhraseMatcher};
use crate::clean::js::{len16, slice16, slice16_from, trim, upper};
use crate::clean::places::country_code;
use crate::clean::tables::static_re;
use crate::clean::titles::{department_of_title, seniority_of_title};

/// Regions written in titles, folded, to the label kept.
const REGIONS: &[(&str, &str)] = &[
    ("emea", "EMEA"), ("apac", "APAC"), ("apj", "APJ"), ("asia pacific", "APAC"), ("asia-pacific", "APAC"), ("asie-pacifique", "APAC"), ("asia-pacifico", "APAC"),
    ("latam", "LATAM"), ("latin america", "LATAM"), ("lateinamerika", "LATAM"), ("amerique latine", "LATAM"), ("latinoamerica", "LATAM"),
    ("amer", "Americas"), ("americas", "Americas"), ("north america", "North America"), ("nordamerika", "North America"), ("amerique du nord", "North America"),
    ("norteamerica", "North America"), ("na", "North America"), ("noam", "North America"), ("europe", "Europe"), ("europa", "Europe"), ("dach", "DACH"),
    ("nordics", "Nordics"), ("nordic", "Nordics"), ("nordeuropa", "Nordics"), ("benelux", "Benelux"), ("uk&i", "UK & Ireland"), ("uki", "UK & Ireland"),
    ("uk & ireland", "UK & Ireland"), ("uk and ireland", "UK & Ireland"), ("anz", "ANZ"), ("mena", "MENA"), ("middle east", "Middle East"), ("cee", "CEE"),
    ("central europe", "CEE"), ("eastern europe", "CEE"), ("asia", "Asia"), ("africa", "Africa"), ("afrika", "Africa"), ("southern europe", "Southern Europe"),
    ("western europe", "Western Europe"), ("iberia", "Iberia"), ("western region", "Western region"), ("eastern region", "Eastern region"),
];

fn region(f: &str) -> Option<&'static str> {
    REGIONS.iter().find(|(k, _)| *k == f).map(|(_, v)| *v)
}

/// Regions that stand out as words wherever they are (the others only in brackets or after a dash or comma).
const LOOSE_REGIONS: [&str; 10] = ["emea", "apac", "apj", "latam", "dach", "benelux", "anz", "mena", "uk&i", "nordics"];
/// Two-letter words that are areas, not countries, in titles.
const NOT_COUNTRIES: [&str; 39] = [
    "it", "hr", "pr", "ai", "qa", "ux", "ui", "ir", "cs", "se", "pa", "ea", "md", "bd", "ae", "am", "pm", "gm", "ml", "bi", "cx", "ar", "ap", "ot", "rn", "np",
    "do", "is", "be", "in", "at", "to", "no", "co", "ma", "me", "my", "so", "us",
];

fn tail(piece: &str) -> Option<String> {
    let f = trim(&fold(piece).replace('.', "")).to_string();
    if f.is_empty() {
        return None;
    }
    if let Some(r) = region(&f) {
        return Some(r.to_string());
    }
    let p = trim(piece);
    if static_re!("(?i)^[a-z]{2}$").is_match(p) {
        // Only a code written in capitals that isn't a working area ("IT", "HR").
        if p == upper(p) && !NOT_COUNTRIES.contains(&f.as_str()) {
            return country_code(Some(p));
        }
        if f == "us" && p == "US" {
            return Some("US".into());
        }
        return None;
    }
    if len16(&f) >= 4 && !f.chars().any(|c| c.is_ascii_digit()) {
        return country_code(Some(piece));
    }
    None
}

/// The region a title names and the title without it.
pub fn title_region(raw: &str) -> (Option<String>, String) {
    let t = trim(raw).to_string();
    // (EMEA), [DACH]
    if let Some(m) = static_re!(r"\s*[(\[]([^)\]]{2,40})[)\]]\s*").captures(&t) {
        let all = m.get(0).unwrap();
        if let Some(r) = tail(&m[1]) {
            let joined = format!("{} {}", &t[..all.start()], &t[all.end()..]);
            let rest = static_re!(r"\s+").replace_all(&joined, " ");
            let rest = static_re!(r"[\s,–-]+$").replace(&rest, "");
            return (Some(r), trim(&rest).to_string());
        }
    }
    // "Head of Sales - France", "Country Manager, Spain", "VP Sales | EMEA"
    if let Some(m) = static_re!(r"\s*(?:\s[-–—|/]\s|,\s*)([^,–—|/-]{2,40})$").captures(&t) {
        if let Some(r) = tail(&m[1]) {
            return (Some(r), trim(&t[..m.get(0).unwrap().start()]).to_string());
        }
    }
    // "EMEA Sales Director", "Head of Marketing DACH" (the index found in the folded text cuts the title as written,
    // in UTF-16 units, as the TypeScript does).
    let f = fold(&t);
    for word in LOOSE_REGIONS {
        let re = regex::Regex::new(&format!("(^|[^a-z&]){}([^a-z&]|$)", regex::escape(word))).unwrap();
        if let Some(m) = re.captures(&f) {
            let at = len16(&f[..m.get(0).unwrap().start()]) + len16(&m[1]);
            let cut = format!("{}{}", slice16(&t, at), slice16_from(&t, at + word.len()));
            let rest = static_re!(r"\s+").replace_all(&cut, " ");
            let rest = static_re!(r"^[\s,–-]+|[\s,–-]+$").replace_all(&rest, "");
            return (region(word).map(str::to_string), trim(&rest).to_string());
        }
    }
    // "Country Manager Germany": a whole country name as the last word or two.
    let words: Vec<&str> = static_re!(r"\s+").split(&t).collect();
    for n in [2usize, 1] {
        if words.len() <= n {
            continue;
        }
        let last = words[words.len() - n..].join(" ");
        if len16(&fold(&last)) >= 4 && !last.chars().any(|c| c.is_ascii_digit()) && static_re!(r"^\p{Lu}").is_match(&last) {
            if let Some(c) = country_code(Some(&last)).filter(|c| c != "EU") {
                return (Some(c), words[..words.len() - n].join(" "));
            }
        }
    }
    (None, t)
}

struct Group {
    value: &'static str,
    words: &'static [&'static str],
    stems: &'static [&'static str],
}

// Levels in German, French and Spanish, folded. Checked in this order: the first group that matches gives the level.
const LEVELS: [Group; 10] = [
    Group {
        value: "intern",
        words: &["stagiaire", "alternant", "alternante", "apprenti", "apprentie", "becario", "becaria", "practicas", "practicante", "pasante", "azubi", "praktikum"],
        stems: &["praktikant", "werkstudent", "auszubild"],
    },
    Group {
        value: "founder",
        words: &["fondateur", "fondatrice", "cofondateur", "cofondatrice", "co-fondateur", "co-fondatrice", "fundador", "fundadora", "cofundador", "cofundadora", "co-fundador"],
        stems: &["grunder", "mitgrunder"],
    },
    Group { value: "owner", words: &["inhaber", "inhaberin", "eigentumer", "eigentumerin", "proprietaire", "propietario", "propietaria", "dueno", "duena"], stems: &[] },
    Group {
        value: "c_suite",
        words: &[
            "pdg", "president directeur general", "presidente directeur general", "directeur general", "directrice generale", "director general", "directora general",
            "consejero delegado", "consejera delegada", "director ejecutivo", "directora ejecutiva", "gerant", "gerante", "presidente", "vorstand", "vorstandsvorsitzender",
            "vorstandsvorsitzende", "generaldirektor", "geschaftsleitung", "directeur general delegue",
        ],
        stems: &["geschaftsfuhr", "geschaeftsfuehr"],
    },
    Group { value: "vp", words: &["vizeprasident", "vizeprasidentin", "vice-president", "vice-presidente", "vicepresidente", "vicepresidenta", "vp"], stems: &[] },
    Group {
        value: "partner",
        words: &["associe", "associee", "socio", "socia", "teilhaber", "teilhaberin", "gesellschafter", "gesellschafterin", "socio director", "socia directora"],
        stems: &[],
    },
    Group {
        value: "manager",
        words: &[
            "chef d'equipe", "chef de projet", "cheffe de projet", "chef de projets", "responsable", "gerente", "encargado", "encargada", "jefe de equipo", "jefa de equipo",
            "supervisor", "supervisora", "supervisorin",
        ],
        stems: &["teamleit", "gruppenleit", "projektleit", "schichtleit", "filialleit", "teamlead"],
    },
    Group { value: "head", words: &["jefe", "jefa", "chef de service", "cheffe de service", "chef du service"], stems: &["leiter", "leitung"] },
    Group { value: "director", words: &["directeur", "directrice", "director", "directora", "direktor", "direktorin"], stems: &[] },
    Group { value: "senior", words: &["senior", "sénior", "confirme", "confirmee"], stems: &[] },
];
const ENTRY: Group =
    Group { value: "entry", words: &["assistant", "assistante", "asistente", "auxiliar", "junior", "aide", "ayudante"], stems: &["assistent", "assistenz"] };

// Areas in German, French and Spanish, folded.
const AREAS: [Group; 14] = [
    Group {
        value: "executive",
        words: &[
            "pdg", "directeur general", "directrice generale", "director general", "directora general", "consejero delegado", "consejera delegada", "gerente general",
            "director ejecutivo", "directora ejecutiva", "gerant", "gerante", "fondateur", "fondatrice", "cofondateur", "fundador", "fundadora", "cofundador",
            "proprietaire", "propietario", "propietaria", "dueno", "duena", "inhaber", "inhaberin", "vorstand", "vorstandsvorsitzender", "vorstandsvorsitzende",
            "geschaftsleitung", "unternehmensleitung", "direction generale", "direccion general", "gesellschafter", "gesellschafterin", "generaldirektor", "presidente",
        ],
        stems: &["geschaftsfuhr", "geschaeftsfuehr", "grunder"],
    },
    Group {
        value: "sales",
        words: &[
            "commercial", "commerciale", "commerciaux", "ventes", "vente", "ventas", "venta", "comercial", "comerciales", "vendedor", "vendedora", "representante",
            "ingenieur commercial", "ingenieure commerciale", "ingeniero comercial", "charge d'affaires", "chargee d'affaires", "agent commercial", "agente comercial",
            "key account", "aussendienst", "innendienst", "kundenberater", "kundenberaterin", "verkaufer", "verkauferin", "attache commercial", "delegado comercial",
            "asesor comercial", "asesora comercial", "business developer",
        ],
        stems: &["vertrieb", "verkauf", "aussendienst"],
    },
    Group {
        value: "marketing",
        words: &[
            "communication", "communications", "comunicacion", "comunicaciones", "kommunikation", "relations publiques", "relaciones publicas", "mercadotecnia",
            "publicidad", "publicite", "redacteur", "redactrice", "redactor", "redactora", "contenidos", "werbung", "redakteur", "redakteurin", "pressesprecher",
            "pressesprecherin", "offentlichkeitsarbeit", "charge de communication", "chargee de communication", "community manager",
        ],
        stems: &["marketing", "werbe"],
    },
    Group {
        value: "product",
        words: &["chef de produit", "cheffe de produit", "responsable produit", "gerente de producto", "jefe de producto", "jefa de producto", "product owner"],
        stems: &["produktmanag", "produktverantwort", "produktown"],
    },
    Group {
        value: "design",
        words: &["graphiste", "disenador", "disenadora", "grafiker", "grafikerin", "designerin", "concepteur graphique", "directeur artistique", "directora de arte", "director de arte"],
        stems: &["gestalter", "mediengestalt"],
    },
    Group {
        value: "information_technology",
        words: &[
            "informatique", "informatica", "informatico", "informatica", "sistemas", "systemes d'information", "dsi", "administrateur systeme", "administrateur systemes",
            "administrateur reseau", "administrador de sistemas", "tecnico informatico", "technicien informatique", "edv", "it-leiter", "it-leiterin", "responsable informatique",
        ],
        stems: &["informatik", "systemadministrat", "netzwerkadministrat", "systembetreu"],
    },
    Group {
        value: "engineering",
        words: &[
            "ingenieur", "ingenieure", "ingeniero", "ingeniera", "developpeur", "developpeuse", "desarrollador", "desarrolladora", "programmeur", "programmeuse",
            "programador", "programadora", "konstrukteur", "konstrukteurin", "bureau d'etudes", "oficina tecnica", "i+d", "r&d", "recherche et developpement",
            "investigacion y desarrollo",
        ],
        stems: &["entwickl", "programmier", "ingenieur", "maschinenbau"],
    },
    Group {
        value: "operations",
        words: &[
            "logistique", "logistica", "achats", "achat", "acheteur", "acheteuse", "compras", "comprador", "compradora", "production", "produccion", "operations",
            "operaciones", "exploitation", "qualite", "calidad", "entrepot", "almacen", "supply chain", "approvisionnement", "abastecimiento", "mantenimiento", "maintenance",
            "disponent", "disponentin", "chef d'atelier", "jefe de planta", "jefe de obra", "chef de chantier", "conducteur de travaux", "planificacion", "planification",
        ],
        stems: &["logistik", "einkauf", "produktion", "fertigung", "lager", "betriebsleit", "qualitat", "fuhrpark", "werksleit", "bauleit"],
    },
    Group {
        value: "finance",
        words: &[
            "comptable", "comptabilite", "finances", "financier", "financiere", "tresorier", "tresoriere", "tresorerie", "contable", "contabilidad", "contador",
            "contadora", "finanzas", "financiero", "financiera", "tesorero", "tesorera", "tesoreria", "auditeur", "auditrice", "controleur de gestion", "controleuse de gestion",
            "controller", "controlling", "expert-comptable", "experte-comptable", "paie", "nomina", "nominas", "wirtschaftsprufer", "wirtschaftsprueferin",
        ],
        stems: &["finanz", "buchhalt", "steuerberat", "lohnbuchhalt", "bilanzbuchhalt", "kreditor", "debitor"],
    },
    Group {
        value: "human_resources",
        words: &[
            "recursos humanos", "rrhh", "ressources humaines", "rh", "drh", "recrutement", "recruteur", "recruteuse", "reclutamiento", "reclutador", "reclutadora",
            "seleccion de personal", "gestion du personnel", "charge de recrutement", "chargee de recrutement", "talentos", "personaler", "personalerin",
        ],
        stems: &["personalleit", "personalrefer", "personalabteil", "personalwesen", "personalentwickl", "personalsachbearb", "personalmanag", "personalberat"],
    },
    Group {
        value: "customer_success",
        words: &[
            "service client", "relation client", "relations clients", "relation clientele", "atencion al cliente", "servicio al cliente", "soporte", "soporte tecnico",
            "support technique", "charge de clientele", "chargee de clientele", "conseiller clientele", "conseillere clientele",
        ],
        stems: &["kundenservice", "kundendienst", "kundenbetreu", "kundensupport"],
    },
    Group {
        value: "legal",
        words: &[
            "avocat", "avocate", "juriste", "notaire", "abogado", "abogada", "juridico", "juridica", "juridique", "asesor juridico", "asesora juridica", "notario",
            "notaria", "jurist", "juristin", "justiziar", "justiziarin", "syndikus", "syndikusrechtsanwalt", "notar", "notarin", "rechtsabteilung", "compliance",
        ],
        stems: &["rechtsanwalt", "anwalt"],
    },
    Group {
        value: "education",
        words: &[
            "professeur", "professeure", "enseignant", "enseignante", "profesor", "profesora", "maestro", "maestra", "docente", "dozent", "dozentin", "lehrer",
            "lehrerin", "educateur", "educatrice", "educador", "educadora", "erzieher", "erzieherin", "formateur", "formatrice", "formador", "formadora",
        ],
        stems: &[],
    },
    Group {
        value: "medical",
        words: &[
            "arzt", "arztin", "medecin", "medico", "medica", "infirmier", "infirmiere", "krankenschwester", "zahnarzt", "zahnarztin", "dentiste", "dentista",
            "pharmacien", "pharmacienne", "farmaceutico", "farmaceutica", "kinesitherapeute", "fisioterapeuta", "tierarzt", "tierarztin", "veterinaire", "veterinario",
            "veterinaria", "sage-femme", "matrona", "hebamme", "aide-soignant", "aide-soignante", "auxiliar de enfermeria", "chirurgien", "cirujano", "cirujana",
        ],
        stems: &["enfermer", "krankenpfleg", "altenpfleg", "pflegekraft", "pflegefach", "apothek", "physiotherap", "psycholog", "psicolog", "chirurg"],
    },
];

fn levels() -> impl Iterator<Item = &'static Group> {
    LEVELS.iter().chain(std::iter::once(&ENTRY))
}

fn matcher(groups: &[&'static Group]) -> PhraseMatcher<&'static str> {
    let words = groups.iter().flat_map(|g| g.words.iter().map(|w| (w.to_string(), g.value))).collect();
    let stems = groups.iter().flat_map(|g| g.stems.iter().map(|w| (w.to_string(), g.value))).collect();
    PhraseMatcher::new(words, stems)
}

fn level_matcher() -> &'static PhraseMatcher<&'static str> {
    static M: OnceLock<PhraseMatcher<&'static str>> = OnceLock::new();
    M.get_or_init(|| matcher(&levels().collect::<Vec<_>>()))
}

fn area_matcher() -> &'static PhraseMatcher<&'static str> {
    static M: OnceLock<PhraseMatcher<&'static str>> = OnceLock::new();
    M.get_or_init(|| matcher(&AREAS.iter().collect::<Vec<_>>()))
}

/// The level and area German, French and Spanish words give (None where none), and every area named.
pub struct Foreign {
    pub seniority: Option<&'static str>,
    pub department: Option<&'static str>,
    pub areas: Vec<&'static str>,
}

pub fn foreign_title(title: &str) -> Foreign {
    let f = fold(title);
    let found: Vec<&'static str> = level_matcher().hits(&f).into_iter().map(|h| h.value).collect();
    // The first level in the list's order: "Teamleiter" is a manager though it ends in "leiter".
    let seniority = levels().map(|g| g.value).find(|l| found.contains(l));
    let areas = distinct(&area_matcher().hits(&f).into_iter().map(|h| h.value).collect::<Vec<_>>());
    Foreign { seniority, department: areas.first().copied(), areas }
}

/// The rules' answer for a title the import couldn't place.
pub struct TitleRuling {
    pub suggestion: Value,
    pub confidence: f64,
    pub reason: String,
    pub complete: bool,
}

/// titleByRules(): None when the rules add nothing.
pub fn title_by_rules(raw: &str) -> Option<TitleRuling> {
    let (region, rest) = title_region(raw);
    let body = if rest.is_empty() { raw.to_string() } else { rest };
    let en_dept = department_of_title(&body);
    let en_level = seniority_of_title(&body);
    let foreign = foreign_title(&body);
    let mut reasons: Vec<String> = vec![];
    let mut department: Option<&str> = en_dept.filter(|d| *d != "other");
    let mut seniority: Option<&str> = en_level;
    let mut confidence = 0.0;
    if department.is_some() && department != department_of_title(raw) {
        reasons.push("area once the region is out".into());
    }
    if department.is_none() {
        if let Some(d) = foreign.department {
            department = Some(d);
            confidence = if foreign.areas.len() > 1 { 0.8 } else { 0.93 };
            reasons.push(if foreign.areas.len() > 1 { format!("words for {}", foreign.areas.join(" and ")) } else { "area word in another language".into() });
        }
    }
    if seniority.is_none_or(|s| s == "staff") {
        if let Some(s) = foreign.seniority {
            seniority = Some(s);
            reasons.push("level word in another language".into());
        }
    }
    if let Some(r) = &region {
        reasons.push(format!("region {r}"));
    }
    if reasons.is_empty() {
        return None;
    }
    // Nothing but a region: the import's own answer stands, with the region added.
    if confidence == 0.0 {
        confidence = if department.is_some() { 0.96 } else { 0.9 };
    }
    Some(TitleRuling {
        suggestion: json!({ "seniority": seniority, "department": department, "region": region }),
        confidence,
        reason: reasons.join(", "),
        complete: department.is_some(),
    })
}
