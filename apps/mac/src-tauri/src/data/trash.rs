//! The 30-day trash (docs/Plan.md 10.20; trash.ts). Deleting a dataset from Admin › Data first keeps a copy of its
//! source rows (the merged-records layer's), its rejects file and its database rows in <directory>/trash/<id>/, then
//! runs the Directory's own directory_delete job (which recomputes every merged person that had a value from it).
//! Restoring puts the source rows back and recomputes the people they belong to, so merged records and provenance
//! come back exactly as the rules make them; anyone erased or suppressed since stays out, and a person who came back
//! under the same email or LinkedIn profile in the meantime takes the rows (no duplicate). Entries go after 30 days;
//! Owners can empty the trash early.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::duck::{get_n, load_values, Duck};
use super::host::DirectoryHost;
use super::jobs::{audit, make_data_task, queue_directory_delete, Ctx, Fail, TaskFn};
use super::pg::{s, Pg};
use super::runs::{dataset_source_dir, dataset_source_files, record_run, RunRecord};
use super::util::{dir_bytes, dots, iso, left, lit, lit_path, now_ms, parse_iso, plural, read_json, rm_rf, short, write_json_pretty};
use super::DataEnv;
use crate::db::Role;

pub const TRASH_DAYS: i64 = 30;
const DAY: i64 = 86_400_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashEntry {
    pub id: String,
    pub dataset_id: String,
    pub name: String,
    /// The directory_datasets row as it was.
    pub dataset: Map<String, Value>,
    pub meta: Option<Map<String, Value>>,
    pub people: i64,
    pub only_here: i64,
    pub shared: i64,
    pub rows: i64,
    pub bytes: u64,
    pub deleted_by: Option<String>,
    pub deleted_at: String,
    pub purge_after: String,
    pub delete_job_id: Option<String>,
    /// "saving" or "trashed".
    pub status: String,
}

impl TrashEntry {
    pub fn purge_ms(&self) -> i64 {
        parse_iso(&self.purge_after).unwrap_or(i64::MAX)
    }
}

pub fn trash_root(dir: &dyn DirectoryHost) -> PathBuf {
    dir.root().join("trash")
}

fn entry_dir(dir: &dyn DirectoryHost, id: &str) -> PathBuf {
    trash_root(dir).join(id)
}

/// Every entry, newest first.
pub fn list_trash(dir: &dyn DirectoryHost) -> Vec<TrashEntry> {
    let root = trash_root(dir);
    let mut out: Vec<TrashEntry> = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        // A half-written entry: the job that writes it finishes or redoes it.
        .filter_map(|e| read_json(&e.path().join("entry.json")).and_then(|v| serde_json::from_value(v).ok()))
        .collect();
    out.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    out
}

pub fn read_trash(dir: &dyn DirectoryHost, id: &str) -> Option<TrashEntry> {
    if !super::util::is_uuid(id) {
        return None;
    }
    read_json(&entry_dir(dir, id).join("entry.json")).and_then(|v| serde_json::from_value(v).ok())
}

fn write_entry(dir: &dyn DirectoryHost, e: &TrashEntry) -> Result<(), Fail> {
    write_json_pretty(&entry_dir(dir, &e.id).join("entry.json"), &serde_json::to_value(e).unwrap_or(Value::Null))?;
    Ok(())
}

/// How deleting a dataset changes the directory: people only in it go, people also in other datasets stay.
pub async fn delete_impact(dir: &dyn DirectoryHost, dataset_id: &str) -> Result<(i64, i64), Fail> {
    let mut d = dir.connect()?;
    let ds = lit(dataset_id);
    let r = d
        .one(format!(
            "select count(*) filter (where dataset_ids = [{ds}]) as only_here, count(*) filter (where list_contains(dataset_ids, {ds}) and dataset_ids <> [{ds}]) as shared from {}",
            dir.visible_sql()
        ))
        .await?;
    Ok((get_n(&r, "only_here"), get_n(&r, "shared")))
}

/// Loads the platform suppression list into the temp table supp(value) for filtering people and rows coming back.
pub async fn load_suppressions(d: &mut Duck, pg: &Pg) -> Result<(), Fail> {
    let values: Vec<String> = pg.rows("select value from public.outreach_platform_suppressions", vec![]).await?.iter().map(|r| s(r, "value")).collect();
    load_values(d, "supp", "value", &values).await
}

/// A filter for rows (with `email`) that may come back: not erased and not suppressed (needs load_suppressions).
pub fn allowed_where(dir: &dyn DirectoryHost, alias: &str) -> String {
    let erased = dir.manifest().pending_erase;
    let extra = if erased.is_empty() { String::new() } else { format!("and {alias}.email not in ({})", erased.iter().map(|e| lit(e)).collect::<Vec<_>>().join(", ")) };
    format!("({alias}.email is null or ({alias}.email not in (select value from supp) and split_part({alias}.email, '@', 2) not in (select value from supp)\n    {extra}))")
}

pub struct PutBack {
    pub rows: i64,
    pub held: i64,
    pub people: i64,
}

/// Puts saved source rows back as the dataset's source rows and recomputes their people. Rows of erased or
/// suppressed people stay out; a row whose person was removed but who is back under the same email or LinkedIn profile
/// goes to that person. Call inside the lock.
#[allow(clippy::too_many_arguments)]
pub async fn put_source_rows_back(ctx: &Ctx, d: &mut Duck, env: &DataEnv, dataset_id: &str, files: &[PathBuf], tag: &str, stage: &str, from: f64, span: f64) -> Result<PutBack, Fail> {
    let dir = &*env.dir;
    if files.is_empty() {
        return Ok(PutBack { rows: 0, held: 0, people: 0 });
    }
    load_suppressions(d, &env.pg).await?;
    let vis = dir.visible_sql();
    let saved = format!("read_parquet([{}], union_by_name = true, hive_partitioning = false)", files.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", "));
    let out_dir = dataset_source_dir(dir, dataset_id);
    fs::create_dir_all(&out_dir)?;
    let out = out_dir.join(format!("{tag}.parquet"));
    let tmp = PathBuf::from(format!("{}.tmp", out.display()));
    ctx.stage(stage, "Putting the source rows back", from);
    d.run(format!(
        "copy (select s.* replace (coalesce(e.id, l.id, s.person_id) as person_id) from {saved} s
           left join (select email, min(id) as id from {vis} where email is not null group by email) e on e.email = s.email
           left join (select linkedin_url, min(id) as id from {vis} where linkedin_url is not null group by linkedin_url) l on s.email is null and l.linkedin_url = s.linkedin_url
           where s.dataset_id = {} and {})
         to {} (format parquet, compression zstd, row_group_size 100000)",
        lit(dataset_id),
        allowed_where(dir, "s"),
        lit_path(&tmp)
    ))
    .await?;
    fs::rename(&tmp, &out)?;
    let n = d.one(format!("select (select count(*) from read_parquet({})) as rows, (select count(*) from {saved} where dataset_id = {}) as all_rows", lit_path(&out), lit(dataset_id))).await?;
    let (rows, all_rows) = (get_n(&n, "rows"), get_n(&n, "all_rows"));
    if rows == 0 {
        let _ = fs::remove_file(&out);
    }
    let ids: Vec<i64> = if rows > 0 { d.rows(format!("select distinct person_id as id from read_parquet({}) where person_id is not null", lit_path(&out))).await?.iter().map(|r| get_n(r, "id")).collect() } else { vec![] };
    recompute_all(ctx, dir, &ids, |done, total, el| {
        let l = left(el / done as f64 * (total - done) as f64);
        (stage.to_string(), dots(&[&format!("Recomputing {} of {} people", short(done as f64), short(total as f64)), &l]), from + done as f64 / total as f64 * span)
    })
    .await?;
    Ok(PutBack { rows, held: all_rows - rows, people: ids.len() as i64 })
}

/// Recomputes people 50,000 at a time, checking for a stop between batches and setting the bar from `bar(done, total,
/// elapsed ms)`.
pub async fn recompute_all(ctx: &Ctx, dir: &dyn DirectoryHost, ids: &[i64], bar: impl Fn(usize, usize, f64) -> (String, String, f64)) -> Result<(), Fail> {
    let t0 = Instant::now();
    for (i, part) in ids.chunks(50_000).enumerate() {
        ctx.check()?;
        dir.recompute(part.to_vec()).await?;
        let done = (i * 50_000 + part.len()).min(ids.len());
        let (st, detail, pct) = bar(done, ids.len(), t0.elapsed().as_millis() as f64);
        ctx.stage(&st, &detail, pct);
    }
    Ok(())
}

/// Trash entries a queued or running trash or restore job is writing or reading. Emptying the trash, retention and a
/// licence's removal run on the light lane beside such jobs, so they leave these alone.
pub async fn trash_in_use(pg: &Pg, self_id: &str) -> Result<HashSet<String>, Fail> {
    let r = pg
        .rows(
            "select coalesce(payload ->> 'trash_id', case when kind = 'data_trash' then id::text end) as id from public.directory_jobs
              where kind in ('data_trash', 'data_restore') and status in ('queued', 'running') and id::text <> $1",
            vec![json!(self_id)],
        )
        .await?;
    Ok(r.iter().map(|x| s(x, "id")).filter(|x| !x.is_empty()).collect())
}

fn parquet_in(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "parquet").unwrap_or(false)).collect();
    v.sort();
    v
}

/// data_trash: keeps a copy of the dataset in the trash, then queues the existing directory_delete job.
pub fn trash_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_trash",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { trash_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn trash_run(env: &DataEnv, ctx: &Ctx) -> Result<String, Fail> {
    let dir = &*env.dir;
    let pg = &env.pg;
    let dataset_id = ctx.job.payload_str("dataset_id").or(ctx.job.dataset_id.clone()).unwrap_or_default();
    let trash_id = ctx.job.payload_str("trash_id").unwrap_or_else(|| ctx.job.id.clone());
    let edir = entry_dir(dir, &trash_id);
    if ctx.cp_str("phase").is_none() {
        ctx.set_cp("phase", json!("save"));
    }
    if ctx.cp_str("phase").as_deref() == Some("save") {
        let ds = pg.one("select * from public.directory_datasets where id = $1", vec![json!(dataset_id)]).await?;
        let Some(ds) = ds else { return Err(Fail::permanent("This dataset was already deleted.")) };
        let name = ds.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let running = pg
            .rows("select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'data_reimport', 'data_reclean') and status in ('queued', 'running')", vec![json!(dataset_id)])
            .await?;
        if !running.is_empty() {
            return Err(Fail::permanent("This dataset is importing. Stop the import first."));
        }
        let meta = pg.one("select * from public.data_dataset_meta where dataset_id = $1", vec![json!(dataset_id)]).await?;
        rm_rf(&edir);
        fs::create_dir_all(edir.join("source"))?;
        ctx.stage("Saving a copy to the trash", &format!("Copying the source rows of {name}"), 2.0);
        let (only_here, shared) = delete_impact(dir, &dataset_id).await?;
        let mut d = dir.connect()?;
        let (mut rows, mut people) = (0, 0);
        {
            let _lock = dir.lock().await;
            let files = dataset_source_files(dir, &dataset_id);
            let n = files.len();
            for (i, f) in files.iter().enumerate() {
                ctx.check()?;
                let base = f.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                let what = format!("Copying source file {} of {n}", i + 1);
                let on = ctx.timer("Saving a copy to the trash", &what, 2.0 + i as f64 / n as f64 * 60.0, 60.0 / n as f64);
                d.run_progress(
                    format!("copy (select * from read_parquet({}) where dataset_id = {}) to {} (format parquet, compression zstd)", lit_path(f), lit(&dataset_id), lit_path(&edir.join("source").join(format!("{}-{base}", i + 1)))),
                    &on,
                    ctx.every,
                    &|| ctx.halt(),
                )
                .await?;
            }
            if !files.is_empty() {
                let r = d.one(format!("select count(*) as rows, count(distinct person_id) as people from read_parquet({})", lit_path(&edir.join("source").join("*.parquet")))).await?;
                rows = get_n(&r, "rows");
                people = get_n(&r, "people");
            }
        }
        ctx.check()?;
        ctx.stage("Saving a copy to the trash", "Keeping its rejects", 65.0);
        let rejects = dir.root().join("rejects").join(format!("{dataset_id}.csv"));
        if rejects.exists() {
            fs::copy(&rejects, edir.join("rejects.csv"))?;
        }
        let now = now_ms();
        write_entry(
            dir,
            &TrashEntry {
                id: trash_id.clone(),
                dataset_id: dataset_id.clone(),
                name,
                dataset: ds,
                meta,
                people,
                rows,
                only_here,
                shared,
                bytes: dir_bytes(&edir),
                deleted_by: ctx.job.requested_by.clone(),
                deleted_at: iso(now),
                purge_after: iso(now + TRASH_DAYS * DAY),
                delete_job_id: None,
                status: "saving".into(),
            },
        )?;
        ctx.set_result("only_here", json!(only_here));
        ctx.set_result("shared", json!(shared));
        ctx.set_result("rows", json!(rows));
        ctx.set_cp("phase", json!("delete"));
        ctx.save().await;
    }
    // The Directory's delete job removes the dataset: its people only there go, merged people are recomputed without it.
    let mut entry = read_trash(dir, &trash_id).ok_or_else(|| Fail::permanent("The trash copy is missing."))?;
    ctx.stage("Removing from the directory", "Starting the deletion", 90.0);
    // This job keeps its row when the dataset goes (directory_jobs.dataset_id cascades).
    pg.exec("update public.directory_jobs set dataset_id = null where id = $1", vec![json!(ctx.job.id)]).await?;
    if entry.delete_job_id.is_none() && !pg.rows("select 1 from public.directory_datasets where id = $1", vec![json!(dataset_id)]).await?.is_empty() {
        entry.delete_job_id = queue_directory_delete(pg, ctx.job.requested_by.as_deref(), &dataset_id, &entry.name, &format!("Deleting {}", entry.name)).await?;
    }
    entry.status = "trashed".into();
    write_entry(dir, &entry)?;
    audit(
        pg,
        ctx.job.requested_by.as_deref(),
        "admin.data_dataset_trashed",
        "directory_dataset",
        Some(&dataset_id),
        json!({ "name": entry.name, "people": entry.people, "only_here": entry.only_here, "shared": entry.shared, "delete_job_id": entry.delete_job_id }),
    )
    .await?;
    Ok(format!(
        "{} is in the trash for {TRASH_DAYS} days. {} people found only there are being removed; {} stay.",
        entry.name,
        short(entry.only_here as f64),
        short(entry.shared as f64)
    ))
}

/// data_restore: puts a trashed dataset back.
pub fn restore_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_restore",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { restore_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn restore_run(env: &DataEnv, ctx: &Ctx) -> Result<String, Fail> {
    let dir = &*env.dir;
    let pg = &env.pg;
    let trash_id = ctx.job.payload_str("trash_id").unwrap_or_default();
    let entry = read_trash(dir, &trash_id).ok_or_else(|| Fail::permanent("That's no longer in the trash."))?;
    let edir = entry_dir(dir, &trash_id);
    // The deletion must have finished first (or never started).
    if let Some(dj) = &entry.delete_job_id {
        let st = pg.one("select status from public.directory_jobs where id = $1", vec![json!(dj)]).await?.map(|r| s(&r, "status"));
        if matches!(st.as_deref(), Some("queued") | Some("running")) {
            return Err(Fail::Other("The deletion is still running; the restore starts when it ends.".into()));
        }
    }
    if ctx.cp_str("phase").is_none() {
        let exists = !pg.rows("select 1 from public.directory_datasets where id = $1", vec![json!(entry.dataset_id)]).await?.is_empty();
        ctx.set_cp("phase", json!(if exists { "done_already" } else { "row" }));
        ctx.save().await;
    }
    if ctx.cp_str("phase").as_deref() == Some("row") {
        ctx.stage("Restoring the dataset", "Putting its database rows back", 3.0);
        let mut ds = entry.dataset.clone();
        ds.insert("status".into(), json!("ready"));
        ds.insert("error".into(), Value::Null);
        ds.insert("file_path".into(), Value::Null);
        let tx = pg.begin_as(Role::ServiceRole, ctx.job.requested_by.as_deref()).await?;
        let r = async {
            tx.exec("insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb) on conflict (id) do nothing", vec![Value::Object(ds)]).await?;
            if let Some(m) = &entry.meta {
                tx.exec("insert into public.data_dataset_meta select * from jsonb_populate_record(null::public.data_dataset_meta, $1::jsonb) on conflict (dataset_id) do nothing", vec![Value::Object(m.clone())]).await?;
            }
            Ok::<_, Fail>(())
        }
        .await;
        tx.finish(r).await?;
        ctx.set_cp("phase", json!("people"));
        ctx.save().await;
    }
    if ctx.cp_str("phase").as_deref() == Some("people") {
        let detail = if dir.locked() { "Waiting for another change to the directory to finish".to_string() } else { format!("{} source rows of {} people", short(entry.rows as f64), short(entry.people as f64)) };
        ctx.stage("Putting people back", &detail, 5.0);
        let mut d = dir.connect()?;
        let r = {
            let _lock = dir.lock().await;
            ctx.check()?;
            let files = parquet_in(&edir.join("source"));
            put_source_rows_back(ctx, &mut d, env, &entry.dataset_id, &files, &format!("restore-{}", ctx.job.id), "Putting people back", 10.0, 80.0).await?
        };
        ctx.set_result("people_back", json!(r.people));
        ctx.set_result("rows_held_back", json!(r.held));
        ctx.set_cp("phase", json!("finish"));
        ctx.save().await;
    }
    ctx.stage("Restoring the dataset", "Its rejects file and history", 95.0);
    let rejects = dir.root().join("rejects").join(format!("{}.csv", entry.dataset_id));
    if edir.join("rejects.csv").exists() && !rejects.exists() {
        if let Some(p) = rejects.parent() {
            fs::create_dir_all(p)?;
        }
        fs::copy(edir.join("rejects.csv"), &rejects)?;
    }
    if ctx.cp_str("phase").as_deref() != Some("done_already") {
        let mut counts = Map::new();
        counts.insert("added".into(), json!(ctx.result_num("people_back") as i64));
        counts.insert("held_back".into(), json!(ctx.result_num("rows_held_back") as i64));
        record_run(
            pg,
            &RunRecord {
                dataset_id: entry.dataset_id.clone(),
                kind: "restore".into(),
                job_id: Some(ctx.job.id.clone()),
                rows_total: entry.rows,
                counts,
                imported_by: ctx.job.requested_by.clone(),
                started_at: ctx.job.started_at.clone(),
                ..Default::default()
            },
        )
        .await?;
    }
    let mut details = json!({ "name": entry.name, "trash_id": trash_id });
    for (k, v) in ctx.results() {
        details[k] = v;
    }
    audit(pg, ctx.job.requested_by.as_deref(), "admin.data_dataset_restored", "directory_dataset", Some(&entry.dataset_id), details).await?;
    rm_rf(&edir);
    let held = ctx.result_num("rows_held_back") as i64;
    let held_text = if held > 0 { format!(", {} rows left out because they were erased or suppressed since", short(held as f64)) } else { String::new() };
    Ok(format!("{} is back: {} people{held_text}.", entry.name, short(ctx.result_num("people_back"))))
}

/// data_empty_trash: removes entries past their 30 days (or all of them, Owners only).
pub fn empty_trash_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_empty_trash",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move {
                let all = ctx.job.payload_true("all");
                let now = now_ms();
                let busy = trash_in_use(&env.pg, &ctx.job.id).await?;
                let due: Vec<TrashEntry> = list_trash(&*env.dir).into_iter().filter(|e| (all || e.purge_ms() <= now) && !busy.contains(&e.id)).collect();
                let mut bytes = 0;
                for (i, e) in due.iter().enumerate() {
                    ctx.check()?;
                    ctx.stage("Emptying the trash", &format!("Removing {} ({} of {})", e.name, i + 1, due.len()), i as f64 / due.len().max(1) as f64 * 100.0);
                    bytes += e.bytes;
                    rm_rf(&entry_dir(&*env.dir, &e.id));
                    audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_trash_emptied", "directory_dataset", Some(&e.dataset_id), json!({ "name": e.name, "early": all && e.purge_ms() > now })).await?;
                }
                ctx.set_result("removed", json!(due.len()));
                ctx.set_result("bytes", json!(bytes));
                Ok(if due.is_empty() {
                    "Nothing was due to leave the trash.".to_string()
                } else {
                    format!("Removed {} dataset{} from the trash for good.", due.len(), plural(due.len() as i64, "", "s"))
                })
            })
        }),
        None,
    )
}

/// Removes one entry's folder (licence removal, retention).
pub fn remove_entry(dir: &dyn DirectoryHost, id: &str) {
    rm_rf(&entry_dir(dir, id));
}
