//! directory-clean/places.ts: places the import's rules left messy, once per distinct (city, state, country): a whole
//! address or "City, Region, Country" in the city column, a metro area ("Greater Munich Area"), a postcode, a country
//! in another language, no country where the state or a well-known city says it. Streets and postcodes are dropped,
//! never kept. What these can't read goes to GLiNER (models.rs) and, for the last few, Qwen.

use std::collections::HashMap;
use std::sync::OnceLock;

use super::text::fold;
use super::Place;
use crate::clean::js::{len16, trim, upper};
use crate::clean::places::{clean_city, clean_state, country_code, state_code};
use crate::clean::tables::static_re;

/// Country names in German, French and Spanish the import's list lacks (folded).
const MORE_COUNTRIES: &[(&str, &str)] = &[
    ("frankreich", "FR"), ("francia", "FR"), ("spanien", "ES"), ("espagne", "ES"), ("vereinigte staaten", "US"), ("etats-unis", "US"),
    ("etats unis", "US"), ("estados unidos", "US"), ("eeuu", "US"), ("ee uu", "US"), ("royaume-uni", "GB"), ("royaume uni", "GB"),
    ("reino unido", "GB"), ("grossbritannien", "GB"), ("vereinigtes konigreich", "GB"), ("italien", "IT"), ("italie", "IT"), ("niederlande", "NL"),
    ("pays-bas", "NL"), ("pays bas", "NL"), ("paises bajos", "NL"), ("holanda", "NL"), ("belgica", "BE"), ("suiza", "CH"), ("osterreich", "AT"),
    ("autriche", "AT"), ("portugal", "PT"), ("polen", "PL"), ("pologne", "PL"), ("polonia", "PL"), ("schweden", "SE"), ("suede", "SE"),
    ("suecia", "SE"), ("danemark", "DK"), ("dinamarca", "DK"), ("norwegen", "NO"), ("norvege", "NO"), ("noruega", "NO"), ("finnland", "FI"),
    ("finlande", "FI"), ("irland", "IE"), ("irlande", "IE"), ("irlanda", "IE"), ("mexiko", "MX"), ("mexique", "MX"), ("mejico", "MX"),
    ("brasilien", "BR"), ("bresil", "BR"), ("kanada", "CA"), ("australien", "AU"), ("australie", "AU"), ("japon", "JP"), ("japan", "JP"),
    ("chine", "CN"), ("turquie", "TR"), ("turquia", "TR"), ("russland", "RU"), ("russie", "RU"), ("rusia", "RU"), ("inde", "IN"), ("indien", "IN"),
    ("afrique du sud", "ZA"), ("sudafrica", "ZA"), ("nouvelle-zelande", "NZ"), ("nueva zelanda", "NZ"), ("griechenland", "GR"), ("grece", "GR"),
    ("grecia", "GR"), ("tschechien", "CZ"), ("republique tcheque", "CZ"), ("republica checa", "CZ"), ("ungarn", "HU"), ("hongrie", "HU"),
    ("hungria", "HU"), ("rumanien", "RO"), ("roumanie", "RO"), ("rumania", "RO"), ("luxemburgo", "LU"), ("marokko", "MA"), ("maroc", "MA"),
    ("marruecos", "MA"), ("morocco", "MA"), ("tunisia", "TN"), ("tunisie", "TN"), ("algeria", "DZ"), ("algerie", "DZ"), ("senegal", "SN"),
    ("cote d'ivoire", "CI"), ("ivory coast", "CI"),
];

/// Well-known cities and the country (and state) they are in, with other spellings (folded).
const CITIES: &[(&str, &str, Option<&str>, &[&str])] = &[
    ("London", "GB", None, &["london", "londres", "londra"]),
    ("Manchester", "GB", None, &["manchester"]),
    ("Birmingham", "GB", None, &[]),
    ("Edinburgh", "GB", None, &["edimbourg", "edimburgo"]),
    ("Glasgow", "GB", None, &[]),
    ("Bristol", "GB", None, &[]),
    ("Leeds", "GB", None, &[]),
    ("Dublin", "IE", None, &["dublin"]),
    ("Cork", "IE", None, &[]),
    ("Paris", "FR", None, &["paris"]),
    ("Lyon", "FR", None, &["lyon"]),
    ("Marseille", "FR", None, &["marseille", "marsella"]),
    ("Toulouse", "FR", None, &[]),
    ("Nantes", "FR", None, &[]),
    ("Bordeaux", "FR", None, &[]),
    ("Lille", "FR", None, &[]),
    ("Strasbourg", "FR", None, &[]),
    ("Nice", "FR", None, &[]),
    ("Montpellier", "FR", None, &[]),
    ("Rennes", "FR", None, &[]),
    ("Berlin", "DE", None, &[]),
    ("Munich", "DE", None, &["munchen", "muenchen", "munich", "munique"]),
    ("Hamburg", "DE", None, &["hamburg", "hambourg", "hamburgo"]),
    ("Cologne", "DE", None, &["koln", "koeln", "cologne", "colonia"]),
    ("Frankfurt", "DE", None, &["frankfurt am main", "frankfurt", "francfort", "francfort-sur-le-main"]),
    ("Stuttgart", "DE", None, &[]),
    ("Düsseldorf", "DE", None, &["dusseldorf", "duesseldorf"]),
    ("Leipzig", "DE", None, &[]),
    ("Dresden", "DE", None, &["dresde"]),
    ("Hanover", "DE", None, &["hannover", "hanovre"]),
    ("Nuremberg", "DE", None, &["nurnberg", "nuernberg", "nuremberg"]),
    ("Bremen", "DE", None, &[]),
    ("Essen", "DE", None, &[]),
    ("Dortmund", "DE", None, &[]),
    ("Bonn", "DE", None, &[]),
    ("Mannheim", "DE", None, &[]),
    ("Karlsruhe", "DE", None, &[]),
    ("Vienna", "AT", None, &["wien", "vienne", "viena"]),
    ("Graz", "AT", None, &[]),
    ("Linz", "AT", None, &[]),
    ("Salzburg", "AT", None, &["salzbourg", "salzburgo"]),
    ("Zurich", "CH", None, &["zurich", "zuerich", "zurigo"]),
    ("Geneva", "CH", None, &["geneve", "genf", "ginebra", "ginevra"]),
    ("Basel", "CH", None, &["bale", "basilea"]),
    ("Bern", "CH", None, &["berne", "berna"]),
    ("Lausanne", "CH", None, &[]),
    ("Madrid", "ES", None, &[]),
    ("Barcelona", "ES", None, &["barcelone"]),
    ("Valencia", "ES", None, &["valence"]),
    ("Seville", "ES", None, &["sevilla", "seville"]),
    ("Bilbao", "ES", None, &[]),
    ("Málaga", "ES", None, &["malaga"]),
    ("Zaragoza", "ES", None, &["saragosse"]),
    ("A Coruña", "ES", None, &["a coruna", "la coruna"]),
    ("Lisbon", "PT", None, &["lisboa", "lisbonne", "lissabon"]),
    ("Porto", "PT", None, &["oporto"]),
    ("Rome", "IT", None, &["roma", "rom"]),
    ("Milan", "IT", None, &["milano", "mailand", "milan"]),
    ("Turin", "IT", None, &["torino"]),
    ("Naples", "IT", None, &["napoli", "neapel", "napoles"]),
    ("Florence", "IT", None, &["firenze", "florenz", "florencia"]),
    ("Amsterdam", "NL", None, &[]),
    ("Rotterdam", "NL", None, &[]),
    ("The Hague", "NL", None, &["den haag", "la haye", "la haya", "s-gravenhage"]),
    ("Utrecht", "NL", None, &[]),
    ("Eindhoven", "NL", None, &[]),
    ("Brussels", "BE", None, &["bruxelles", "brussel", "bruselas", "brussel"]),
    ("Antwerp", "BE", None, &["antwerpen", "anvers", "amberes"]),
    ("Ghent", "BE", None, &["gent", "gand"]),
    ("Luxembourg", "LU", None, &[]),
    ("Copenhagen", "DK", None, &["kobenhavn", "copenhague", "kopenhagen"]),
    ("Stockholm", "SE", None, &["estocolmo"]),
    ("Gothenburg", "SE", None, &["goteborg"]),
    ("Oslo", "NO", None, &[]),
    ("Helsinki", "FI", None, &[]),
    ("Warsaw", "PL", None, &["warszawa", "varsovie", "varsovia", "warschau"]),
    ("Kraków", "PL", None, &["krakow", "cracovie", "cracovia"]),
    ("Prague", "CZ", None, &["praha", "prag", "praga"]),
    ("Budapest", "HU", None, &[]),
    ("Bucharest", "RO", None, &["bucuresti", "bucarest", "bukarest"]),
    ("Athens", "GR", None, &["athina", "athenes", "atenas", "athen"]),
    ("New York", "US", Some("NY"), &["new york", "nueva york", "new york city", "manhattan", "brooklyn"]),
    ("Los Angeles", "US", Some("CA"), &["los angeles"]),
    ("Chicago", "US", Some("IL"), &[]),
    ("Houston", "US", Some("TX"), &[]),
    ("Phoenix", "US", Some("AZ"), &[]),
    ("Philadelphia", "US", Some("PA"), &[]),
    ("San Antonio", "US", Some("TX"), &[]),
    ("San Diego", "US", Some("CA"), &[]),
    ("Dallas", "US", Some("TX"), &[]),
    ("Austin", "US", Some("TX"), &[]),
    ("San Jose", "US", Some("CA"), &[]),
    ("San Francisco", "US", Some("CA"), &["san francisco", "san fran"]),
    ("Seattle", "US", Some("WA"), &[]),
    ("Denver", "US", Some("CO"), &[]),
    ("Boston", "US", Some("MA"), &[]),
    ("Atlanta", "US", Some("GA"), &[]),
    ("Miami", "US", Some("FL"), &[]),
    ("Washington", "US", Some("DC"), &["washington dc", "washington d c"]),
    ("Detroit", "US", Some("MI"), &[]),
    ("Minneapolis", "US", Some("MN"), &[]),
    ("Nashville", "US", Some("TN"), &[]),
    ("Portland", "US", Some("OR"), &[]),
    ("Las Vegas", "US", Some("NV"), &[]),
    ("Charlotte", "US", Some("NC"), &[]),
    ("Toronto", "CA", Some("ON"), &[]),
    ("Montréal", "CA", Some("QC"), &["montreal"]),
    ("Vancouver", "CA", Some("BC"), &[]),
    ("Calgary", "CA", Some("AB"), &[]),
    ("Ottawa", "CA", Some("ON"), &[]),
    ("Sydney", "AU", Some("NSW"), &[]),
    ("Melbourne", "AU", Some("VIC"), &[]),
    ("Brisbane", "AU", Some("QLD"), &[]),
    ("Perth", "AU", Some("WA"), &[]),
    ("Auckland", "NZ", None, &[]),
    ("Mexico City", "MX", None, &["ciudad de mexico", "mexico city", "cdmx", "mexico df"]),
    ("São Paulo", "BR", None, &["sao paulo"]),
    ("Rio de Janeiro", "BR", None, &["rio de janeiro"]),
    ("Buenos Aires", "AR", None, &[]),
    ("Bogotá", "CO", None, &["bogota"]),
    ("Santiago", "CL", None, &["santiago de chile"]),
    ("Lima", "PE", None, &[]),
    ("Singapore", "SG", None, &["singapour", "singapur"]),
    ("Hong Kong", "HK", None, &[]),
    ("Tokyo", "JP", None, &["tokio"]),
    ("Dubai", "AE", None, &["dubai"]),
    ("Tel Aviv", "IL", None, &["tel aviv", "tel aviv-yafo"]),
    ("Bangalore", "IN", None, &["bengaluru", "bangalore"]),
    ("Mumbai", "IN", None, &["bombay"]),
    ("Cape Town", "ZA", None, &["kapstadt", "le cap", "ciudad del cabo"]),
    ("Johannesburg", "ZA", None, &[]),
    ("Istanbul", "TR", None, &[]),
];

/// The city lookup: every folded name and spelling to (name, country, state); a later entry wins, as
/// Object.fromEntries does.
/// A well-known city: its name, country and state.
pub type KnownCity = (&'static str, &'static str, Option<&'static str>);

fn cities() -> &'static HashMap<String, KnownCity> {
    static M: OnceLock<HashMap<String, KnownCity>> = OnceLock::new();
    M.get_or_init(|| {
        let mut m = HashMap::new();
        for (name, country, state, alt) in CITIES {
            for k in std::iter::once(fold(name)).chain(alt.iter().map(|a| a.to_string())) {
                m.insert(k, (*name, *country, *state));
            }
        }
        m
    })
}

/// Words that wrap a metro area ("Greater Boston Area", "Région de Lyon", "Großraum München").
fn area_wrap(s: &str) -> String {
    static_re!(r"(?i)^(?:greater|grand|grande|metro|metropolitan|region|region de|région de|großraum|grossraum|metropolregion|area de|área de|area metropolitana de|área metropolitana de|zona de|agglomeration de)\s+|\s+(?:bay area|metropolitan area|metro area|metroplex|area|region|metropolitan|metro|and surroundings|und umgebung|et environs|y alrededores|umgebung)$")
        .replace(s, "")
        .into_owned()
}

/// Not a place at all.
fn no_place(s: &str) -> bool {
    static_re!(r"(?i)^(?:remote|anywhere|worldwide|global|home ?office|telecommute|telework|teletravail|télétravail|remoto|teletrabajo|n\/?a|none|unknown|tbd|tba|-+|\?+|various|multiple|several|everywhere|online|virtual)$").is_match(s)
}

/// A street or a postbox: a number with a street word, or a house number before words ("12 High Street").
fn street(s: &str) -> bool {
    let word = static_re!(r"(?i)(?:\b(?:street|st\.|road|rd\.?|avenue|ave\.?|boulevard|blvd|lane|drive|suite|ste\.?|floor|po box|p\.o\. box|apt|unit|rue|bd|chemin|impasse|calle|avenida|avda|plaza|paseo|carrer|via|piso)\b|(?:strasse|straße|str\.|gasse|allee|platz|weg|ring|damm)\b)");
    (s.chars().any(|c| c.is_ascii_digit()) && word.is_match(s)) || static_re!(r"(?i)^\d{1,4}[a-z]?\s+\p{L}").is_match(s)
}

/// A postcode before the city ("80331 München", "1000 Bruxelles"): the city.
fn postcode_city(s: &str) -> Option<String> {
    static_re!(r"^\d{4,5}\s+(\p{L}.*)$").captures(s).map(|m| m[1].to_string())
}

/// A postcode on its own (US, DE, FR, ES, UK, CA, NL...).
fn postcode(s: &str) -> bool {
    static_re!(r"(?i)^(?:[a-z]{1,2}-?)?\d{4,5}(?:-\d{4})?$|^[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}$|^[a-z]\d[a-z]\s*\d[a-z]\d$|^\d{4}\s?[a-z]{2}$").is_match(s)
}

/// placeCountry(): a country name or code in any of the lists (codes only when written in capitals).
pub fn place_country(part: &str) -> Option<String> {
    let f = trim(&fold(part).replace('.', "")).to_string();
    if f.is_empty() {
        return None;
    }
    if let Some((_, c)) = MORE_COUNTRIES.iter().find(|(k, _)| *k == f) {
        return Some(c.to_string());
    }
    // Two or three letters only when written in capitals ("DE", "USA"): "de" and "la" are words.
    let p = trim(part);
    if len16(&f) <= 3 && p != upper(p) {
        return None;
    }
    country_code(Some(part)).filter(|c| c != "EU")
}

/// knownCity(): a well-known city's (name, country, state).
pub fn known_city(s: &str) -> Option<KnownCity> {
    cities().get(&fold(s)).copied()
}

fn city_of(part: &str) -> (String, Option<String>, Option<String>) {
    let once = area_wrap(&area_wrap(part));
    let unwrapped = if trim(&once).is_empty() { part.to_string() } else { trim(&once).to_string() };
    if let Some((n, c, s)) = known_city(&unwrapped) {
        return (n.to_string(), Some(c.to_string()), s.map(str::to_string));
    }
    let cleaned = clean_city(&unwrapped).city.unwrap_or(unwrapped);
    if let Some((n, c, s)) = known_city(&cleaned) {
        return (n.to_string(), Some(c.to_string()), s.map(str::to_string));
    }
    (cleaned, None, None)
}

/// The rules' reading of a messy place.
#[derive(Clone, Debug, PartialEq)]
pub struct PlaceRuling {
    pub suggestion: Place,
    pub confidence: f64,
    pub reason: String,
    pub complete: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum From {
    City,
    State,
    Country,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Country,
    State,
    City,
}

/// placeByRules(): None when they change nothing. Parts are taken from all three columns, split at commas;
/// postcodes and streets are dropped; each part is a country, a state or province, or a city.
pub fn place_by_rules(city: Option<&str>, state: Option<&str>, country: Option<&str>) -> Option<PlaceRuling> {
    let mut parts: Vec<(String, From)> = vec![];
    let mut reasons: Vec<String> = vec![];
    for (text, from) in [(city, From::City), (state, From::State), (country, From::Country)] {
        let Some(text) = text.filter(|t| !t.is_empty()) else { continue };
        for raw in static_re!(r"\s*[,;|]\s*|\s+[-–]\s+").split(text) {
            let p = trim(raw);
            if p.is_empty() {
                continue;
            }
            // "Sydney NSW 2000", "Seattle WA": a state code at the end of a city part.
            let m = if from == From::City { static_re!(r"^(\p{L}[\p{L}' .-]*?)\s+([A-Z]{2,3})(?:\s+\d{4,5}(?:-\d{4})?)?$").captures(p) } else { None };
            match m {
                Some(m) if state_code(&m[2]).is_some() => {
                    parts.push((m[1].to_string(), from));
                    parts.push((m[2].to_string(), from));
                }
                _ => parts.push((p.to_string(), from)),
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    let mut given: Option<String> = None;
    let mut state_country: Option<String> = None;
    let mut city_country: Option<String> = None;
    let mut out_state: Option<String> = None;
    let mut out_city: Option<String> = None;
    let mut free_state = false;
    let mut from_city = false;
    let mut unknown: Vec<String> = vec![];
    let mut dropped = 0;
    for (ptext, pfrom) in &parts {
        if no_place(ptext) {
            dropped += 1;
            reasons.push(format!("\"{ptext}\" isn't a place"));
            continue;
        }
        let pc = postcode_city(ptext);
        if pc.is_none() && (street(ptext) || postcode(ptext)) {
            dropped += 1;
            continue;
        }
        // "Paris 75008", "10115 Berlin", "IL 62704", "Dublin 2": the postcode or district number dropped.
        let base = pc.unwrap_or_else(|| ptext.clone());
        let t1 = static_re!(r"\b\d{4,5}(?:-\d{4})?\b").replace_all(&base, "");
        let t2 = static_re!(r"\s+\d{1,2}$").replace(&t1, "");
        let t3 = static_re!(r"\s+").replace_all(&t2, " ");
        let text = trim(&t3).to_string();
        if text != *ptext {
            dropped += 1;
        }
        if text.is_empty() {
            continue;
        }
        let short = static_re!("^[A-Za-z]{2,3}$").is_match(&text);
        let as_country = place_country(&text);
        let as_state = state_code(&text);
        let known = known_city(&text).is_some();
        let kind: Option<Kind> = match pfrom {
            From::Country => {
                if as_country.is_some() {
                    Some(Kind::Country)
                } else if as_state.is_some() {
                    Some(Kind::State)
                } else {
                    None
                }
            }
            From::State => {
                if as_state.is_some() {
                    Some(Kind::State)
                } else if as_country.is_some() {
                    Some(Kind::Country)
                } else {
                    None
                }
            }
            // A code alone in the city column is a country when it can't be a state ("Remote - US").
            From::City if out_city.is_none() => {
                if as_country.is_some() && (!short || as_state.is_none()) && !known {
                    Some(Kind::Country)
                } else if as_state.is_some() && !short && !known {
                    Some(Kind::State)
                } else {
                    Some(Kind::City)
                }
            }
            // After the city a two-letter code is a state ("Springfield, IL") unless the city is known to be in that
            // country ("Berlin, DE").
            From::City if as_state.is_some() && short => {
                if city_country.is_some() && as_country == city_country {
                    Some(Kind::Country)
                } else {
                    Some(Kind::State)
                }
            }
            From::City => {
                if as_country.is_some() {
                    Some(Kind::Country)
                } else if as_state.is_some() {
                    Some(Kind::State)
                } else {
                    None
                }
            }
        };
        if kind == Some(Kind::Country) && given.is_none() {
            given = as_country;
        } else if kind == Some(Kind::State) && (out_state.is_none() || from_city) {
            // A state written in the text wins over a well-known city's own.
            let s = as_state.unwrap();
            out_state = Some(s.code);
            state_country = s.country.map(str::to_string);
            from_city = false;
        } else if kind == Some(Kind::City) && out_city.is_none() {
            let (cname, ccountry, cstate) = city_of(&text);
            if cname != text {
                reasons.push(format!("city \"{cname}\""));
            }
            out_city = Some(cname);
            city_country = ccountry.clone();
            if let Some(cs) = cstate {
                if out_state.is_none() {
                    out_state = Some(cs);
                    state_country = ccountry;
                    from_city = true;
                }
            }
        } else if kind.is_none() && out_city.is_some() && out_state.is_none() && *pfrom != From::Country {
            // A region the state list doesn't know ("Munich, Bavaria, Germany"), kept as written.
            out_state = clean_state(&text).state;
            free_state = true;
        } else {
            unknown.push(text);
        }
    }
    // The country: as written, else from the state, else from a well-known city.
    let out_country = given.clone().or(state_country.clone()).or(city_country.clone());
    let inferred = if given.is_some() {
        None
    } else if state_country.is_some() {
        Some("state")
    } else if city_country.is_some() {
        Some("city")
    } else {
        None
    };
    // A well-known city's own state only when the country agrees ("Paris, TX" is Texas's Paris).
    if out_state.is_some() && city_country.is_some() && state_country.is_some() && city_country != state_country {
        if let Some(c) = &out_city {
            if known_city(c).and_then(|k| k.2) == out_state.as_deref() {
                out_state = None;
            }
        }
    }
    if free_state && out_country.is_none() {
        unknown.push(out_state.clone().unwrap_or_default());
    }
    let suggestion = Place { city: out_city.clone(), state: out_state.clone(), country: out_country.clone() };
    if suggestion.city.as_deref() == city && suggestion.state.as_deref() == state && suggestion.country.as_deref() == country {
        return None;
    }
    if dropped > 0 {
        reasons.push("postcode or street dropped".into());
    }
    if inferred == Some("state") {
        reasons.push("country from the state".into());
    }
    if inferred == Some("city") {
        reasons.push("country from a well-known city".into());
    }
    if !unknown.is_empty() {
        reasons.push(format!("didn't place \"{}\"", unknown.join(", ")));
    }
    if reasons.is_empty() {
        reasons.push("split into city, state and country".into());
    }
    let confidence = if !unknown.is_empty() {
        0.7
    } else if inferred == Some("city") {
        0.85
    } else if out_city.is_none() && out_state.is_none() && out_country.is_none() {
        0.9
    } else {
        0.95
    };
    let complete = unknown.is_empty() && (out_country.is_some() || (out_city.is_none() && out_state.is_none()));
    Some(PlaceRuling { suggestion, confidence, reason: reasons.join(", "), complete })
}

/// hasStreet(): a place's text holds a street or house number. Such values stay on this Mac, out of the shared cache.
pub fn has_street(s: Option<&str>) -> bool {
    let Some(s) = s.filter(|s| !s.is_empty()) else { return false };
    static_re!(r"\s*[,;|]\s*").split(s).any(|p| street(p) && postcode_city(p).is_none())
}
