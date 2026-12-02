//! Re-importing and re-cleaning a dataset (docs/Plan.md 10.20; imports.ts and diff.ts), as jobs:
//!   data_reimport  the same file (or a newer one, or the database again): an unchanged fingerprint means nothing to
//!                  do; else read it and apply only the rows that were added, changed or removed, as the dataset's
//!                  next version
//!   data_reclean   the dataset's file or database read again with the current normaliser, every row replaced; when
//!                  the file isn't on this Mac any more, its people are merged again from their source rows
//! Both resumable from their checkpoint, with progress every 0.5 s.
//!
//! Applying the difference, on the merged-records layer:
//!   1. the file (or database) is read and normalised as an import does;
//!   2. its rows are compared with the dataset's source rows by a hash of their normalised fields: unchanged, added
//!      (a new hash) and removed (a stored hash that's gone);
//!   3. the added rows go through the Directory's own import job (a child directory_import of the same dataset), so
//!      they are matched through the key indexes, merged with provenance and indexed like any import;
//!   4. the removed rows are taken out of the source files and the people they belonged to are recomputed from their
//!      remaining source rows and change rows: a changed row's person keeps their id and takes the new values; a
//!      person left with no rows goes.
//!
//! Re-cleaning is the same with every row "added" and every old row "removed".

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Map, Value};

use super::duck::{get_n, Duck};
use super::fingerprint::{fingerprint_file, fingerprint_of_rows};
use super::host::{free_mail_from_definition, OpenSource};
use super::jobs::{audit, make_data_task, Ctx, Fail, OnFail, TaskFn};
use super::pg::{s, so, Pg};
use super::runs::{dataset_source_files, hash_fields, last_run, record_run, row_hash_sql, sync_runs, RunRecord, STAGE_KEY};
use super::trash::recompute_all;
use super::util::{dots, left, lit, lit_path, rm_rf, short};
use super::DataEnv;
use crate::db::Role;

pub fn is_db(p: &Value) -> bool {
    matches!(p.get("format").and_then(Value::as_str), Some("postgres") | Some("mysql"))
}

/// Where a dataset's last import read from (a file on this Mac or a saved database connection).
pub async fn last_source(pg: &Pg, dataset_id: &str) -> Result<Option<Value>, Fail> {
    let r = pg
        .one(
            "select payload from public.directory_jobs where dataset_id = $1 and status = 'done'
               and ((kind = 'directory_import' and coalesce(payload->>'data_child', '') = '') or kind = 'data_reimport')
              order by created_at desc limit 1",
            vec![json!(dataset_id)],
        )
        .await?
        .and_then(|r| r.get("payload").cloned());
    if let Some(p) = r {
        let src = p.get("source").cloned().unwrap_or(p);
        let has = |k: &str| src.get(k).map(|v| !v.is_null() && v != "").unwrap_or(false);
        if has("local_path") || has("connection_id") {
            return Ok(Some(src));
        }
    }
    // A restored dataset's jobs went with it: its recorded runs still say which file it came from.
    let run = pg.one("select file_path, format from public.data_import_runs where dataset_id = $1 and file_path is not null order by version desc limit 1", vec![json!(dataset_id)]).await?;
    Ok(run.map(|r| json!({ "local_path": s(&r, "file_path"), "format": so(&r, "format").unwrap_or_else(|| "csv".into()) })))
}

struct Dataset {
    id: String,
    mapping: Value,
    headers: Vec<String>,
    keep_blocked: bool,
}

async fn dataset(pg: &Pg, id: Option<&str>) -> Result<Dataset, Fail> {
    let r = match id {
        Some(id) => pg.one("select id::text, name, mapping, headers, keep_blocked, status from public.directory_datasets where id = $1", vec![json!(id)]).await?,
        None => None,
    };
    let r = r.ok_or_else(|| Fail::permanent("This dataset was deleted."))?;
    Ok(Dataset {
        id: s(&r, "id"),
        mapping: r.get("mapping").cloned().unwrap_or(json!({})),
        headers: r.get("headers").and_then(Value::as_array).map(|a| a.iter().map(|h| h.as_str().map(str::to_string).unwrap_or_else(|| h.to_string())).collect()).unwrap_or_default(),
        keep_blocked: r.get("keep_blocked").and_then(Value::as_bool).unwrap_or(false),
    })
}

/// Builds the normaliser's lookups (free-mail domains, the platform suppression list) on this connection.
async fn prepare_normaliser(env: &DataEnv, d: &mut Duck) -> Result<(), Fail> {
    let def = env.pg.one("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d", vec![]).await?.map(|r| s(&r, "d")).unwrap_or_default();
    let supps: Vec<String> = env.pg.rows("select value from public.outreach_platform_suppressions", vec![]).await?.iter().map(|r| s(r, "value")).collect();
    env.dir.prepare_normaliser(d, free_mail_from_definition(&def), supps).await
}

/// Records a database refresh's last run on the dataset (Admin › Data › Imports shows it).
pub async fn note_refresh(pg: &Pg, dataset_id: &str, refresh: bool, ok: bool, result: &str) -> Result<(), Fail> {
    if !refresh {
        return Ok(());
    }
    pg.exec(
        "insert into public.data_dataset_meta (dataset_id, refresh_last_at, refresh_last_ok, refresh_last_result, updated_at) values ($1, now(), $2, left($3, 1000), now())
         on conflict (dataset_id) do update set refresh_last_at = now(), refresh_last_ok = $2, refresh_last_result = left($3, 1000), updated_at = now()",
        vec![json!(dataset_id), json!(ok), json!(result)],
    )
    .await?;
    Ok(())
}

fn base(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

pub fn reimport_task(env: Arc<DataEnv>) -> TaskFn {
    let e2 = env.clone();
    let on_fail: OnFail = Arc::new(move |job, message| {
        let env = e2.clone();
        Box::pin(async move {
            rm_rf(&env.dir.root().join("imports").join(&job.id));
            if job.payload_true("refresh") {
                if let Some(d) = &job.dataset_id {
                    let _ = note_refresh(&env.pg, d, true, false, &message).await;
                }
            }
        })
    });
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_reimport",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { reimport_run(&env, &ctx).await })
        }),
        Some(on_fail),
    )
}

async fn check_file(env: &DataEnv, file: Option<&str>, source: &Value, headers: &[String]) -> Result<(), Fail> {
    match file {
        Some(f) if Path::new(f).exists() => env.dir.check_columns(PathBuf::from(f), source.clone(), headers.to_vec()).await,
        Some(f) => Err(Fail::Permanent(format!("The file isn't there any more: {f}"))),
        None => Err(Fail::permanent("This dataset was uploaded, so there's no file to read again. Choose the file.")),
    }
}

async fn reimport_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let pg = &env.pg;
    let ds = dataset(pg, ctx.job.dataset_id.as_deref().or(ctx.job.payload.get("dataset_id").and_then(Value::as_str))).await?;
    let source = ctx.job.payload.get("source").cloned().unwrap_or(json!({}));
    let refresh = ctx.job.payload_true("refresh");
    let from_db = is_db(&source);
    let file = if from_db { None } else { source.get("local_path").and_then(Value::as_str).map(str::to_string) };
    if ctx.cp_str("phase").is_none() {
        ctx.set_cp("phase", json!("check"));
    }
    let work = env.dir.root().join("imports").join(&ctx.job.id);
    let mut d = env.dir.connect()?;
    if ctx.cp_str("phase").as_deref() == Some("check") {
        ctx.stage("Checking the file", &if from_db { "Connecting to the database".to_string() } else { format!("Checking {}", file.as_deref().map(base).unwrap_or_else(|| "the file".into())) }, 1.0);
        sync_runs(env).await?;
        if !from_db {
            check_file(env, file.as_deref(), &source, &ds.headers).await?;
            let f = file.clone().unwrap_or_default();
            let fp = fingerprint_file(Path::new(&f))?;
            let last = last_run(pg, &ds.id).await?;
            if !ctx.job.payload_true("force") && last.as_ref().and_then(|l| so(l, "fingerprint")).as_deref() == Some(fp.fingerprint.as_str()) {
                ctx.set_result("unchanged", json!(true));
                note_refresh(pg, &ds.id, refresh, true, "No changes since the last import.").await?;
                return Ok(format!("No changes: {} is the same as at the last import.", base(&f)));
            }
            ctx.set_cp("fp", json!({ "fingerprint": fp.fingerprint, "bytes": fp.bytes, "mtime": fp.mtime }));
        }
        ctx.set_cp("phase", json!("read"));
        ctx.save().await;
    }
    if ctx.cp_str("phase").as_deref() == Some("read") {
        prepare_normaliser(env, &mut d).await?;
        d.run("set preserve_insertion_order = true").await?;
        read_source(env, ctx, &mut d, file.as_deref(), &source, &ds, &work, "Reading rows", 2.0, 38.0).await?;
        ctx.check()?;
        ctx.set_cp("phase", json!("apply"));
        ctx.save().await;
    }
    let fp = ctx.cp("fp").filter(|v| !v.is_null());
    let kind = if refresh { "refresh" } else { "reimport" };
    let mode = if ctx.job.payload_true("all") { "all" } else { "diff" };
    apply_and_finish(env, ctx, &mut d, &ds, &work, kind, &source, fp, None, mode).await
}

/// data_reclean: the dataset's file or database read again, every row through the current normaliser, its old rows
/// replaced (people keep their ids: the new rows find them through the key indexes). Without its file, its people are
/// merged again from their source rows with the current rules.
pub fn reclean_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_reclean",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { reclean_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn reclean_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let pg = &env.pg;
    let dir = &*env.dir;
    let ds = dataset(pg, ctx.job.dataset_id.as_deref().or(ctx.job.payload.get("dataset_id").and_then(Value::as_str))).await?;
    if ctx.cp_str("phase").is_none() {
        let src = last_source(pg, &ds.id).await?;
        let available = src.as_ref().map(|s| if is_db(s) { s.get("connection_id").map(|c| !c.is_null() && c != "").unwrap_or(false) } else { s.get("local_path").and_then(Value::as_str).map(|p| Path::new(p).exists()).unwrap_or(false) }).unwrap_or(false);
        ctx.set_cp("source", if available { src.unwrap_or(Value::Null) } else { Value::Null });
        ctx.set_cp("phase", json!(if available { "read" } else { "merge" }));
        ctx.save().await;
    }
    let work = dir.root().join("imports").join(&ctx.job.id);
    let mut d = dir.connect()?;
    if ctx.cp_str("phase").as_deref() == Some("merge") {
        // No file to read: merge the dataset's people again from their source rows and change rows.
        let files = dataset_source_files(dir, &ds.id);
        if files.is_empty() {
            return Err(Fail::permanent("This dataset has no stored rows and its file isn't on this Mac. Re-import it from its file."));
        }
        ctx.stage("Merging again", if dir.locked() { "Waiting for another change to the directory to finish" } else { "Finding the dataset's people" }, 5.0);
        let n = {
            let _lock = dir.lock().await;
            let ids: Vec<i64> = d
                .rows(format!(
                    "select distinct person_id as id from read_parquet([{}], union_by_name = true) where dataset_id = {} and person_id is not null",
                    files.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", "),
                    lit(&ds.id)
                ))
                .await?
                .iter()
                .map(|r| get_n(r, "id"))
                .collect();
            recompute_all(ctx, dir, &ids, |done, total, _| ("Merging again".into(), format!("{} of {} people", short(done as f64), short(total as f64)), 5.0 + 90.0 * (done as f64 / total.max(1) as f64))).await?;
            ids.len()
        };
        ctx.set_result("people_updated", json!(n));
        audit(pg, ctx.job.requested_by.as_deref(), "admin.data_dataset_recleaned", "directory_dataset", Some(&ds.id), json!({ "job_id": ctx.job.id, "merged_only": true, "people": n })).await?;
        return Ok(format!("{} people merged again with the current rules. Its file isn't on this Mac, so its rows weren't normalised again; re-import the file for that.", short(n as f64)));
    }
    let source = ctx.cp("source").unwrap_or(Value::Null);
    let file = if is_db(&source) { None } else { source.get("local_path").and_then(Value::as_str).map(str::to_string) };
    if ctx.cp_str("phase").as_deref() == Some("read") {
        if file.is_some() {
            check_file(env, file.as_deref(), &source, &ds.headers).await?;
        }
        prepare_normaliser(env, &mut d).await?;
        d.run("set preserve_insertion_order = true").await?;
        read_source(env, ctx, &mut d, file.as_deref(), &source, &ds, &work, "Cleaning rows", 2.0, 38.0).await?;
        ctx.check()?;
        ctx.set_cp("phase", json!("apply"));
        ctx.save().await;
    }
    let keep = last_run(pg, &ds.id).await?.and_then(|r| so(&r, "fingerprint"));
    apply_and_finish(env, ctx, &mut d, &ds, &work, "reclean", &source, None, keep, "all").await
}

#[allow(clippy::too_many_arguments)]
async fn apply_and_finish(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut Duck, ds: &Dataset, work: &Path, kind: &str, source: &Value, fingerprint: Option<Value>, keep_fp: Option<String>, mode: &str) -> Result<String, Fail> {
    let pg = &env.pg;
    if ctx.cp_str("phase").as_deref() == Some("apply") {
        // The dataset's counts before the child import overwrites them with its own.
        if ctx.cp("before").is_none() {
            let b = pg.one("select rows_imported as imported, rows_merged as merged from public.directory_datasets where id = $1", vec![json!(ds.id)]).await?;
            ctx.set_cp("before", json!({ "imported": b.as_ref().map(|r| super::pg::i(r, "imported")).unwrap_or(0), "merged": b.as_ref().map(|r| super::pg::i(r, "merged")).unwrap_or(0) }));
        }
        let counts = apply_dataset(env, ctx, d, ds, work, mode, 40.0, 55.0).await?;
        ctx.set_cp("counts", Value::Object(counts.clone()));
        let g = |k: &str| counts.get(k).and_then(Value::as_i64).unwrap_or(0);
        if mode == "diff" && g("rows_added") == 0 && g("rows_changed") == 0 && g("rows_removed") == 0 {
            ctx.set_result("unchanged", json!(true));
            if kind == "refresh" {
                note_refresh(pg, &ds.id, true, true, "No changes since the last import.").await?;
            }
            rm_rf(work);
            return Ok("No changes: every row is the same as at the last import.".into());
        }
        ctx.push_history(format!(
            "{} rows added, {} changed, {} removed, {} unchanged",
            short(g("rows_added") as f64),
            short(g("rows_changed") as f64),
            short(g("rows_removed") as f64),
            short(g("rows_unchanged") as f64)
        ));
        ctx.set_cp("phase", json!("finish"));
        ctx.save().await;
    }
    let mut n = ctx.cp("counts").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let g = |n: &Map<String, Value>, k: &str| n.get(k).and_then(Value::as_i64).unwrap_or(0);
    ctx.stage("Finishing", "Saving the rejects file", 96.0);
    let rejected = write_rejects(env, d, work, &env.dir.root().join("rejects").join(format!("{}.csv", ds.id))).await?;
    n.insert("rejected".into(), json!(rejected));
    ctx.stage("Finishing", "Updating the dataset", 98.0);
    let before = ctx.cp("before").unwrap_or(json!({}));
    pg.exec(
        "update public.directory_datasets set status = 'ready', error = null, imported_at = now(), rows_read = $2, rows_invalid = $3, rows_suppressed = $4,
           rows_blocked = $5, rows_imported = $6, rows_merged = $7, updated_at = now() where id = $1",
        vec![
            json!(ds.id),
            json!((g(&n, "rows_total") + g(&n, "invalid") + g(&n, "suppressed")).min(2_147_483_647)),
            json!(g(&n, "invalid")),
            json!(g(&n, "suppressed")),
            json!(g(&n, "blocked")),
            json!(before["imported"].as_i64().unwrap_or(0) + g(&n, "people_added")),
            json!(before["merged"].as_i64().unwrap_or(0)),
        ],
    )
    .await?;
    let mut fp = fingerprint.as_ref().and_then(|f| f["fingerprint"].as_str().map(str::to_string)).or(keep_fp);
    if fp.is_none() && is_db(source) {
        let r = d
            .one(format!(
                "select md5(string_agg({}, '' order by ord)) as h from read_parquet({}) where reason is null",
                row_hash_sql(&hash_fields(&*env.dir), "", false, true),
                lit_path(&work.join("stage-*.parquet"))
            ))
            .await?;
        fp = Some(fingerprint_of_rows(r.get("h").and_then(Value::as_str).unwrap_or("")));
    }
    let local = source.get("local_path").and_then(Value::as_str).map(str::to_string);
    let file_name = if let Some(l) = &local {
        Some(base(l))
    } else if is_db(source) {
        Some(if source.get("query").map(|q| !q.is_null() && q != "").unwrap_or(false) { "Custom query".into() } else { source["db_table"]["name"].as_str().unwrap_or("").to_string() }).filter(|x| !x.is_empty())
    } else {
        None
    };
    let mut counts = Map::new();
    for (k, src) in [
        ("read", "rows_total"),
        ("added", "people_added"),
        ("updated", "people_updated"),
        ("removed", "people_removed"),
        ("rows_added", "rows_added"),
        ("rows_changed", "rows_changed"),
        ("rows_removed", "rows_removed"),
        ("unchanged", "rows_unchanged"),
        ("rejected", "rejected"),
        ("blocked", "blocked"),
        ("suppressed", "suppressed"),
        ("invalid", "invalid"),
    ] {
        counts.insert(k.into(), json!(g(&n, src)));
    }
    record_run(
        pg,
        &RunRecord {
            dataset_id: ds.id.clone(),
            kind: kind.into(),
            job_id: Some(ctx.job.id.clone()),
            format: source.get("format").and_then(Value::as_str).map(str::to_string),
            file_name,
            file_path: local,
            file_bytes: fingerprint.as_ref().and_then(|f| f["bytes"].as_u64()),
            file_mtime: fingerprint.as_ref().and_then(|f| f["mtime"].as_str().map(str::to_string)),
            fingerprint: fp,
            rows_total: g(&n, "rows_total"),
            counts,
            imported_by: ctx.job.requested_by.clone(),
            started_at: ctx.job.started_at.clone(),
            ..Default::default()
        },
    )
    .await?;
    let line = if kind == "reclean" {
        format!("{} rows cleaned again: {} new people, {} removed", short(g(&n, "rows_total") as f64), short(g(&n, "people_added") as f64), short(g(&n, "people_removed") as f64))
    } else {
        format!(
            "{} rows added, {} changed, {} removed ({} new people, {} removed)",
            short(g(&n, "rows_added") as f64),
            short(g(&n, "rows_changed") as f64),
            short(g(&n, "rows_removed") as f64),
            short(g(&n, "people_added") as f64),
            short(g(&n, "people_removed") as f64)
        )
    };
    if kind == "refresh" {
        note_refresh(pg, &ds.id, true, true, &line).await?;
    }
    let mut details = json!({ "job_id": ctx.job.id, "kind": kind });
    for (k, v) in &n {
        details[k] = v.clone();
        ctx.set_result(k, v.clone());
    }
    audit(pg, ctx.job.requested_by.as_deref(), if kind == "reclean" { "admin.data_dataset_recleaned" } else { "admin.data_dataset_reimported" }, "directory_dataset", Some(&ds.id), details).await?;
    rm_rf(work);
    Ok(line)
}

// ---------------------------------------------------------------- reading a source (diff.ts readSource, loadChunk)

pub fn col_list(width: usize) -> String {
    (0..width.max(1)).map(|i| format!("c{i}")).collect::<Vec<_>>().join(", ")
}

/// Loads one chunk into the temp table `raw` (c0..c<width-1>, text) and the lines DuckDB couldn't read into `rej`,
/// with the same options as the Directory's import.
async fn load_chunk(d: &mut Duck, chunk: &super::host::Chunk, kind: &str, delimiter: &str, encoding: &str, width: usize) -> Result<(), Fail> {
    let header = chunk.header && kind == "csv";
    let cols_def = format!("{{{}}}", (0..width).map(|i| format!("'c{i}': 'VARCHAR'")).collect::<Vec<_>>().join(", "));
    let opts = |parallel: bool| {
        [
            format!("header = {header}"),
            format!("delim = {}", lit(if kind == "csv" { delimiter } else { "," })),
            "quote = '\"'".into(),
            "escape = '\"'".into(),
            "auto_detect = false".into(),
            format!("columns = {cols_def}"),
            "null_padding = true".into(),
            "strict_mode = false".into(),
            "ignore_errors = true".into(),
            "store_rejects = true".into(),
            "rejects_table = 'rej'".into(),
            "rejects_scan = 'rej_scan'".into(),
            "max_line_size = 10000000".into(),
            format!("parallel = {parallel}"),
            format!("encoding = {}", lit(if kind == "csv" { encoding } else { "utf-8" })),
        ]
        .join(", ")
    };
    d.run("drop table if exists rej; drop table if exists rej_scan").await?;
    let f = lit_path(&chunk.file);
    if chunk.format == "parquet" {
        d.run(format!("create or replace temp table raw as select {} from read_parquet({f}) where ok", col_list(width))).await?;
        d.run(format!(
            "create or replace temp table rej as select (file_row_number + 1)::bigint as line, 'UNREADABLE' as error_type,
               'not valid JSON' as error_message, line as csv_line from read_parquet({f}, file_row_number = true) where not ok"
        ))
        .await?;
        return Ok(());
    }
    match d.run(format!("create or replace temp table raw as select * from read_csv({f}, {})", opts(chunk.parallel))).await {
        Ok(()) => Ok(()),
        Err(e) if chunk.parallel && e.message().to_lowercase().contains("parallel") => d.run(format!("create or replace temp table raw as select * from read_csv({f}, {})", opts(false))).await,
        Err(e) => Err(e),
    }
}

/// Reads a file or database into the job's work folder: src-<n>.parquet (ord + raw columns) and stage-<n>.parquet
/// (normalised). Resumable by chunk.
#[allow(clippy::too_many_arguments)]
async fn read_source(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut Duck, file: Option<&str>, payload: &Value, ds: &Dataset, work: &Path, stage_name: &str, from: f64, span: f64) -> Result<(i64, i64), Fail> {
    let width = ds.headers.len().max(1);
    let mut cp = ctx.cp("read").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let mut chunk_no = cp.get("chunk").and_then(Value::as_u64).unwrap_or(0);
    let mut rows_before = cp.get("rows_before").and_then(Value::as_i64).unwrap_or(0);
    fs::create_dir_all(work)?;
    let re = regex::Regex::new(r"^(?:stage|prej|src)-(\d+)\.").unwrap();
    for e in fs::read_dir(work)?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if let Some(c) = re.captures(&name) {
            if c[1].parse::<u64>().unwrap_or(0) >= chunk_no {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    let kind = payload.get("format").and_then(Value::as_str).unwrap_or("csv").to_string();
    let mut opened = env
        .dir
        .open_source(OpenSource {
            file: file.map(Path::new),
            payload,
            work,
            cursor: cp.get("cursor").cloned().unwrap_or(json!({})),
            width,
            chunk_bytes: env.chunk_bytes,
            first_index: chunk_no,
        })
        .await?;
    let mut unreadable = ctx.result_num("unreadable") as i64;
    let t0 = Instant::now();
    let start_rows = rows_before;
    let mut bytes_done = cp.get("bytes").and_then(Value::as_f64).unwrap_or(0.0);
    let plan_view = "rawv";
    let delimiter = payload.get("delimiter").and_then(Value::as_str).unwrap_or(",").to_string();
    let encoding = payload.get("encoding").and_then(Value::as_str).unwrap_or("utf-8").to_string();
    let show = |rows_before: i64, bytes_done: f64, live: (f64, String), unit: &str, total: Option<f64>| {
        let done = if unit == "rows" { rows_before as f64 } else { bytes_done.max(live.0) };
        let frac = match total {
            Some(t) if t > 0.0 => (done / t).min(0.99),
            _ => 1.0 - (-(rows_before as f64) / 1e6).exp(),
        };
        let el = t0.elapsed().as_secs_f64().max(0.001);
        let rate = (rows_before - start_rows) as f64 / el;
        let remain = if frac > 0.02 { el * 1000.0 / frac * (1.0 - frac) } else { f64::NAN };
        let r = format!("{} rows", short(rows_before as f64));
        let rt = if rate > 0.0 { format!("{} rows/s", short(rate.round())) } else { String::new() };
        let no_total = if total.is_none() { "the source doesn't say how many rows it has" } else { "" };
        ctx.stage(stage_name, &dots(&[&r, &rt, &left(remain), &live.1, no_total]), from + frac * span);
    };
    let out = async {
        show(rows_before, bytes_done, opened.live(), opened.unit(), opened.total());
        while let Some(chunk) = opened.next_chunk().await? {
            ctx.check()?;
            let pad = format!("{chunk_no:06}");
            load_chunk(d, &chunk, &kind, &delimiter, &encoding, width).await?;
            d.run(format!("create or replace temp view rawv as select ({rows_before} + rowid)::bigint as ord, * from raw")).await?;
            d.run(format!("copy (select ord, {} from rawv) to {} (format parquet, compression zstd)", col_list(width), lit_path(&work.join(format!("src-{pad}.parquet"))))).await?;
            let people = env.dir.normalise_sql(d, plan_view, &ds.mapping, &ds.headers).await?;
            d.run(format!("copy ({people}) to {} (format parquet, compression zstd)", lit_path(&work.join(format!("stage-{pad}.parquet"))))).await?;
            let st = d.count("select count(*) as n from raw").await?;
            let header = chunk.header && kind == "csv";
            let pr = d.count("select count(*) as n from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')").await?;
            if pr > 0 {
                d.run(format!(
                    "copy (select {rows_before} + line - {} as row, 'Couldn''t read this row: ' || error_message as reason, left(csv_line, 500) as line
                       from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) to {} (format parquet)",
                    if header { 1 } else { 0 },
                    lit_path(&work.join(format!("prej-{pad}.parquet")))
                ))
                .await?;
                unreadable += pr;
            }
            let _ = fs::remove_file(&chunk.file);
            rows_before += st + pr;
            chunk_no += 1;
            bytes_done = chunk.bytes_done;
            cp.insert("chunk".into(), json!(chunk_no));
            cp.insert("rows_before".into(), json!(rows_before));
            cp.insert("cursor".into(), chunk.next.clone());
            cp.insert("bytes".into(), json!(bytes_done));
            ctx.set_cp("read", Value::Object(cp.clone()));
            ctx.set_result("unreadable", json!(unreadable));
            show(rows_before, bytes_done, opened.live(), opened.unit(), opened.total());
            ctx.save().await;
        }
        Ok::<_, Fail>(())
    }
    .await;
    opened.close().await;
    out?;
    Ok((rows_before, unreadable))
}

// ---------------------------------------------------------------- comparing and applying (diff.ts applyDataset)

/// Compares the rows in `work` (src-*, stage-*) with the dataset's source rows and applies the difference. `mode
/// "all"` re-imports every row and removes every old one (re-cleaning). Resumable: each step is checkpointed.
#[allow(clippy::too_many_arguments)]
async fn apply_dataset(env: &DataEnv, ctx: &Arc<Ctx>, d: &mut Duck, ds: &Dataset, work: &Path, mode: &str, from: f64, span: f64) -> Result<Map<String, Value>, Fail> {
    let dir = &*env.dir;
    let pg = &env.pg;
    let mut cp = ctx.cp("diff").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let save_cp = |cp: &Map<String, Value>| ctx.set_cp("diff", Value::Object(cp.clone()));
    let dsl = lit(&ds.id);
    let stage_glob = work.join("stage-*.parquet");
    let src_glob = work.join("src-*.parquet");
    let width = ds.headers.len().max(1);
    let added_file = work.join("d_added.parquet");
    let removed_file = work.join("d_removed.parquet");
    let fields = hash_fields(dir);

    // A very large file kept no source rows to compare with: it can't be compared or re-cleaned row by row.
    if dir.not_kept_datasets().contains(&ds.id) {
        return Err(Fail::Other(
            "This dataset was a very large file, so climbOS didn't keep a copy of its original rows to compare with. To update it, delete it and import the new file.".into(),
        ));
    }
    // ------------------------------------------------------------ 1. compare
    if cp.get("diffed") != Some(&json!(true)) {
        ctx.stage("Comparing rows", "Hashing this file's rows and the dataset's stored rows", from);
        let old_files = dataset_source_files(dir, &ds.id);
        cp.insert("old_files".into(), json!(old_files));
        cp.insert("people_before".into(), json!(dir.manifest().total("people")));
        let old_rel = if old_files.is_empty() {
            "(select null::varchar as file, null::bigint as row, null::bigint as person_id, null::varchar as k, null::varchar as h where false)".to_string()
        } else {
            format!(
                "(select filename as file, row, person_id, case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url end as k, {} as h
                   from read_parquet({}, filename = true, union_by_name = true, hive_partitioning = false) where dataset_id = {dsl})",
                row_hash_sql(&fields, "", false, false),
                dir.with_stub("source", &old_files)
            )
        };
        // Rows the import keeps: usable, and (unless the dataset keeps them) not region-blocked.
        let new_rel = format!(
            "(select ord, {STAGE_KEY} as k, {} as h from read_parquet({}) where reason is null {})",
            row_hash_sql(&fields, "", false, true),
            lit_path(&stage_glob),
            if ds.keep_blocked { "" } else { "and not region_blocked" }
        );
        d.run(format!("create or replace temp table d_old as select * from {old_rel}")).await?;
        d.run(format!("create or replace temp table d_new as select * from {new_rel}")).await?;
        let all = mode == "all";
        d.run(format!("copy (select * from d_new n {}) to {} (format parquet)", if all { "" } else { "where not exists (select 1 from d_old o where o.h = n.h)" }, lit_path(&added_file))).await?;
        d.run(format!("copy (select * from d_old o {}) to {} (format parquet)", if all { "" } else { "where not exists (select 1 from d_new n where n.h = o.h)" }, lit_path(&removed_file))).await?;
        let added = format!("read_parquet({})", lit_path(&added_file));
        let removed = format!("read_parquet({})", lit_path(&removed_file));
        let rc = d
            .one(format!(
                "select (select count(*) from d_new) as total,
                   (select count(*) from {added} a where a.k is null or a.k not in (select k from {removed} where k is not null)) as added,
                   (select count(*) from {added} a where a.k in (select k from {removed} where k is not null)) as changed,
                   (select count(*) from {removed} r where r.k is null or r.k not in (select k from {added} where k is not null)) as removed,
                   (select count(*) from d_new) - (select count(*) from {added}) as unchanged"
            ))
            .await?;
        let nc = d
            .one(format!(
                "select count(*) filter (where reason is not null and reason <> 'suppressed') as invalid, count(*) filter (where reason = 'suppressed') as suppressed,
                   count(*) filter (where reason is null and region_blocked) as blocked from read_parquet({})",
                lit_path(&stage_glob)
            ))
            .await?;
        let total = get_n(&rc, "total");
        let removed_all = if all { d.count(format!("select count(*) as n from {removed}")).await? } else { get_n(&rc, "removed") };
        cp.insert(
            "counts".into(),
            json!({
                "rows_total": total,
                "rows_added": if all { total } else { get_n(&rc, "added") },
                "rows_changed": if all { 0 } else { get_n(&rc, "changed") },
                "rows_removed": removed_all,
                "rows_unchanged": if all { 0 } else { get_n(&rc, "unchanged") },
                "people_added": 0, "people_updated": 0, "people_removed": 0,
                "invalid": get_n(&nc, "invalid"), "suppressed": get_n(&nc, "suppressed"), "blocked": get_n(&nc, "blocked"), "rejected": 0,
            }),
        );
        d.run("drop table if exists d_old; drop table if exists d_new").await?;
        cp.insert("diffed".into(), json!(true));
        save_cp(&cp);
        ctx.save().await;
    }
    let mut counts = cp.get("counts").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let added_n = d.count(format!("select count(*) as n from read_parquet({})", lit_path(&added_file))).await?;
    let removed_n = d.count(format!("select count(*) as n from read_parquet({})", lit_path(&removed_file))).await?;

    // ------------------------------------------------------------ 2. the added rows, through the Directory's import
    if added_n > 0 && cp.get("child_done") != Some(&json!(true)) {
        if cp.get("child_job").and_then(Value::as_str).is_none() {
            let csv = work.join("added.csv");
            // The rows as the file had them (the import reads the first line as the header).
            d.run(format!(
                "copy (select {} from read_parquet({}) where ord in (select ord from read_parquet({})) order by ord)
                   to {} (header, delimiter ',', quote '\"', escape '\"')",
                col_list(width),
                lit_path(&src_glob),
                lit_path(&added_file),
                lit_path(&csv)
            ))
            .await?;
            let id = pg
                .rows_as(
                    Role::ServiceRole,
                    ctx.job.requested_by.as_deref(),
                    "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress, enqueued_at)
                     values ('directory_import', $1, $2, $3::jsonb, $4::jsonb, now()) returning id::text",
                    vec![
                        json!(ds.id),
                        json!(ctx.job.requested_by),
                        json!({ "local_path": csv, "format": "csv", "delimiter": ",", "encoding": "utf-8", "rows_estimate": added_n, "data_child": ctx.job.id }),
                        json!({ "stage": "Waiting to start", "detail": format!("{} added or changed rows", short(added_n as f64)), "percent": 0 }),
                    ],
                )
                .await?
                .first()
                .map(|r| s(r, "id"))
                .unwrap_or_default();
            cp.insert("child_job".into(), json!(id));
            save_cp(&cp);
            ctx.save().await;
        }
        // Run here (it is never queued on its own), mirroring its bar into this job's.
        let child = cp.get("child_job").and_then(Value::as_str).unwrap_or("").to_string();
        let mirror = {
            let (pg, ctx, child) = (pg.clone(), ctx.clone(), child.clone());
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(ctx.every).await;
                    if let Ok(Some(r)) = pg.one("select progress from public.directory_jobs where id = $1", vec![json!(child)]).await {
                        let p = r.get("progress").cloned().unwrap_or(json!({}));
                        let txt = dots(&[p["stage"].as_str().unwrap_or(""), p["detail"].as_str().unwrap_or("")]);
                        ctx.stage("Importing added rows", if txt.is_empty() { "Starting" } else { &txt }, from + (0.1 + p["percent"].as_f64().unwrap_or(0.0) / 100.0 * 0.55) * span);
                    }
                }
            })
        };
        let r = dir.run_import(child.clone(), ctx.abort_flag()).await;
        mirror.abort();
        if let Err(e) = r {
            if ctx.halt() {
                return Err(Fail::Paused("climbOS is closing.".into()));
            }
            return Err(e);
        }
        let j = pg.one("select status, error from public.directory_jobs where id = $1", vec![json!(child)]).await?;
        if j.as_ref().map(|j| s(j, "status")).as_deref() != Some("done") {
            return Err(Fail::Permanent(j.and_then(|j| so(&j, "error")).unwrap_or_else(|| "Importing the added rows didn't finish.".into())));
        }
        cp.insert("child_done".into(), json!(true));
        save_cp(&cp);
        ctx.save().await;
    }
    let before = cp.get("people_before").and_then(Value::as_i64).unwrap_or_else(|| dir.manifest().total("people"));
    counts.insert("people_added".into(), json!((dir.manifest().total("people") - before).max(0)));

    // ------------------------------------------------------------ 3. the removed rows: out of the source files, people recomputed
    if removed_n > 0 && cp.get("removed_done") != Some(&json!(true)) {
        ctx.stage("Removing old rows", &if dir.locked() { "Waiting for another change to the directory to finish".to_string() } else { format!("{} rows no longer in the file", short(removed_n as f64)) }, from + 0.7 * span);
        let _lock = dir.lock().await;
        ctx.check()?;
        let removed = format!("read_parquet({})", lit_path(&removed_file));
        let ids: Vec<i64> = d.rows(format!("select distinct person_id as id from {removed} where person_id is not null")).await?.iter().map(|r| get_n(r, "id")).collect();
        // Each old source file without the removed rows (matched by file, row number and hash).
        let old_files: Vec<PathBuf> = cp.get("old_files").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(PathBuf::from).collect()).unwrap_or_default();
        for f in old_files {
            if !f.exists() {
                continue;
            }
            let gone = format!("(dataset_id = {dsl} and (row::varchar || '|' || {}) in (select row::varchar || '|' || h from {removed} where file = {}))", row_hash_sql(&fields, "", false, false), lit_path(&f));
            // Through the schema stub: a file written before a column existed reads it as empty.
            let rel = format!("read_parquet({}, union_by_name = true, hive_partitioning = false)", dir.with_stub("source", std::slice::from_ref(&f)));
            let hit = d.one(format!("select count(*) filter (where {gone}) as n, count(*) filter (where not {gone}) as rest from {rel}")).await?;
            if get_n(&hit, "n") == 0 {
                continue;
            }
            if get_n(&hit, "rest") == 0 {
                let _ = fs::remove_file(&f);
            } else {
                let tmp = PathBuf::from(format!("{}.tmp", f.display()));
                d.run(format!("copy (select * from {rel} where not {gone}) to {} (format parquet, compression zstd, row_group_size 100000)", lit_path(&tmp))).await?;
                fs::rename(&tmp, &f)?;
            }
        }
        recompute_all(ctx, dir, &ids, |done, total, el| {
            (
                "Removing old rows".into(),
                dots(&[&format!("Recomputing {} of {} people from their other rows", short(done as f64), short(total as f64)), &left(el / done as f64 * (total - done) as f64)]),
                from + (0.75 + 0.2 * (done as f64 / total as f64)) * span,
            )
        })
        .await?;
        // People left with no rows anywhere went; the database's copies follow.
        let still: std::collections::HashSet<i64> = if ids.is_empty() {
            Default::default()
        } else {
            d.rows(format!("select id from {} where id in ({})", dir.visible_sql(), ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", "))).await?.iter().map(|r| get_n(r, "id")).collect()
        };
        let gone: Vec<i64> = ids.iter().copied().filter(|i| !still.contains(i)).collect();
        counts.insert("people_removed".into(), json!(gone.len()));
        counts.insert("people_updated".into(), json!(still.len()));
        if !gone.is_empty() {
            pg.exec("delete from public.directory_people p where p.id = any($1::bigint[]) and p.dataset_ids = array[$2::uuid]", vec![json!(gone), json!(ds.id)]).await?;
        }
        cp.insert("removed_done".into(), json!(true));
        cp.insert("counts".into(), Value::Object(counts.clone()));
        save_cp(&cp);
        ctx.save().await;
    }
    Ok(counts)
}

/// Writes the rejects file for the rows in `work` (stage-* and prej-*); how many.
async fn write_rejects(env: &DataEnv, d: &mut Duck, work: &Path, out: &Path) -> Result<i64, Fail> {
    let names: Vec<String> = fs::read_dir(work).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    let staged = names.iter().any(|f| f.starts_with("stage-") && f.ends_with(".parquet"));
    let parse = names.iter().any(|f| f.starts_with("prej-"));
    let _ = fs::remove_file(out);
    if !staged && !parse {
        return Ok(0);
    }
    let mut parts = vec![];
    if staged {
        parts.push(format!(
            "select ord + 1 as row, {} as reason,
                coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
              from read_parquet({}) where reason is not null",
            env.dir.reject_reason_sql("reason"),
            lit_path(&work.join("stage-*.parquet"))
        ));
    }
    if parse {
        parts.push(format!("select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet({})", lit_path(&work.join("prej-*.parquet"))));
    }
    d.run(format!("create or replace temp table d_rej as select * from ({})", parts.join(" union all "))).await?;
    let n = d.count("select count(*) as n from d_rej").await?;
    if n > 0 {
        if let Some(p) = out.parent() {
            fs::create_dir_all(p)?;
        }
        d.run(format!("copy (select * from d_rej order by row) to {} (header, delimiter ',')", lit_path(out))).await?;
    }
    d.run("drop table if exists d_rej").await?;
    Ok(n)
}
