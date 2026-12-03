//! Local business discovery from OpenStreetMap (packages/leads/src/osm.ts): the place geocoded with Nominatim (one
//! request a second, a day's cache), the boxes to search (the place, or the largest cities of a country or state),
//! and Overpass asked for the businesses of one kind in them (both public mirrors at once, the first good answer
//! wins). Data is (c) OpenStreetMap contributors under the ODbL: pages showing it show OSM_ATTRIBUTION.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::stream::{FuturesUnordered, StreamExt};
use serde_json::{json, Map, Value};

use super::lead_merge::flag_from_osm_tags;
use super::SourceCtx;
use crate::ejs;
use crate::tasks::intel::jn;
use crate::tasks::intel::sources::{safe_fetch, SafeOpts};
use crate::tasks::outreach::js;

pub const OSM_ATTRIBUTION: &str = "Data © OpenStreetMap contributors, available under the Open Database Licence (ODbL): https://www.openstreetmap.org/copyright";
pub const DEFAULT_NOMINATIM_URL: &str = "https://nominatim.openstreetmap.org";
pub const DEFAULT_OVERPASS_URL: &str = "https://overpass-api.de/api/interpreter";
pub const OVERPASS_MIRRORS: [&str; 2] = [DEFAULT_OVERPASS_URL, "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];

/// [south, west, north, east] in decimal degrees (Overpass order).
pub type Bbox = [f64; 4];

type Tag = (&'static str, &'static str);

/// osm.ts CATEGORY_TAGS, in its order.
pub const CATEGORY_TAGS: &[(&str, &[Tag])] = &[
    ("dentist", &[("amenity", "dentist"), ("healthcare", "dentist")]),
    ("doctor", &[("amenity", "doctors"), ("healthcare", "doctor")]),
    ("gp", &[("amenity", "doctors"), ("healthcare", "doctor")]),
    ("clinic", &[("amenity", "clinic"), ("healthcare", "clinic")]),
    ("pharmacy", &[("amenity", "pharmacy"), ("healthcare", "pharmacy")]),
    ("chemist", &[("shop", "chemist"), ("amenity", "pharmacy")]),
    ("physiotherapist", &[("healthcare", "physiotherapist")]),
    ("physio", &[("healthcare", "physiotherapist")]),
    ("optician", &[("shop", "optician"), ("healthcare", "optometrist")]),
    ("vet", &[("amenity", "veterinary")]),
    ("veterinary", &[("amenity", "veterinary")]),
    ("plumber", &[("craft", "plumber")]),
    ("electrician", &[("craft", "electrician")]),
    ("carpenter", &[("craft", "carpenter")]),
    ("builder", &[("craft", "builder"), ("office", "construction_company")]),
    ("roofer", &[("craft", "roofer")]),
    ("painter", &[("craft", "painter")]),
    ("locksmith", &[("shop", "locksmith"), ("craft", "locksmith")]),
    ("gardener", &[("craft", "gardener")]),
    ("cafe", &[("amenity", "cafe")]),
    ("coffee", &[("amenity", "cafe"), ("shop", "coffee")]),
    ("restaurant", &[("amenity", "restaurant")]),
    ("pub", &[("amenity", "pub")]),
    ("bar", &[("amenity", "bar")]),
    ("bakery", &[("shop", "bakery")]),
    ("butcher", &[("shop", "butcher")]),
    ("florist", &[("shop", "florist")]),
    ("gym", &[("leisure", "fitness_centre"), ("amenity", "gym")]),
    ("fitness centre", &[("leisure", "fitness_centre")]),
    ("yoga studio", &[("leisure", "fitness_centre"), ("sport", "yoga")]),
    ("salon", &[("shop", "hairdresser"), ("shop", "beauty")]),
    ("hairdresser", &[("shop", "hairdresser")]),
    ("barber", &[("shop", "hairdresser")]),
    ("beauty salon", &[("shop", "beauty")]),
    ("nail salon", &[("shop", "beauty")]),
    ("spa", &[("leisure", "spa"), ("shop", "beauty")]),
    ("accountant", &[("office", "accountant")]),
    ("tax advisor", &[("office", "tax_advisor")]),
    ("solicitor", &[("office", "lawyer")]),
    ("lawyer", &[("office", "lawyer")]),
    ("attorney", &[("office", "lawyer")]),
    ("estate agent", &[("office", "estate_agent"), ("shop", "estate_agent")]),
    ("realtor", &[("office", "estate_agent")]),
    ("real estate", &[("office", "estate_agent")]),
    ("insurance broker", &[("office", "insurance")]),
    ("insurance", &[("office", "insurance")]),
    ("financial advisor", &[("office", "financial_advisor"), ("office", "financial")]),
    ("architect", &[("office", "architect")]),
    ("software", &[("office", "it"), ("office", "software")]),
    ("fintech", &[("office", "financial"), ("office", "financial_advisor")]),
    ("financial services", &[("office", "financial"), ("office", "financial_advisor")]),
    ("marketing agency", &[("office", "advertising_agency"), ("office", "marketing")]),
    ("consultancy", &[("office", "consulting")]),
    ("recruitment", &[("office", "employment_agency")]),
    ("coworking", &[("amenity", "coworking_space"), ("office", "coworking")]),
    ("logistics", &[("office", "logistics")]),
    ("travel agent", &[("shop", "travel_agency"), ("office", "travel_agent")]),
    ("car repair", &[("shop", "car_repair")]),
    ("mechanic", &[("shop", "car_repair")]),
    ("garage", &[("shop", "car_repair")]),
    ("car dealer", &[("shop", "car")]),
    ("bicycle shop", &[("shop", "bicycle")]),
    ("hardware store", &[("shop", "hardware"), ("shop", "doityourself")]),
    ("pet shop", &[("shop", "pet")]),
    ("dog groomer", &[("shop", "pet_grooming")]),
    ("jeweller", &[("shop", "jewelry")]),
    ("jeweler", &[("shop", "jewelry")]),
    ("clothes shop", &[("shop", "clothes")]),
    ("bookshop", &[("shop", "books")]),
    ("hotel", &[("tourism", "hotel")]),
    ("guest house", &[("tourism", "guest_house")]),
    ("childcare", &[("amenity", "childcare"), ("amenity", "kindergarten")]),
    ("nursery", &[("amenity", "kindergarten")]),
    ("driving school", &[("amenity", "driving_school")]),
    ("language school", &[("amenity", "language_school")]),
    ("photographer", &[("craft", "photographer"), ("shop", "photo")]),
    ("printer", &[("craft", "printer"), ("shop", "copyshop")]),
    ("tailor", &[("craft", "tailor"), ("shop", "tailor")]),
    ("dry cleaner", &[("shop", "dry_cleaning")]),
    ("laundry", &[("shop", "laundry")]),
];

const ALIASES: &[(&str, &str)] = &[
    ("dental", "dentist"), ("dental practice", "dentist"), ("dental clinic", "dentist"), ("orthodontist", "dentist"), ("coffee shop", "coffee"), ("hair salon", "salon"), ("hair", "hairdresser"),
    ("beautician", "beauty salon"), ("fitness", "gym"), ("accountancy", "accountant"), ("accounting", "accountant"), ("law firm", "lawyer"), ("letting agent", "estate agent"), ("estate agency", "estate agent"),
    ("veterinarian", "vet"), ("real estate agent", "estate agent"), ("it company", "software"), ("it", "software"), ("it services", "software"), ("it support", "software"), ("software development", "software"),
    ("software house", "software"), ("software developer", "software"), ("saas", "software"), ("tech", "software"), ("technology", "software"), ("web design", "software"), ("web designer", "software"),
    ("web developer", "software"), ("web development", "software"), ("app developer", "software"), ("app development", "software"), ("startup", "software"), ("finance", "financial services"),
    ("financial", "financial services"), ("payments", "fintech"), ("agency", "marketing agency"), ("digital agency", "marketing agency"), ("creative agency", "marketing agency"), ("design agency", "marketing agency"),
    ("advertising agency", "marketing agency"), ("seo agency", "marketing agency"), ("marketing", "marketing agency"), ("consulting", "consultancy"), ("consultant", "consultancy"), ("management consultancy", "consultancy"),
    ("business consultant", "consultancy"), ("recruiter", "recruitment"), ("recruitment agency", "recruitment"), ("staffing agency", "recruitment"), ("staffing", "recruitment"), ("coworking space", "coworking"),
    ("co working", "coworking"), ("freight", "logistics"), ("shipping", "logistics"),
];

const NAME_HINTS: &[(&str, &str)] = &[
    ("software", r"software|technolog|digital|cloud|systems|labs|\bapps?\b|\bdata\b|\bit\b|\btech\b"),
    ("fintech", r"fintech|payments?|\bpay\b|capital|financ|lending|wealth"),
    ("financial services", "financ|capital|wealth|invest"),
    ("marketing agency", "marketing|digital|creative|media|advertising|branding"),
    ("consultancy", "consult|advisory|partners"),
    ("recruitment", "recruit|staffing|talent|careers"),
    ("logistics", "logistic|freight|shipping"),
];

pub fn tags_of(key: &str) -> Option<&'static [Tag]> {
    CATEGORY_TAGS.iter().find(|(k, _)| *k == key).map(|(_, t)| *t)
}

fn normalise_category(raw: &str) -> String {
    let s = js::replace_all(ejs!(r"[_-]+"), &raw.to_lowercase(), " ");
    js::trim(&js::collapse_spaces(&s)).to_string()
}

fn match_key(raw: &str) -> String {
    let s = js::replace_all(ejs!(r"[^a-z0-9 ]+"), &normalise_category(raw), " ");
    js::trim(&js::collapse_spaces(&s)).to_string()
}

const GENERIC_TAIL: &str = r"\s+(company|companies|business|businesses|firm|firms|provider|providers|ltd|inc|llc)$";

fn generic_tail(s: &str) -> String {
    js::replace_all(ejs!(GENERIC_TAIL), s, "")
}

/// `isOnlineOnlyCategory(category)`.
pub fn is_online_only_category(category: &str) -> bool {
    js::test(
        ejs!(r"^(e ?com+(erce|ence|erse|ence)?s?|ecom|online (store|shop|retailer|business|brand)s?|dtc( brands?)?|d2c( brands?)?|shopify (stores?|brands?|merchants?)|dropshipp?(ing|ers?)|amazon sellers?)$"),
        &match_key(category),
    )
}

/// The singular and plural forms tried for a category (ies -> y, es, s), in order, once each.
pub(crate) fn tries(c: &str, tail: impl Fn(&str) -> String) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for base in [c.to_string(), tail(c)] {
        for k in [base.clone(), js::replace_all(ejs!(r"ies$"), &base, "y"), js::replace_all(ejs!(r"es$"), &base, ""), js::replace_all(ejs!(r"s$"), &base, "")] {
            if !k.is_empty() && !out.contains(&k) {
                out.push(k);
            }
        }
    }
    out
}

/// `categoryKey(category)`.
pub fn category_key(category: &str) -> Option<&'static str> {
    for k in tries(&match_key(category), generic_tail) {
        let key = ALIASES.iter().find(|(a, _)| *a == k).map(|(_, v)| *v).unwrap_or(k.as_str());
        if let Some((name, _)) = CATEGORY_TAGS.iter().find(|(n, _)| *n == key) {
            return Some(name);
        }
    }
    None
}

/// A raw "key=value" category's key and value, lowercased.
pub(crate) fn raw_tag(category: &str) -> Option<(String, String)> {
    let c = ejs!(r"^([a-z_:]+)\s*=\s*([a-z0-9_;:-]+)$", "i").captures(js::trim(category)).ok().flatten()?;
    Some((c[1].to_lowercase(), c[2].to_lowercase()))
}

/// `tagsForCategory(category)`.
pub fn tags_for_category(category: &str) -> Option<Vec<(String, String)>> {
    if let Some(kv) = raw_tag(category) {
        return Some(vec![kv]);
    }
    let key = category_key(js::trim(category))?;
    tags_of(key).map(|t| t.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

const BUSINESS_KEYS: [&str; 5] = ["shop", "amenity", "office", "craft", "healthcare"];

fn escape_overpass(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn escape_regex(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A number as JavaScript writes it in a string.
pub fn js_num(x: f64) -> String {
    match jn(x) {
        Value::Number(n) => n.to_string(),
        _ => "null".into(),
    }
}

fn box_text(b: &Bbox) -> String {
    format!("({})", b.iter().map(|x| js_num(*x)).collect::<Vec<_>>().join(","))
}

/// `buildOverpassQuery(category, boxes, limit)`.
pub fn build_overpass_query(category: &str, boxes: &[Bbox], limit: usize) -> String {
    let key = category_key(category);
    let tags = tags_for_category(category);
    let hints = key.and_then(|k| NAME_HINTS.iter().find(|(n, _)| *n == k).map(|(_, h)| *h));
    let mut lines: Vec<String> = Vec::new();
    for b in boxes {
        let bx = box_text(b);
        if let Some(tags) = &tags {
            for (k, v) in tags {
                lines.push(format!("  nwr[\"{}\"=\"{}\"][\"name\"]{bx};", escape_overpass(k), escape_overpass(v)));
            }
            if let Some(h) = hints {
                lines.push(format!("  nwr[\"office\"][\"name\"~\"{}\",i]{bx};", escape_overpass(h)));
            }
        } else {
            let plain = generic_tail(&normalise_category(category));
            let word = js::replace_all(ejs!(r"(ers|ing|er|es|s)$"), &plain, "");
            let pattern = escape_overpass(&escape_regex(if word.encode_utf16().count() >= 3 { &word } else { &plain }));
            for k in BUSINESS_KEYS {
                lines.push(format!("  nwr[\"{k}\"][\"name\"~\"{pattern}\",i]{bx};"));
            }
        }
    }
    format!("[out:json][timeout:{}];\n(\n{}\n);\nout center tags {};", if boxes.len() > 1 { 60 } else { 40 }, lines.join("\n"), limit * 2 * boxes.len())
}

fn round6(x: f64) -> f64 {
    // Math.round(x * 1e6) / 1e6 (Math.round rounds half up).
    (x * 1e6 + 0.5).floor() / 1e6
}

const MAX_SPAN_DEG: f64 = 0.5;

fn clamp_bbox(b: Bbox) -> Bbox {
    let [s, w, n, e] = b;
    let lat = (s + n) / 2.0;
    let lon = (w + e) / 2.0;
    let half = MAX_SPAN_DEG / 2.0;
    [
        round6(if n - s > MAX_SPAN_DEG { lat - half } else { s }),
        round6(if e - w > MAX_SPAN_DEG { lon - half } else { w }),
        round6(if n - s > MAX_SPAN_DEG { lat + half } else { n }),
        round6(if e - w > MAX_SPAN_DEG { lon + half } else { e }),
    ]
}

/// A geocoded place (osm.ts GeocodedPlace).
#[derive(Debug, Clone, PartialEq)]
pub struct GeocodedPlace {
    pub name: String,
    pub bbox: Bbox,
    pub country_code: Option<String>,
    pub large: bool,
    pub is_country: bool,
    pub area_id: Option<i64>,
    pub full_bbox: Bbox,
    pub short_name: String,
    pub city: Option<String>,
    pub region: Option<String>,
}

fn nstr<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

/// The place in Nominatim's first answer (geocode's mapping); None when it has no bounding box.
pub fn place_from_nominatim(first: &Value, query: &str) -> Option<GeocodedPlace> {
    let bb = first.get("boundingbox")?.as_array()?;
    let n = |i: usize| crate::tasks::js::number(bb.get(i));
    let (south, north, west, east) = (n(0), n(1), n(2), n(3));
    let full: Bbox = [south, west, north, east];
    let addr = first.get("address").cloned().unwrap_or(Value::Null);
    let display = nstr(first, "display_name");
    let osm_id = first.get("osm_id").and_then(Value::as_f64);
    Some(GeocodedPlace {
        name: display.or_else(|| nstr(first, "name")).unwrap_or(query).to_string(),
        bbox: clamp_bbox(full),
        country_code: nstr(&addr, "country_code").map(str::to_uppercase),
        large: north - south > MAX_SPAN_DEG || east - west > MAX_SPAN_DEG,
        is_country: nstr(first, "addresstype") == Some("country") || nstr(first, "type") == Some("country"),
        area_id: match osm_id {
            Some(id) if nstr(first, "osm_type") == Some("relation") && crate::tasks::js::is_safe_integer(id) => Some(3_600_000_000 + id as i64),
            _ => None,
        },
        full_bbox: full,
        short_name: nstr(first, "name").filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(|| js::trim(display.unwrap_or(query).split(',').next().unwrap_or("")).to_string()),
        city: nstr(&addr, "city").or_else(|| nstr(&addr, "town")).or_else(|| nstr(&addr, "village")).map(str::to_string),
        region: nstr(&addr, "ISO3166-2-lvl4").and_then(|r| r.split('-').nth(1)).map(str::to_uppercase),
    })
}

static GEOCODE_CACHE: Mutex<Option<HashMap<String, (Instant, GeocodedPlace)>>> = Mutex::new(None);
static NOMINATIM_LAST: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
const GEOCODE_TTL: Duration = Duration::from_secs(24 * 3600);

/// Nominatim allows one request a second per application: waits for this host's next slot.
async fn nominatim_slot(base: &str) {
    let host = url::Url::parse(base).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    let wait = {
        let mut g = NOMINATIM_LAST.lock().unwrap_or_else(|e| e.into_inner());
        let m = g.get_or_insert_with(HashMap::new);
        let now = Instant::now();
        let next = m.get(&host).map(|l| *l + Duration::from_secs(1)).unwrap_or(now);
        m.insert(host, next.max(now));
        next.saturating_duration_since(now)
    };
    if !wait.is_zero() {
        super::common::sleep(wait.as_millis() as u64).await;
    }
}

fn json_get(ctx_body: &str) -> Result<Value, String> {
    serde_json::from_str(ctx_body).map_err(|e| format!("Unexpected token in JSON: {e}"))
}

async fn geocode(ctx: &SourceCtx, place: &str, base: &str) -> Result<GeocodedPlace, String> {
    let key = format!("{base}|{}", js::trim(place).to_lowercase());
    if let Some((at, v)) = GEOCODE_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).get(&key) {
        if at.elapsed() < GEOCODE_TTL {
            return Ok(v.clone());
        }
    }
    nominatim_slot(base).await;
    let base_slash = if base.ends_with('/') { base.to_string() } else { format!("{base}/") };
    let mut url = url::Url::parse(&base_slash).and_then(|u| u.join("search")).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("q", place).append_pair("format", "jsonv2").append_pair("limit", "1").append_pair("addressdetails", "1");
    let o = SafeOpts { accept: Some("application/json".into()), timeout_ms: 15_000, trusted: true, ..Default::default() };
    let res = safe_fetch(&*ctx.http, url.as_str(), &o).await?;
    if res.status != 200 {
        return Err(format!("Nominatim returned {} for \"{place}\"", res.status));
    }
    let results = json_get(&res.body)?;
    let value = results.get(0).and_then(|f| place_from_nominatim(f, place)).ok_or_else(|| format!("Place not found: \"{place}\""))?;
    GEOCODE_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(key, (Instant::now(), value.clone()));
    Ok(value)
}

/// osm.ts domainFromUrl.
pub fn domain_from_url(url: Option<&str>) -> Option<String> {
    super::website::domain_from_url(url)
}

fn normalise_website(raw: Option<&str>) -> Option<String> {
    let first = js::trim(raw?.split(';').next().unwrap_or(""));
    if first.is_empty() {
        return None;
    }
    let with = if js::test(ejs!(r"^https?:\/\/", "i"), first) { first.to_string() } else { format!("https://{first}") };
    url::Url::parse(&with).ok().map(|u| u.to_string())
}

fn category_from_tags(t: &Map<String, Value>) -> Option<String> {
    for k in ["healthcare", "amenity", "shop", "craft", "office", "leisure", "tourism"] {
        if let Some(v) = t.get(k).and_then(Value::as_str) {
            if !v.is_empty() && v != "yes" {
                return Some(format!("{k}={v}"));
            }
        }
    }
    None
}

fn first_part(v: Option<&str>) -> Option<String> {
    v.map(|s| js::trim(s.split(';').next().unwrap_or("")).to_string()).filter(|s| !s.is_empty())
}

/// osm.ts elementToCompany.
pub fn element_to_company(el: &Value, country_fallback: Option<&str>) -> Option<Value> {
    let empty = Map::new();
    let t = el.get("tags").and_then(Value::as_object).unwrap_or(&empty);
    let tag = |k: &str| t.get(k).and_then(Value::as_str);
    let name = js::trim(tag("name")?).to_string();
    if name.is_empty() {
        return None;
    }
    let website = normalise_website(tag("website").or_else(|| tag("contact:website")).or_else(|| tag("url")));
    let street = [tag("addr:housenumber"), tag("addr:street")].iter().flatten().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" ");
    let address = match tag("addr:full") {
        Some(f) => Some(f.to_string()),
        None => Some([Some(street.as_str()), tag("addr:city"), tag("addr:postcode")].iter().flatten().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(", ")).filter(|s| !s.is_empty()),
    };
    let coord = |k: &str| el.get(k).and_then(Value::as_f64).or_else(|| el.get("center").and_then(|c| c.get(k)).and_then(Value::as_f64));
    let (lat, lon) = (coord("lat"), coord("lon"));
    let phone = first_part(tag("phone").or_else(|| tag("contact:phone")).or_else(|| tag("contact:mobile")));
    let email = first_part(tag("email").or_else(|| tag("contact:email"))).map(|e| e.to_lowercase());
    let domain = domain_from_url(website.as_deref());
    let flag = flag_from_osm_tags(t, &name, domain.as_deref());
    let kind = el.get("type").and_then(Value::as_str).unwrap_or("");
    let id = match el.get("id") {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    };
    let mut out = json!({
        "name": name, "website": website, "domain": domain, "phone": phone, "email": email, "address": address,
        "city": tag("addr:city"), "postcode": tag("addr:postcode"),
        "country": tag("addr:country").map(str::to_uppercase).or_else(|| country_fallback.map(str::to_string)),
        "lat": lat.map(jn), "lon": lon.map(jn), "category": category_from_tags(t),
    });
    if let Some(f) = flag {
        out["prospectFlag"] = f;
    }
    out["source"] = json!({ "kind": "openstreetmap", "id": format!("{kind}/{id}"), "url": format!("https://www.openstreetmap.org/{kind}/{id}") });
    Some(out)
}

/// Cities searched when the place is a whole country, state or region.
pub const LARGE_PLACE_CITIES: usize = 4;
const CITY_HALF_SPAN_DEG: f64 = 0.15;

pub const ONLINE_ONLY_NOTICE: &str = "Online-only businesses aren't listed on maps, so a map search can't find them. Import a list of their websites instead, or search for a kind of business with a street address.";
pub const CENTRE_ONLY_NOTICE: &str = "That's a big area, so climbOS searched around its centre only. Search a city for better results.";

/// Overpass, both mirrors at once (or the one given): the first good answer's elements.
async fn overpass(ctx: &SourceCtx, query: &str, overpass_url: Option<&str>) -> Result<Vec<Value>, String> {
    let urls: Vec<String> = match overpass_url {
        Some(u) => vec![u.to_string()],
        None => OVERPASS_MIRRORS.iter().map(|s| s.to_string()).collect(),
    };
    let body = format!("data={}", crate::tasks::intel::filings::encode_component(query));
    let mut asks: FuturesUnordered<_> = urls
        .iter()
        .enumerate()
        .map(|(i, u)| {
            let o = SafeOpts {
                method: "POST",
                body: Some(body.clone()),
                content_type: Some("application/x-www-form-urlencoded".into()),
                accept: Some("application/json".into()),
                timeout_ms: 65_000,
                max_bytes: 10_000_000,
                trusted: true,
                ..Default::default()
            };
            let http = ctx.http.clone();
            let u = u.clone();
            async move {
                let r = safe_fetch(&*http, &u, &o).await.map_err(|e| (i, e))?;
                if r.status == 429 {
                    return Err((i, "Overpass rate limit reached; try again shortly".to_string()));
                }
                if r.status != 200 {
                    return Err((i, format!("Overpass returned {}", r.status)));
                }
                Ok(r)
            }
        })
        .collect();
    let mut errors: Vec<(usize, String)> = Vec::new();
    while let Some(r) = asks.next().await {
        match r {
            Ok(res) => {
                let v = json_get(&res.body)?;
                return Ok(v.get("elements").and_then(Value::as_array).cloned().unwrap_or_default());
            }
            Err(e) => errors.push(e),
        }
    }
    errors.sort_by_key(|(i, _)| *i);
    Err(errors.into_iter().next().map(|(_, e)| e).unwrap_or_else(|| "Overpass request failed".into()))
}

type City = (&'static str, f64, f64, Option<&'static str>);

const COUNTRY_CITIES: &[(&str, &[City])] = &[
    ("US", &[("New York", 40.7128, -74.006, Some("NY")), ("Los Angeles", 34.0522, -118.2437, Some("CA")), ("Chicago", 41.8781, -87.6298, Some("IL")), ("San Francisco", 37.7749, -122.4194, Some("CA")), ("Houston", 29.7604, -95.3698, Some("TX"))]),
    ("GB", &[("London", 51.5074, -0.1278, None), ("Manchester", 53.4808, -2.2426, None), ("Birmingham", 52.4862, -1.8904, None), ("Leeds", 53.8008, -1.5491, None), ("Glasgow", 55.8642, -4.2518, None)]),
    ("CA", &[("Toronto", 43.6532, -79.3832, None), ("Montreal", 45.5019, -73.5674, None), ("Vancouver", 49.2827, -123.1207, None), ("Calgary", 51.0447, -114.0719, None)]),
    ("AU", &[("Sydney", -33.8688, 151.2093, None), ("Melbourne", -37.8136, 144.9631, None), ("Brisbane", -27.4698, 153.0251, None), ("Perth", -31.9523, 115.8613, None)]),
    ("NZ", &[("Auckland", -36.8485, 174.7633, None), ("Wellington", -41.2866, 174.7756, None), ("Christchurch", -43.532, 172.6306, None)]),
    ("IE", &[("Dublin", 53.3498, -6.2603, None), ("Cork", 51.8985, -8.4756, None), ("Galway", 53.2707, -9.0568, None)]),
    ("DE", &[("Berlin", 52.52, 13.405, None), ("Munich", 48.1351, 11.582, None), ("Hamburg", 53.5511, 9.9937, None), ("Frankfurt", 50.1109, 8.6821, None)]),
    ("FR", &[("Paris", 48.8566, 2.3522, None), ("Lyon", 45.764, 4.8357, None), ("Marseille", 43.2965, 5.3698, None), ("Toulouse", 43.6047, 1.4442, None)]),
    ("NL", &[("Amsterdam", 52.3676, 4.9041, None), ("Rotterdam", 51.9244, 4.4777, None), ("Utrecht", 52.0907, 5.1214, None), ("The Hague", 52.0705, 4.3007, None)]),
    ("ES", &[("Madrid", 40.4168, -3.7038, None), ("Barcelona", 41.3874, 2.1686, None), ("Valencia", 39.4699, -0.3763, None), ("Seville", 37.3891, -5.9845, None)]),
    ("IT", &[("Milan", 45.4642, 9.19, None), ("Rome", 41.9028, 12.4964, None), ("Turin", 45.0703, 7.6869, None), ("Naples", 40.8518, 14.2681, None)]),
    ("IN", &[("Bengaluru", 12.9716, 77.5946, None), ("Mumbai", 19.076, 72.8777, None), ("Delhi", 28.6139, 77.209, None), ("Hyderabad", 17.385, 78.4867, None)]),
    ("AE", &[("Dubai", 25.2048, 55.2708, None), ("Abu Dhabi", 24.4539, 54.3773, None)]),
    ("BD", &[("Dhaka", 23.8103, 90.4125, None), ("Chattogram", 22.3569, 91.7832, None)]),
    ("SE", &[("Stockholm", 59.3293, 18.0686, None), ("Gothenburg", 57.7089, 11.9746, None), ("Malmö", 55.605, 13.0038, None)]),
    ("ZA", &[("Johannesburg", -26.2041, 28.0473, None), ("Cape Town", -33.9249, 18.4241, None), ("Durban", -29.8587, 31.0218, None)]),
];

/// `cityBox(lat, lon)`: about 15 km each way.
pub fn city_box(lat: f64, lon: f64) -> Bbox {
    let h = CITY_HALF_SPAN_DEG;
    [round6(lat - h), round6(lon - h), round6(lat + h), round6(lon + h)]
}

/// One of the largest cities of a large place: (name, box, region).
pub type PickedCity = (String, Bbox, Option<String>);

/// `parseInt(text.replace(/[\s,.]/g, ""), 10)`: the leading integer, None when there is none.
fn parse_int(raw: &str) -> Option<i64> {
    let s: String = raw.chars().filter(|c| !js::is_space(*c) && *c != ',' && *c != '.').collect();
    let s = js::trim(&s);
    let (neg, rest) = match s.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    let n: i64 = digits.parse().ok()?;
    Some(if neg { -n } else { n })
}

/// The cities Overpass named, by population, picked as largestCities does (`elements` from the cities query).
pub fn pick_cities(elements: &[Value], region: Option<&str>) -> Vec<PickedCity> {
    let mut cities: Vec<(String, i64, f64, f64)> = elements
        .iter()
        .filter_map(|el| {
            let tags = el.get("tags");
            let t = |k: &str| tags.and_then(|t| t.get(k)).and_then(Value::as_str);
            let name = t("name:en").or_else(|| t("name")).unwrap_or("").to_string();
            let population = parse_int(t("population").unwrap_or(""))?;
            let (lat, lon) = (el.get("lat")?.as_f64()?, el.get("lon")?.as_f64()?);
            (!name.is_empty()).then_some((name, population, lat, lon))
        })
        .collect();
    cities.sort_by_key(|c| std::cmp::Reverse(c.1));
    let mut picked: Vec<PickedCity> = Vec::new();
    for (name, _, lat, lon) in cities {
        if picked.iter().any(|p| p.0 == name) {
            continue;
        }
        picked.push((name, city_box(lat, lon), region.map(str::to_string)));
        if picked.len() >= LARGE_PLACE_CITIES {
            break;
        }
    }
    picked
}

/// A whole country's cities from the built-in list (the live lookup is too slow for them).
fn country_cities(place: &GeocodedPlace) -> Vec<PickedCity> {
    let known = place.country_code.as_deref().and_then(|cc| COUNTRY_CITIES.iter().find(|(c, _)| *c == cc)).map(|(_, l)| *l).unwrap_or(&[]);
    known.iter().map(|(n, lat, lon, r)| (n.to_string(), city_box(*lat, *lon), r.map(str::to_string))).collect()
}

/// resolveSearchArea from the answers it would get: Nominatim's first result and, for a large place that isn't a
/// country, Overpass's cities. Err as geocode fails ("Place not found").
pub fn area_from_answers(category: &str, place: &str, first: Option<&Value>, city_elements: &[Value]) -> Result<SearchArea, String> {
    let (category, place_query) = check_input(category, place)?;
    if is_online_only_category(&category) {
        return Ok(SearchArea { place_name: place_query, place_bbox: [0.0; 4], boxes: vec![], country_code: None, areas: None, notice: Some(ONLINE_ONLY_NOTICE.into()), localities: None });
    }
    let p = first.and_then(|f| place_from_nominatim(f, &place_query)).ok_or_else(|| format!("Place not found: \"{place_query}\""))?;
    let cities = p.large.then(|| if p.is_country { country_cities(&p) } else { pick_cities(city_elements, p.region.as_deref()) });
    Ok(area_from_place(&p, cities))
}

async fn largest_cities(ctx: &SourceCtx, place: &GeocodedPlace, overpass_url: Option<&str>) -> Result<Vec<PickedCity>, String> {
    if place.is_country {
        return Ok(country_cities(place));
    }
    let scope = match place.area_id {
        Some(id) => format!("(area:{id})"),
        None => format!("({})", place.full_bbox.iter().map(|x| js_num(*x)).collect::<Vec<_>>().join(",")),
    };
    let query = format!("[out:json][timeout:25];\nnode[\"place\"=\"city\"][\"population\"]{scope};\nout body 1000;");
    let elements = overpass(ctx, &query, overpass_url).await?;
    Ok(pick_cities(&elements, place.region.as_deref()))
}

/// A named place searched (for the NPI registry and city licences).
#[derive(Debug, Clone, PartialEq)]
pub struct Locality {
    pub name: String,
    pub city: Option<String>,
    pub region: Option<String>,
}

/// Where a search looks (osm.ts SearchArea).
#[derive(Debug, Clone, PartialEq)]
pub struct SearchArea {
    pub place_name: String,
    pub place_bbox: Bbox,
    pub boxes: Vec<Bbox>,
    pub country_code: Option<String>,
    pub areas: Option<Vec<String>>,
    pub notice: Option<String>,
    pub localities: Option<Vec<Locality>>,
}

pub fn bbox_json(b: &Bbox) -> Value {
    Value::Array(b.iter().map(|x| jn(*x)).collect())
}

impl SearchArea {
    pub fn place_json(&self) -> Value {
        json!({ "name": self.place_name, "bbox": bbox_json(&self.place_bbox) })
    }

    pub fn to_json(&self) -> Value {
        let mut v = json!({ "place": self.place_json(), "boxes": self.boxes.iter().map(bbox_json).collect::<Vec<_>>(), "countryCode": self.country_code });
        if let Some(a) = &self.areas {
            v["areas"] = json!(a);
        }
        if let Some(n) = &self.notice {
            v["notice"] = json!(n);
        }
        if let Some(l) = &self.localities {
            v["localities"] = Value::Array(l.iter().map(|l| json!({ "name": l.name, "city": l.city, "region": l.region })).collect());
        }
        v
    }

    pub fn from_json(v: &Value) -> SearchArea {
        let bbox = |b: &Value| -> Bbox {
            let a = b.as_array().cloned().unwrap_or_default();
            let n = |i: usize| a.get(i).and_then(Value::as_f64).unwrap_or(0.0);
            [n(0), n(1), n(2), n(3)]
        };
        let strs = |x: &Value| x.as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect::<Vec<_>>());
        SearchArea {
            place_name: v["place"]["name"].as_str().unwrap_or("").into(),
            place_bbox: bbox(&v["place"]["bbox"]),
            boxes: v["boxes"].as_array().map(|a| a.iter().map(bbox).collect()).unwrap_or_default(),
            country_code: v["countryCode"].as_str().map(str::to_string),
            areas: strs(&v["areas"]),
            notice: v["notice"].as_str().map(str::to_string),
            localities: v["localities"].as_array().map(|a| {
                a.iter().map(|l| Locality { name: l["name"].as_str().unwrap_or("").into(), city: l["city"].as_str().map(str::to_string), region: l["region"].as_str().map(str::to_string) }).collect()
            }),
        }
    }
}

/// Where the requests go (tests and the TypeScript's options): Nominatim's and Overpass's addresses.
#[derive(Debug, Clone, Default)]
pub struct OsmUrls {
    pub nominatim: Option<String>,
    pub overpass: Option<String>,
}

/// osm.ts checkInput.
pub fn check_input(category: &str, place: &str) -> Result<(String, String), String> {
    let (c, p) = (js::trim(category), js::trim(place));
    if c.is_empty() {
        return Err("category is required".into());
    }
    if p.is_empty() {
        return Err("place is required".into());
    }
    Ok((c.to_string(), p.to_string()))
}

/// The area once the place is geocoded: one box, or the largest cities (`cities`: largestCities' answer, None when
/// the place isn't large).
pub fn area_from_place(place: &GeocodedPlace, cities: Option<Vec<PickedCity>>) -> SearchArea {
    let mut boxes = vec![place.bbox];
    let (mut areas, mut notice, mut localities) = (None, None, Vec::new());
    if place.large {
        let cities = cities.unwrap_or_default();
        if !cities.is_empty() {
            boxes = cities.iter().map(|c| c.1).collect();
            areas = Some(cities.iter().map(|c| c.0.clone()).collect());
            localities = cities.iter().map(|c| Locality { name: c.0.clone(), city: Some(c.0.clone()), region: c.2.clone() }).collect();
        } else {
            notice = Some(CENTRE_ONLY_NOTICE.to_string());
        }
    } else {
        localities = vec![Locality { name: place.short_name.clone(), city: Some(place.city.clone().unwrap_or_else(|| place.short_name.clone())), region: place.region.clone() }];
    }
    SearchArea {
        place_name: place.name.clone(),
        place_bbox: place.bbox,
        boxes,
        country_code: place.country_code.clone(),
        areas,
        notice,
        localities: (!localities.is_empty()).then_some(localities),
    }
}

/// `resolveSearchArea(input)`.
pub async fn resolve_search_area(ctx: &SourceCtx, category: &str, place: &str, urls: &OsmUrls) -> Result<SearchArea, String> {
    let (category, place_query) = check_input(category, place)?;
    if is_online_only_category(&category) {
        return Ok(SearchArea {
            place_name: place_query,
            place_bbox: [0.0; 4],
            boxes: vec![],
            country_code: None,
            areas: None,
            notice: Some(ONLINE_ONLY_NOTICE.into()),
            localities: None,
        });
    }
    let place = geocode(ctx, &place_query, urls.nominatim.as_deref().unwrap_or(DEFAULT_NOMINATIM_URL)).await?;
    let cities = if place.large { Some(largest_cities(ctx, &place, urls.overpass.as_deref()).await.unwrap_or_default()) } else { None };
    Ok(area_from_place(&place, cities))
}

/// `boxIndex(boxes, lat, lon)`.
pub fn box_index(boxes: &[Bbox], lat: Option<f64>, lon: Option<f64>) -> usize {
    let (Some(lat), Some(lon)) = (lat, lon) else { return 0 };
    if boxes.len() < 2 {
        return 0;
    }
    boxes.iter().position(|[s, w, n, e]| lat >= *s && lat <= *n && lon >= *w && lon <= *e).unwrap_or(0)
}

/// `shareBetweenBoxes(byBox, limit)`.
pub fn share_between_boxes(by_box: &[Vec<Value>], limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut round = 0;
    while out.len() < limit && by_box.iter().any(|b| b.len() > round) {
        for b in by_box {
            if let Some(c) = b.get(round) {
                out.push(c.clone());
            }
            if out.len() >= limit {
                break;
            }
        }
        round += 1;
    }
    out
}

/// The companies in Overpass's elements, de-duplicated and shared between the boxes.
pub fn companies_from_elements(elements: &[Value], area: &SearchArea, limit: usize) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut by_box: Vec<Vec<Value>> = area.boxes.iter().map(|_| Vec::new()).collect();
    for el in elements {
        let Some(c) = element_to_company(el, area.country_code.as_deref()) else { continue };
        let tail = c["domain"].as_str().or_else(|| c["postcode"].as_str()).unwrap_or("openstreetmap").to_string();
        let key = format!("{}|{tail}", c["name"].as_str().unwrap_or("").to_lowercase());
        if !seen.insert(key) {
            continue;
        }
        let i = box_index(&area.boxes, c["lat"].as_f64(), c["lon"].as_f64());
        by_box[i].push(c);
    }
    share_between_boxes(&by_box, limit)
}

/// `searchOpenStreetMap(category, area, limit)`.
pub async fn search_open_street_map(ctx: &SourceCtx, category: &str, area: &SearchArea, limit: usize, urls: &OsmUrls) -> Result<Vec<Value>, String> {
    if area.boxes.is_empty() {
        return Ok(vec![]);
    }
    let elements = overpass(ctx, &build_overpass_query(category, &area.boxes, limit), urls.overpass.as_deref()).await?;
    Ok(companies_from_elements(&elements, area, limit))
}
