//! Overture Maps Places for Find (packages/leads/src/overture.ts): the latest release's places files from the STAC
//! catalog (a day's cache), the category table, one SQL query per box and the rows as companies. The SQL runs on the
//! Directory crate's own DuckDB with httpfs (climbos_directory::local::overture, as the Mac's makeRustOvertureQuery
//! does on the shell's DuckDB). Places data is CDLA-Permissive-2.0, Apache-2.0 and CC0-1.0: pages showing it show
//! OVERTURE_ATTRIBUTION.

use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde_json::{json, Value};

use super::lead_merge::flag_from_overture;
use super::lead_osm::{category_key, domain_from_url, js_num, raw_tag, Bbox, CATEGORY_TAGS};
use super::{BoxFut, SourceCtx};
use crate::ejs;
use crate::tasks::intel::cut;
use crate::tasks::intel::sources::{safe_fetch, SafeOpts};
use crate::tasks::outreach::js;

pub const OVERTURE_ATTRIBUTION: &str = "Places data from Overture Maps Foundation (Meta, Microsoft, Foursquare and others) under CDLA-Permissive-2.0, Apache-2.0 and CC0-1.0. Foursquare data: Copyright 2024 Foursquare Labs, Inc. All rights reserved. https://docs.overturemaps.org/attribution/";
pub const OVERTURE_STAC_URL: &str = "https://stac.overturemaps.org/catalog.json";
pub const MIN_CONFIDENCE: f64 = 0.5;

const OVERTURE_CATEGORIES: &[(&str, &[&str])] = &[
    ("dentist", &["dental_clinic", "general_dentistry", "cosmetic_dentistry", "pediatric_dentistry"]),
    ("doctor", &["doctors_office", "family_practice", "primary_care_or_general_clinic"]),
    ("gp", &["doctors_office", "family_practice", "primary_care_or_general_clinic"]),
    ("clinic", &["primary_care_or_general_clinic", "walk_in_clinic", "urgent_care_clinic", "doctors_office"]),
    ("pharmacy", &["pharmacy", "pharmacy_and_drug_store"]),
    ("chemist", &["pharmacy", "pharmacy_and_drug_store"]),
    ("physiotherapist", &["physical_therapy"]),
    ("physio", &["physical_therapy"]),
    ("optician", &["optometry", "eyewear_store", "vision_or_eye_care_clinic"]),
    ("vet", &["veterinarian", "veterinary_care"]),
    ("veterinary", &["veterinarian", "veterinary_care"]),
    ("plumber", &["plumbing"]),
    ("electrician", &["electrician"]),
    ("carpenter", &["carpenter"]),
    ("builder", &["builder", "building_contractor", "building_or_construction_service", "contractor"]),
    ("roofer", &["roofing", "ceiling_and_roofing_repair_and_service"]),
    ("painter", &["painting"]),
    ("locksmith", &["key_and_locksmith"]),
    ("gardener", &["gardener", "landscaping", "lawn_service"]),
    ("cafe", &["cafe", "coffee_shop"]),
    ("coffee", &["coffee_shop", "cafe"]),
    ("restaurant", &["restaurant"]),
    ("pub", &["pub", "gastropub", "irish_pub"]),
    ("bar", &["bar"]),
    ("bakery", &["bakery"]),
    ("butcher", &["butcher_shop"]),
    ("florist", &["florist"]),
    ("gym", &["gym", "fitness_studio"]),
    ("fitness centre", &["gym", "fitness_studio", "sport_or_fitness_facility"]),
    ("yoga studio", &["yoga_studio"]),
    ("salon", &["hair_salon", "beauty_salon"]),
    ("hairdresser", &["hair_salon", "hair_stylist"]),
    ("barber", &["barber"]),
    ("beauty salon", &["beauty_salon"]),
    ("nail salon", &["nail_salon"]),
    ("spa", &["spa", "day_spa", "health_spa"]),
    ("accountant", &["accountant", "bookkeeper"]),
    ("tax advisor", &["tax_service", "tax_office"]),
    ("solicitor", &["attorney_or_law_firm", "legal_service"]),
    ("lawyer", &["attorney_or_law_firm", "legal_service"]),
    ("attorney", &["attorney_or_law_firm", "legal_service"]),
    ("estate agent", &["real_estate_agent"]),
    ("realtor", &["real_estate_agent"]),
    ("real estate", &["real_estate_agent", "real_estate_service"]),
    ("insurance broker", &["insurance_agency"]),
    ("insurance", &["insurance_agency"]),
    ("financial advisor", &["financial_advising"]),
    ("architect", &["architect", "architectural_designer"]),
    ("software", &["software_development", "information_technology_company", "it_service_and_computer_repair", "it_consultant", "web_designer"]),
    ("fintech", &["financial_service", "business_financing"]),
    ("financial services", &["financial_service", "financial_advising", "investment_management_company"]),
    ("marketing agency", &["marketing_agency", "advertising_agency", "internet_marketing_service", "b2b_advertising_and_marketing_service"]),
    ("consultancy", &["business_consulting", "b2b_business_management_service"]),
    ("recruitment", &["employment_agency", "temp_agency", "b2b_executive_search_consultants"]),
    ("coworking", &["coworking_space", "shared_office_space"]),
    ("logistics", &["freight_and_cargo_service", "freight_forwarding_agency", "shipping_or_delivery_service"]),
    ("travel agent", &["travel_agent"]),
    ("car repair", &["automotive_repair", "auto_body_shop"]),
    ("mechanic", &["automotive_repair"]),
    ("garage", &["automotive_repair"]),
    ("car dealer", &["auto_dealer"]),
    ("bicycle shop", &["bike_store", "bikes_and_bike_service"]),
    ("hardware store", &["hardware_store"]),
    ("pet shop", &["animal_and_pet_store"]),
    ("dog groomer", &["pet_groomer"]),
    ("jeweller", &["jewelry_store"]),
    ("jeweler", &["jewelry_store"]),
    ("clothes shop", &["clothing_store"]),
    ("bookshop", &["bookstore"]),
    ("hotel", &["hotel"]),
    ("guest house", &["guest_house"]),
    ("childcare", &["child_care_and_day_care", "day_care_preschool"]),
    ("nursery", &["day_care_preschool", "preschool", "child_care_and_day_care"]),
    ("driving school", &["driving_school"]),
    ("language school", &["language_school"]),
    ("photographer", &["photography_service"]),
    ("printer", &["printing_service", "commercial_printer"]),
    ("tailor", &["tailor"]),
    ("dry cleaner", &["dry_cleaning"]),
    ("laundry", &["laundromat", "laundry_service"]),
];

/// What to look for: taxonomy names, or a word in names and category names.
#[derive(Debug, Clone, PartialEq)]
pub enum OvertureMatch {
    Categories(Vec<String>),
    Word(String),
}

impl OvertureMatch {
    pub fn to_json(&self) -> Value {
        match self {
            OvertureMatch::Categories(c) => json!({ "categories": c }),
            OvertureMatch::Word(w) => json!({ "word": w }),
        }
    }
}

/// `overtureMatchFor(category)`.
pub fn overture_match_for(category: &str) -> OvertureMatch {
    let raw = js::trim(category);
    let kv = raw_tag(raw);
    let key: Option<&str> = match &kv {
        Some((k, v)) => CATEGORY_TAGS.iter().find(|(_, tags)| tags.iter().any(|(tk, tv)| tk == k && tv == v)).map(|(n, _)| *n),
        None => category_key(raw),
    };
    if let Some(cats) = key.and_then(|k| OVERTURE_CATEGORIES.iter().find(|(n, _)| *n == k)) {
        return OvertureMatch::Categories(cats.1.iter().map(|s| s.to_string()).collect());
    }
    let base = match &kv {
        // The raw value as written (kv[2] keeps its case in the TypeScript, lowercased next).
        Some(_) => ejs!(r"^([a-z_:]+)\s*=\s*([a-z0-9_;:-]+)$", "i").captures(raw).ok().flatten().map(|c| c[2].to_string()).unwrap_or_default(),
        None => raw.to_string(),
    };
    let plain = js::replace_all(ejs!(r"[^a-z0-9]+"), &base.to_lowercase(), " ");
    let plain = js::replace_all(ejs!(r"\s+(company|companies|business|businesses|firm|firms|provider|providers|ltd|inc|llc)$"), &plain, "");
    let plain = js::trim(&plain).to_string();
    let stem = js::replace_all(ejs!(r"(ers|ing|er|es|s)$"), &plain, "");
    OvertureMatch::Word(if stem.encode_utf16().count() >= 3 { stem } else { plain })
}

/// One places file: its address and area ([west, south, east, north]).
#[derive(Debug, Clone, PartialEq)]
pub struct OvertureFile {
    pub url: String,
    pub bbox: [f64; 4],
}

#[derive(Debug, Clone, PartialEq)]
pub struct OvertureRelease {
    pub release: String,
    pub files: Vec<OvertureFile>,
}

const FILE_URL: &str = r"^s3:\/\/overturemaps-[a-z0-9-]+\/release\/[0-9][0-9a-z.-]*\/theme=places\/type=place\/[A-Za-z0-9._=-]+\.parquet$";

static RELEASE: Mutex<Option<(Instant, OvertureRelease)>> = Mutex::new(None);

async fn get_json(ctx: &SourceCtx, url: &str) -> Result<Value, String> {
    let o = SafeOpts { accept: Some("application/json".into()), timeout_ms: 10_000, max_bytes: 5_000_000, trusted: true, ..Default::default() };
    let res = safe_fetch(&*ctx.http, url, &o).await?;
    if res.status != 200 {
        return Err(format!("Overture catalog returned {} for {url}", res.status));
    }
    serde_json::from_str(&res.body).map_err(|e| e.to_string())
}

/// `latestOvertureRelease()`: kept for a day (Overture publishes about once a month).
pub async fn latest_overture_release(ctx: &SourceCtx, stac_url: Option<&str>) -> Result<OvertureRelease, String> {
    if let Some((at, v)) = RELEASE.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if at.elapsed() < Duration::from_secs(86_400) {
            return Ok(v.clone());
        }
    }
    let stac = stac_url.unwrap_or(OVERTURE_STAC_URL);
    let root = get_json(ctx, stac).await?;
    let children: Vec<&Value> = root["links"].as_array().into_iter().flatten().filter(|l| l["rel"] == json!("child") && l["href"].as_str().is_some_and(|h| !h.is_empty())).collect();
    let latest = children.iter().find(|l| l["latest"] == json!(true)).or(children.last());
    let release = root["latest"]
        .as_str()
        .map(str::to_string)
        .or_else(|| latest.and_then(|l| js::group(ejs!(r"\/([0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+)\/"), l["href"].as_str().unwrap_or(""), 1)));
    let release = release.filter(|r| js::test(ejs!(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+$"), r)).ok_or("Overture catalog has no latest release")?;
    let base = url::Url::parse(stac).map_err(|e| e.to_string())?;
    let collection_url = base.join(&format!("{release}/places/place/collection.json")).map_err(|e| e.to_string())?;
    let collection = get_json(ctx, collection_url.as_str()).await?;
    let item_urls: Vec<String> = collection["links"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| l["rel"] == json!("item") && l["href"].as_str().is_some_and(|h| !h.is_empty()))
        .filter_map(|l| collection_url.join(l["href"].as_str().unwrap_or("")).ok().map(|u| u.to_string()))
        .collect();
    if item_urls.is_empty() {
        return Err("Overture catalog lists no places files".into());
    }
    let items = join_all(item_urls.iter().map(|u| get_json(ctx, u))).await;
    let mut files = Vec::new();
    for it in items {
        let it = it?;
        let Some(url) = it["assets"]["aws"]["alternate"]["s3"]["href"].as_str() else { continue };
        let b: Vec<f64> = it["bbox"].as_array().map(|a| a.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
        if !js::test(ejs!(FILE_URL), url) || b.len() != 4 || it["bbox"].as_array().map(Vec::len) != Some(4) {
            continue;
        }
        files.push(OvertureFile { url: url.to_string(), bbox: [b[0], b[1], b[2], b[3]] });
    }
    if files.is_empty() {
        return Err("Overture catalog lists no usable places files".into());
    }
    let value = OvertureRelease { release, files };
    *RELEASE.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), value.clone()));
    Ok(value)
}

/// `filesForBox(files, box)`.
pub fn files_for_box(files: &[OvertureFile], [s, w, n, e]: Bbox) -> Vec<String> {
    files.iter().filter(|f| f.bbox[0] <= e && f.bbox[2] >= w && f.bbox[1] <= n && f.bbox[3] >= s).map(|f| f.url.clone()).collect()
}

fn sql_string(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// `buildOvertureQuery(files, box, match, limit)`.
pub fn build_overture_query(files: &[String], bx: Bbox, m: &OvertureMatch, limit: f64) -> Result<String, String> {
    if files.is_empty() {
        return Err("no files".into());
    }
    for f in files {
        if !js::test(ejs!(FILE_URL), f) {
            return Err(format!("unexpected Overture file: {f}"));
        }
    }
    if bx.iter().any(|x| !x.is_finite()) {
        return Err("bad coordinate".into());
    }
    let [s, w, n, e] = bx;
    let what = match m {
        OvertureMatch::Categories(c) => {
            let list = format!("[{}]", c.iter().map(|x| sql_string(x)).collect::<Vec<_>>().join(", "));
            format!("(basic_category IN (SELECT unnest({list})) OR taxonomy.\"primary\" IN (SELECT unnest({list}))\n      OR list_has_any(taxonomy.hierarchy, {list}) OR list_has_any(taxonomy.alternates, {list}))")
        }
        OvertureMatch::Word(w) => {
            let word = js::replace_all(ejs!(r"[^a-z0-9 ]"), w, "");
            if word.is_empty() {
                return Err("empty category".into());
            }
            let under = word.replace(' ', "_");
            format!(
                "(names.\"primary\" ILIKE {} OR basic_category ILIKE {}\n      OR taxonomy.\"primary\" ILIKE {})",
                sql_string(&format!("%{word}%")),
                sql_string(&format!("%{under}%")),
                sql_string(&format!("%{under}%"))
            )
        }
    };
    let lim = limit.floor().max(1.0);
    Ok(format!(
        "SELECT id, names.\"primary\" AS name,
  list_filter(websites, x -> x <> '')[1] AS website,
  list_filter(phones, x -> x <> '')[1] AS phone,
  list_filter(emails, x -> x <> '')[1] AS email,
  addresses[1].freeform AS street, addresses[1].locality AS locality, addresses[1].postcode AS postcode,
  addresses[1].country AS country,
  bbox.ymin AS lat, bbox.xmin AS lon,
  coalesce(basic_category, taxonomy.\"primary\") AS category,
  brand.names.\"primary\" AS brand, brand.wikidata AS brand_wikidata,
  confidence
FROM read_parquet([{}])
WHERE bbox.xmin >= {} AND bbox.xmax <= {} AND bbox.ymin >= {} AND bbox.ymax <= {}
  AND confidence >= {MIN_CONFIDENCE}
  AND coalesce(operating_status, 'open') = 'open'
  AND names.\"primary\" IS NOT NULL
  AND {what}
ORDER BY (list_filter(websites, x -> x <> '')[1] IS NULL), confidence DESC, id
LIMIT {}",
        files.iter().map(|f| sql_string(f)).collect::<Vec<_>>().join(", "),
        js_num(w),
        js_num(e),
        js_num(s),
        js_num(n),
        js_num(lim)
    ))
}

fn clean(v: &Value, max: usize) -> Option<String> {
    let s = js::trim(v.as_str()?);
    (!s.is_empty()).then(|| cut(s, max))
}

fn coord(v: &Value, limit: f64) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite() && x.abs() <= limit)
}

fn website(raw: &Value) -> Option<String> {
    let v = clean(raw, 500)?;
    let with = if js::test(ejs!(r"^https?:\/\/", "i"), &v) { v } else { format!("https://{v}") };
    let u = url::Url::parse(&with).ok()?;
    if (u.scheme() != "https" && u.scheme() != "http") || !u.host_str().unwrap_or("").contains('.') {
        return None;
    }
    Some(u.to_string())
}

/// `toFixed(6)` for a coordinate.
fn fixed6(x: f64) -> String {
    format!("{x:.6}")
}

/// `overtureRowToCompany(row)`.
pub fn overture_row_to_company(row: &Value) -> Option<Value> {
    let name = clean(&row["name"], 200)?;
    let id = clean(&row["id"], 64)?;
    if !js::test(ejs!(r"^[A-Za-z0-9-]{8,64}$"), &id) {
        return None;
    }
    let site = website(&row["website"]);
    let lat = coord(&row["lat"], 90.0);
    let lon = coord(&row["lon"], 180.0);
    let street = clean(&row["street"], 300);
    let city = clean(&row["locality"], 120);
    let postcode = clean(&row["postcode"], 20);
    let email = clean(&row["email"], 254).map(|e| e.to_lowercase());
    let country = clean(&row["country"], 2).map(|c| c.to_uppercase());
    let domain = domain_from_url(site.as_deref());
    let category = clean(&row["category"], 80);
    let flag = flag_from_overture(clean(&row["brand"], 120).as_deref(), clean(&row["brand_wikidata"], 20).as_deref(), category.as_deref(), &name, domain.as_deref());
    let address = [street, city.clone(), postcode.clone()].into_iter().flatten().collect::<Vec<_>>().join(", ");
    let mut out = json!({
        "name": name, "website": site, "domain": domain, "phone": clean(&row["phone"], 40),
        "email": email.filter(|e| js::test(ejs!(r"^[^\s@]+@[^\s@]+\.[^\s@]+$"), e)),
        "address": if address.is_empty() { Value::Null } else { json!(address) },
        "city": city, "postcode": postcode, "country": country,
        "lat": lat.map(crate::tasks::intel::jn), "lon": lon.map(crate::tasks::intel::jn), "category": category,
    });
    if let Some(f) = flag {
        out["prospectFlag"] = f;
    }
    out["source"] = json!({
        "kind": "overture", "id": id,
        "url": match (lat, lon) {
            (Some(a), Some(o)) => format!("https://explore.overturemaps.org/#18/{}/{}", fixed6(a), fixed6(o)),
            _ => "https://explore.overturemaps.org/".to_string(),
        },
    });
    Some(out)
}

/// One SQL query within a time limit: its rows (the app's DuckDB; a fake in tests).
pub type OvertureQueryFn = Arc<dyn Fn(String, u64) -> BoxFut<Result<Vec<Value>, String>> + Send + Sync>;

static QUERY: RwLock<Option<Option<OvertureQueryFn>>> = RwLock::new(None);

/// Tests set a fake query (Some(None) turns Overture off); None goes back to the app's DuckDB.
pub fn set_overture_query(q: Option<Option<OvertureQueryFn>>) {
    *QUERY.write().unwrap_or_else(|e| e.into_inner()) = q;
}

fn int_env(env: &crate::tasks::Env, name: &str, def: u64, lo: u64, hi: u64) -> u64 {
    env.get(name).and_then(|v| v.parse::<u64>().ok()).filter(|v| (lo..=hi).contains(v)).unwrap_or(def)
}

/// The query Find uses: the test hook's, else the app's DuckDB unless OVERTURE_ENABLED=false (config.ts overture).
pub fn overture_query(env: &crate::tasks::Env) -> Option<OvertureQueryFn> {
    if let Some(set) = QUERY.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return set;
    }
    if js::test(ejs!(r"^(false|0|off|no)$", "i"), &env.get("OVERTURE_ENABLED").unwrap_or_default()) {
        return None;
    }
    static APP: OnceLock<Arc<climbos_directory::local::overture::OvertureQuery>> = OnceLock::new();
    let mb = int_env(env, "OVERTURE_MEMORY_MB", 192, 64, 2048);
    let threads = int_env(env, "OVERTURE_THREADS", 2, 1, 8);
    let q = APP
        .get_or_init(|| Arc::new(climbos_directory::local::overture::OvertureQuery::new(climbos_directory::local::overture::OvertureOptions { memory_limit: format!("{mb}MB"), threads, max_parallel: 2 })))
        .clone();
    Some(Arc::new(move |sql: String, timeout_ms: u64| {
        let q = q.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || q.query(&sql, Duration::from_millis(timeout_ms)))
                .await
                .map_err(|e| e.to_string())?
                .map(|rows| rows.into_iter().map(Value::Object).collect())
        })
    }))
}

/// `searchOverture(category, boxes, limit, { query, release, deadlineMs })` -> companies per box.
pub async fn search_overture(ctx: &SourceCtx, category: &str, boxes: &[Bbox], limit: f64, query: &OvertureQueryFn, deadline_ms: f64) -> Result<Vec<Vec<Value>>, String> {
    let started = (ctx.now)();
    let rel = latest_overture_release(ctx, None).await?;
    let m = overture_match_for(category);
    let left = deadline_ms - ((ctx.now)() - started);
    if left <= 0.0 {
        return Err("Overture ran out of time".into());
    }
    let results = join_all(boxes.iter().map(|bx| {
        let inbox = files_for_box(&rel.files, *bx);
        let m = m.clone();
        let query = query.clone();
        async move {
            if inbox.is_empty() {
                return Ok(vec![]);
            }
            let sql = build_overture_query(&inbox, *bx, &m, limit)?;
            let rows = query(sql, left as u64).await?;
            Ok::<_, String>(rows.iter().filter_map(overture_row_to_company).collect::<Vec<_>>())
        }
    }))
    .await;
    if !results.is_empty() && results.iter().all(Result::is_err) {
        return Err(results.into_iter().next().and_then(Result::err).unwrap_or_default());
    }
    Ok(results.into_iter().map(|r| r.unwrap_or_default()).collect())
}
