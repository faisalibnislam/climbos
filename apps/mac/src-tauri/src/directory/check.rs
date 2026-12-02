//! CLIMBOS_DIRECTORY_CHECK=<csv file> (src/engine/directory/check.ts): at launch, imports the file into the Directory,
//! searches it (filters, facets, keywords through the search index) and writes what happened to
//! <data dir>/directory-check.json. For release launch checks on a scratch data folder: it runs the real path.
//!
//! The RPCs it calls (climbos_directory_preview, climbos_directory_import_local, climbos_directory_search) are given by
//! the caller (`call`), so the check goes through whatever answers them in the app; the import runs on the job runner.
//!
//! Also here: guess_directory_mapping(), the first guess at what each column of a file is (packages/leads
//! directory.ts), which the check and the tests use.

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::local::text;
use super::pg::Pg;
use super::types::iso_now;
use crate::db::Role;

/// packages/leads directory.ts DIRECTORY_FIELDS with their ALIASES (the import dialog's first guess).
const ALIASES: [(&str, &[&str]); 29] = [
    ("full_name", &["name", "full name", "fullname", "contact", "contact name", "person", "person name"]),
    ("first_name", &["first name", "firstname", "first", "given name", "fname"]),
    ("last_name", &["last name", "lastname", "last", "surname", "family name", "lname"]),
    ("email", &["email", "e mail", "email address", "work email", "business email", "mail", "emails", "professional email"]),
    ("company", &["company", "company name", "organisation", "organization", "employer", "account", "account name", "business", "business name"]),
    ("website", &["website", "company website", "url", "site", "homepage", "web", "company url", "website url"]),
    ("domain", &["domain", "company domain", "email domain", "website domain"]),
    ("title", &["title", "job title", "role", "position", "job", "headline", "designation"]),
    ("phone", &["phone", "phone number", "telephone", "tel", "mobile", "mobile phone", "direct phone", "work phone", "cell", "phone 1"]),
    ("linkedin", &["linkedin", "linkedin url", "linkedin profile", "person linkedin url", "linkedin link", "li url", "profile url"]),
    ("city", &["city", "town", "locality", "person city"]),
    ("state", &["state", "region", "province", "county", "state province", "person state"]),
    ("country", &["country", "country code", "country name", "person country", "nation"]),
    ("postcode", &["postcode", "post code", "postal code", "zip", "zip code", "zipcode", "postal", "person postal code"]),
    ("industry", &["industry", "company industry", "sector", "industries", "vertical"]),
    ("employees", &["employees", "company size", "employee count", "number of employees", "headcount", "num employees", "staff count", "size", "# employees", "employee range"]),
    ("revenue", &["revenue", "annual revenue", "company revenue", "turnover", "sales volume", "revenue range"]),
    ("company_linkedin", &["company linkedin", "company linkedin url", "linkedin company", "company linkedin profile", "organization linkedin url"]),
    ("twitter", &["twitter", "x", "twitter url", "x url", "twitter handle", "twitter profile"]),
    ("facebook", &["facebook", "facebook url", "facebook page", "fb", "facebook profile"]),
    ("instagram", &["instagram", "instagram url", "ig", "instagram handle", "instagram profile"]),
    ("youtube", &["youtube", "youtube url", "youtube channel"]),
    ("tiktok", &["tiktok", "tiktok url", "tik tok", "tiktok handle"]),
    ("seniority", &["seniority", "seniority level", "person seniority", "level", "job level", "management level", "title level"]),
    ("department", &["department", "departments", "function", "functions", "job function", "person functions", "person function", "person department", "departments and functions"]),
    (
        "job_start",
        &[
            "job start date", "job start", "start date", "title start", "title start date", "role start date", "started at", "started on", "start", "position start date",
            "in role since", "person job start date",
        ],
    ),
    (
        "geo",
        &[
            "geo", "geojson", "location geojson", "person location geojson", "geo location", "geolocation", "coordinates", "coords", "lat lng", "lat long", "latlng", "latlong",
            "location coordinates", "geo point", "geopoint",
        ],
    ),
    ("latitude", &["latitude", "lat", "person latitude", "location latitude", "geo lat"]),
    ("longitude", &["longitude", "lng", "lon", "long", "person longitude", "location longitude", "geo lng", "geo lon"]),
];

/// A first guess at what each column is (guessDirectoryMapping): column index -> field, "extra" when unrecognised.
pub fn guess_directory_mapping(headers: &[String]) -> Value {
    let mut out = Map::new();
    let mut used: Vec<&str> = vec![];
    for (i, h) in headers.iter().enumerate() {
        let c = super::promote::clean_header(h);
        let field = ALIASES.iter().find(|(f, a)| !used.contains(f) && a.contains(&c.as_str())).map(|(f, _)| *f);
        out.insert(i.to_string(), json!(field.unwrap_or("extra")));
        if let Some(f) = field {
            used.push(f);
        }
    }
    Value::Object(out)
}

/// Runs the launch check and writes <data dir>/directory-check.json. `call` answers the Directory's RPCs as `admin`.
pub fn run_directory_check(pg: &Pg, file: &str, data_dir: &Path, call: &dyn Fn(&str, Value, &str) -> Result<Value, String>) {
    let mut out = Map::new();
    out.insert("file".into(), json!(file));
    out.insert("started".into(), json!(iso_now()));
    out.insert("duckPid".into(), json!(std::process::id()));
    let res = (|| -> Result<(), String> {
        // The signed-in (or development) Owner, once the launch has set them up.
        let mut admin: Option<String> = None;
        for _ in 0..120 {
            admin = pg.query("select user_id::text as user_id from public.platform_admins order by created_at limit 1", &[]).map_err(|e| e.message)?.first().map(|r| text(&r["user_id"]));
            if admin.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        let admin = admin.ok_or("No platform admin to run the check as.")?;
        let rpc = |name: &str, body: Value| call(name, body, &admin);
        let mut ws = pg.query("select id::text as id from public.workspaces order by created_at limit 1", &[]).map_err(|e| e.message)?.first().map(|r| text(&r["id"]));
        if ws.is_none() {
            let claims = json!({ "sub": admin });
            ws = Some(text(&pg.as_role(Role::Authenticated, &claims, |tx| tx.value("select public.create_workspace('Directory check', 'directory-check')::text as id", &[], "id")).map_err(|e| e.message)?));
        }
        let ws = ws.unwrap_or_default();
        let t0 = Instant::now();
        let pv = rpc("climbos_directory_preview", json!({ "path": file }))?;
        let headers: Vec<String> = pv["headers"].as_array().map(|a| a.iter().map(text).collect()).unwrap_or_default();
        out.insert("preview".into(), json!({ "kind": pv["kind"], "headers": headers, "ms": t0.elapsed().as_millis() as u64 }));
        let started = rpc("climbos_directory_import_local", json!({ "name": "Directory check", "path": file, "mapping": guess_directory_mapping(&headers) }))?;
        let job_id = text(&started["job_id"]);
        let t1 = Instant::now();
        let mut bars: Vec<String> = vec![];
        loop {
            let j = pg.query("select status, progress, error from public.directory_jobs where id = $1", &[json!(job_id)]).map_err(|e| e.message)?;
            let j = j.first().cloned().unwrap_or_default();
            let p = j.get("progress").cloned().unwrap_or(json!({}));
            let bar = format!("{}: {}", p.get("stage").map(text).unwrap_or("undefined".into()), p.get("detail").map(text).unwrap_or("undefined".into()));
            if bars.last() != Some(&bar) {
                bars.push(bar);
            }
            let status = text(j.get("status").unwrap_or(&Value::Null));
            if status == "done" || status == "failed" {
                bars.truncate(40);
                out.insert(
                    "import".into(),
                    json!({ "status": status, "error": j.get("error"), "rows": p.get("rows_read"), "inserted": p.get("inserted"), "ms": t1.elapsed().as_millis() as u64, "progress": bars }),
                );
                break;
            }
            if t1.elapsed() > Duration::from_secs(600) {
                return Err("The import didn't finish in 10 minutes.".into());
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        let mut searches = Map::new();
        let kw = if headers.is_empty() { "x" } else { "a" };
        for (label, body) in [
            ("everyone + facets", json!({ "limit": 5, "facets": ["country", "seniority"] })),
            ("keyword", json!({ "limit": 5, "keywords": kw })),
            ("keyword name", json!({ "limit": 5, "keywords": "mary" })),
            ("title + country", json!({ "limit": 5, "person": { "titles": { "include": ["engineer"] }, "countries": ["US"] } })),
        ] {
            let t = Instant::now();
            let mut b = body;
            b["ws"] = json!(ws);
            let r = rpc("climbos_directory_search", b)?;
            let names: Vec<Value> = r["people"].as_array().map(|a| a.iter().map(|p| p["full_name"].clone()).collect()).unwrap_or_default();
            searches.insert(label.into(), json!({ "total": r["total"], "names": names, "facets": r["facets"], "ms": t.elapsed().as_millis() as u64 }));
        }
        out.insert("searches".into(), Value::Object(searches));
        let ok = out.get("import").and_then(|i| i.get("status")).and_then(Value::as_str) == Some("done");
        out.insert("ok".into(), json!(ok));
        Ok(())
    })();
    if let Err(e) = res {
        out.insert("ok".into(), json!(false));
        out.insert("error".into(), json!(e));
    }
    out.insert("finished".into(), json!(iso_now()));
    let _ = std::fs::write(data_dir.join("directory-check.json"), serde_json::to_string_pretty(&Value::Object(out)).unwrap_or_default());
}
