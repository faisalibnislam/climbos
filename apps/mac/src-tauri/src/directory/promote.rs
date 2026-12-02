//! Promoting kept columns (src/engine/directory/promote.ts; owner, 2026-12-02): files imported before the Job start
//! date and Geo location targets existed could only keep those columns "as extra" (Apollo's job_start_date and
//! person_location_geojson). This one-time background Directory job (kind directory_promote_extras) finds such kept
//! columns among the source rows, reads their values exactly as an import would (the precision of a date, the rounding
//! of a location, a missing city, region or country filled from the coordinates with the lower-trust "geo:" source),
//! and adds them as supplementary source rows of the same dataset, row and source token. Source rows themselves never
//! change. The people they belong to are marked changed and the rebuild re-merges them, so "Which source wins" decides
//! as for any other value. A flag file beside the directory keeps it to once (PROMOTE_VERSION).

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Map, Value};

use climbos_directory::local::model::{prov_type, MERGE_FIELDS};
use climbos_directory::local::normalise::{fill_field_lookups, plan_columns, LOOKUPS_SQL};
use climbos_directory::local::searchtable::BLOCKED_COUNTRIES;
use climbos_directory::local::sql::{first_num, lit, lit_path};
use climbos_directory::local::store::list_dir;
use climbos_directory::local::DuckConn;

use super::import::{is_uuid, js_num, Ticker};
use super::local::text;
use super::merged::{DirectoryModel, RebuildOptions};
use super::pg::{Pg, PgError};
use super::types::{iso_now, short, JobCtx, Task};

pub const PROMOTE_VERSION: i64 = 1;
const FLAG: &str = "promote-extras.json";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct PromoteKeys {
    pub job_start: Vec<String>,
    pub geo: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct PromoteResult {
    pub keys: PromoteKeys,
    pub rows: u64,
    pub people: u64,
    #[serde(rename = "jobStart")]
    pub job_start: u64,
    pub geo: u64,
    pub places: u64,
    pub rejected: u64,
}

// -------------------------------------------------------------------- what a header names (directory-fields fromHeader)

/// The Directory's fields in order (packages/leads directory.ts DIRECTORY_FIELDS) with their header aliases
/// (directory-fields ALIAS_TABLE).
const ALIAS_TABLE: [(&str, &[&str]); 29] = [
    ("full_name", &["name", "full name", "fullname", "contact", "contact name", "person", "person name"]),
    ("first_name", &["first name", "firstname", "first", "given name", "fname"]),
    ("last_name", &["last name", "lastname", "last", "surname", "family name", "lname"]),
    ("email", &["email", "e mail", "email address", "work email", "business email", "mail", "emails", "professional email"]),
    (
        "company",
        &["company", "company name", "organisation", "organization", "employer", "account", "account name", "business", "business name", "organization name", "organisation name", "current company"],
    ),
    ("website", &["website", "company website", "url", "site", "homepage", "web", "company url", "website url", "organization website url", "organization website"]),
    ("domain", &["domain", "company domain", "email domain", "website domain", "organization primary domain", "primary domain", "organization domain"]),
    ("title", &["title", "job title", "role", "position", "job", "designation", "current title", "job role"]),
    (
        "phone",
        &["phone", "phone number", "telephone", "tel", "mobile", "mobile phone", "direct phone", "work phone", "cell", "phone 1", "sanitized phone", "mobile number", "direct dial"],
    ),
    ("linkedin", &["linkedin", "linkedin url", "linkedin profile", "person linkedin url", "linkedin link", "li url", "profile url"]),
    ("city", &["city", "town", "locality", "person city", "location city"]),
    ("state", &["state", "region", "province", "county", "state province", "person state", "location state", "state or region"]),
    ("country", &["country", "country code", "country name", "person country", "nation", "location country"]),
    ("postcode", &["postcode", "post code", "postal code", "zip", "zip code", "zipcode", "postal", "person postal code", "location postal code"]),
    ("industry", &["industry", "company industry", "sector", "industries", "vertical", "organization industry"]),
    (
        "employees",
        &[
            "employees", "company size", "employee count", "number of employees", "headcount", "num employees", "staff count", "size", "# employees", "employee range",
            "estimated num employees", "organization estimated num employees",
        ],
    ),
    ("revenue", &["revenue", "annual revenue", "company revenue", "turnover", "sales volume", "revenue range", "organization annual revenue"]),
    ("company_linkedin", &["company linkedin", "company linkedin url", "linkedin company", "company linkedin profile", "organization linkedin url"]),
    ("twitter", &["twitter", "x", "twitter url", "x url", "twitter handle", "twitter profile"]),
    ("facebook", &["facebook", "facebook url", "facebook page", "fb", "facebook profile"]),
    ("instagram", &["instagram", "instagram url", "ig", "instagram handle", "instagram profile"]),
    ("youtube", &["youtube", "youtube url", "youtube channel"]),
    ("tiktok", &["tiktok", "tiktok url", "tik tok", "tiktok handle"]),
    ("seniority", &["seniority", "seniority level", "person seniority", "level", "job level", "management level", "title level"]),
    (
        "department",
        &["department", "departments", "function", "functions", "job function", "person functions", "person function", "person department", "departments and functions"],
    ),
    (
        "job_start",
        &[
            "job start date", "job start", "start date", "title start", "title start date", "role start date", "started at", "started on", "position start date", "in role since",
            "person job start date", "current position start date",
        ],
    ),
    (
        "geo",
        &[
            "geo", "geojson", "location geojson", "person location geojson", "geo location", "geolocation", "coordinates", "coords", "lat lng", "lat long", "latlng", "latlong",
            "location coordinates", "geo point", "geopoint", "lat lon",
        ],
    ),
    ("latitude", &["latitude", "lat", "person latitude", "location latitude", "geo lat"]),
    ("longitude", &["longitude", "lng", "lon", "long", "person longitude", "location longitude", "geo lng", "geo lon"]),
];

const PERSON_PREFIXES: [&str; 8] = ["person ", "contact ", "lead ", "prospect ", "people ", "member ", "user ", "employee "];
const COMPANY_PREFIXES: [&str; 5] = ["organization ", "organisation ", "company ", "account ", "org "];
const COMPANY_FIELDS: [&str; 7] = ["company", "website", "domain", "industry", "employees", "revenue", "company_linkedin"];
const COMPANY_SUFFIX: [(&str, &str); 15] = [
    ("name", "company"),
    ("website url", "website"),
    ("website", "website"),
    ("url", "website"),
    ("primary domain", "domain"),
    ("domain", "domain"),
    ("linkedin url", "company_linkedin"),
    ("linkedin", "company_linkedin"),
    ("industry", "industry"),
    ("estimated num employees", "employees"),
    ("num employees", "employees"),
    ("employees", "employees"),
    ("size", "employees"),
    ("annual revenue", "revenue"),
    ("revenue", "revenue"),
];

/// A header as the alias table writes it: lower case, separators as spaces.
pub fn clean_header(h: &str) -> String {
    let lower = h.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut space = false;
    for ch in lower.chars() {
        let sep = matches!(ch, '_' | '-' | '.' | '/') || ch.is_whitespace();
        if sep {
            space = true;
        } else {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            out.push(ch);
        }
    }
    out
}

fn by_alias(h: &str) -> Option<&'static str> {
    ALIAS_TABLE.iter().find(|(_, a)| a.contains(&h)).map(|(f, _)| *f)
}

fn word(h: &str, w: &str) -> bool {
    // \bw\b on a cleaned header (words split by spaces and other non-word characters).
    let bytes = h.as_bytes();
    let mut i = 0;
    while let Some(p) = h[i..].find(w) {
        let s = i + p;
        let e = s + w.len();
        let before = s == 0 || !(bytes[s - 1].is_ascii_alphanumeric() || bytes[s - 1] == b'_');
        let after = e == h.len() || !(bytes[e].is_ascii_alphanumeric() || bytes[e] == b'_');
        if before && after {
            return true;
        }
        i = s + 1;
        if i >= h.len() {
            break;
        }
    }
    false
}

/// directory-fields fromHeader(): the field a header names and how sure that is.
pub fn field_from_header(header: &str) -> Option<(&'static str, f64)> {
    let h = clean_header(header);
    if h.is_empty() {
        return None;
    }
    if let Some(f) = by_alias(&h) {
        return Some((f, 1.0));
    }
    if let Some(p) = COMPANY_PREFIXES.iter().find(|p| h.starts_with(**p)) {
        let rest = &h[p.len()..];
        let f = COMPANY_SUFFIX.iter().find(|(k, _)| *k == rest).map(|(_, f)| *f).or_else(|| by_alias(rest));
        return f.filter(|f| COMPANY_FIELDS.contains(f)).map(|f| (f, 0.9));
    }
    let mut rest: &str = &h;
    for _ in 0..2 {
        let p = PERSON_PREFIXES.iter().find(|x| rest.starts_with(**x)).copied().or(if rest.starts_with("location ") { Some("location ") } else { None });
        let Some(p) = p else { break };
        rest = &rest[p.len()..];
        if let Some(f) = by_alias(rest) {
            return Some((f, 0.9));
        }
    }
    // Weaker clues inside a longer header.
    let re = |pat: &str| regex::Regex::new(pat).map(|r| r.is_match(&h)).unwrap_or(false);
    if re(r"\bgeo ?json\b") || word(&h, "coordinates") {
        return Some(("geo", 0.85));
    }
    if re(r"\b(job|title|role|position)\b.*\bstart") || re(r"\bstart(ed)? (date|on|at)\b") {
        return Some(("job_start", 0.85));
    }
    if word(&h, "seniority") {
        return Some(("seniority", 0.8));
    }
    if re(r"\b(functions?|departments?)\b") {
        return Some(("department", 0.7));
    }
    if word(&h, "latitude") {
        return Some(("latitude", 0.8));
    }
    if word(&h, "longitude") {
        return Some(("longitude", 0.8));
    }
    if re(r"\be ?mail\b") && !re(r"\b(status|verified|confidence|source|type|domain)\b") {
        return Some(("email", 0.6));
    }
    if word(&h, "linkedin") {
        return Some(("linkedin", 0.6));
    }
    if re(r"\b(phone|mobile)\b") && !re(r"\b(type|status)\b") {
        return Some(("phone", 0.6));
    }
    None
}

/// suggestMapping() from the headers alone: the field each column most likely is (the surest column per field, at least
/// 0.4 sure; a lone latitude or longitude stays extra), None for "extra".
pub fn suggest_fields(headers: &[String]) -> Vec<Option<&'static str>> {
    let mut cands: Vec<(usize, &'static str, f64)> = headers.iter().enumerate().filter_map(|(i, k)| field_from_header(k).map(|(f, c)| (i, f, c))).collect();
    cands.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    let mut out: Vec<Option<&'static str>> = vec![None; headers.len()];
    for (col, f, conf) in cands {
        if out[col].is_some() || out.contains(&Some(f)) || conf < 0.4 {
            continue;
        }
        out[col] = Some(f);
    }
    // Half a pair is no use: a lone latitude or longitude stays extra.
    if out.contains(&Some("latitude")) != out.contains(&Some("longitude")) {
        for o in out.iter_mut() {
            if matches!(o, Some("latitude") | Some("longitude")) {
                *o = None;
            }
        }
    }
    out
}

/// The mapping suggest_fields() gives (column index -> field, "extra" for the rest), as an import takes it.
pub fn suggest_mapping(headers: &[String]) -> Value {
    Value::Object(suggest_fields(headers).into_iter().enumerate().map(|(i, f)| (i.to_string(), json!(f.unwrap_or("extra")))).collect())
}

/// Kept columns (extra keys) that are a job start date or a geo location, by the import's own suggestions.
pub fn promotable_keys(keys: &[String]) -> PromoteKeys {
    let fields = suggest_fields(keys);
    let of = |field: &str| keys.iter().zip(&fields).filter(|(_, f)| **f == Some(field)).map(|(k, _)| k.clone()).collect();
    PromoteKeys { job_start: of("job_start"), geo: of("geo") }
}

// -------------------------------------------------------------------- the job

pub fn promote_done(root: &Path) -> bool {
    std::fs::read_to_string(root.join(FLAG)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.get("version").and_then(Value::as_i64)) == Some(PROMOTE_VERSION)
}

/// Queues the job once (when it hasn't run at this version and nothing like it waits). Returns its id, or None.
pub fn queue_promote_extras(pg: &Pg, root: &Path, dispatch: bool) -> Result<Option<String>, PgError> {
    if promote_done(root) {
        return Ok(None);
    }
    let waiting = pg.query("select id::text as id from public.directory_jobs where kind = 'directory_promote_extras' and status in ('queued', 'running')", &[])?;
    if let Some(w) = waiting.first() {
        return Ok(Some(text(&w["id"])));
    }
    let id = text(&pg.value(
        "insert into public.directory_jobs (kind, payload, progress) values ('directory_promote_extras', '{}'::jsonb, $1::jsonb) returning id::text as id",
        &[json!(json!({ "stage": "Waiting to start", "detail": "Looking for job start dates and geo locations kept as extras", "percent": 0 }).to_string())],
        "id",
    )?);
    if dispatch {
        let _ = pg.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)]);
    }
    Ok(Some(id))
}

fn json_path(k: &str) -> String {
    lit(&format!("$.\"{}\"", k.replace('"', "\\\"")))
}

/// Finds kept job start and geo columns and writes their values as supplementary source rows. Returns what it
/// promoted; the caller re-merges the marked people.
pub fn promote_extras(model: &DirectoryModel, c: &DuckConn, on_progress: &dyn Fn(&str, f64)) -> Result<PromoteResult, String> {
    let mut out = PromoteResult::default();
    let promote_re = regex::Regex::new(r"/promote-v\d+-").unwrap();
    let files: Vec<String> = model.source_files().into_iter().filter(|f| !promote_re.is_match(f)).collect();
    if files.is_empty() {
        return Ok(out);
    }
    on_progress("Looking for kept columns", 5.0);
    let sources = model.sources_sql(None);
    // Every extra key once (source rows keep each row's extra as JSON text).
    let keys: Vec<String> =
        c.rows(&format!("select distinct unnest(json_keys(extra)) as k from {sources} where extra is not null and extra <> '{{}}'"), &[])?.iter().map(|r| text(&r["k"])).collect();
    out.keys = promotable_keys(&keys);
    if out.keys.job_start.is_empty() && out.keys.geo.is_empty() {
        return Ok(out);
    }
    let pick = |ks: &[String]| {
        if ks.is_empty() {
            "null::varchar".to_string()
        } else {
            format!("coalesce({})", ks.iter().map(|k| format!("json_extract_string(s.extra, {})", json_path(k))).collect::<Vec<_>>().join(", "))
        }
    };
    let js = pick(&out.keys.job_start);
    let geo = pick(&out.keys.geo);
    let all: Vec<String> = out.keys.job_start.iter().chain(out.keys.geo.iter()).cloned().collect();
    on_progress(&format!("Reading {}", all.join(" and ")), 15.0);
    // The rows that kept a value the field doesn't have yet.
    c.run(&format!(
        "create or replace temp table pe_rows as
    select s.person_id, s.dataset_id, s.row, s.imported_at, s.city, s.state, s.country,
      coalesce(s.tok, s.tk.email, s.tk.linkedin_url, s.tk.full_name) as tok,
      case when s.job_start_date is null then nullif(trim({js}), '') end as f_job_start,
      case when s.geo is null then nullif(trim({geo}), '') end as geo_raw,
      s.country as f_country
    from {sources} s
    where s.person_id is not null and ((s.job_start_date is null and {js} is not null) or (s.geo is null and {geo} is not null))"
    ))?;
    // Read them as an import does: the same lookups and parsers (normalise.rs fill_field_lookups).
    c.run(LOOKUPS_SQL)?;
    c.run("create or replace temp table chunk_keys as select f_job_start, geo_raw, f_country from pe_rows")?;
    let mut mapping = Map::new();
    mapping.insert("0".into(), json!("job_start"));
    mapping.insert("1".into(), json!("geo"));
    let plan = plan_columns(&mapping, &["job_start".to_string(), "geo".to_string()]);
    fill_field_lookups(c, &plan)?;
    on_progress("Working out places from coordinates", 35.0);
    let geo_tok = "'geo:' || p.tok";
    let blocked = format!("[{}]::varchar[]", BLOCKED_COUNTRIES.iter().map(|b| lit(b)).collect::<Vec<_>>().join(", "));
    c.run(
        "create or replace temp table pe_out as
    select p.person_id, p.dataset_id, p.row, p.imported_at, p.tok,
      lj.value as job_start_date, coalesce(lj.bad, false) as js_bad,
      lg.value as geo, coalesce(lg.bad, false) as geo_bad,
      case when p.city is null and p.state is null and gp.city is not null and gp.cc = coalesce(p.country, gp.cc) then gp.city end as city,
      case when p.city is null and p.state is null and gp.city is not null and gp.cc = coalesce(p.country, gp.cc) then gp.region end as state,
      case when p.country is null then gp.cc end as country
    from pe_rows p
    left join lk_jobstart lj on lj.raw = p.f_job_start
    left join lk_geo lg on lg.raw = p.geo_raw and lg.ctry = coalesce(p.f_country, '')
    left join lk_geoplace gp on gp.lat = lg.lat and gp.lng = lg.lng",
    )?;
    let n = c.rows(
        "select count(*) filter (where job_start_date is not null or geo is not null) as rows, count(distinct person_id) filter (where job_start_date is not null or geo is not null) as people,
       count(job_start_date) as js, count(geo) as geo, count(*) filter (where city is not null or country is not null) as places, count(*) filter (where js_bad or geo_bad) as bad from pe_out",
        &[],
    )?;
    out.rows = first_num(&n, "rows") as u64;
    out.people = first_num(&n, "people") as u64;
    out.job_start = first_num(&n, "js") as u64;
    out.geo = first_num(&n, "geo") as u64;
    out.places = first_num(&n, "places") as u64;
    out.rejected = first_num(&n, "bad") as u64;
    if out.rows == 0 {
        return Ok(out);
    }
    on_progress(&format!("Adding {} values as source rows", short(out.rows as f64)), 45.0);
    let tk = format!(
        "{{{}}}::{}",
        MERGE_FIELDS
            .iter()
            .map(|f| format!("'{f}': {}", if ["city", "state", "country"].contains(f) { format!("case when {f} is not null then {geo_tok} end") } else { "null::varchar".into() }))
            .collect::<Vec<_>>()
            .join(", "),
        prov_type()
    );
    let datasets: Vec<String> = c.rows("select distinct dataset_id as d from pe_out where job_start_date is not null or geo is not null", &[])?.iter().map(|r| text(&r["d"])).collect();
    let cols: Vec<String> =
        MERGE_FIELDS.iter().map(|f| if ["job_start_date", "geo", "city", "state", "country"].contains(f) { format!("p.{f}") } else { format!("null::varchar as {f}") }).collect();
    for ds in datasets {
        let dir = model.source_root.join(format!("ds={ds}"));
        // A run stopped half way leaves its files: they go before the new ones are written.
        for f in list_dir(&dir) {
            if f.starts_with(&format!("promote-v{PROMOTE_VERSION}-")) {
                let _ = std::fs::remove_file(dir.join(f));
            }
        }
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join(format!("promote-v{PROMOTE_VERSION}-{}.parquet", now_ms()));
        let tmp = std::path::PathBuf::from(format!("{}.tmp", file.to_string_lossy()));
        c.run(&format!(
            "copy (
        select p.person_id, p.dataset_id, p.row, p.imported_at,
          {},
          p.tok, {tk} as tk, coalesce(list_contains({blocked}, p.country), false) as region_blocked, '{{}}' as extra
        from pe_out p where p.dataset_id = {} and (p.job_start_date is not null or p.geo is not null)
      ) to {} (format parquet, compression zstd)",
            cols.join(", "),
            lit(&ds),
            lit_path(&tmp)
        ))?;
        std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    }
    model.mark_dirty(c, "(select distinct person_id as id from pe_out where job_start_date is not null or geo is not null)")?;
    c.run("drop table if exists pe_rows; drop table if exists pe_out; drop table if exists chunk_keys")?;
    Ok(out)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

struct P {
    stage: String,
    detail: String,
    percent: f64,
    history: Vec<String>,
}

impl P {
    fn json(&self) -> Value {
        json!({ "stage": self.stage, "detail": self.detail, "percent": js_num(self.percent), "history": self.history })
    }
}

/// The directory_promote_extras job: promote, then re-merge the people it touched, with a live bar.
pub fn make_promote_extras(pg: Pg, model: Arc<DirectoryModel>, every: Duration) -> Task {
    Arc::new(move |payload: &Value, ctx: &JobCtx| run_promote(&pg, &model, every, payload, ctx))
}

fn run_promote(pg: &Pg, model: &Arc<DirectoryModel>, every: Duration, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(id) = payload.get("directory_job_id").and_then(Value::as_str).filter(|s| is_uuid(s)) else { return Ok(()) };
    let claimed = pg
        .query(
            "update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_promote_extras' and status in ('queued', 'running') returning id::text as id",
            &[json!(id)],
        )
        .map_err(|e| e.message)?;
    let Some(job) = claimed.first().map(|r| text(&r["id"])) else { return Ok(()) };
    let root = model.store.root.clone();
    let p = Arc::new(Mutex::new(P { stage: "Looking for kept columns".into(), detail: "Starting".into(), percent: 0.0, history: vec![] }));
    let stopped = Arc::new(AtomicBool::new(false));
    let write = Arc::new(Mutex::new(()));
    let save = {
        let (pg, p, stopped, write, job) = (pg.clone(), p.clone(), stopped.clone(), write.clone(), job.clone());
        move || {
            let _w = write.lock().unwrap_or_else(|e| e.into_inner());
            let snap = p.lock().unwrap().json();
            if let Ok(s) = pg.value("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", &[json!(job), json!(snap.to_string())], "status") {
                if s.as_str() != Some("running") {
                    stopped.store(true, Ordering::SeqCst);
                }
            }
        }
    };
    let mut ticker = Ticker::start(every, save);
    let t0 = Instant::now();
    let stage = |s: &str, detail: &str, percent: f64| {
        let mut p = p.lock().unwrap();
        if p.stage != s && !p.history.contains(&p.stage) {
            let st = p.stage.clone();
            p.history.push(st);
        }
        let secs = t0.elapsed().as_secs_f64().round() as i64;
        p.stage = s.into();
        p.detail = format!("{detail}{}", if secs >= 5 { format!(" · {secs} s so far") } else { String::new() });
        p.percent = (percent * 10.0).round() / 10.0;
    };
    let halt = || stopped.load(Ordering::SeqCst) || ctx.aborted();
    let out = (|| -> Result<(), String> {
        let found = model.store.with_lock(|| -> Result<PromoteResult, String> {
            let c = model.connect()?;
            promote_extras(model, &c, &|detail, percent| stage(if percent < 45.0 { "Looking for kept columns" } else { "Adding values" }, detail, percent * 0.4))
        })?;
        let mut detail = "No job start dates or geo locations were kept as extras: nothing to promote".to_string();
        if found.rows > 0 {
            let on_progress = |s: &str, d: &str, percent: f64| stage(&format!("Updating people: {}", s.to_lowercase()), d, 40.0 + percent * 0.6);
            let r = model.rebuild(&RebuildOptions { on_progress: &on_progress, should_stop: Some(&halt), every: Some(every), full: false })?;
            let parts: Vec<String> = [
                if found.job_start > 0 { format!("{} job start dates", short(found.job_start as f64)) } else { String::new() },
                if found.geo > 0 { format!("{} geo locations", short(found.geo as f64)) } else { String::new() },
                if found.places > 0 { format!("{} places filled from coordinates", short(found.places as f64)) } else { String::new() },
            ]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
            detail = format!(
                "{} promoted for {} people ({}){}",
                parts.join(", "),
                short(found.people as f64),
                if r.mode == "full" { "full rebuild".to_string() } else { format!("{} re-merged", short(r.remerged as f64)) },
                if found.rejected > 0 { format!("; {} values left out (unreadable, in the future or before 1950)", short(found.rejected as f64)) } else { String::new() }
            );
        }
        ticker.stop();
        let found_json = serde_json::to_value(&found).unwrap_or(json!({}));
        let mut flag = json!({ "version": PROMOTE_VERSION, "at": iso_now() });
        for (k, v) in found_json.as_object().cloned().unwrap_or_default() {
            flag[k] = v;
        }
        std::fs::write(root.join(FLAG), serde_json::to_string_pretty(&flag).unwrap_or_default()).map_err(|e| e.to_string())?;
        let mut done = p.lock().unwrap().json();
        done["stage"] = json!("Done");
        done["percent"] = json!(100);
        done["detail"] = json!(detail);
        for (k, v) in found_json.as_object().cloned().unwrap_or_default() {
            done[k] = v;
        }
        pg.execute(
            "update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
            &[json!(job), json!(done.to_string())],
        )
        .map_err(|e| e.message)?;
        Ok(())
    })();
    ticker.stop();
    match out {
        Ok(()) => Ok(()),
        Err(e) => {
            if stopped.load(Ordering::SeqCst) {
                return Ok(());
            }
            let fin = ctx.attempts >= ctx.max_attempts;
            let snap = p.lock().unwrap().json();
            let status = if ctx.aborted() || !fin { "queued" } else { "failed" };
            let _ = pg.execute(
                "update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb, finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(job), json!(status), json!(e), json!(snap.to_string())],
            );
            if ctx.aborted() || !fin {
                Err(e)
            } else {
                Ok(())
            }
        }
    }
}
