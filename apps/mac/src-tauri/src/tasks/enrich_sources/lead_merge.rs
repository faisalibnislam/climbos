//! What Find's sources share once they've answered: which businesses are probably not prospects
//! (packages/leads/src/prospect-flags.ts: chain branches and public bodies), the public records' tidying
//! (public-records.ts) and the merge of every source's list into one (merge.ts mergeCompanies).
//!
//! A company is JSON in the TypeScript's `Company` shape (name, website, domain, phone, email, address, city,
//! postcode, country, lat, lon, category, prospectFlag?, source).

use std::collections::HashMap;

use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use super::lead_osm::{box_index, share_between_boxes, Bbox};
use crate::ejs;
use crate::tasks::outreach::js;

pub(crate) fn text<'a>(c: &'a Value, k: &str) -> Option<&'a str> {
    c.get(k).and_then(Value::as_str)
}

pub(crate) fn num(c: &Value, k: &str) -> Option<f64> {
    c.get(k).and_then(Value::as_f64)
}

/// JavaScript truthiness for a JSON value (a flag object, a non-empty string).
pub(crate) fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(_) => true,
    }
}

// ------------------------------------------------------------------------------------------------ prospect flags

const PUBLIC_AMENITY: &[&str] = &["post_office", "townhall", "courthouse", "police", "fire_station", "library", "prison", "public_building", "social_facility"];

fn flag(kind: &str, reason: String) -> Value {
    json!({ "kind": kind, "reason": reason })
}

fn brand_name(v: Option<&str>) -> Option<String> {
    let s = js::trim(v?);
    (!s.is_empty() && s.encode_utf16().count() <= 120).then(|| s.to_string())
}

/// `publicFlag(name, domain, category)`.
pub fn public_flag(name: &str, domain: Option<&str>, category: Option<&str>) -> Option<Value> {
    if let Some(d) = domain.filter(|d| !d.is_empty()) {
        if js::test(ejs!(r"(^|\.)(gov|mil)(\.[a-z]{2})?$|\.k12\.[a-z]{2}\.us$|(^|\.)(usps\.com|usps\.gov)$", "i"), d) {
            return Some(flag("public", format!("A public body ({d})")));
        }
    }
    if js::test(
        ejs!(
            r"\b(united states postal service|u\.?s\.? postal service|usps|post office|postal service|royal mail|canada post|department of|dept\.? of|ministry of|county (of|clerk|court|sheriff|health)|city of|town of|state of|village of|borough of|municipal(ity)?|federal (bureau|agency|reserve)|police (department|station)|sheriff'?s? office|fire (department|station|rescue)|courthouse|city hall|town hall|public library|school district|social security|internal revenue service|veterans affairs|dmv|department of motor vehicles)\b",
            "i"
        ),
        name,
    ) {
        return Some(flag("public", "A public body, not a business".into()));
    }
    if let Some(c) = category.filter(|c| !c.is_empty()) {
        let c = js::replace_all(ejs!(r"^[a-z]+="), c, "");
        if js::test(ejs!(r"(^|_)(government|post_office|public_service|town_hall|city_hall|courthouse|police|fire_department|embassy|public_library|military)(_|$)", "i"), &c) {
            return Some(flag("public", "A public service, not a business".into()));
        }
    }
    None
}

/// `flagFromOsmTags(tags, name, domain)`.
pub fn flag_from_osm_tags(tags: &serde_json::Map<String, Value>, name: &str, domain: Option<&str>) -> Option<Value> {
    let t = |k: &str| tags.get(k).and_then(Value::as_str);
    let set = |k: &str| t(k).is_some_and(|v| !v.is_empty());
    if t("office") == Some("government") || set("government") || t("operator:type") == Some("government") || t("operator:type") == Some("public") || t("amenity").is_some_and(|a| !a.is_empty() && PUBLIC_AMENITY.contains(&a)) {
        return Some(flag("public", "A public body, not a business".into()));
    }
    if let Some(p) = public_flag(name, domain, None) {
        return Some(p);
    }
    let brand = brand_name(t("brand")).or_else(|| if set("brand:wikidata") { Some(brand_name(t("operator")).unwrap_or_else(|| name.to_string())) } else { None });
    if let Some(b) = brand {
        return Some(flag("chain", format!("A branch of {b}")));
    }
    if set("operator:wikidata") {
        if let Some(op) = brand_name(t("operator")) {
            if op.to_lowercase() != name.to_lowercase() {
                return Some(flag("chain", format!("Run by {op}")));
            }
        }
    }
    None
}

/// `flagFromOverture({ brand, brand_wikidata, category }, name, domain)`.
pub fn flag_from_overture(brand: Option<&str>, brand_wikidata: Option<&str>, category: Option<&str>, name: &str, domain: Option<&str>) -> Option<Value> {
    if let Some(p) = public_flag(name, domain, category) {
        return Some(p);
    }
    let b = brand_name(brand).or_else(|| brand_wikidata.filter(|w| !w.is_empty()).map(|_| name.to_string()));
    b.map(|b| flag("chain", format!("A branch of {b}")))
}

fn name_key(n: &str) -> String {
    let s = js::replace_all(ejs!(r"[^a-z0-9 ]+"), &n.to_lowercase(), " ");
    let s = js::replace_all(ejs!(r"\b(inc|llc|ltd|co|corp|corporation|company|store|branch|location)\b"), &s, " ");
    js::trim(&js::collapse_spaces(&s)).to_string()
}

/// Minimum copies of one name in a set of results to call it a chain.
pub const CHAIN_REPEAT: usize = 3;

/// `flagProspects(companies)`.
pub fn flag_prospects(companies: &[Value]) -> Vec<Value> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for c in companies {
        let k = name_key(text(c, "name").unwrap_or(""));
        if !k.is_empty() {
            *counts.entry(k).or_default() += 1;
        }
    }
    companies
        .iter()
        .map(|c| {
            if truthy(c.get("prospectFlag")) {
                return c.clone();
            }
            let name = text(c, "name").unwrap_or("");
            let mut out = c.clone();
            if let Some(p) = public_flag(name, text(c, "domain"), text(c, "category")) {
                out["prospectFlag"] = p;
                return out;
            }
            let n = counts.get(&name_key(name)).copied().unwrap_or(0);
            if n >= CHAIN_REPEAT {
                out["prospectFlag"] = flag("chain", format!("{n} locations in these results: probably a chain"));
            }
            out
        })
        .collect()
}

// ------------------------------------------------------------------------------------------------ public records

const KEEP_UPPER: &[&str] = &["LLC", "PLLC", "LLP", "LP", "PA", "PC", "PSC", "APC", "DDS", "DMD", "MD", "USA", "BBQ", "II", "III", "IV", "NYC", "DFW", "HVAC", "CVS", "YMCA", "KFC", "NE", "NW", "SE", "SW"];

/// public-records.ts `tidyName`: "360 DENTAL CARE P.A." -> "360 Dental Care P.A."; mixed-case names kept.
pub fn tidy_name(raw: &str) -> String {
    let name = js::trim(&js::collapse_spaces(raw)).to_string();
    if name.chars().any(|c| c.is_ascii_lowercase()) {
        return name;
    }
    let low = name.to_lowercase();
    let s = ejs!(r"[a-z0-9][a-z0-9'’]*").replace_all(&low, |c: &fancy_regex::Captures| {
        let w = &c[0];
        let up = w.to_uppercase();
        if KEEP_UPPER.contains(&up.as_str()) {
            return up;
        }
        let mut ch = w.chars();
        let first = ch.next().map(|f| f.to_uppercase().collect::<String>()).unwrap_or_default();
        format!("{first}{}", ch.as_str())
    });
    ejs!(r"\b([A-Za-z])\.([A-Za-z])\.").replace_all(&s, |c: &fancy_regex::Captures| format!("{}.{}.", c[1].to_uppercase(), c[2].to_uppercase())).into_owned()
}

/// `entityLike(name)`.
pub fn entity_like(name: &str) -> bool {
    js::test(
        ejs!(
            r"\b(l\.?l\.?c|inc|incorporated|corp|corporation|co|company|ltd|limited|l\.?l\.?p|l\.?p|p\.?l\.?l\.?c|p\.?c|p\.?a|group|holdings|partners|associates|enterprises?|services?|restaurant|cafe|bar|grill|kitchen|salon|studio|shop|store|market|clinic|center|centre|dental|medical|health|church|foundation|trust|club|academy|school|bakery|hotel|motel|auto|construction|contractors?|consulting|solutions|systems|management|properties|realty|design|media|labs?|works)\b",
            "i"
        ),
        name,
    ) || name.chars().any(|c| c.is_ascii_digit())
        || name.contains('&')
}

/// `businessName(tradeName, legalName)`.
pub fn business_name(trade: Option<&str>, legal: Option<&str>) -> Option<String> {
    let trade = js::trim(trade.unwrap_or(""));
    if !trade.is_empty() && trade.encode_utf16().count() >= 2 {
        return Some(tidy_name(trade));
    }
    let legal = js::trim(legal.unwrap_or(""));
    if !legal.is_empty() && entity_like(legal) {
        return Some(tidy_name(legal));
    }
    None
}

/// `usPhone(raw)`.
pub fn us_phone(raw: Option<&str>) -> Option<String> {
    let d: String = raw.unwrap_or("").chars().filter(|c| c.is_ascii_digit()).collect();
    let d = if d.len() == 11 && d.starts_with('1') { d[1..].to_string() } else { d };
    if d.len() != 10 || d.starts_with('0') || d.starts_with('1') {
        return None;
    }
    Some(format!("+1 {}-{}-{}", &d[..3], &d[3..6], &d[6..]))
}

/// `residentialAddress(address)`.
pub fn residential_address(address: Option<&str>) -> bool {
    js::test(ejs!(r"\b(apt|apartment)\b", "i"), address.unwrap_or(""))
}

/// `zip5(raw)`.
pub fn zip5(raw: Option<&str>) -> Option<String> {
    js::group(ejs!(r"^\s*(\d{5})"), raw.unwrap_or(""), 1)
}

// ------------------------------------------------------------------------------------------------ the merge

const SHARED_HOSTS: &[&str] = &[
    "facebook.com", "m.facebook.com", "business.facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "linktr.ee", "google.com", "sites.google.com", "maps.google.com", "g.page", "goo.gl",
    "business.site", "yell.com", "yelp.com", "nhs.uk", "tripadvisor.com", "tripadvisor.co.uk", "booksy.com", "fresha.com", "treatwell.co.uk", "wixsite.com", "squarespace.com", "wordpress.com", "blogspot.com",
    "youtube.com", "tiktok.com", "whatsapp.com", "wa.me", "bit.ly",
];

fn shared_host(domain: &str) -> bool {
    SHARED_HOSTS.contains(&domain) || SHARED_HOSTS.iter().any(|h| domain.ends_with(&format!(".{h}")))
}

/// merge.ts `normaliseName`.
pub fn normalise_name(name: &str) -> String {
    let s: String = name.to_lowercase().nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let s = s.replace('&', " and ");
    let s = ejs!(r"\b(?:[a-z]\.){2,}").replace_all(&s, |c: &fancy_regex::Captures| c[0].replace('.', "")).into_owned();
    let s = js::replace_all(ejs!(r"[^a-z0-9 ]+"), &s, " ");
    let s = js::replace_all(ejs!(r"\b(the|and|ltd|limited|llc|inc|plc|co|company|llp|pllc|corp|corporation|gmbh|srl|pty|pa|pc|psc|apc|dds|dmd|md|dba)\b"), &s, " ");
    js::trim(&js::collapse_spaces(&s)).to_string()
}

/// Metres between two points (haversine).
pub fn distance_m(a_lat: f64, a_lon: f64, b_lat: f64, b_lon: f64) -> f64 {
    let r = 6_371_000.0;
    let rad = std::f64::consts::PI / 180.0;
    let d_lat = (b_lat - a_lat) * rad;
    let d_lon = (b_lon - a_lon) * rad;
    let h = (d_lat / 2.0).sin().powi(2) + (a_lat * rad).cos() * (b_lat * rad).cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * r * h.sqrt().min(1.0).asin()
}

pub const SAME_PLACE_M: f64 = 150.0;

/// `phoneKey(phone)`.
pub fn phone_key(phone: Option<&str>) -> Option<String> {
    let d: String = phone.unwrap_or("").chars().filter(|c| c.is_ascii_digit()).collect();
    (d.len() >= 9).then(|| d[d.len().saturating_sub(10)..].to_string())
}

/// `streetKey(address)`.
pub fn street_key(address: Option<&str>) -> Option<String> {
    let low = address.unwrap_or("").to_lowercase();
    let c = ejs!(r"^\s*(\d+[a-z]?)\s+(?:(?:n|s|e|w|north|south|east|west)\.?\s+)?([a-z0-9]+)").captures(&low).ok().flatten()?;
    Some(format!("{} {}", &c[1], &c[2]))
}

fn postcode_key(c: &Value) -> Option<String> {
    text(c, "postcode").map(|p| p.chars().filter(|c| !js::is_space(*c)).collect::<String>().to_lowercase())
}

/// `sameBusiness(a, b)`.
pub fn same_business(a: &Value, b: &Value) -> bool {
    if let (Some(da), Some(db)) = (text(a, "domain").filter(|d| !d.is_empty()), text(b, "domain").filter(|d| !d.is_empty())) {
        if da == db && !shared_host(da) {
            return true;
        }
    }
    let na = normalise_name(text(a, "name").unwrap_or(""));
    let nb = normalise_name(text(b, "name").unwrap_or(""));
    if na.is_empty() || nb.is_empty() {
        return false;
    }
    let pa = phone_key(text(a, "phone"));
    if na != nb {
        return pa.is_some() && pa == phone_key(text(b, "phone")) && (na.contains(&nb) || nb.contains(&na));
    }
    if let (Some(alat), Some(alon), Some(blat), Some(blon)) = (num(a, "lat"), num(a, "lon"), num(b, "lat"), num(b, "lon")) {
        return distance_m(alat, alon, blat, blon) <= SAME_PLACE_M;
    }
    if let Some(za) = postcode_key(a).filter(|z| !z.is_empty()) {
        if Some(&za) == postcode_key(b).as_ref() {
            return true;
        }
    }
    if pa.is_some() && pa == phone_key(text(b, "phone")) {
        return true;
    }
    let sa = street_key(text(a, "address"));
    sa.is_some() && sa == street_key(text(b, "address"))
}

/// `combine(a, b)`.
pub fn combine(a: &Value, b: &Value) -> Value {
    let worth = |c: &Value| (if truthy(c.get("website")) { 2 } else { 0 }) + (if num(c, "lat").is_some() && num(c, "lon").is_some() { 1 } else { 0 });
    let (keep, other) = if worth(b) > worth(a) { (b, a) } else { (a, b) };
    let mut out = keep.clone();
    for k in ["website", "domain", "phone", "email", "address", "city", "postcode", "country", "lat", "lon", "category"] {
        if out.get(k) == Some(&Value::Null) {
            if let Some(v) = other.get(k).filter(|v| !v.is_null()) {
                out[k] = v.clone();
            }
        }
    }
    if !truthy(out.get("prospectFlag")) && truthy(other.get("prospectFlag")) {
        out["prospectFlag"] = other["prospectFlag"].clone();
    }
    out
}

fn from_register(c: &Value) -> bool {
    matches!(c["source"]["kind"].as_str(), Some("npi" | "licence"))
}

/// `mergeCompanies(lists, boxes, limit, areas?)`.
pub fn merge_companies(lists: &[Vec<Value>], boxes: &[Bbox], limit: usize, areas: Option<&[String]>) -> Vec<Value> {
    let mut interleaved: Vec<&Value> = Vec::new();
    let mut i = 0;
    while lists.iter().any(|l| l.len() > i) {
        for l in lists {
            if let Some(c) = l.get(i) {
                interleaved.push(c);
            }
        }
        i += 1;
    }
    let mut merged: Vec<Value> = Vec::new();
    let mut by_domain: HashMap<String, usize> = HashMap::new();
    for c in interleaved {
        let dom = text(c, "domain").filter(|d| !d.is_empty());
        let mut at = dom.filter(|d| !shared_host(d)).and_then(|d| by_domain.get(d).copied());
        if at.is_none() {
            at = merged.iter().position(|m| same_business(m, c));
        }
        match at {
            None => {
                merged.push(c.clone());
                if let Some(d) = dom {
                    by_domain.insert(d.to_string(), merged.len() - 1);
                }
            }
            Some(at) => {
                merged[at] = combine(&merged[at], c);
                if let Some(d) = text(&merged[at], "domain").filter(|d| !d.is_empty()) {
                    by_domain.insert(d.to_string(), at);
                }
            }
        }
    }
    let zero: Vec<Bbox> = vec![[0.0; 4]];
    let slots = if boxes.is_empty() { &zero[..] } else { boxes };
    let mut by_box: Vec<Vec<Value>> = slots.iter().map(|_| Vec::new()).collect();
    let city_box = |c: &Value| -> isize {
        let areas = match areas {
            Some(a) if !a.is_empty() => a,
            _ => return -1,
        };
        if !c["lat"].is_null() || !truthy(c.get("city")) {
            return -1;
        }
        let city = text(c, "city").unwrap_or("").to_lowercase();
        areas.iter().position(|a| a.to_lowercase() == city).map_or(-1, |p| p as isize)
    };
    for c in flag_prospects(&merged) {
        let i = city_box(&c);
        let at = if i >= 0 && (i as usize) < by_box.len() { i as usize } else { box_index(boxes, num(&c, "lat"), num(&c, "lon")) };
        by_box[at].push(c);
    }
    let rank = |c: &Value| if truthy(c.get("prospectFlag")) { 2 } else if truthy(c.get("website")) || from_register(c) { 0 } else { 1 };
    for b in by_box.iter_mut() {
        b.sort_by_key(rank);
    }
    share_between_boxes(&by_box, limit)
}
