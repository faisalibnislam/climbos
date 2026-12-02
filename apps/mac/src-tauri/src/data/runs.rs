//! The history of each dataset's imports (data_import_runs), and the helpers that compare a file's rows with the
//! dataset's source rows (runs.ts).
//!
//! Source rows are the merged-records layer's (directory/merged.ts): every imported row, normalised, under
//! <directory>/source/ds=<dataset>/<job>.parquet with the person it went to. Admin › Data doesn't keep a copy of its
//! own: re-imports compare rows by a hash of their normalised fields, and every removal goes through the model's
//! recompute so merged records and their provenance stay right.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::fingerprint::fingerprint_file;
use super::host::DirectoryHost;
use super::jobs::Fail;
use super::pg::{s, so, Pg, Row};
use super::util::parse_iso;
use super::DataEnv;

/// One import of a dataset (RunRecord).
#[derive(Debug, Clone, Default)]
pub struct RunRecord {
    pub dataset_id: String,
    /// import, reimport, reclean, restore or refresh.
    pub kind: String,
    pub job_id: Option<String>,
    pub format: Option<String>,
    pub file_name: Option<String>,
    pub file_path: Option<String>,
    pub file_bytes: Option<u64>,
    pub file_mtime: Option<String>,
    pub fingerprint: Option<String>,
    pub rows_total: i64,
    pub counts: Map<String, Value>,
    /// done (default), unchanged or failed.
    pub status: Option<String>,
    pub error: Option<String>,
    pub imported_by: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

fn cut(s: &Option<String>, n: usize) -> Value {
    s.as_ref().map(|x| Value::String(x.chars().take(n).collect())).unwrap_or(Value::Null)
}

/// Records one import of a dataset (once per job) as the dataset's next version.
pub async fn record_run(pg: &Pg, r: &RunRecord) -> Result<(), Fail> {
    pg.exec(
        "insert into public.data_import_runs (dataset_id, version, kind, job_id, format, file_name, file_path, file_bytes, file_mtime, fingerprint,
           rows_total, counts, status, error, imported_by, started_at, finished_at)
         select $1, coalesce((select max(version) from public.data_import_runs where dataset_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10, $11::jsonb, $12, $13, $14, coalesce($15::timestamptz, now()), coalesce($16::timestamptz, now())
         where $3::uuid is null or not exists (select 1 from public.data_import_runs where job_id = $3::uuid)",
        vec![
            json!(r.dataset_id),
            json!(r.kind),
            json!(r.job_id),
            json!(r.format),
            cut(&r.file_name, 300),
            cut(&r.file_path, 4096),
            json!(r.file_bytes),
            json!(r.file_mtime),
            json!(r.fingerprint),
            json!(r.rows_total),
            Value::Object(r.counts.clone()),
            json!(r.status.clone().unwrap_or_else(|| "done".into())),
            json!(r.error),
            json!(r.imported_by),
            json!(r.started_at),
            json!(r.finished_at),
        ],
    )
    .await?;
    Ok(())
}

/// The latest recorded run of a dataset.
pub async fn last_run(pg: &Pg, dataset_id: &str) -> Result<Option<Row>, Fail> {
    pg.one("select version, fingerprint, file_path, file_name, format from public.data_import_runs where dataset_id = $1 order by version desc limit 1", vec![json!(dataset_id)]).await
}

fn n0(v: Option<&Value>) -> i64 {
    match v.and_then(Value::as_f64) {
        Some(x) if x.is_finite() && x >= 0.0 => x.floor() as i64,
        _ => 0,
    }
}

/// Records the finished directory_import jobs (Admin › Directory's imports) that have no run yet, with the file's
/// fingerprint. Called every few seconds and before anything reads the history. A file changed after its import
/// finished gets no fingerprint (a re-import then compares rows).
pub async fn sync_runs(env: &DataEnv) -> Result<usize, Fail> {
    let jobs = env
        .pg
        .rows(
            "select j.id::text, j.dataset_id::text, j.payload, j.result, j.requested_by::text, j.started_at::text, j.finished_at::text, d.filename
               from public.directory_jobs j join public.directory_datasets d on d.id = j.dataset_id
              where j.kind = 'directory_import' and j.status = 'done' and coalesce(j.payload->>'data_child', '') = ''
                and not exists (select 1 from public.data_import_runs r where r.job_id = j.id)
              order by j.finished_at limit 50",
            vec![],
        )
        .await?;
    let root = env.dir.root();
    for j in &jobs {
        let p = j.get("payload").and_then(Value::as_object).cloned().unwrap_or_default();
        let local = p.get("local_path").and_then(Value::as_str).map(str::to_string);
        let fmt = p.get("format").and_then(Value::as_str).unwrap_or("");
        let from_db = fmt == "postgres" || fmt == "mysql";
        let (mut fp, mut bytes, mut mtime) = (None, None, None);
        if let Some(l) = local.as_deref().filter(|l| Path::new(l).exists()) {
            if let Ok(f) = fingerprint_file(Path::new(l)) {
                let finished = so(j, "finished_at").and_then(|x| parse_iso(&x));
                let changed_since = matches!((parse_iso(&f.mtime), finished), (Some(a), Some(b)) if a > b);
                fp = if changed_since { None } else { Some(f.fingerprint) };
                bytes = Some(f.bytes);
                mtime = Some(f.mtime);
            }
        }
        let r = j.get("result").and_then(Value::as_object).cloned().unwrap_or_default();
        let dsid = s(j, "dataset_id");
        let rejects = root.join("rejects").join(format!("{dsid}.csv"));
        let file_name = if from_db {
            if p.get("query").map(|q| !q.is_null() && q != "").unwrap_or(false) {
                Some("Custom query".to_string())
            } else {
                p.get("db_table").and_then(|t| t.get("name")).and_then(Value::as_str).or(p.get("table").and_then(Value::as_str)).map(str::to_string)
            }
        } else if let Some(l) = &local {
            Path::new(l).file_name().map(|n| n.to_string_lossy().to_string())
        } else {
            so(j, "filename")
        };
        let g = |k: &str| n0(r.get(k));
        let mut counts = Map::new();
        for (k, v) in [
            ("read", g("rows_read")),
            ("added", g("inserted")),
            ("updated", 0),
            ("duplicate", g("merged")),
            ("rejected", if rejects.exists() { g("invalid") + g("suppressed") } else { 0 }),
            ("blocked", g("blocked")),
            ("suppressed", g("suppressed")),
            ("invalid", g("invalid")),
        ] {
            counts.insert(k.into(), json!(v));
        }
        record_run(
            &env.pg,
            &RunRecord {
                dataset_id: dsid,
                kind: "import".into(),
                job_id: so(j, "id"),
                format: Some(if fmt.is_empty() { "csv".into() } else { fmt.into() }),
                file_name,
                file_path: local.clone(),
                file_bytes: bytes.or_else(|| local.as_deref().and_then(|l| std::fs::metadata(l).ok()).map(|m| m.len())),
                file_mtime: mtime,
                fingerprint: fp,
                rows_total: g("rows_read"),
                counts,
                imported_by: so(j, "requested_by"),
                started_at: so(j, "started_at"),
                finished_at: so(j, "finished_at"),
                ..Default::default()
            },
        )
        .await?;
    }
    Ok(jobs.len())
}

/// The fields a row's hash covers: every merged field the import keeps (email_status comes from checks, not the file).
pub fn hash_fields(dir: &dyn DirectoryHost) -> Vec<String> {
    dir.merge_fields().into_iter().filter(|f| f != "email_status").collect()
}

/// md5 of a normalised row; with `hide_blocked`, a region-blocked row's fields count as empty, as the import stores
/// them. `staged`: a staged row (normalise output), whose seniority and department include the title's reading; the
/// stored source row keeps only what a seniority or department column said (seniority_column, department_column).
pub fn row_hash_sql(fields: &[String], alias: &str, hide_blocked: bool, staged: bool) -> String {
    let a = if alias.is_empty() { String::new() } else { format!("{alias}.") };
    let col = |f: &str| if staged && (f == "seniority" || f == "department") { format!("{f}_column") } else { f.to_string() };
    let v = |f: &str| if hide_blocked { format!("case when not {a}region_blocked then {a}{} end", col(f)) } else { format!("{a}{}", col(f)) };
    let parts: Vec<String> = fields.iter().map(String::as_str).chain(std::iter::once("extra")).map(|f| format!("coalesce({}, chr(30))", v(f))).collect();
    format!("md5(concat_ws(chr(31), {}, {a}region_blocked::varchar))", parts.join(", "))
}

/// The person key of a normalised (staged) row, as the import resolves it.
pub const STAGE_KEY: &str = "case when reason is null then (case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url end) end";

/// The folder of a dataset's source rows.
pub fn dataset_source_dir(dir: &dyn DirectoryHost, dataset_id: &str) -> PathBuf {
    dir.source_root().join(format!("ds={dataset_id}"))
}

/// Every source file holding rows of this dataset (its own folder, plus the one-off "legacy" file of a directory
/// imported before source rows).
pub fn dataset_source_files(dir: &dyn DirectoryHost, dataset_id: &str) -> Vec<PathBuf> {
    let own = format!("{}/", dataset_source_dir(dir, dataset_id).display());
    dir.source_files().into_iter().filter(|f| f.to_string_lossy().starts_with(&own) || f.to_string_lossy().contains("ds=legacy/")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn row_hash_covers_every_kept_field_and_the_block_flag() {
        let f = vec!["email".to_string(), "seniority".to_string()];
        assert_eq!(
            row_hash_sql(&f, "s", true, true),
            "md5(concat_ws(chr(31), coalesce(case when not s.region_blocked then s.email end, chr(30)), coalesce(case when not s.region_blocked then s.seniority_column end, chr(30)), coalesce(case when not s.region_blocked then s.extra end, chr(30)), s.region_blocked::varchar))"
        );
        assert_eq!(row_hash_sql(&f, "", false, false), "md5(concat_ws(chr(31), coalesce(email, chr(30)), coalesce(seniority, chr(30)), coalesce(extra, chr(30)), region_blocked::varchar))");
    }
}
