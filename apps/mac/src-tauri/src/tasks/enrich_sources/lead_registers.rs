//! Find's US public registers (packages/leads/src/npi.ts, licences.ts, us-states.ts): healthcare organisations from
//! the NPPES NPI registry (organisations only, never practitioners) and recently licensed businesses from the city
//! open-data portals checked on 2026-11-30 (Socrata datasets and one ArcGIS layer), each asked only when it covers
//! the search. Sole traders' own names and flat addresses are never kept.

use futures_util::future::join_all;
use serde_json::{json, Map, Value};

use super::lead_merge::{business_name, residential_address, tidy_name, us_phone, zip5};
use super::lead_osm::{category_key, tries, SearchArea};
use super::SourceCtx;
use crate::ejs;
use crate::tasks::intel::filings::us_state_code;
use crate::tasks::intel::jn;
use crate::tasks::intel::sources::{safe_fetch, SafeOpts};
use crate::tasks::js::{iso, locale_compare};
use crate::tasks::outreach::js;

// ------------------------------------------------------------------------------------------------ US places

/// A US town or city and its state (us-states.ts UsLocality).
#[derive(Debug, Clone, PartialEq)]
pub struct UsLocality {
    pub name: String,
    pub city: String,
    pub state: String,
}

/// `usLocalities(area)`.
pub fn us_localities(area: &SearchArea) -> Vec<UsLocality> {
    if area.country_code.as_deref() != Some("US") {
        return vec![];
    }
    let mut out = Vec::new();
    for l in area.localities.iter().flatten() {
        let Some(state) = l.region.as_deref().and_then(us_state_code) else { continue };
        if js::trim(&l.name).is_empty() {
            continue;
        }
        out.push(UsLocality { name: js::trim(&l.name).into(), city: js::trim(l.city.as_deref().unwrap_or(&l.name)).into(), state });
    }
    out
}

fn re_test(re: &fancy_regex::Regex, s: &str) -> bool {
    js::test(re, s)
}

// ------------------------------------------------------------------------------------------------ NPI

pub const NPI_API: &str = "https://npiregistry.cms.hhs.gov/api/";
pub const NPI_ATTRIBUTION: &str = "Healthcare organisations from the NPPES NPI Registry, Centers for Medicare & Medicaid Services (CMS); US government data in the public domain.";
pub const NPI_PAGE_LIMIT: usize = 200;
pub const NPI_MAX_REQUESTS: usize = 4;
pub const NPI_TIMEOUT_MS: u64 = 15_000;

/// One NPI kind: (words matched in the kind of business, taxonomy terms asked, primary taxonomy kept).
pub type NpiKind = (&'static str, &'static [&'static str], &'static str);

const NPI_KINDS: &[NpiKind] = &[
    (r"\borthodont", &["Orthodontics"], "orthodont"),
    (r"\b(dentists?|dental|dentistry)\b", &["Dentist", "Dental"], "dent"),
    (r"\burgent care\b", &["Urgent Care"], "urgent care"),
    (r"\b(optometrists?|optometry|eye doctors?|eye care)\b", &["Optometrist"], "optometr"),
    (r"\b(ophthalmolog)", &["Ophthalmology"], "ophthalmolog"),
    (r"\b(podiatr|foot doctor)", &["Podiatrist"], "podiatr"),
    (r"\b(dermatolog|skin clinic)", &["Dermatology"], "dermatolog"),
    (r"\b(primary care|family (doctor|medicine|practice)|doctors?|gps?|physicians?|medical (practice|office|group)|internal medicine)\b", &["Family Medicine", "Internal Medicine"], "family medicine|internal medicine|primary care"),
    (r"\b(clinics?|medical (centre|center)|health (clinic|centre|center))\b", &["Clinic/Center"], r"clinic\/center"),
    (r"\b(pharmacy|pharmacies|chemists?|drug ?stores?)\b", &["Pharmacy"], "pharmacy"),
    (r"\bchiropract", &["Chiropractor"], "chiropract"),
    (r"\b(physical therap(y|ist|ists)|physiotherap(y|ist|ists)|physios?)\b", &["Physical Therapist"], "physical therap"),
    (r"\boccupational therap", &["Occupational Therapist"], "occupational therap"),
    (r"\b(speech therap(y|ist)|speech language)", &["Speech-Language Pathologist"], "speech"),
    (r"\b(home health|home care|home healthcare)\b", &["Home Health"], "home health"),
    (r"\bhospices?\b", &["Hospice"], "hospice"),
    (r"\b(nursing homes?|skilled nursing|care homes?)\b", &["Skilled Nursing Facility"], "nursing facility"),
    (r"\bassisted living\b", &["Assisted Living Facility"], "assisted living"),
    (r"\bhospitals?\b", &["General Acute Care Hospital"], "hospital"),
    (r"\bpsychologists?\b", &["Psychologist"], "psycholog"),
    (r"\bmassage", &["Massage Therapist"], "massage"),
    (r"\b(mental health|counsell?ors?|counsell?ing|therapists?|behavio(u)?ral health)\b", &["Mental Health"], "mental health|counselor"),
    (r"\bacupunctur", &["Acupuncturist"], "acupunctur"),
    (r"\b(audiolog|hearing)", &["Audiologist"], "audiolog|hearing"),
    (r"\b(dietitians?|nutritionists?)\b", &["Dietitian"], "dietitian"),
    (r"\b(medical lab|clinical lab|laborator(y|ies))\b", &["Clinical Medical Laboratory"], "laboratory"),
];

fn kind_re(src: &str, flags: &str) -> fancy_regex::Regex {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static CACHE: Mutex<Option<HashMap<String, fancy_regex::Regex>>> = Mutex::new(None);
    let key = format!("{flags}/{src}");
    let mut g = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(HashMap::new).entry(key).or_insert_with(|| js::regex(src, flags)).clone()
}

/// `npiKindFor(category)`.
pub fn npi_kind_for(category: &str) -> Option<&'static NpiKind> {
    let c = js::replace_all(ejs!(r"[_-]+"), &category.to_lowercase(), " ");
    let c = js::trim(&js::collapse_spaces(&c)).to_string();
    if c.is_empty() || re_test(ejs!(r"\b(vets?|veterinar\w*|animals?|pets?|dogs?|cats?|beauty|hair|nails?|tattoos?|cosmetics?)\b"), &c) {
        return None;
    }
    NPI_KINDS.iter().find(|k| re_test(&kind_re(k.0, ""), &c))
}

/// `npiApplies(category, area)`.
pub fn npi_applies(category: &str, area: &SearchArea) -> bool {
    npi_kind_for(category).is_some() && !us_localities(area).is_empty()
}

/// `buildNpiRequests(category, area, maxRequests)`: (url, city, term).
pub fn build_npi_requests(category: &str, area: &SearchArea, max_requests: usize) -> Vec<(String, UsLocality, String)> {
    let Some(kind) = npi_kind_for(category) else { return vec![] };
    let cities = us_localities(area);
    let mut out = Vec::new();
    for term in kind.1 {
        for city in &cities {
            if out.len() >= max_requests {
                return out;
            }
            let mut u = url::Url::parse(NPI_API).expect("npi url");
            u.query_pairs_mut()
                .append_pair("version", "2.1")
                .append_pair("enumeration_type", "NPI-2")
                .append_pair("address_purpose", "LOCATION")
                .append_pair("city", &city.name)
                .append_pair("state", &city.state)
                .append_pair("taxonomy_description", term)
                .append_pair("limit", &NPI_PAGE_LIMIT.to_string());
            out.push((u.to_string(), city.clone(), term.to_string()));
        }
    }
    out
}

fn trimmed(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(|s| js::trim(s).to_string()).filter(|s| !s.is_empty())
}

/// `npiResultToCompany(r, primary)`.
pub fn npi_result_to_company(r: &Value, primary: Option<&str>) -> Option<Value> {
    if r["enumeration_type"].as_str() != Some("NPI-2") {
        return None;
    }
    let number = match &r["number"] {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    };
    if !re_test(ejs!(r"^\d{10}$"), &number) {
        return None;
    }
    let org = trimmed(r["basic"].get("organization_name"))?;
    if let Some(st) = r["basic"]["status"].as_str() {
        if !st.is_empty() && st != "A" {
            return None;
        }
    }
    let empty = vec![];
    let taxes = r["taxonomies"].as_array().unwrap_or(&empty);
    let main = taxes.iter().find(|t| t["primary"] == json!(true)).or_else(|| taxes.first());
    let desc = main.and_then(|m| trimmed(m.get("desc")));
    if let Some(p) = primary {
        if !desc.as_deref().is_some_and(|d| re_test(&kind_re(p, "i"), d)) {
            return None;
        }
    }
    let addrs = r["addresses"].as_array().unwrap_or(&empty);
    let loc = addrs.iter().find(|a| a["address_purpose"].as_str() == Some("LOCATION")).or_else(|| addrs.first())?;
    if loc["country_code"].as_str().is_some_and(|c| !c.is_empty() && c != "US") {
        return None;
    }
    let city = trimmed(loc.get("city")).map(|c| tidy_name(&c));
    let line = [loc.get("address_1"), loc.get("address_2")].iter().filter_map(|x| trimmed(*x)).map(|x| tidy_name(&x)).collect::<Vec<_>>().join(", ");
    let postcode = zip5(loc["postal_code"].as_str());
    let state_zip = [loc["state"].as_str().map(str::to_string), postcode.clone()].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    let address = [Some(line), city.clone(), Some(state_zip)].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    Some(json!({
        "name": tidy_name(&org), "website": null, "domain": null, "phone": us_phone(loc["telephone_number"].as_str()), "email": null,
        "address": if address.is_empty() { Value::Null } else { json!(address) },
        "city": city, "postcode": postcode, "country": "US", "lat": null, "lon": null,
        "category": desc.map(|d| crate::tasks::intel::cut(&d, 80)),
        "source": { "kind": "npi", "id": number, "url": format!("https://npiregistry.cms.hhs.gov/provider-view/{number}") },
    }))
}

/// `parseNpiResponse(body, primary)`.
pub fn parse_npi_response(body: &str, primary: Option<&str>) -> Result<Vec<Value>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    if let Some(errs) = v["Errors"].as_array().filter(|e| !e.is_empty()) {
        return Err(format!("NPI registry: {}", errs[0]["description"].as_str().unwrap_or("error")));
    }
    let mut results = v["results"].as_array().cloned().unwrap_or_default();
    results.sort_by(|a, b| locale_compare(b["basic"]["enumeration_date"].as_str().unwrap_or(""), a["basic"]["enumeration_date"].as_str().unwrap_or("")));
    Ok(results.iter().filter_map(|r| npi_result_to_company(r, primary)).collect())
}

/// `searchNpi(category, area, limit)`.
pub async fn search_npi(ctx: &SourceCtx, category: &str, area: &SearchArea, limit: usize) -> Result<Vec<Value>, String> {
    let Some(kind) = npi_kind_for(category) else { return Ok(vec![]) };
    let requests = build_npi_requests(category, area, NPI_MAX_REQUESTS);
    if requests.is_empty() {
        return Ok(vec![]);
    }
    let answers = join_all(requests.iter().map(|(url, _, _)| async move {
        let o = SafeOpts { accept: Some("application/json".into()), timeout_ms: NPI_TIMEOUT_MS, max_bytes: 3_000_000, trusted: true, ..Default::default() };
        let res = safe_fetch(&*ctx.http, url, &o).await?;
        if res.status != 200 {
            return Err(format!("NPI registry returned {}", res.status));
        }
        parse_npi_response(&res.body, Some(kind.2))
    }))
    .await;
    if answers.iter().all(Result::is_err) {
        return Err(answers.into_iter().next().and_then(Result::err).unwrap_or_else(|| "NPI registry failed".into()));
    }
    let cities = us_localities(area);
    let mut by_city: Vec<Vec<Value>> = cities.iter().map(|_| Vec::new()).collect();
    let mut seen = std::collections::HashSet::new();
    for (i, a) in answers.into_iter().enumerate() {
        let Ok(list) = a else { continue };
        let at = cities.iter().position(|c| c.name == requests[i].1.name).unwrap_or(0);
        for c in list {
            let id = c["source"]["id"].as_str().or_else(|| c["name"].as_str()).unwrap_or("").to_string();
            if !seen.insert(id) {
                continue;
            }
            by_city[at].push(c);
        }
    }
    Ok(take_turns(&by_city, limit))
}

/// Lists take turns until the limit (searchNpi's and searchLicences' last step).
fn take_turns(lists: &[Vec<Value>], limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut i = 0;
    while out.len() < limit && lists.iter().any(|l| l.len() > i) {
        for l in lists {
            if let Some(c) = l.get(i) {
                if out.len() < limit {
                    out.push(c.clone());
                }
            }
        }
        i += 1;
    }
    out
}

// ------------------------------------------------------------------------------------------------ city licences

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Portal {
    Socrata { domain: &'static str, dataset: &'static str },
    ArcGis { layer_url: &'static str },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum IssuedFormat {
    Timestamp,
    Yyyymmdd,
    EsriDate,
}

#[derive(Debug, Clone, Default)]
pub struct LicenceColumns {
    pub id: Vec<&'static str>,
    pub trade_name: Option<&'static str>,
    pub legal_name: Option<&'static str>,
    pub address: Vec<&'static str>,
    pub city: Option<&'static str>,
    pub postcode: Option<&'static str>,
    pub phone: Option<&'static str>,
    pub category: Option<&'static str>,
    pub naics: Option<&'static str>,
    pub issued: &'static str,
    pub lat: Option<&'static str>,
    pub lon: Option<&'static str>,
    pub point: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub struct LicenceCity {
    pub id: String,
    pub city: String,
    pub state: &'static str,
    pub aliases: Vec<&'static str>,
    pub portal: Portal,
    pub columns: LicenceColumns,
    pub where_: String,
    pub issued_format: IssuedFormat,
    pub text_columns: Vec<&'static str>,
    pub naics_number: bool,
    pub only_kinds: Option<Vec<&'static str>>,
    pub kind_words: Vec<(&'static str, Vec<&'static str>)>,
    pub dataset_url: &'static str,
    pub licence: &'static str,
    pub attribution: String,
}

const CHICAGO_DISCLAIMER: &str = "This site provides applications using data that has been modified for use from its original source, www.cityofchicago.org, the official website of the City of Chicago. The City of Chicago makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.";

fn texas_city(id: &str, city: &str) -> LicenceCity {
    LicenceCity {
        id: id.into(),
        city: city.into(),
        state: "TX",
        aliases: vec![],
        portal: Portal::Socrata { domain: "data.texas.gov", dataset: "jrea-zgmq" },
        columns: LicenceColumns {
            id: vec!["taxpayer_number", "outlet_number"],
            trade_name: Some("outlet_name"),
            address: vec!["outlet_address"],
            city: Some("outlet_city"),
            postcode: Some("outlet_zip_code"),
            naics: Some("outlet_naics_code"),
            issued: "outlet_permit_issue_date",
            ..Default::default()
        },
        where_: format!(
            "outlet_city = '{}' AND outlet_inside_outside_city_limits_indicator = 'Y' AND (starts_with(taxpayer_organization_type, 'C') OR taxpayer_organization_type IN ('PB', 'PF', 'PL'))",
            city.to_uppercase()
        ),
        issued_format: IssuedFormat::Timestamp,
        text_columns: vec![],
        naics_number: true,
        only_kinds: None,
        kind_words: vec![],
        dataset_url: "https://data.texas.gov/d/jrea-zgmq",
        licence: "Public Domain",
        attribution: "Newly permitted Texas businesses from the Texas Comptroller of Public Accounts, Active Sales Tax Permit Holders (data.texas.gov), public domain.".into(),
    }
}

/// licences.ts LICENCE_CITIES, in its order.
pub fn licence_cities() -> &'static [LicenceCity] {
    static CITIES: std::sync::OnceLock<Vec<LicenceCity>> = std::sync::OnceLock::new();
    CITIES.get_or_init(|| {
        vec![
            texas_city("austin", "Austin"),
            texas_city("dallas", "Dallas"),
            texas_city("houston", "Houston"),
            texas_city("san-antonio", "San Antonio"),
            LicenceCity {
                id: "chicago".into(),
                city: "Chicago".into(),
                state: "IL",
                aliases: vec![],
                portal: Portal::Socrata { domain: "data.cityofchicago.org", dataset: "uupf-x98q" },
                columns: LicenceColumns {
                    id: vec!["license_id"],
                    trade_name: Some("doing_business_as_name"),
                    legal_name: Some("legal_name"),
                    address: vec!["address"],
                    city: Some("city"),
                    postcode: Some("zip_code"),
                    category: Some("business_activity"),
                    issued: "date_issued",
                    lat: Some("latitude"),
                    lon: Some("longitude"),
                    ..Default::default()
                },
                where_: "application_type = 'ISSUE' AND license_status = 'AAI' AND city = 'CHICAGO'".into(),
                issued_format: IssuedFormat::Timestamp,
                text_columns: vec!["business_activity", "license_description"],
                naics_number: false,
                only_kinds: None,
                kind_words: vec![],
                dataset_url: "https://data.cityofchicago.org/d/uupf-x98q",
                licence: "City of Chicago Data Portal Terms of Use",
                attribution: format!("New business licences in Chicago from the City of Chicago Data Portal (Business Licenses - Current Active). {CHICAGO_DISCLAIMER}"),
            },
            LicenceCity {
                id: "los-angeles".into(),
                city: "Los Angeles".into(),
                state: "CA",
                aliases: vec![],
                portal: Portal::Socrata { domain: "data.lacity.org", dataset: "6rrh-rzua" },
                columns: LicenceColumns {
                    id: vec!["location_account"],
                    trade_name: Some("dba_name"),
                    legal_name: Some("business_name"),
                    address: vec!["street_address"],
                    city: Some("city"),
                    postcode: Some("zip_code"),
                    category: Some("primary_naics_description"),
                    naics: Some("naics"),
                    issued: "location_start_date",
                    point: Some("location_1"),
                    ..Default::default()
                },
                where_: "location_end_date IS NULL AND council_district != '0'".into(),
                issued_format: IssuedFormat::Timestamp,
                text_columns: vec!["primary_naics_description"],
                naics_number: false,
                only_kinds: None,
                kind_words: vec![],
                dataset_url: "https://data.lacity.org/d/6rrh-rzua",
                licence: "CC0 1.0",
                attribution: "Newly registered businesses in Los Angeles from the City of Los Angeles Office of Finance, Listing of Active Businesses (data.lacity.org), CC0 1.0.".into(),
            },
            LicenceCity {
                id: "san-francisco".into(),
                city: "San Francisco".into(),
                state: "CA",
                aliases: vec![],
                portal: Portal::Socrata { domain: "data.sf.gov", dataset: "g8m3-pdis" },
                columns: LicenceColumns {
                    id: vec!["uniqueid"],
                    trade_name: Some("dba_name"),
                    legal_name: Some("ownership_name"),
                    address: vec!["full_business_address"],
                    city: Some("city"),
                    postcode: Some("business_zip"),
                    naics: Some("self_reported_naics_code"),
                    issued: "location_start_date",
                    point: Some("location"),
                    ..Default::default()
                },
                where_: "location_end_date IS NULL AND dba_end_date IS NULL AND administratively_closed IS NULL AND city = 'San Francisco'".into(),
                issued_format: IssuedFormat::Timestamp,
                text_columns: vec![],
                naics_number: false,
                only_kinds: None,
                kind_words: vec![],
                dataset_url: "https://data.sf.gov/d/g8m3-pdis",
                licence: "ODC Public Domain Dedication and License (PDDL)",
                attribution: "Newly registered businesses in San Francisco from the City and County of San Francisco, Registered Business Locations (data.sf.gov), ODC PDDL.".into(),
            },
            LicenceCity {
                id: "seattle".into(),
                city: "Seattle".into(),
                state: "WA",
                aliases: vec![],
                portal: Portal::Socrata { domain: "data.seattle.gov", dataset: "wnbq-64tb" },
                columns: LicenceColumns {
                    id: vec!["city_account_number"],
                    trade_name: Some("trade_name"),
                    legal_name: Some("business_legal_name"),
                    address: vec!["street_address"],
                    city: Some("city"),
                    postcode: Some("zip"),
                    phone: Some("business_phone"),
                    category: Some("naics_description"),
                    naics: Some("naics_code"),
                    issued: "license_start_date",
                    ..Default::default()
                },
                where_: "city = 'SEATTLE' AND ownership_type != 'Sole proprietorship'".into(),
                issued_format: IssuedFormat::Yyyymmdd,
                text_columns: vec!["naics_description"],
                naics_number: false,
                only_kinds: None,
                kind_words: vec![],
                dataset_url: "https://data.seattle.gov/d/wnbq-64tb",
                licence: "Public Domain",
                attribution: "Newly licensed businesses in Seattle from the City of Seattle Department of Finance and Administrative Services, Active Business License Tax Certificate (data.seattle.gov), public domain.".into(),
            },
            LicenceCity {
                id: "new-york".into(),
                city: "New York".into(),
                state: "NY",
                aliases: vec!["Manhattan", "Brooklyn", "Queens", "Bronx", "The Bronx", "Staten Island", "New York City"],
                portal: Portal::Socrata { domain: "data.cityofnewyork.us", dataset: "w7w3-xahh" },
                columns: LicenceColumns {
                    id: vec!["license_nbr"],
                    trade_name: Some("dba_trade_name"),
                    legal_name: Some("business_name"),
                    address: vec!["address_building", "address_street_name"],
                    city: Some("address_city"),
                    postcode: Some("address_zip"),
                    phone: Some("contact_phone"),
                    category: Some("business_category"),
                    issued: "license_creation_date",
                    lat: Some("latitude"),
                    lon: Some("longitude"),
                    ..Default::default()
                },
                where_: "license_type = 'Premises' AND license_status = 'Active' AND address_borough IN ('Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island')".into(),
                issued_format: IssuedFormat::Timestamp,
                text_columns: vec!["business_category"],
                naics_number: false,
                only_kinds: Some(vec!["contractor", "builder", "electronics store", "hotel", "car wash", "recruitment", "tobacco shop", "pawnbroker", "self storage", "laundry", "dry cleaner", "car dealer"]),
                kind_words: vec![],
                dataset_url: "https://data.cityofnewyork.us/d/w7w3-xahh",
                licence: "none stated on the dataset; NYC Open Data terms of use",
                attribution: "Newly licensed businesses in New York City from the Department of Consumer and Worker Protection, Issued Licenses, via NYC Open Data (no licence is stated on the dataset).".into(),
            },
            LicenceCity {
                id: "denver".into(),
                city: "Denver".into(),
                state: "CO",
                aliases: vec![],
                portal: Portal::ArcGis { layer_url: "https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_active_business_licenses/FeatureServer/42" },
                columns: LicenceColumns {
                    id: vec!["BFN"],
                    trade_name: Some("TRADE_NAME"),
                    legal_name: Some("ENTITY_NAME"),
                    address: vec!["ADDRESS"],
                    postcode: Some("ZIP"),
                    category: Some("LICENSE_TYPE"),
                    issued: "Application_Date",
                    ..Default::default()
                },
                where_: "LICENSE_STATUS = 'License Issued - Active' AND LICENSE_TYPE NOT IN ('Residential Rental Property', 'Short Term Rental')".into(),
                issued_format: IssuedFormat::EsriDate,
                text_columns: vec!["LICENSE_TYPE"],
                naics_number: false,
                only_kinds: None,
                kind_words: vec![
                    ("restaurant", vec!["RETAIL FOOD"]),
                    ("cafe", vec!["RETAIL FOOD"]),
                    ("coffee", vec!["RETAIL FOOD"]),
                    ("bakery", vec!["RETAIL FOOD"]),
                    ("bar", vec!["LIQUOR"]),
                    ("pub", vec!["LIQUOR"]),
                    ("spa", vec!["MASSAGE"]),
                    ("massage", vec!["MASSAGE"]),
                    ("car repair", vec!["REPAIR OF MOTOR"]),
                    ("mechanic", vec!["REPAIR OF MOTOR"]),
                    ("garage", vec!["REPAIR OF MOTOR"]),
                    ("dry cleaner", vec!["DRY CLEANING"]),
                    ("laundry", vec!["DRY CLEANING"]),
                    ("hotel", vec!["LODGING"]),
                    ("guest house", vec!["LODGING"]),
                    ("tattoo", vec!["BODY ART"]),
                    ("dog groomer", vec!["KENNEL"]),
                    ("pet shop", vec!["KENNEL"]),
                ],
                dataset_url: "https://www.arcgis.com/home/item.html?id=5793f5349ad448b3b916a555b8f77ddf",
                licence: "City and County of Denver use constraints (data provided as is)",
                attribution: "Newly licensed businesses in Denver from the City and County of Denver, Active Business Licenses (Denver Open Data), provided as is under its use constraints.".into(),
            },
        ]
    })
}

type LicenceKind = (&'static str, &'static [&'static str], &'static [&'static str]);

const LICENCE_KINDS: &[LicenceKind] = &[
    ("restaurant", &["722511", "722513", "722514"], &["RESTAURANT", "DINING", "FOOD PREPARED", "EATING PLACE"]),
    ("cafe", &["722515"], &["COFFEE", "CAFE"]),
    ("coffee", &["722515"], &["COFFEE", "CAFE"]),
    ("bar", &["722410"], &["TAVERN", "DRINKING PLACE", "BREWPUB"]),
    ("pub", &["722410"], &["TAVERN", "DRINKING PLACE", "BREWPUB"]),
    ("bakery", &["311811", "445291"], &["BAKER"]),
    ("butcher", &["445240", "445210"], &["MEAT MARKET", "MEAT RETAIL", "BUTCHER"]),
    ("florist", &["459310", "453110"], &["FLORIST"]),
    ("salon", &["812111", "812112", "812113"], &["HAIR", "BARBER", "BEAUTY SALON", "NAIL SALON"]),
    ("hairdresser", &["812112"], &["HAIR"]),
    ("barber", &["812111"], &["BARBER", "HAIR"]),
    ("beauty salon", &["812112", "812113"], &["BEAUTY SALON", "SKIN CARE", "NAIL"]),
    ("nail salon", &["812113"], &["NAIL"]),
    ("spa", &["812199"], &["MASSAGE", "DAY SPA"]),
    ("massage", &["812199"], &["MASSAGE"]),
    ("tattoo", &["812199"], &["TATTOO", "BODY ART"]),
    ("gym", &["713940"], &["FITNESS", "GYM"]),
    ("fitness centre", &["713940"], &["FITNESS", "GYM"]),
    ("yoga studio", &["713940", "611699"], &["YOGA"]),
    ("dentist", &["621210"], &["DENTIST", "DENTAL"]),
    ("doctor", &["621111"], &["PHYSICIAN"]),
    ("gp", &["621111"], &["PHYSICIAN"]),
    ("clinic", &["6214", "621111"], &["CLINIC", "OUTPATIENT"]),
    ("pharmacy", &["456110", "446110"], &["PHARMAC", "DRUG STORE"]),
    ("chemist", &["456110", "446110"], &["PHARMAC", "DRUG STORE"]),
    ("physiotherapist", &["621340"], &["PHYSICAL THERAP"]),
    ("physio", &["621340"], &["PHYSICAL THERAP"]),
    ("chiropractor", &["621310"], &["CHIROPRACT"]),
    ("optician", &["621320", "456130", "446130"], &["OPTOMETR", "OPTICAL"]),
    ("vet", &["541940"], &["VETERINAR"]),
    ("veterinary", &["541940"], &["VETERINAR"]),
    ("plumber", &["238220"], &["PLUMB"]),
    ("electrician", &["238210"], &["ELECTRICAL CONTRACTOR"]),
    ("carpenter", &["238350", "238130"], &["CARPENT", "FINISH CARPENTRY"]),
    ("builder", &["236115", "236116", "236118", "236220"], &["HOME IMPROVEMENT", "CONSTRUCTION", "GENERAL CONTRACTOR"]),
    ("contractor", &["236115", "236116", "236118", "236220", "2381", "2382", "2383"], &["HOME IMPROVEMENT", "CONTRACTOR"]),
    ("roofer", &["238160"], &["ROOFING"]),
    ("painter", &["238320"], &["PAINTING"]),
    ("locksmith", &["561622"], &["LOCKSMITH"]),
    ("gardener", &["561730"], &["LANDSCAP"]),
    ("landscaper", &["561730"], &["LANDSCAP"]),
    ("cleaner", &["561720"], &["JANITORIAL", "CLEANING SERVICE"]),
    ("accountant", &["541211", "541213", "541219"], &["ACCOUNTING", "BOOKKEEPING", "TAX PREPARATION"]),
    ("tax advisor", &["541213"], &["TAX PREPARATION"]),
    ("lawyer", &["541110"], &["LAWYER", "LEGAL SERVICES"]),
    ("solicitor", &["541110"], &["LAWYER", "LEGAL SERVICES"]),
    ("attorney", &["541110"], &["LAWYER", "LEGAL SERVICES"]),
    ("estate agent", &["531210"], &["REAL ESTATE AGENT", "REAL ESTATE BROKER"]),
    ("realtor", &["531210"], &["REAL ESTATE AGENT", "REAL ESTATE BROKER"]),
    ("real estate", &["531210"], &["REAL ESTATE AGENT", "REAL ESTATE BROKER"]),
    ("insurance", &["524210"], &["INSURANCE AGENC", "INSURANCE BROKER"]),
    ("insurance broker", &["524210"], &["INSURANCE AGENC", "INSURANCE BROKER"]),
    ("financial advisor", &["523930", "523940"], &["INVESTMENT ADVICE", "FINANCIAL PLANNING"]),
    ("architect", &["541310"], &["ARCHITECT"]),
    ("software", &["541511", "541512", "513210", "511210"], &["SOFTWARE", "COMPUTER SYSTEMS DESIGN", "COMPUTER PROGRAMMING"]),
    ("marketing agency", &["541810", "541613", "541820", "541830", "541850", "541860", "541870", "541890"], &["ADVERTISING", "MARKETING CONSULTING"]),
    ("consultancy", &["54161"], &["MANAGEMENT CONSULTING"]),
    ("recruitment", &["5613"], &["EMPLOYMENT AGENC", "EMPLOYMENT PLACEMENT", "STAFFING"]),
    ("logistics", &["4885", "4931", "484"], &["FREIGHT", "TRUCKING", "WAREHOUS"]),
    ("travel agent", &["561510"], &["TRAVEL AGENC"]),
    ("car repair", &["8111"], &["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"]),
    ("mechanic", &["8111"], &["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"]),
    ("garage", &["8111"], &["AUTOMOTIVE REPAIR", "AUTO REPAIR", "REPAIR OF MOTOR", "MOTOR VEHICLE REPAIR"]),
    ("car wash", &["811192"], &["CAR WASH"]),
    ("car dealer", &["441110", "441120"], &["AUTOMOBILE DEALER", "CAR DEALER", "SECONDHAND DEALER - AUTO"]),
    ("bicycle shop", &["459110", "451110"], &["BICYCLE"]),
    ("hardware store", &["444140", "444130"], &["HARDWARE"]),
    ("pet shop", &["459910", "453910"], &["PET AND PET SUPPLIES", "PET STORE", "ANIMAL CARE"]),
    ("dog groomer", &["812910"], &["PET CARE", "GROOMING", "ANIMAL CARE"]),
    ("jeweller", &["458310", "448310"], &["JEWEL"]),
    ("jeweler", &["458310", "448310"], &["JEWEL"]),
    ("clothes shop", &["4581", "4481"], &["CLOTHING"]),
    ("bookshop", &["459210", "451211"], &["BOOK STORE", "BOOK RETAIL"]),
    ("electronics store", &["449210", "443142"], &["ELECTRONIC"]),
    ("tobacco shop", &["459991", "453991"], &["TOBACCO", "CIGARETTE"]),
    ("pawnbroker", &["522298"], &["PAWN"]),
    ("self storage", &["531130"], &["STORAGE"]),
    ("hotel", &["721110"], &["HOTEL", "LODGING"]),
    ("guest house", &["721191"], &["BED AND BREAKFAST", "LODGING"]),
    ("childcare", &["624410"], &["CHILD DAY CARE", "CHILDREN'S SERVICES", "CHILD CARE"]),
    ("nursery", &["624410"], &["CHILD DAY CARE", "CHILDREN'S SERVICES", "CHILD CARE"]),
    ("driving school", &["611692"], &["DRIVING SCHOOL", "AUTOMOBILE DRIVING"]),
    ("language school", &["611630"], &["LANGUAGE SCHOOL"]),
    ("photographer", &["541921", "541922"], &["PHOTOGRAPH"]),
    ("printer", &["323111", "323113"], &["PRINTING"]),
    ("tailor", &["811490", "315210"], &["TAILOR", "ALTERATION"]),
    ("dry cleaner", &["8123"], &["DRY CLEAN", "LAUNDR"]),
    ("laundry", &["8123"], &["LAUNDR", "DRY CLEAN"]),
];

const EXTRA_ALIASES: &[(&str, &str)] = &[
    ("general contractor", "contractor"), ("home improvement", "contractor"), ("home improvement contractor", "contractor"), ("construction company", "builder"), ("construction", "builder"),
    ("landscaping", "landscaper"), ("cleaning company", "cleaner"), ("cleaning service", "cleaner"), ("janitorial", "cleaner"), ("massage therapist", "massage"), ("massage parlour", "massage"),
    ("massage parlor", "massage"), ("tattoo studio", "tattoo"), ("tattoo parlour", "tattoo"), ("tattoo parlor", "tattoo"), ("auto repair", "car repair"), ("auto shop", "car repair"), ("body shop", "car repair"),
    ("electronics shop", "electronics store"), ("electronics", "electronics store"), ("tobacco store", "tobacco shop"), ("vape shop", "tobacco shop"), ("smoke shop", "tobacco shop"), ("pawn shop", "pawnbroker"),
    ("storage", "self storage"), ("storage facility", "self storage"), ("day care", "childcare"), ("daycare", "childcare"), ("bed and breakfast", "guest house"), ("motel", "hotel"), ("dry cleaning", "dry cleaner"),
    ("laundromat", "laundry"), ("food truck", "restaurant"), ("takeaway", "restaurant"), ("fast food", "restaurant"), ("brewery", "bar"), ("wine bar", "bar"), ("cocktail bar", "bar"),
];

fn kind_of(key: &str) -> Option<&'static LicenceKind> {
    LICENCE_KINDS.iter().find(|k| k.0 == key)
}

fn lnorm(s: &str) -> String {
    let s = js::replace_all(ejs!(r"[_-]+"), &s.to_lowercase(), " ");
    let s = js::replace_all(ejs!(r"[^a-z0-9& ]+"), &s, " ");
    js::trim(&js::collapse_spaces(&s)).to_string()
}

/// `licenceKindKey(category)`.
pub fn licence_kind_key(category: &str) -> Option<&'static str> {
    if let Some(k) = category_key(category).and_then(kind_of) {
        return Some(k.0);
    }
    let tail = |s: &str| js::replace_all(ejs!(r"\s+(company|companies|business|businesses|firm|firms|services?)$"), s, "");
    for k in tries(&lnorm(category), tail) {
        let key = EXTRA_ALIASES.iter().find(|(a, _)| *a == k).map(|(_, v)| *v).unwrap_or(k.as_str());
        if let Some(kind) = kind_of(key) {
            return Some(kind.0);
        }
    }
    None
}

/// How a city's dataset is searched: (NAICS prefixes, words).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LicenceMatch {
    pub naics: Option<Vec<String>>,
    pub words: Option<Vec<String>>,
}

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// `licenceMatchFor(city, category)`.
pub fn licence_match_for(city: &LicenceCity, category: &str) -> Option<LicenceMatch> {
    let key = licence_kind_key(category);
    if let Some(only) = &city.only_kinds {
        if !key.is_some_and(|k| only.contains(&k)) {
            return None;
        }
    }
    let kind = key.and_then(kind_of);
    let words: Option<Vec<String>> = key.and_then(|k| city.kind_words.iter().find(|(n, _)| *n == k).map(|(_, w)| strings(w))).or_else(|| kind.map(|k| strings(k.2)));
    if city.columns.naics.is_some() {
        if let Some(k) = kind.filter(|k| !k.1.is_empty()) {
            return Some(LicenceMatch { naics: Some(strings(k.1)), words: if !city.text_columns.is_empty() { words } else { None } });
        }
    }
    if !city.text_columns.is_empty() {
        if let Some(w) = words.filter(|w| !w.is_empty()) {
            return Some(LicenceMatch { naics: None, words: Some(w) });
        }
    }
    if key.is_none() && !city.text_columns.is_empty() {
        let w = lnorm(category);
        if js::test(ejs!(r"^[a-z][a-z ]{3,29}$"), &w) {
            return Some(LicenceMatch { naics: None, words: Some(vec![w.to_uppercase()]) });
        }
    }
    None
}

/// `licenceCitiesFor(area)`: (city, the locality it matched).
pub fn licence_cities_for<'a>(area: &SearchArea, cities: &'a [LicenceCity]) -> Vec<(&'a LicenceCity, UsLocality)> {
    let mut out: Vec<(&LicenceCity, UsLocality)> = Vec::new();
    for l in us_localities(area) {
        let hit = cities.iter().find(|c| c.state == l.state && std::iter::once(c.city.as_str()).chain(c.aliases.iter().copied()).any(|n| lnorm(n) == lnorm(&l.name) || lnorm(n) == lnorm(&l.city)));
        if let Some(h) = hit {
            if !out.iter().any(|(o, _)| o.id == h.id) {
                out.push((h, l));
            }
        }
    }
    out
}

pub const LICENCE_MAX_CITIES: usize = 3;
pub const LICENCE_TIMEOUT_MS: u64 = 15_000;

/// `licenceTargets(category, area)`.
pub fn licence_targets<'a>(category: &str, area: &SearchArea, cities: &'a [LicenceCity]) -> Vec<&'a LicenceCity> {
    licence_cities_for(area, cities).into_iter().map(|(c, _)| c).filter(|c| licence_match_for(c, category).is_some()).take(LICENCE_MAX_CITIES).collect()
}

/// `licenceApplies(category, area)`.
pub fn licence_applies(category: &str, area: &SearchArea) -> bool {
    !licence_targets(category, area, licence_cities()).is_empty()
}

fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn naics_range(prefix: &str) -> (i64, i64) {
    let p: String = prefix.chars().filter(|c| c.is_ascii_digit()).take(6).collect();
    let scale = 10_i64.pow(6 - p.len() as u32);
    let n: i64 = p.parse().unwrap_or(0);
    (n * scale, (n + 1) * scale - 1)
}

fn match_clause(city: &LicenceCity, m: &LicenceMatch) -> String {
    let mut parts = Vec::new();
    let arcgis = matches!(city.portal, Portal::ArcGis { .. });
    if let (Some(col), Some(naics)) = (city.columns.naics, &m.naics) {
        for code in naics {
            if city.naics_number {
                let (lo, hi) = naics_range(code);
                parts.push(format!("{col} between {lo} and {hi}"));
            } else if arcgis {
                parts.push(format!("{col} LIKE {}", quote(&format!("{code}%"))));
            } else {
                parts.push(format!("starts_with({col}, {})", quote(code)));
            }
        }
    }
    for w in m.words.iter().flatten() {
        for col in &city.text_columns {
            parts.push(format!("{}({col}) like {}", if arcgis { "UPPER" } else { "upper" }, quote(&format!("%{}%", w.to_uppercase()))));
        }
    }
    parts.join(" OR ")
}

fn not_future(city: &LicenceCity, today: &str) -> String {
    let col = city.columns.issued;
    match city.issued_format {
        IssuedFormat::Yyyymmdd => format!("{col} <= {}", quote(&today.replace('-', ""))),
        IssuedFormat::EsriDate => format!("{col} <= DATE {}", quote(today)),
        IssuedFormat::Timestamp => format!("{col} <= {}", quote(&format!("{today}T23:59:59"))),
    }
}

fn selected_columns(c: &LicenceColumns) -> Vec<&'static str> {
    let mut cols: Vec<&'static str> = c.id.clone();
    cols.extend([c.trade_name, c.legal_name].into_iter().flatten());
    cols.extend(c.address.iter().copied());
    cols.extend([c.city, c.postcode, c.phone, c.category, c.naics, Some(c.issued), c.lat, c.lon, c.point].into_iter().flatten());
    let mut out: Vec<&'static str> = Vec::new();
    for x in cols {
        if !x.is_empty() && !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// `buildLicenceQuery(city, category, limit, today, appToken)`: (url, the app token header when given).
pub fn build_licence_query(city: &LicenceCity, category: &str, limit: usize, today: &str, app_token: Option<&str>) -> Option<(String, Option<(String, String)>)> {
    let m = licence_match_for(city, category)?;
    let clause = match_clause(city, &m);
    if clause.is_empty() {
        return None;
    }
    let where_ = format!("({}) AND ({clause}) AND {}", city.where_, not_future(city, today));
    let n = limit.clamp(1, 200).to_string();
    let cols = selected_columns(&city.columns).join(",");
    let order = format!("{} DESC", city.columns.issued);
    match city.portal {
        Portal::Socrata { domain, dataset } => {
            let mut u = url::Url::parse(&format!("https://{domain}/resource/{dataset}.json")).ok()?;
            u.query_pairs_mut().append_pair("$select", &cols).append_pair("$where", &where_).append_pair("$order", &order).append_pair("$limit", &n);
            Some((u.to_string(), app_token.filter(|t| !t.is_empty()).map(|t| ("X-App-Token".to_string(), t.to_string()))))
        }
        Portal::ArcGis { layer_url } => {
            let mut u = url::Url::parse(&format!("{layer_url}/query")).ok()?;
            u.query_pairs_mut()
                .append_pair("where", &where_)
                .append_pair("outFields", &cols)
                .append_pair("orderByFields", &order)
                .append_pair("resultRecordCount", &n)
                .append_pair("returnGeometry", "false")
                .append_pair("f", "json");
            Some((u.to_string(), None))
        }
    }
}

fn ltext(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()).map(|x| match jn(x) {
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }),
        Value::String(s) => Some(js::trim(s).to_string()).filter(|s| !s.is_empty()),
        _ => None,
    }
}

fn lnum(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        s @ Value::String(t) if !js::trim(t).is_empty() => Some(crate::tasks::js::number(Some(s))).filter(|x| x.is_finite()),
        _ => None,
    }
}

fn coords_of(row: &Map<String, Value>, c: &LicenceColumns) -> (Option<f64>, Option<f64>) {
    let (mut lat, mut lon) = (None, None);
    if let (Some(a), Some(o)) = (c.lat, c.lon) {
        lat = lnum(row.get(a));
        lon = lnum(row.get(o));
    } else if let Some(p) = c.point {
        if let Some(p) = row.get(p).filter(|p| !p.is_null()) {
            if let Some(coords) = p.get("coordinates").and_then(Value::as_array) {
                lon = lnum(coords.first());
                lat = lnum(coords.get(1));
            } else {
                lat = lnum(p.get("latitude"));
                lon = lnum(p.get("longitude"));
            }
        }
    }
    match (lat, lon) {
        (Some(a), Some(o)) if a.abs() <= 90.0 && o.abs() <= 180.0 && !(a == 0.0 && o == 0.0) => (Some(a), Some(o)),
        _ => (None, None),
    }
}

fn issued_of(v: Option<&Value>, f: IssuedFormat) -> Option<String> {
    match f {
        IssuedFormat::EsriDate => lnum(v).map(|n| iso(n)[..10].to_string()),
        IssuedFormat::Yyyymmdd => ltext(v).filter(|s| js::test(ejs!(r"^\d{8}$"), s)).map(|s| format!("{}-{}-{}", &s[..4], &s[4..6], &s[6..8])),
        IssuedFormat::Timestamp => ltext(v).filter(|s| js::test(ejs!(r"^\d{4}-\d{2}-\d{2}"), s)).map(|s| s[..10].to_string()),
    }
}

/// `licenceRowToCompany(city, row, category, words)`.
pub fn licence_row_to_company(city: &LicenceCity, row: &Map<String, Value>, category: &str, words: &[String]) -> Option<Value> {
    let c = &city.columns;
    let get = |k: Option<&str>| k.and_then(|k| ltext(row.get(k)));
    let id = c.id.iter().filter_map(|k| ltext(row.get(*k))).collect::<Vec<_>>().join("-");
    if id.is_empty() {
        return None;
    }
    let name = business_name(get(c.trade_name).as_deref(), get(c.legal_name).as_deref())?;
    let street = js::trim(&js::collapse_spaces(&c.address.iter().filter_map(|k| ltext(row.get(*k))).collect::<Vec<_>>().join(" "))).to_string();
    if residential_address(Some(&street)) {
        return None;
    }
    let town = get(c.city).map(|t| tidy_name(&t)).unwrap_or_else(|| city.city.clone());
    let postcode = c.postcode.and_then(|k| zip5(ltext(row.get(k)).as_deref()));
    let (lat, lon) = coords_of(row, c);
    let cat_text = get(c.category).unwrap_or_default();
    let parts: Vec<String> = ejs!(r"\s+\|\s+").split(&cat_text).filter_map(Result::ok).filter(|p| !p.is_empty()).map(str::to_string).collect();
    let lowered = js::trim(category).to_lowercase();
    let shown = parts
        .iter()
        .find(|p| words.iter().any(|w| p.to_uppercase().contains(&w.to_uppercase())))
        .cloned()
        .or_else(|| parts.first().cloned())
        .or_else(|| (!lowered.is_empty()).then_some(lowered));
    let state_zip = [Some(city.state.to_string()), postcode.clone()].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    let address = [(!street.is_empty()).then(|| tidy_name(&street)), Some(town.clone()), Some(state_zip)].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    Some(json!({
        "name": name, "website": null, "domain": null, "phone": c.phone.and_then(|k| us_phone(ltext(row.get(k)).as_deref())), "email": null,
        "address": if address.is_empty() { Value::Null } else { json!(address) },
        "city": town, "postcode": postcode, "country": "US", "lat": lat.map(jn), "lon": lon.map(jn),
        "category": shown.map(|s| crate::tasks::intel::cut(&tidy_name(&s), 80)),
        "source": { "kind": "licence", "id": crate::tasks::intel::cut(&format!("{}/{id}", city.id), 120), "url": city.dataset_url, "issued": issued_of(row.get(c.issued), city.issued_format) },
    }))
}

/// `parseLicenceResponse(city, body, category)`.
pub fn parse_licence_response(city: &LicenceCity, body: &str, category: &str) -> Result<Vec<Value>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let rows: Vec<Map<String, Value>> = match city.portal {
        Portal::Socrata { .. } => {
            let Some(a) = v.as_array() else { return Err(format!("{} licences: {}", city.city, v["message"].as_str().unwrap_or("unexpected answer"))) };
            a.iter().map(|r| r.as_object().cloned().unwrap_or_default()).collect()
        }
        Portal::ArcGis { .. } => {
            let feats = v.get("features").and_then(Value::as_array);
            if !v.get("error").is_none_or(Value::is_null) || feats.is_none() {
                return Err(format!("{} licences: {}", city.city, v["error"]["message"].as_str().unwrap_or("unexpected answer")));
            }
            feats.into_iter().flatten().map(|f| f.get("attributes").and_then(Value::as_object).cloned().unwrap_or_default()).collect()
        }
    };
    let words = licence_match_for(city, category).and_then(|m| m.words).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for r in &rows {
        let Some(co) = licence_row_to_company(city, r, category, &words) else { continue };
        let key = format!("{}|{}", co["name"].as_str().unwrap_or("").to_lowercase(), co["address"].as_str().unwrap_or(""));
        if seen.insert(key) {
            out.push(co);
        }
    }
    Ok(out)
}

/// `searchLicences(category, area, limit, { socrataAppToken, now })` -> `{ companies, attributions }`.
pub async fn search_licences(ctx: &SourceCtx, category: &str, area: &SearchArea, limit: usize, app_token: Option<&str>) -> Result<(Vec<Value>, Vec<String>), String> {
    let targets = licence_targets(category, area, licence_cities());
    if targets.is_empty() {
        return Ok((vec![], vec![]));
    }
    let today = iso((ctx.now)())[..10].to_string();
    let per_city = limit.div_ceil(targets.len()) + 10;
    let answers = join_all(targets.iter().map(|city| {
        let today = today.clone();
        async move {
            let Some((url, header)) = build_licence_query(city, category, per_city, &today, app_token) else { return Ok(vec![]) };
            let o = SafeOpts { accept: Some("application/json".into()), timeout_ms: LICENCE_TIMEOUT_MS, max_bytes: 3_000_000, trusted: true, headers: header.into_iter().collect(), ..Default::default() };
            let res = safe_fetch(&*ctx.http, &url, &o).await?;
            if res.status != 200 {
                return Err(format!("{} licences returned {}", city.city, res.status));
            }
            parse_licence_response(city, &res.body, category)
        }
    }))
    .await;
    if answers.iter().all(Result::is_err) {
        return Err(answers.into_iter().next().and_then(Result::err).unwrap_or_else(|| "Licence data failed".into()));
    }
    let lists: Vec<Vec<Value>> = answers.into_iter().map(|a| a.unwrap_or_default()).collect();
    let mut attributions: Vec<String> = Vec::new();
    for (i, c) in targets.iter().enumerate() {
        if !lists[i].is_empty() && !attributions.contains(&c.attribution) {
            attributions.push(c.attribution.clone());
        }
    }
    Ok((take_turns(&lists, limit), attributions))
}

/// `isLicenceDatasetUrl(url)`.
pub fn is_licence_dataset_url(url: &str) -> bool {
    licence_cities().iter().any(|c| c.dataset_url == url)
}

/// A city's JSON for the parity fixture (by id).
pub fn licence_city(id: &str) -> Option<&'static LicenceCity> {
    licence_cities().iter().find(|c| c.id == id)
}

/// `{ naics?, words? }` as JSON.
pub fn match_json(m: &Option<LicenceMatch>) -> Value {
    match m {
        None => Value::Null,
        Some(m) => {
            let mut v = json!({});
            if let Some(n) = &m.naics {
                v["naics"] = json!(n);
            }
            if let Some(w) = &m.words {
                v["words"] = json!(w);
            }
            v
        }
    }
}
