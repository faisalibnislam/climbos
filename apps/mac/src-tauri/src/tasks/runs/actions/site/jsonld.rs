//! packages/runs/src/site/jsonld.ts: schema.org LocalBusiness structured data from the business's own details, a
//! validator for it, and the readers for an address line and opening hours.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

pub const BUSINESS_TYPES: &[&str] = &[
    "LocalBusiness", "ProfessionalService", "Dentist", "MedicalBusiness", "Physician", "LegalService", "Attorney", "AccountingService",
    "FinancialService", "InsuranceAgency", "RealEstateAgent", "HomeAndConstructionBusiness", "Plumber", "Electrician", "HVACBusiness",
    "RoofingContractor", "GeneralContractor", "HousePainter", "Locksmith", "MovingCompany", "AutoRepair", "HairSalon", "BeautySalon",
    "DaySpa", "HealthClub", "Restaurant", "CafeOrCoffeeShop", "Bakery", "Store", "ChildCare", "AnimalShelter", "VeterinaryCare",
    "TravelAgency", "EmploymentAgency", "Florist", "Photographer",
];

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// A readable label: "HomeAndConstructionBusiness" -> "Home and construction business".
pub fn type_label(t: &str) -> String {
    if t == "HVACBusiness" {
        return "Heating and air conditioning".into();
    }
    static R: OnceLock<Regex> = OnceLock::new();
    let s = re(&R, "([a-z])([A-Z])").replace_all(t, "$1 $2").to_lowercase();
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// guessBusinessType(): a schema.org type from what the business sells.
pub fn guess_business_type(text: Option<&str>) -> &'static str {
    static RULES: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        [
            (r"dentist|dental|orthodont", "Dentist"), (r"vet\b|veterinar", "VeterinaryCare"), (r"doctor|clinic|physio|medical|gp\b", "MedicalBusiness"),
            (r"lawyer|solicitor|attorney|law firm|legal", "LegalService"), (r"account|bookkeep|tax", "AccountingService"), (r"insurance", "InsuranceAgency"),
            (r"estate agent|realtor|real estate", "RealEstateAgent"), (r"plumb", "Plumber"), (r"electric", "Electrician"), (r"hvac|heating|boiler|air con", "HVACBusiness"),
            (r"roof", "RoofingContractor"), (r"builder|construction|renovat|remodel", "GeneralContractor"), (r"paint", "HousePainter"), (r"locksmith", "Locksmith"),
            (r"removal|moving", "MovingCompany"), (r"garage|mechanic|car repair|auto", "AutoRepair"), (r"hair|barber", "HairSalon"), (r"beauty|nail|lash", "BeautySalon"),
            (r"spa\b|massage", "DaySpa"), (r"gym|fitness|yoga|pilates", "HealthClub"), (r"restaurant|bistro|takeaway", "Restaurant"), (r"cafe|coffee", "CafeOrCoffeeShop"),
            (r"bakery|cake", "Bakery"), (r"nursery|childcare|daycare", "ChildCare"), (r"florist|flower", "Florist"), (r"photograph", "Photographer"), (r"travel", "TravelAgency"),
            (r"recruit|staffing", "EmploymentAgency"), (r"shop|store|retail", "Store"), (r"agency|consult|marketing|design|studio", "ProfessionalService"),
        ]
        .into_iter()
        .map(|(r, t)| (Regex::new(&format!("(?-u){r}")).unwrap(), t))
        .collect()
    });
    let t = text.unwrap_or_default().to_lowercase();
    rules.iter().find(|(r, _)| r.is_match(&t)).map(|(_, ty)| *ty).unwrap_or("LocalBusiness")
}

/// An address line's parts (schema.org's PostalAddress fields).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct AddressParts {
    pub street_address: String,
    pub address_locality: String,
    pub address_region: String,
    pub postal_code: String,
    pub address_country: String,
}

impl AddressParts {
    pub fn to_json(&self) -> Value {
        json!({ "streetAddress": self.street_address, "addressLocality": self.address_locality, "addressRegion": self.address_region, "postalCode": self.postal_code, "addressCountry": self.address_country })
    }
    fn fields(&self) -> [(&'static str, &String); 5] {
        [("streetAddress", &self.street_address), ("addressLocality", &self.address_locality), ("addressRegion", &self.address_region), ("postalCode", &self.postal_code), ("addressCountry", &self.address_country)]
    }
}

fn us_state(t: &str) -> bool {
    t.len() == 2 && t.chars().all(|c| c.is_ascii_uppercase())
}

fn country_code(t: &str) -> String {
    match t.to_lowercase().as_str() {
        "usa" | "us" | "united states" => "US".into(),
        "uk" | "united kingdom" | "gb" => "GB".into(),
        "canada" | "ca" => "CA".into(),
        "australia" | "au" => "AU".into(),
        "ireland" | "ie" => "IE".into(),
        _ => crate::tasks::runs::schemas::slice(&t.to_uppercase(), 2),
    }
}

/// parseAddress(): "1 Congress Ave, Austin, TX 78701" -> parts.
pub fn parse_address(line: Option<&str>) -> AddressParts {
    static COUNTRY: OnceLock<Regex> = OnceLock::new();
    static POSTCODE: OnceLock<Regex> = OnceLock::new();
    let mut parts: Vec<String> = line.unwrap_or_default().split([',', '\n']).map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
    let mut out = AddressParts::default();
    if parts.is_empty() {
        return out;
    }
    out.street_address = parts.remove(0);
    if let Some(last) = parts.last() {
        if re(&COUNTRY, r"(?i)^(usa|us|united states|uk|united kingdom|gb|canada|ca|australia|au|ireland|ie)$").is_match(last) {
            out.address_country = country_code(&parts.pop().unwrap_or_default());
        }
    }
    let rest = parts.join(", ");
    let pc = re(&POSTCODE, r"(?i-u)\b([0-9]{5}(?:-[0-9]{4})?|[A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2}|[A-Z][0-9][A-Z]\s?[0-9][A-Z][0-9]|[0-9]{4})\b").captures(&rest);
    let mut without = rest.clone();
    if let Some(c) = &pc {
        out.postal_code = c[1].to_uppercase();
        without = rest.replacen(&c[0], "", 1);
    }
    let without_pc: Vec<String> = without.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
    if without_pc.len() >= 2 {
        out.address_locality = without_pc[0].clone();
        out.address_region = without_pc[1..].join(", ");
    } else if without_pc.len() == 1 {
        let mut words: Vec<&str> = without_pc[0].split_whitespace().collect();
        if words.len() > 1 && us_state(words[words.len() - 1]) {
            out.address_region = words.pop().unwrap_or_default().to_string();
            out.address_locality = words.join(" ");
        } else {
            out.address_locality = without_pc[0].clone();
        }
    }
    let starts_digits = |t: &str| t.len() >= 5 && t[..5].chars().all(|c| c.is_ascii_digit());
    if out.address_country.is_empty() && us_state(&out.address_region) && starts_digits(&out.postal_code) {
        out.address_country = "US".into();
    }
    let gb = {
        let b = out.postal_code.as_bytes();
        (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1].is_ascii_digit()) || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1].is_ascii_alphabetic() && b[2].is_ascii_digit())
    };
    if out.address_country.is_empty() && gb {
        out.address_country = "GB".into();
    }
    out
}

fn day(x: &str) -> Option<&'static str> {
    let t = x.trim().to_lowercase();
    let pick = |k: &str| -> Option<&'static str> {
        Some(match k {
            "mon" | "mo" => "Mo",
            "tue" | "tu" => "Tu",
            "wed" | "we" => "We",
            "thu" | "th" => "Th",
            "fri" | "fr" => "Fr",
            "sat" | "sa" => "Sa",
            "sun" | "su" => "Su",
            _ => return None,
        })
    };
    let three: String = t.chars().take(3).collect();
    let two: String = t.chars().take(2).collect();
    pick(&three).or_else(|| pick(&two))
}

fn time(t: &str) -> Option<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    let c = re(&R, r"(?i-u)^([0-9]{1,2})(?:[:.]([0-9]{2}))?\s*(am|pm)?$").captures(t.trim())?;
    let mut h: u32 = c[1].parse().ok()?;
    let min: u32 = c.get(2).map(|m| m.as_str().parse().unwrap_or(0)).unwrap_or(0);
    let ap = c.get(3).map(|m| m.as_str().to_lowercase());
    if ap.as_deref() == Some("pm") && h < 12 {
        h += 12;
    }
    if ap.as_deref() == Some("am") && h == 12 {
        h = 0;
    }
    if h > 24 || min > 59 {
        return None;
    }
    Some(format!("{h:02}:{min:02}"))
}

/// openingHours(): schema.org's short form from what the owner typed; rules it can't read come back separately.
pub fn opening_hours(text: Option<&str>) -> (Vec<String>, Vec<String>) {
    static RULE: OnceLock<Regex> = OnceLock::new();
    static TO: OnceLock<Regex> = OnceLock::new();
    let mut hours = vec![];
    let mut unread = vec![];
    for raw in text.unwrap_or_default().split([';', '\n']).map(str::trim).filter(|x| !x.is_empty()) {
        let replaced = re(&TO, r"(?i-u)\bto\b").replace_all(raw, "-");
        let m = re(&RULE, r"(?i)^([a-z]{2,9}(?:\s*[-–]\s*[a-z]{2,9})?(?:\s*,\s*[a-z]{2,9})*)\s+(.+?)\s*[-–]\s*(.+)$").captures(&replaced);
        let days: Option<Vec<Vec<Option<&str>>>> = m.as_ref().map(|c| c[1].split(',').map(|d| d.split(['-', '–']).map(day).collect()).collect());
        let from = m.as_ref().and_then(|c| time(&c[2]));
        let to = m.as_ref().and_then(|c| time(&c[3]));
        match (days, from, to) {
            (Some(ds), Some(f), Some(t)) if !ds.iter().any(|d| d.iter().any(Option::is_none)) => {
                hours.push(format!("{} {f}-{t}", ds.iter().map(|d| d.iter().map(|x| x.unwrap_or_default()).collect::<Vec<_>>().join("-")).collect::<Vec<_>>().join(",")));
            }
            _ => unread.push(crate::tasks::runs::schemas::slice(raw, 80)),
        }
    }
    (hours, unread)
}

/// JSON with its keys in the order they were written (JSON.stringify's order).
#[derive(Debug, Clone, PartialEq)]
pub enum J {
    S(String),
    A(Vec<J>),
    O(Vec<(String, J)>),
}

impl J {
    pub fn to_value(&self) -> Value {
        match self {
            J::S(s) => json!(s),
            J::A(a) => Value::Array(a.iter().map(J::to_value).collect()),
            J::O(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), v.to_value())).collect::<Map<_, _>>()),
        }
    }

    /// `JSON.stringify(v, null, 2)`.
    pub fn pretty(&self, indent: usize) -> String {
        let pad = "  ".repeat(indent + 1);
        let end = "  ".repeat(indent);
        match self {
            J::S(s) => serde_json::to_string(s).unwrap_or_default(),
            J::A(a) if a.is_empty() => "[]".into(),
            J::O(o) if o.is_empty() => "{}".into(),
            J::A(a) => format!("[\n{}\n{end}]", a.iter().map(|x| format!("{pad}{}", x.pretty(indent + 1))).collect::<Vec<_>>().join(",\n")),
            J::O(o) => format!("{{\n{}\n{end}}}", o.iter().map(|(k, v)| format!("{pad}{}: {}", serde_json::to_string(k).unwrap_or_default(), v.pretty(indent + 1))).collect::<Vec<_>>().join(",\n")),
        }
    }
}

pub struct LocalBusinessInput<'a> {
    pub type_: &'a str,
    pub name: &'a str,
    pub url: Option<&'a str>,
    pub phone: Option<&'a str>,
    pub email: Option<&'a str>,
    pub address: &'a AddressParts,
    pub hours: &'a [String],
    pub area_served: &'a [String],
}

/// localBusinessJsonLd(): empty fields are left out rather than sent blank.
pub fn local_business_json_ld(i: &LocalBusinessInput) -> J {
    static HASH: OnceLock<Regex> = OnceLock::new();
    let mut o: Vec<(String, J)> = vec![("@context".into(), J::S("https://schema.org".into())), ("@type".into(), J::S(i.type_.into())), ("name".into(), J::S(i.name.trim().into()))];
    if let Some(u) = i.url.filter(|u| !u.is_empty()) {
        let base = re(&HASH, "#[\\s\\S]*$").replace(u, "").into_owned();
        let base = if base.ends_with('/') { base } else { format!("{base}/") };
        o.push(("url".into(), J::S(u.into())));
        o.push(("@id".into(), J::S(format!("{base}#business"))));
    }
    if let Some(p) = i.phone.filter(|p| !p.is_empty()) {
        o.push(("telephone".into(), J::S(p.trim().into())));
    }
    if let Some(e) = i.email.filter(|e| !e.is_empty()) {
        o.push(("email".into(), J::S(e.trim().into())));
    }
    let address: Vec<(String, J)> = i.address.fields().iter().filter(|(_, v)| !v.trim().is_empty()).map(|(k, v)| (k.to_string(), J::S(v.trim().into()))).collect();
    if !address.is_empty() {
        let mut a = vec![("@type".to_string(), J::S("PostalAddress".into()))];
        a.extend(address);
        o.push(("address".into(), J::O(a)));
    }
    if !i.hours.is_empty() {
        o.push(("openingHours".into(), J::A(i.hours.iter().map(|h| J::S(h.clone())).collect())));
    }
    if !i.area_served.is_empty() {
        o.push(("areaServed".into(), J::A(i.area_served.iter().map(|a| J::O(vec![("@type".into(), J::S("Place".into())), ("name".into(), J::S(a.clone()))])).collect())));
    }
    J::O(o)
}

/// validateLocalBusiness(): what Google's rich results need, as problems.
pub fn validate_local_business(o: &Value) -> Vec<String> {
    static HOURS: OnceLock<Regex> = OnceLock::new();
    static TEL: OnceLock<Regex> = OnceLock::new();
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    let mut problems: Vec<String> = vec![];
    let empty = Map::new();
    let obj = o.as_object().unwrap_or(&empty);
    if obj.get("@context") != Some(&json!("https://schema.org")) {
        problems.push("@context must be https://schema.org".into());
    }
    if !obj.get("@type").and_then(Value::as_str).is_some_and(|t| BUSINESS_TYPES.contains(&t)) {
        problems.push("@type must be a LocalBusiness type".into());
    }
    if !obj.get("name").and_then(Value::as_str).is_some_and(|n| !n.trim().is_empty()) {
        problems.push("name is required".into());
    }
    match obj.get("address") {
        Some(a) if a.get("@type") == Some(&json!("PostalAddress")) => {
            if !a.get("streetAddress").and_then(Value::as_str).is_some_and(|x| !x.is_empty()) {
                problems.push("address.streetAddress is required".into());
            }
            if !a.get("addressLocality").and_then(Value::as_str).is_some_and(|x| !x.is_empty()) {
                problems.push("address.addressLocality is required".into());
            }
            if let Some(c) = a.get("addressCountry") {
                let t = js_string(c);
                if !(t.len() == 2 && t.chars().all(|c| c.is_ascii_uppercase())) {
                    problems.push("address.addressCountry must be a two-letter code".into());
                }
            }
        }
        _ => problems.push("address must be a PostalAddress".into()),
    }
    if let Some(t) = obj.get("telephone") {
        if !re(&TEL, r"^\+?[0-9\s().-]{7,20}$").is_match(&js_string(t)) {
            problems.push("telephone doesn't look like a phone number".into());
        }
    }
    if let Some(e) = obj.get("email") {
        if !re(&EMAIL, r"^[^\s@]+@[^\s@]+\.[^\s@]+$").is_match(&js_string(e)) {
            problems.push("email doesn't look like an email address".into());
        }
    }
    if let Some(u) = obj.get("url") {
        match url::Url::parse(&js_string(u)) {
            Ok(x) if x.scheme() == "http" || x.scheme() == "https" => {}
            Ok(_) => problems.push("url must be http(s)".into()),
            Err(_) => problems.push("url must be a full address".into()),
        }
    }
    if let Some(h) = obj.get("openingHours") {
        let re_h = re(&HOURS, r"^(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?(,(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?)* ([01][0-9]|2[0-4]):[0-5][0-9]-([01][0-9]|2[0-4]):[0-5][0-9]$");
        if !h.as_array().is_some_and(|a| a.iter().all(|x| re_h.is_match(&js_string(x)))) {
            problems.push("openingHours must look like 'Mo-Fr 09:00-17:00'".into());
        }
    }
    // Object.entries keeps insertion order; the TypeScript object is built in this order.
    for k in ["@context", "@type", "name", "url", "@id", "telephone", "email", "address", "openingHours", "areaServed", "priceRange"].iter().filter(|k| obj.contains_key(**k)).chain(obj.keys().map(String::as_str).filter(|k| !["@context", "@type", "name", "url", "@id", "telephone", "email", "address", "openingHours", "areaServed", "priceRange"].contains(k)).collect::<Vec<_>>().iter()) {
        let v = &obj[*k];
        if v.is_null() || v == &json!("") {
            problems.push(format!("{k} is empty"));
        }
    }
    problems
}

/// `String(v)` for the values the validator reads.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => crate::tasks::social::text::num_str(n.as_f64().unwrap_or(0.0)),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// The <script> tag to paste into the page's <head> ("<" escaped).
pub fn json_ld_script(o: &J) -> String {
    format!("<script type=\"application/ld+json\">\n{}\n</script>", o.pretty(0).replace('<', "\\u003c"))
}
