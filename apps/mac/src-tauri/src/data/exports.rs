//! Filtered exports of people (docs/Plan.md 10.20; exports.ts) to CSV or Parquet, as a job, into <data>/exports/,
//! logged in the audit log. Region-blocked people, erased people and anyone on the platform suppression list are never
//! exported.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::host::DirectoryHost;
use super::jobs::{audit, make_data_task, Ctx, Fail, TaskFn, LIGHT_QUEUE};
use super::trash::load_suppressions;
use super::util::{file_mtime_ms, iso, is_uuid, lit, lit_path, now_iso, short, size};
use super::DataEnv;

/// The columns of an export: email and phone are the best ones; every other address and number the person was seen
/// with follows, separated by "; " (owner, 2026-12-03: a merge keeps them all).
pub const EXPORT_COLUMNS: [&str; 20] = [
    "id", "email", "full_name", "first_name", "last_name", "title", "company_name", "company_domain", "website", "phone", "linkedin_url", "city", "state", "country", "email_status", "extra",
    "created_at", "updated_at", "array_to_string(other_emails, '; ') as other_emails", "array_to_string(other_phones, '; ') as other_phones",
];

/// The filters an export takes, cleaned (cleanFilters): only known keys with valid values.
pub fn clean_filters(input: &Value) -> Map<String, Value> {
    let empty = Map::new();
    let f = input.as_object().unwrap_or(&empty);
    let mut out = Map::new();
    if let Some(d) = f.get("dataset_id").and_then(Value::as_str).filter(|d| is_uuid(d)) {
        out.insert("dataset_id".into(), json!(d));
    }
    if let Some(a) = f.get("countries").and_then(Value::as_array) {
        let c: Vec<String> = a.iter().filter_map(Value::as_str).filter(|c| c.len() == 2 && c.chars().all(|x| x.is_ascii_alphabetic())).map(|c| c.to_ascii_uppercase()).take(50).collect();
        out.insert("countries".into(), json!(c));
    }
    for k in ["has_email", "has_phone", "has_linkedin"] {
        if let Some(b) = f.get(k).and_then(Value::as_bool) {
            out.insert(k.into(), json!(b));
        }
    }
    if let Some(a) = f.get("email_status").and_then(Value::as_array) {
        let st: Vec<&str> = a.iter().filter_map(Value::as_str).filter(|s| ["valid", "unverified", "risky", "catch_all"].contains(s)).collect();
        out.insert("email_status".into(), json!(st));
    }
    out
}

/// The WHERE clause for these filters.
pub fn export_where(dir: &dyn DirectoryHost, f: &Map<String, Value>) -> String {
    let mut conds: Vec<String> = vec![
        "not region_blocked".into(),
        "email_status <> 'invalid'".into(),
        "(email is null or (email not in (select value from supp) and coalesce(email_domain, '') not in (select value from supp)))".into(),
    ];
    let erased = dir.manifest().pending_erase;
    if !erased.is_empty() {
        conds.push(format!("(email is null or email not in ({}))", erased.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")));
    }
    if let Some(d) = f.get("dataset_id").and_then(Value::as_str) {
        conds.push(format!("list_contains(dataset_ids, {})", lit(d)));
    }
    let list = |k: &str| f.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(lit).collect::<Vec<_>>()).unwrap_or_default();
    let countries = list("countries");
    if !countries.is_empty() {
        conds.push(format!("country in ({})", countries.join(", ")));
    }
    match f.get("has_email").and_then(Value::as_bool) {
        Some(true) => conds.push("email is not null".into()),
        Some(false) => conds.push("email is null".into()),
        None => {}
    }
    if f.get("has_phone").and_then(Value::as_bool) == Some(true) {
        conds.push("phone is not null".into());
    }
    if f.get("has_linkedin").and_then(Value::as_bool) == Some(true) {
        conds.push("linkedin_url is not null".into());
    }
    let st = list("email_status");
    if !st.is_empty() {
        conds.push(format!("email_status in ({})", st.join(", ")));
    }
    conds.join(" and ")
}

pub fn exports_root(data_dir: &Path) -> PathBuf {
    data_dir.join("exports")
}

/// Finished exports, newest first: { file, path, bytes, created_at }.
pub fn list_exports(data_dir: &Path) -> Vec<Value> {
    let root = exports_root(data_dir);
    let mut out: Vec<(i64, Value)> = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let f = e.file_name().to_string_lossy().to_string();
            if !(f.ends_with(".csv") || f.ends_with(".parquet")) {
                return None;
            }
            let p = e.path();
            let m = fs::metadata(&p).ok()?;
            let mt = file_mtime_ms(&p).unwrap_or(0);
            Some((mt, json!({ "file": f, "path": p, "bytes": m.len(), "created_at": iso(mt) })))
        })
        .collect();
    out.sort_by_key(|a| std::cmp::Reverse(a.0));
    out.into_iter().map(|x| x.1).collect()
}

/// A name safe for a file: letters, digits, space, dot, underscore and hyphen, at most 60.
pub fn safe_name(s: &str) -> String {
    let t: String = s.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-')).collect();
    let t: String = t.trim().chars().take(60).collect();
    if t.is_empty() {
        "People".into()
    } else {
        t
    }
}

pub fn export_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_export",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { export_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn export_run(env: &DataEnv, ctx: &Ctx) -> Result<String, Fail> {
    let dir = &*env.dir;
    let filters = clean_filters(&ctx.job.payload.get("filters").cloned().unwrap_or(Value::Null));
    let format = if ctx.job.payload_str("format").as_deref() == Some("parquet") { "parquet" } else { "csv" };
    let name = safe_name(&ctx.job.payload_str("name").unwrap_or_else(|| "People".into()));
    if dir.manifest().people.is_none() {
        return Err(Fail::permanent("The directory is empty: there's nobody to export."));
    }
    fs::create_dir_all(exports_root(&env.data_dir))?;
    let stamp: String = now_iso().chars().take(16).map(|c| if c == ':' || c == 'T' { '-' } else { c }).collect();
    let out = exports_root(&env.data_dir).join(format!("{stamp} {name}.{format}"));
    let tmp = PathBuf::from(format!("{}.tmp", out.display()));
    let write = || async {
        let mut d = dir.connect()?;
        ctx.stage("Exporting", "Loading the suppression list", 2.0);
        load_suppressions(&mut d, &env.pg).await?;
        // Worked out when the copy starts: someone erased while it waited is left out too.
        let w = export_where(dir, &filters);
        let what = format!("Writing {} from {} people", if format == "csv" { "CSV" } else { "Parquet" }, short(dir.manifest().total("people") as f64));
        let on = ctx.timer("Exporting", &what, 5.0, 85.0);
        on(Some(0.0));
        d.run_progress(
            format!(
                "copy (select {} from {} where {w} order by id) to {}\n             ({})",
                EXPORT_COLUMNS.join(", "),
                dir.people_sql(),
                lit_path(&tmp),
                if format == "csv" { "header, delimiter ','" } else { "format parquet, compression zstd" }
            ),
            &on,
            ctx.every,
            &|| ctx.halt(),
        )
        .await
    };
    if ctx.queue.as_deref() == Some(LIGHT_QUEUE) {
        // Beside a long job: a small export reads the people while no switch can remove the files under it, so it
        // holds the Directory's lock for its few seconds and a long job's switch waits for it.
        ctx.stage("Exporting", if dir.locked() { "Waiting for another change to the directory to finish" } else { "Starting" }, 1.0);
        let _lock = dir.lock().await;
        ctx.save().await;
        ctx.check()?;
        write().await?;
    } else {
        write().await?;
    }
    ctx.check()?;
    fs::rename(&tmp, &out)?;
    ctx.stage("Exporting", "Counting rows", 95.0);
    let mut d = dir.connect()?;
    let n = d
        .count(if format == "csv" { format!("select count(*) as n from read_csv({}, header = true, all_varchar = true)", lit_path(&out)) } else { format!("select count(*) as n from read_parquet({})", lit_path(&out)) })
        .await?;
    let bytes = fs::metadata(&out)?.len();
    ctx.set_result("people", json!(n));
    ctx.set_result("path", json!(out));
    ctx.set_result("bytes", json!(bytes));
    audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_exported", "data_export", None, json!({ "file": out, "format": format, "filters": filters, "people": n })).await?;
    Ok(format!("Exported {} people to {} ({}).", short(n as f64), out.display(), size((bytes as f64).max(1.0))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_keep_only_what_they_know() {
        let f = clean_filters(&json!({ "dataset_id": "nope", "countries": ["us", "GBR", 3, "de"], "has_email": true, "email_status": ["valid", "invalid"], "x": 1 }));
        assert_eq!(Value::Object(f), json!({ "countries": ["US", "DE"], "has_email": true, "email_status": ["valid"] }));
        assert_eq!(safe_name("A/B: c*d"), "AB cd");
        assert_eq!(safe_name("***"), "People");
    }
}
