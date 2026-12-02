//! Backups of the Directory (docs/Plan.md 10.20; the owner's decisions 2026-12-02, "we need to fix it"; backups.ts):
//!
//! Every backup holds what a restore needs to bring back every dataset, very large ones imported without their source
//! rows included: the Directory's own files (merged people and deltas, source rows where kept, indexes, search table,
//! companies, AI clean-up; backup_files.rs durable_files), the data tables, and (new with native Postgres) a pg_dump of
//! the whole workspace database. A restore of the whole directory puts the files back as they were and doesn't rebuild
//! from source rows; one dataset can still be put back from its source rows.
//!
//! Where: <working space>/climbos-backups/ when a working space is set and can be written (another drive, per Mac),
//! else <data>/backups/ on the Mac, saying so in the job's result. Every disk keeps its last 10 GB free; when neither
//! has room the backup is skipped with a plain message and Owners and Admins are alerted.
//! Incremental: Directory files are shared between snapshots by checksum, so keeping the last N costs one copy of each
//! distinct file; pruning removes a shared file only when no kept snapshot uses it.
//! Verified: every file is checksummed as it's written, and once a week (the sending Mac idle and plugged in, after
//! other Directory work) the newest backup is restored into a scratch folder on its own drive and compared (people,
//! companies, search rows, each dataset's people, a sample of records), its database dump is restored into a scratch
//! database with pg_restore and its tables counted, then the scratch copies go. A failure alerts Owners and Admins.
//!
//! Snapshots of format 1 (<data>/backups/<id>/source/ + db/, before 2026-12-02) are still listed and restored: their
//! source rows go back and every record is rebuilt (datasets without source rows can't come back from them).

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Map, Value};

use super::backup_files::*;
use super::duck::get_n;
use super::host::Manifest;
use super::jobs::{audit, make_data_task, Ctx, Fail, TaskFn};
use super::pg::{s, Pg};
use super::pgdump::{self, DUMP_FILE};
use super::privacy::notify_admins;
use super::runs::{dataset_source_dir, record_run, RunRecord};
use super::trash::{allowed_where, load_suppressions, put_source_rows_back};
use super::util::{dir_bytes, dots, grouped, iso, left, lit, lit_path, now_iso, now_ms, parse_iso, plural, read_json, rm_rf, short, size, walk_files, write_json_atomic};
use super::DataEnv;
use crate::db::Role;

pub const BACKUP_TABLES: [&str; 8] = [
    "directory_datasets",
    "data_import_runs",
    "data_dataset_meta",
    "data_licences",
    "data_erasure_requests",
    "outreach_platform_suppressions",
    "directory_people",
    "directory_changes",
];

/// Which change rows the backed-up files already hold (a restore applies the rest, made since).
const LOCAL_TABLES: [(&str, &str); 1] = [("directory_applied", "climbos_local.directory_applied")];

const DAY: i64 = 86_400_000;
pub const TEST_EVERY_MS: i64 = 7 * DAY;

fn stamp_of(iso_time: &str) -> String {
    iso_time.replace([':', '.'], "-")
}

fn when_text(iso_time: &str) -> String {
    iso_time.chars().take(16).collect::<String>().replace('T', " ")
}

fn read_manifest(root: &Path, id: &str, kind: &str) -> Option<Value> {
    let mut m = read_json(&root.join(id).join("manifest.json"))?;
    let o = m.as_object_mut()?;
    o.entry("format").or_insert(json!(1));
    let note = o.get("location").and_then(|l| l.get("note")).cloned().unwrap_or(Value::Null);
    o.insert("location".into(), json!({ "kind": kind, "root": root, "label": location_label(root, kind), "note": note }));
    Some(m)
}

/// Every finished snapshot on this Mac and on the working space drive when it's plugged in, newest first.
pub fn list_backups(data_dir: &Path, directory_root: &Path) -> Vec<Value> {
    let mut out = vec![];
    for l in reachable_roots(data_dir, directory_root) {
        for e in fs::read_dir(&l.root).into_iter().flatten().flatten() {
            let id = e.file_name().to_string_lossy().to_string();
            if !snapshot_id_ok(&id) {
                continue;
            }
            if let Some(m) = read_manifest(&l.root, &id, l.kind) {
                out.push(m);
            }
        }
    }
    out.sort_by(|a, b| b["created_at"].as_str().unwrap_or("").cmp(a["created_at"].as_str().unwrap_or("")));
    out
}

pub fn read_backup(data_dir: &Path, id: &str, directory_root: &Path) -> Option<Value> {
    if !snapshot_id_ok(id) {
        return None;
    }
    list_backups(data_dir, directory_root).into_iter().find(|b| b["id"] == id)
}

pub fn backup_root(b: &Value) -> PathBuf {
    PathBuf::from(b["location"]["root"].as_str().unwrap_or(""))
}

fn format_of(b: &Value) -> i64 {
    b["format"].as_i64().unwrap_or(1)
}

/// The rows of one table in a backup.
pub fn backup_rows(root: &Path, id: &str, table: &str) -> Vec<Map<String, Value>> {
    let Ok(t) = fs::read_to_string(root.join(id).join("db").join(format!("{table}.ndjson"))) else { return vec![] };
    t.lines().filter(|l| !l.is_empty()).filter_map(|l| serde_json::from_str::<Value>(l).ok()?.as_object().cloned()).collect()
}

async fn export_table(pg: &Pg, from: &str, file: &Path) -> Result<i64, Fail> {
    let r = pg.rows(&format!("select row_to_json(t)::text as j from {from} t"), vec![]).await?;
    let body: String = r.iter().map(|x| format!("{}\n", s(x, "j"))).collect();
    if let Some(d) = file.parent() {
        fs::create_dir_all(d)?;
    }
    fs::write(file, body)?;
    Ok(r.len() as i64)
}

fn parquet_under(dir: &Path) -> Vec<PathBuf> {
    if !dir.exists() {
        return vec![];
    }
    walk_files(dir).into_iter().filter(|f| f.extension().map(|e| e == "parquet").unwrap_or(false)).collect()
}

/// Hook: copy a finished snapshot to R2 (Plan 10.20 step 3); not built yet.
fn upload_snapshot_to_r2(_dir: &Path) -> Value {
    json!({ "uploaded": false, "note": "Kept on this Mac and its working space drive only for now." })
}

pub async fn backup_keep(pg: &Pg) -> Result<i64, Fail> {
    let v = pg.one("select value from public.platform_settings where key = 'data_backups_keep'", vec![]).await?.and_then(|r| r.get("value").cloned());
    let n = v.as_ref().and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|t| t.parse().ok()))).unwrap_or(7.0);
    Ok(if n == 0.0 || n.is_nan() { 7 } else { n.clamp(1.0, 100.0) as i64 })
}

pub async fn backup_nightly(pg: &Pg) -> Result<bool, Fail> {
    let v = pg.one("select value from public.platform_settings where key = 'data_backups_nightly'", vec![]).await?.and_then(|r| r.get("value").cloned());
    Ok(v != Some(Value::Bool(false)))
}

/// A bell notice to every Owner and Admin (in their first workspace), and a Mac notification.
pub async fn alert_admins(env: &DataEnv, title: &str, body: &str) {
    let t: String = title.chars().take(200).collect();
    let b: String = body.chars().take(1000).collect();
    let _ = notify_admins(&env.pg, "data_backup", &t, &b, "/admin/data/backups").await;
    if let Some(n) = &env.notify {
        n(title.into(), body.into(), "/admin/data/backups".into()).await;
    }
}

// ---------------------------------------------------------------- counts (backup and test restore)

/// The main fields of a person, hashed: the test restore compares a sample of these.
const SAMPLE_COLUMNS: [&str; 12] = ["id", "email", "full_name", "title", "company_name", "company_domain", "phone", "linkedin_url", "city", "state", "country", "dataset_ids"];

fn sample_hash() -> String {
    format!("md5(concat_ws('|', {}))", SAMPLE_COLUMNS.iter().map(|c| format!("coalesce(cast({c} as varchar), '')")).collect::<Vec<_>>().join(", "))
}

/// People, companies, search rows and each dataset's people of a Directory folder (a backup's frozen files, or a
/// restored copy), and a sample of people (by `sample_ids`, or 20 picked at random).
pub async fn snapshot_counts(env: &DataEnv, root: &Path, sample_ids: Option<Vec<i64>>) -> Result<(Value, Vec<Value>), Fail> {
    let f = env.dir.folder_sql(root);
    let mut d = env.dir.connect()?;
    let people = &f.people;
    let total = d.count(format!("select count(*) as n from {people}")).await?;
    let per = d.rows(format!("select ds, count(*) as n from (select unnest(dataset_ids) as ds from {people}) group by 1")).await?;
    let companies = match &f.companies {
        Some(c) => d.count(format!("select count(*) as n from {c}")).await?,
        None => 0,
    };
    let search = match &f.search {
        Some(sq) => d.count(format!("select count(*) as n from {sq}")).await?,
        None => 0,
    };
    let ids = match sample_ids {
        Some(v) => v,
        None if f.has_people => d.rows(format!("select id from (select id from {people}) using sample reservoir(20 rows) repeatable (7)")).await?.iter().map(|r| get_n(r, "id")).collect(),
        None => vec![],
    };
    let sample: Vec<Value> = if ids.is_empty() {
        vec![]
    } else {
        d.rows(format!("select id, {} as h from {people} where id in ({}) order by id", sample_hash(), ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")))
            .await?
            .iter()
            .map(|r| json!({ "id": get_n(r, "id"), "h": r.get("h").and_then(Value::as_str).unwrap_or("") }))
            .collect()
    };
    let per_dataset: Map<String, Value> = per.iter().map(|r| (r.get("ds").and_then(Value::as_str).unwrap_or("").to_string(), json!(get_n(r, "n")))).collect();
    Ok((json!({ "people": total, "companies": companies, "search_rows": search, "per_dataset": per_dataset }), sample))
}

/// Counts a snapshot again from its files (after an erasure scrubbed some of them), so the test restore compares with
/// what's there: its people, companies and search files are hard-linked (copied on a disk without hard links) into a
/// scratch folder beside it, counted, and the folder goes.
pub async fn recount_snapshot(env: &DataEnv, root: &Path, id: &str) -> Result<(), Fail> {
    let f = root.join(id).join("manifest.json");
    let (Some(sf), Some(mut m)) = (read_snapshot_files(root, id), read_json(&f)) else { return Ok(()) };
    let view = root.join(format!(".recount-{id}"));
    rm_rf(&view);
    let files: Vec<FileEntry> = sf
        .files
        .into_iter()
        .filter(|e| e.path == "manifest.json" || ["people/", "delta/", "companies/", "search/"].iter().any(|p| e.path.starts_with(p)))
        .collect();
    let out = async {
        materialize(root, &files, &view, &mut |_| {}, &mut |_, _| {}, &mut || Ok(()), None).map_err(|e| Fail::Other(e.message()))?;
        let ids: Vec<i64> = m["sample"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_i64()).collect()).unwrap_or_default();
        let (counts, sample) = snapshot_counts(env, &view, Some(ids)).await?;
        m["directory"]["totals"]["people"] = counts["people"].clone();
        if let Some(ds) = m["datasets"].as_array_mut() {
            for d in ds.iter_mut() {
                let id = d["id"].as_str().unwrap_or("").to_string();
                d["people"] = counts["per_dataset"].get(&id).cloned().unwrap_or(json!(0));
            }
        }
        m["counts"] = counts;
        m["sample"] = json!(sample);
        write_json_atomic(&f, &m)?;
        Ok::<_, Fail>(())
    }
    .await;
    rm_rf(&view);
    out
}

// ---------------------------------------------------------------- backing up

#[derive(Debug, Clone)]
pub struct Place {
    pub root: PathBuf,
    pub kind: &'static str,
    pub note: Option<String>,
}

/// Where this backup goes: the working space drive when it's usable and has room for the new files plus its floor,
/// else the Mac; Err with the reason when neither has room.
pub fn choose_backup_place(data_dir: &Path, directory_root: &Path, live: &[LiveFile], free: &dyn Fn(&Path) -> f64, floor: f64, extra: f64) -> Result<Place, String> {
    let (drive, why) = drive_backup_root(directory_root);
    let mac = mac_backup_root(data_dir);
    let mut shortfalls = vec![];
    let mut note = match (&drive, &why) {
        (Some(_), Some(w)) => Some(format!("{w} This backup went to this Mac instead.")),
        _ => None,
    };
    let mut tries = vec![];
    if let (Some(d), None) = (&drive, &why) {
        tries.push(Place { root: d.clone(), kind: "drive", note: None });
    }
    tries.push(Place { root: mac, kind: "mac", note: None });
    for t in tries {
        let need = bytes_needed(&t.root, live) as f64 + extra;
        let f = free(&t.root);
        if f - need >= floor {
            let n = if t.kind == "mac" { note } else { None };
            return Ok(Place { note: n, ..t });
        }
        let where_ = if t.kind == "drive" { format!("the working space drive ({})", t.root.display()) } else { "this Mac".into() };
        shortfalls.push(format!("{where_} has {} free and needs about {} for this backup plus its last {}", size(f.max(0.0)), size(need), size(floor)));
        if t.kind == "drive" {
            note = Some(format!(
                "The working space drive didn't have room ({} free, about {} needed plus its last {}). This backup went to this Mac instead.",
                size(f.max(0.0)),
                size(need),
                size(floor)
            ));
        }
    }
    Err(format!("Not enough disk space for a backup: {}.", shortfalls.join("; ")))
}

/// data_backup: a snapshot of the whole Directory and the database now, then keep the last N.
pub fn backup_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_backup",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { backup_run(&env, &ctx).await })
        }),
        None,
    )
}

fn copy_fail(e: CopyError) -> Fail {
    match e {
        CopyError::Halted(f) => f,
        other => Fail::Other(other.message()),
    }
}

async fn backup_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let t0 = Instant::now();
    let dir = &*env.dir;
    let pg = &env.pg;
    let floor = super::util::free_floor();
    let created = ctx.cp_str("created").unwrap_or_else(now_iso);
    ctx.set_cp("created", json!(created));
    let id = ctx.cp_str("id").unwrap_or_else(|| stamp_of(&created));
    ctx.set_cp("id", json!(id));
    let tmp_root = dir.root().join("tmp");
    let frozen = tmp_root.join(format!("backup-{}", ctx.job.id));
    // Frozen copies of a backup that stopped (hard links: nothing to lose).
    for e in fs::read_dir(&tmp_root).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().starts_with("backup-") {
            rm_rf(&e.path());
        }
    }
    ctx.save().await;

    // ------------------------------------------------------------ where it goes
    ctx.stage("Choosing where the backup goes", "Checking the working space drive and this Mac's free space", 1.0);
    let m0 = dir.manifest();
    // The database dump: about a quarter of the cluster's folder, compressed.
    let dump_estimate = if env.pg_tools.is_some() { env.pg_dir.as_deref().map(dir_bytes).unwrap_or(0) as f64 / 4.0 } else { 0.0 };
    let place = match choose_backup_place(&env.data_dir, &dir.root(), &durable_files(&dir.root(), m0.people.as_deref(), &m0.delta), &*env.free, floor, 64e6 + dump_estimate) {
        Ok(p) => p,
        Err(why) => {
            ctx.set_result("skipped", json!(true));
            let msg = format!("Backup skipped. {why} Free up space, or choose a working space on a drive with more room in Admin › Directory › Settings.");
            alert_admins(env, "The Directory backup was skipped: not enough disk space", &msg).await;
            audit(pg, ctx.job.requested_by.as_deref(), "admin.data_backup_skipped", "data_backup", Some(&id), json!({ "reason": why })).await?;
            return Ok(msg);
        }
    };
    let root = place.root.clone();
    let snap = root.join(&id);
    let incoming = root.join(format!(".incoming-{id}"));
    fs::create_dir_all(&root)?;
    collect_garbage(&root, Some(&format!(".incoming-{id}")));
    rm_rf(&snap);
    fs::create_dir_all(snap.join("db"))?;

    // ------------------------------------------------------------ freeze: hard links of the Directory's files, taken with the tables
    rm_rf(&frozen);
    let mut tables: BTreeMap<String, i64> = BTreeMap::new();
    let mut local_tables: BTreeMap<String, i64> = BTreeMap::new();
    let (mc, files, dataset_rows) = {
        let _lock = dir.lock().await;
        ctx.check()?;
        let mc: Manifest = dir.manifest();
        let files = durable_files(&dir.root(), mc.people.as_deref(), &mc.delta);
        for (i, f) in files.iter().enumerate() {
            freeze_file(&f.abs, &frozen.join(&f.rel), &f.rel)?;
            if (i + 1) % 500 == 0 {
                ctx.stage(
                    "Freezing the Directory's files",
                    &format!("{} of {} files (hard links: nothing is copied yet)", grouped(i as i64 + 1), grouped(files.len() as i64)),
                    2.0 + (i + 1) as f64 / files.len() as f64 * 3.0,
                );
            }
        }
        ctx.stage("Exporting the data tables", &BACKUP_TABLES.join(", "), 5.0);
        for t in BACKUP_TABLES {
            tables.insert(t.into(), export_table(pg, &format!("public.{t}"), &snap.join("db").join(format!("{t}.ndjson"))).await?);
        }
        for (k, from) in LOCAL_TABLES {
            local_tables.insert(k.into(), export_table(pg, from, &snap.join("db").join(format!("{k}.ndjson"))).await?);
        }
        let ds = pg.rows("select id::text, name, rows_imported from public.directory_datasets order by name", vec![]).await?;
        (mc, files, ds)
    };

    let out = backup_copy(env, ctx, &place, &id, &created, &snap, &incoming, &frozen, &mc, &files, &dataset_rows, &tables, &local_tables, t0).await;
    rm_rf(&frozen);
    match out {
        Err(BackupErr::NoSpace(e)) => {
            rm_rf(&snap);
            rm_rf(&incoming);
            collect_garbage(&root, None);
            let msg = format!("Backup stopped: {} Free up space, or choose a working space on a drive with more room in Admin › Directory › Settings.", e);
            alert_admins(env, "The Directory backup stopped: not enough disk space", &msg).await;
            Err(Fail::Permanent(msg))
        }
        Err(BackupErr::Damaged(m)) => {
            alert_admins(env, "The Directory backup failed", &m).await;
            Err(Fail::Permanent(m))
        }
        Err(BackupErr::Fail(f)) => Err(f),
        Ok(line) => Ok(line),
    }
}

enum BackupErr {
    NoSpace(String),
    Damaged(String),
    Fail(Fail),
}

impl From<Fail> for BackupErr {
    fn from(f: Fail) -> Self {
        BackupErr::Fail(f)
    }
}
impl From<std::io::Error> for BackupErr {
    fn from(e: std::io::Error) -> Self {
        BackupErr::Fail(e.into())
    }
}
impl From<CopyError> for BackupErr {
    fn from(e: CopyError) -> Self {
        match e {
            CopyError::NoSpace { .. } => BackupErr::NoSpace(e.message()),
            CopyError::Damaged(m) => BackupErr::Damaged(m),
            other => BackupErr::Fail(copy_fail(other)),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn backup_copy(
    env: &DataEnv,
    ctx: &Arc<Ctx>,
    place: &Place,
    id: &str,
    created: &str,
    snap: &Path,
    incoming: &Path,
    frozen: &Path,
    m: &Manifest,
    files: &[LiveFile],
    dataset_rows: &[Map<String, Value>],
    tables: &BTreeMap<String, i64>,
    local_tables: &BTreeMap<String, i64>,
    t0: Instant,
) -> Result<String, BackupErr> {
    let pg = &env.pg;
    let root = place.root.clone();
    let floor = super::util::free_floor();
    // ------------------------------------------------------------ counts, for the test restore
    ctx.check()?;
    ctx.stage("Counting what's in it", "People, companies, search rows and each dataset's people", 8.0);
    let (counts, sample) = snapshot_counts(env, frozen, None).await?;
    let datasets: Vec<Value> = dataset_rows
        .iter()
        .map(|d| {
            let did = s(d, "id");
            let kept = !files.iter().any(|f| f.rel == format!("source/ds={did}/NOT_KEPT.json"));
            json!({ "id": did, "name": s(d, "name"), "people": counts["per_dataset"].get(&did).cloned().unwrap_or(json!(0)), "rows": super::pg::i(d, "rows_imported"), "source_rows_kept": kept })
        })
        .collect();

    // ------------------------------------------------------------ copy what's new, checksummed (on a blocking thread)
    let where_ = if place.kind == "drive" { "the working space drive" } else { "this Mac" };
    let total: u64 = files.iter().map(|f| f.size).sum();
    let job = {
        let (ctx, root, incoming, frozen, files) = (ctx.clone(), root.clone(), incoming.to_path_buf(), frozen.to_path_buf(), files.to_vec());
        let free = env.free.clone();
        tokio::task::spawn_blocking(move || -> Result<(Vec<FileEntry>, u64, u64, usize, usize), CopyError> {
            let mut index = pool_index(&root);
            // A resumed backup reuses what it already copied (done.ndjson in its incoming folder).
            let done_log = incoming.join("done.ndjson");
            if let Ok(t) = fs::read_to_string(&done_log) {
                for line in t.lines().filter(|l| !l.is_empty()) {
                    // A line cut short by a crash is skipped.
                    if let Ok(e) = serde_json::from_str::<FileEntry>(line) {
                        index.by_path.insert(e.path.clone(), e.clone());
                        index.by_sha.insert(e.sha256.clone(), e);
                    }
                }
            }
            fs::create_dir_all(&incoming)?;
            let same = matches!((super::util::device_of(&root), super::util::device_of(&frozen)), (Some(a), Some(b)) if a == b);
            let room = room_checker(root.clone(), free, floor);
            let seen = AtomicU64::new(0);
            let (mut written, mut linked_bytes, mut new_files, mut reused) = (0u64, 0u64, 0usize, 0usize);
            let t_copy = Instant::now();
            let mut entries = vec![];
            let mut log = OpenOptions::new().create(true).append(true).open(&done_log)?;
            for (n, f) in files.iter().enumerate() {
                ctx.check().map_err(CopyError::Halted)?;
                let r = ingest(&root, f, &frozen.join(&f.rel), &mut index, &incoming, same, &mut |b| {
                    seen.fetch_add(b, Ordering::Relaxed);
                }, Some(&room))?;
                written += r.written;
                if r.linked {
                    linked_bytes += r.entry.size;
                }
                if r.reused {
                    reused += 1;
                } else {
                    new_files += 1;
                }
                writeln!(log, "{}", serde_json::to_string(&r.entry).unwrap_or_default())?;
                entries.push(r.entry);
                let sn = seen.load(Ordering::Relaxed) as f64;
                let el = t_copy.elapsed().as_millis() as f64;
                let remain = if sn > 0.0 && el > 2000.0 { el / sn * (total as f64 - sn) } else { f64::NAN };
                let w = if written > 0 { format!("{} copied to {where_}", size(written as f64)) } else { "unchanged files are reused, not copied".into() };
                ctx.stage(
                    "Copying new files",
                    &dots(&[
                        &format!("{} of {} checked", size(sn.max(1.0)), size((total as f64).max(1.0))),
                        &format!("file {} of {}", grouped(n as i64 + 1), grouped(files.len() as i64)),
                        &w,
                        &left(remain),
                    ]),
                    10.0 + if total > 0 { sn / total as f64 * 75.0 } else { 75.0 },
                );
            }
            Ok((entries, written, linked_bytes, new_files, reused))
        })
    };
    let (entries, written, linked_bytes, new_files, reused) = job.await.map_err(|e| Fail::Other(e.to_string()))??;

    // ------------------------------------------------------------ the database (pg_dump)
    let mut dump: Option<TableEntry> = None;
    let mut dump_ms = 0;
    if let Some(tools) = &env.pg_tools {
        ctx.check()?;
        ctx.stage("Backing up the database", "pg_dump of the workspace database", 86.0);
        let file = snap.join("db").join(DUMP_FILE);
        let t = tools.clone();
        let f2 = file.clone();
        let (bytes, ms) = tokio::task::spawn_blocking(move || pgdump::dump(&t, &f2)).await.map_err(|e| Fail::Other(e.to_string()))??;
        room_checker(root.clone(), env.free.clone(), floor)(0)?;
        dump_ms = ms;
        let te = table_entry(&file, 0)?;
        debug_assert_eq!(te.size, bytes);
        dump = Some(te);
    }

    // ------------------------------------------------------------ the snapshot's manifest
    ctx.stage("Finishing", "Checksumming the tables and writing the snapshot's manifest", 91.0);
    let mut table_files: BTreeMap<String, TableEntry> = BTreeMap::new();
    for (t, count) in tables.iter().chain(local_tables.iter()) {
        table_files.insert(t.clone(), table_entry(&snap.join("db").join(format!("{t}.ndjson")), *count)?);
    }
    let sf = SnapshotFiles { files: entries.clone(), tables: table_files.clone(), pg_dump: dump.clone() };
    write_snapshot_files(&root, id, &sf)?;
    let table_bytes: u64 = table_files.values().map(|t| t.size).sum::<u64>() + dump.as_ref().map(|d| d.size).unwrap_or(0);
    let kind = if ctx.job.payload_str("kind").as_deref() == Some("nightly") { "nightly" } else { "manual" };
    let manifest = json!({
        "id": id,
        "created_at": created,
        "kind": kind,
        "by": ctx.job.requested_by,
        "format": BACKUP_FORMAT,
        "directory": { "version": m.version, "people": m.people, "totals": m.totals, "bytes": m.bytes },
        "datasets": datasets,
        "tables": tables,
        "bytes": total + table_bytes,
        "own_bytes": written + table_bytes,
        "r2": upload_snapshot_to_r2(snap),
        "location": { "kind": place.kind, "root": root, "label": location_label(&root, place.kind), "note": place.note },
        "counts": counts,
        "sample": sample,
        "database": dump.as_ref().map(|d| json!({ "file": format!("db/{DUMP_FILE}"), "bytes": d.size, "ms": dump_ms })),
        "stats": { "files": entries.len(), "new_files": new_files, "reused_files": reused, "written_bytes": written, "linked_bytes": linked_bytes, "ms": t0.elapsed().as_millis() as u64 },
    });
    write_json_atomic(&snap.join("manifest.json"), &manifest)?;
    rm_rf(incoming);

    // ------------------------------------------------------------ keep the last N
    ctx.stage("Finishing", "Removing old snapshots and files no kept snapshot uses", 95.0);
    let keep = backup_keep(pg).await?;
    let all = list_backups(&env.data_dir, &env.dir.root());
    for old in all.iter().skip(keep as usize) {
        rm_rf(&backup_root(old).join(old["id"].as_str().unwrap_or("-")));
    }
    let mut freed = 0;
    for l in reachable_roots(&env.data_dir, &env.dir.root()) {
        if l.root.exists() {
            freed += collect_garbage(&l.root, None).1;
        }
    }
    let people = m.total("people");
    for (k, v) in [
        ("kept", json!((all.len() as i64).min(keep))),
        ("people", json!(people)),
        ("where", json!(place.kind)),
        ("root", json!(root)),
        ("written_bytes", json!(written)),
        ("reused_files", json!(reused)),
        ("new_files", json!(new_files)),
        ("freed_bytes", json!(freed)),
        ("database_bytes", json!(dump.as_ref().map(|d| d.size))),
        ("ms", json!(t0.elapsed().as_millis() as u64)),
    ] {
        ctx.set_result(k, v);
    }
    if let Some(n) = &place.note {
        ctx.set_result("note", json!(n));
    }
    audit(pg, ctx.job.requested_by.as_deref(), "admin.data_backup_made", "data_backup", Some(id), json!({ "kind": kind, "people": people, "bytes": manifest["bytes"], "written": written, "where": place.kind })).await?;
    let not_kept = datasets.iter().filter(|d| d["source_rows_kept"] == json!(false)).count();
    let where_ = if place.kind == "drive" { "the working space drive" } else { "this Mac" };
    let n = datasets.len() as i64;
    let parts = [
        format!(
            "Snapshot of {} people, {n} dataset{}{} and {} tables{} on {where_}:",
            short(people as f64),
            plural(n, "", "s"),
            if not_kept > 0 { format!(" ({not_kept} very large, without source rows)") } else { String::new() },
            tables.len(),
            if dump.is_some() { " with the database" } else { "" }
        ),
        format!("{} copied, {} of {} files shared with earlier backups.", size((written as f64).max(1.0)), grouped(reused as i64), grouped(entries.len() as i64)),
        format!("Keeping the last {keep}."),
        place.note.clone().unwrap_or_default(),
    ];
    Ok(parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" "))
}

// ---------------------------------------------------------------- restoring

fn not_kept_in(b: &Value) -> Vec<Value> {
    b["datasets"].as_array().map(|a| a.iter().filter(|d| d["source_rows_kept"] == json!(false)).cloned().collect()).unwrap_or_default()
}

/// What restoring a snapshot (or one dataset from it) will change, for the confirmation.
pub async fn restore_preview(env: &DataEnv, id: &str, dataset_id: Option<&str>) -> Result<Value, Fail> {
    let b = read_backup(&env.data_dir, id, &env.dir.root()).ok_or_else(|| Fail::permanent("That snapshot isn't on this Mac or its working space drive any more."))?;
    let root = backup_root(&b);
    let then = backup_rows(&root, id, "directory_datasets");
    let now = env.pg.rows("select id::text, name, rows_read from public.directory_datasets", vec![]).await?;
    let then_ids: HashMap<String, &Map<String, Value>> = then.iter().map(|d| (d.get("id").and_then(Value::as_str).unwrap_or("").to_string(), d)).collect();
    let now_ids: std::collections::HashSet<String> = now.iter().map(|d| s(d, "id")).collect();
    let name = |d: &Map<String, Value>| d.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    let mut out = json!({
        "backup": { "id": b["id"], "created_at": b["created_at"], "people": b["directory"]["totals"]["people"], "format": format_of(&b), "where": b["location"]["label"] },
        "people_now": env.dir.manifest().total("people"),
        "people_then": b["directory"]["totals"]["people"],
        "datasets_back": then.iter().filter(|d| !now_ids.contains(d.get("id").and_then(Value::as_str).unwrap_or(""))).map(name).collect::<Vec<_>>(),
        "datasets_removed": now.iter().filter(|d| !then_ids.contains_key(&s(d, "id"))).map(|d| s(d, "name")).collect::<Vec<_>>(),
        "datasets_changed": now.iter().filter(|d| then_ids.get(&s(d, "id")).map(|t| t.get("rows_read").and_then(Value::as_f64) != d.get("rows_read").and_then(Value::as_f64)).unwrap_or(false)).map(|d| s(d, "name")).collect::<Vec<_>>(),
        "not_kept": not_kept_in(&b).iter().map(|d| d["name"].clone()).collect::<Vec<_>>(),
    });
    if let Some(did) = dataset_id {
        let t = then_ids.get(did).ok_or_else(|| Fail::permanent("That dataset isn't in this snapshot."))?;
        if not_kept_in(&b).iter().any(|d| d["id"] == did) {
            return Err(Fail::Permanent(format!(
                "{} kept no source rows (a very large file), so it can't be restored on its own. Restore the whole directory from this backup to bring it back, or import the file again.",
                name(t)
            )));
        }
        let mut d = env.dir.connect()?;
        let n = d.count(format!("select count(*) as n from {} where list_contains(dataset_ids, {})", env.dir.visible_sql(), lit(did))).await?;
        let then_people = b["datasets"].as_array().and_then(|a| a.iter().find(|x| x["id"] == did)).map(|x| x["people"].clone()).unwrap_or(json!(0));
        out["dataset"] = json!({ "id": did, "name": name(t), "people_now": n, "people_then": then_people });
    }
    Ok(out)
}

/// Puts the folder set aside back as the Directory (an interrupted or failed restore). Call inside the lock.
fn put_aside_back(root: &Path, aside: &Path) {
    if !aside.exists() {
        return;
    }
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !kept_in_place(&name) {
            rm_rf(&e.path());
        }
    }
    for e in fs::read_dir(aside).into_iter().flatten().flatten() {
        let _ = fs::rename(e.path(), root.join(e.file_name()));
    }
    rm_rf(aside);
}

/// People erased at any time, or suppressed after the backup was taken, who are in the restored files: they're erased
/// again (purge_erased: people files, source rows, indexes, search, companies, change rows). Call inside the lock.
async fn keep_out(env: &DataEnv, since: &str) -> Result<i64, Fail> {
    let dir = &*env.dir;
    if dir.manifest().people.is_none() {
        return Ok(0);
    }
    let hashes: Vec<String> = env.pg.rows("select email_hash as h from public.data_erasure_requests", vec![]).await?.iter().map(|r| s(r, "h")).collect();
    let supp: Vec<String> = env.pg.rows("select value as v from public.outreach_platform_suppressions where created_at > $1::timestamptz", vec![json!(since)]).await?.iter().map(|r| s(r, "v")).collect();
    if hashes.is_empty() && supp.is_empty() {
        return Ok(0);
    }
    let mut d = dir.connect()?;
    super::duck::load_values(&mut d, "ko_h", "h", &hashes).await?;
    super::duck::load_values(&mut d, "ko_s", "v", &supp).await?;
    let ids: Vec<i64> = d
        .rows(format!(
            "with e as (select id, unnest(list_concat([email], coalesce(other_emails, []))) as em from {})
             select distinct id from e where em is not null and (('sha256:' || sha256(em)) in (select h from ko_h) or em in (select v from ko_s) or split_part(em, '@', 2) in (select v from ko_s))",
            dir.people_sql()
        ))
        .await?
        .iter()
        .map(|r| get_n(r, "id"))
        .collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let mut all = dir.manifest().pending_erase_ids;
    for i in &ids {
        if !all.contains(i) {
            all.push(*i);
        }
    }
    let mut patch = Map::new();
    patch.insert("pending_erase_ids".into(), json!(all));
    dir.save_manifest(patch)?;
    dir.purge_erased().await?;
    Ok(ids.len() as i64)
}

/// The whole Directory's files back from a format 2 snapshot, checked against their checksums. Call outside the lock.
async fn restore_files(env: &DataEnv, ctx: &Arc<Ctx>, b: &Value) -> Result<i64, Fail> {
    let dir = &*env.dir;
    let root = backup_root(b);
    let id = b["id"].as_str().unwrap_or("");
    let sf = read_snapshot_files(&root, id).ok_or_else(|| Fail::permanent("This backup's file list is missing, so it can't be restored."))?;
    let floor = super::util::free_floor();
    let total: u64 = sf.files.iter().map(|e| e.size).sum();
    let live = dir.root();
    let same = matches!((super::util::device_of(&root), super::util::device_of(&live)), (Some(a), Some(c)) if a == c);
    let need: u64 = if same { sf.files.iter().filter(|e| !linkable(&e.path)).map(|e| e.size).sum() } else { total };
    let f = (env.free)(&live);
    if f - (need as f64) < floor {
        return Err(Fail::Permanent(format!(
            "Restoring needs about {} on this Mac, which has {} free and keeps its last {} free. Free up space, then restore again.",
            size(need as f64),
            size(f.max(0.0)),
            size(floor)
        )));
    }
    let _lock = dir.lock().await;
    ctx.check()?;
    let aside = live.join(format!("restore-aside-{}", ctx.job.id));
    // A restore that stopped half way (climbOS quit): the Directory as it was goes back first.
    put_aside_back(&live, &aside);
    let old_text = dir.search_text_path();
    fs::create_dir_all(&aside)?;
    for e in fs::read_dir(&live)?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !kept_in_place(&name) {
            fs::rename(e.path(), aside.join(&name))?;
        }
    }
    let r = {
        let (ctx, root, live, files, free) = (ctx.clone(), root.clone(), live.clone(), sf.files.clone(), env.free.clone());
        tokio::task::spawn_blocking(move || {
            let seen = AtomicU64::new(0);
            let t0 = Instant::now();
            let room = room_checker(live.clone(), free, floor);
            let c2 = ctx.clone();
            materialize(
                &root,
                &files,
                &live,
                &mut |n| {
                    seen.fetch_add(n, Ordering::Relaxed);
                },
                &mut |done, all| {
                    let sn = seen.load(Ordering::Relaxed) as f64;
                    let el = t0.elapsed().as_millis() as f64;
                    c2.stage(
                        "Putting the Directory's files back",
                        &dots(&[
                            &format!("{} of {}", size(sn.max(1.0)), size((total as f64).max(1.0))),
                            &format!("file {} of {}", grouped(done as i64), grouped(all as i64)),
                            "every file checked against its checksum",
                            &left(if sn > 0.0 && el > 2000.0 { el / sn * (total as f64 - sn) } else { f64::NAN }),
                        ]),
                        10.0 + if total > 0 { sn / total as f64 * 70.0 } else { 70.0 },
                    );
                },
                &mut || ctx.check().map_err(CopyError::Halted),
                Some(&room),
            )
        })
        .await
        .map_err(|e| Fail::Other(e.to_string()))?
    };
    if let Err(e) = r {
        put_aside_back(&live, &aside);
        dir.reload_files(old_text.into_iter().collect()).await?;
        return Err(match e {
            CopyError::Damaged(_) | CopyError::NoSpace { .. } => Fail::Permanent(format!("{} The Directory was left as it was.", e.message())),
            other => copy_fail(other),
        });
    }
    dir.reload_files(old_text.into_iter().collect()).await?;
    ctx.stage("Keeping erased people out", "People erased since, or suppressed after the backup, stay out", 82.0);
    let held = keep_out(env, b["created_at"].as_str().unwrap_or("")).await?;
    // The totals as the files are now (an erasure since may have scrubbed the backup's files too).
    dir.recount_totals().await?;
    rm_rf(&aside);
    Ok(held)
}

/// Format 1 snapshots: hard-links (or copies) every file under `from` into `to`.
fn link_tree_v1(from: &Path, to: &Path) -> std::io::Result<()> {
    for src in walk_files(from) {
        let dst = to.join(src.strip_prefix(from).unwrap_or(&src));
        if let Some(d) = dst.parent() {
            fs::create_dir_all(d)?;
        }
        if fs::hard_link(&src, &dst).is_err() {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// data_backup_restore: the whole directory, or one dataset, back to a snapshot.
pub fn restore_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_backup_restore",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { restore_run(&env, &ctx).await })
        }),
        None,
    )
}

async fn restore_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let dir = &*env.dir;
    let pg = &env.pg;
    let id = ctx.job.payload_str("backup_id").unwrap_or_default();
    let dataset_id = ctx.job.payload_str("dataset_id");
    let b = read_backup(&env.data_dir, &id, &dir.root()).ok_or_else(|| Fail::permanent("That snapshot isn't on this Mac or its working space drive any more (is the drive plugged in?)."))?;
    let root = backup_root(&b);
    let bdir = root.join(&id);
    let v2 = format_of(&b) == 2;
    let then = backup_rows(&root, &id, "directory_datasets");
    let target = dataset_id.as_ref().and_then(|d| then.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(d.as_str())).cloned());
    if dataset_id.is_some() && target.is_none() {
        return Err(Fail::permanent("That dataset isn't in this snapshot."));
    }
    let tname = target.as_ref().map(|t| t.get("name").and_then(Value::as_str).unwrap_or("").to_string());
    if let Some(did) = &dataset_id {
        if not_kept_in(&b).iter().any(|d| d["id"] == did.as_str()) {
            return Err(Fail::Permanent(format!(
                "{} kept no source rows (a very large file), so it can't be restored on its own. Restore the whole directory from this backup to bring it back.",
                tname.clone().unwrap_or_default()
            )));
        }
    }
    if ctx.cp_str("phase").is_none() {
        ctx.set_cp("phase", json!("rows"));
    }
    let phase = || ctx.cp_str("phase").unwrap_or_default();
    let label = tname.clone().unwrap_or_else(|| "the whole directory".into());
    let when = when_text(b["created_at"].as_str().unwrap_or(""));

    // ------------------------------------------------------------ the datasets' database rows
    if phase() == "rows" {
        ctx.stage("Restoring datasets", &format!("Putting {label} back as it was {when}"), 2.0);
        let keep: Vec<Map<String, Value>> = match &target {
            Some(t) => vec![t.clone()],
            None => then.clone(),
        };
        let tx = pg.begin_as(Role::ServiceRole, ctx.job.requested_by.as_deref()).await?;
        let r = async {
            if dataset_id.is_none() {
                // Datasets imported since the snapshot go (their import jobs with them; other jobs keep their rows).
                let ids: Vec<String> = then.iter().filter_map(|d| d.get("id").and_then(Value::as_str).map(str::to_string)).collect();
                tx.exec(
                    "update public.directory_jobs set dataset_id = null, updated_at = now() where dataset_id is not null and not (dataset_id = any($1::uuid[])) and status not in ('queued', 'running') and kind <> 'directory_import'",
                    vec![json!(ids)],
                )
                .await?;
                tx.exec("update public.directory_jobs set dataset_id = null where id = $1", vec![json!(ctx.job.id)]).await?;
                tx.exec(
                    "delete from public.directory_datasets d where not (d.id = any($1::uuid[])) and not exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.status in ('queued', 'running'))",
                    vec![json!(ids)],
                )
                .await?;
            }
            for d in &keep {
                let mut d = d.clone();
                d.insert("status".into(), json!("ready"));
                d.insert("error".into(), Value::Null);
                d.insert("file_path".into(), Value::Null);
                tx.exec(
                    "insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb)
                     on conflict (id) do update set name = excluded.name, rows_read = excluded.rows_read, rows_imported = excluded.rows_imported, rows_merged = excluded.rows_merged,
                       rows_blocked = excluded.rows_blocked, rows_invalid = excluded.rows_invalid, rows_suppressed = excluded.rows_suppressed, status = 'ready', error = null, updated_at = now()",
                    vec![Value::Object(d)],
                )
                .await?;
            }
            Ok::<_, Fail>(())
        }
        .await;
        tx.finish(r).await?;
        ctx.set_cp("phase", json!("people"));
        ctx.save().await;
    }

    // ------------------------------------------------------------ one dataset: its rows back, its people recomputed
    if phase() == "people" {
        if let Some(did) = &dataset_id {
            ctx.stage("Restoring people", &if dir.locked() { "Waiting for another change to the directory to finish".to_string() } else { format!("Putting back the rows of {label}") }, 10.0);
            let saved: Vec<PathBuf> = if v2 {
                let sf = read_snapshot_files(&root, &id).ok_or_else(|| Fail::permanent("This backup's file list is missing, so it can't be restored."))?;
                let mine: Vec<FileEntry> = sf.files.into_iter().filter(|e| (e.path.starts_with(&format!("source/ds={did}/")) || e.path.starts_with("source/ds=legacy/")) && e.path.ends_with(".parquet")).collect();
                for e in &mine {
                    ctx.check()?;
                    if hash_quiet(&root.join(&e.obj)).ok().as_deref() != Some(e.sha256.as_str()) {
                        return Err(Fail::Permanent(format!("{} in the backup doesn't match its checksum: the backup is damaged.", e.path)));
                    }
                }
                mine.iter().map(|e| root.join(&e.obj)).collect()
            } else {
                parquet_under(&bdir.join("source")).into_iter().filter(|f| f.to_string_lossy().contains(&format!("ds={did}")) || f.to_string_lossy().contains("ds=legacy")).collect()
            };
            let mut d = dir.connect()?;
            {
                let _lock = dir.lock().await;
                ctx.check()?;
                let own = dataset_source_dir(dir, did);
                let old_files = parquet_under(&own);
                let old_ids: Vec<i64> = if old_files.is_empty() {
                    vec![]
                } else {
                    d.rows(format!(
                        "select distinct person_id as id from read_parquet([{}], union_by_name = true) where person_id is not null",
                        old_files.iter().map(|f| lit_path(f)).collect::<Vec<_>>().join(", ")
                    ))
                    .await?
                    .iter()
                    .map(|r| get_n(r, "id"))
                    .collect()
                };
                rm_rf(&own);
                let r = put_source_rows_back(ctx, &mut d, env, did, &saved, &format!("restore-{}", ctx.job.id), "Restoring people", 10.0, 60.0).await?;
                // People who had rows of this dataset and have none now go (or lose its values).
                let back: std::collections::HashSet<i64> =
                    d.rows(format!("select distinct person_id as id from {} where dataset_id = {}", dir.sources_sql(), lit(did))).await?.iter().map(|x| get_n(x, "id")).collect();
                let stale: Vec<i64> = old_ids.into_iter().filter(|i| !back.contains(i)).collect();
                for part in stale.chunks(50_000) {
                    dir.recompute(part.to_vec()).await?;
                }
                ctx.set_result("people", json!(r.people));
                ctx.set_result("rows_held_back", json!(r.held));
            }
            ctx.set_cp("phase", json!("finish"));
            ctx.save().await;
        }
    }

    // ------------------------------------------------------------ the whole directory (format 2): every file back as it was
    if phase() == "people" && dataset_id.is_none() && v2 {
        ctx.stage("Putting the Directory's files back", &if dir.locked() { "Waiting for another change to the directory to finish".to_string() } else { format!("From {}", b["location"]["label"].as_str().unwrap_or("")) }, 5.0);
        let held = restore_files(env, ctx, &b).await?;
        ctx.set_result("rows_held_back", json!(held));
        ctx.set_cp("phase", json!("changes"));
        ctx.save().await;
    }
    if phase() == "changes" {
        // The backed-up files hold the change rows applied when it was taken; team changes made since are applied now.
        if bdir.join("db").join("directory_applied.ndjson").exists() {
            let applied = backup_rows(&root, &id, "directory_applied");
            let tx = pg.begin().await?;
            let r = async {
                tx.exec("delete from climbos_local.directory_applied", vec![]).await?;
                for part in applied.chunks(1000) {
                    tx.exec(
                        "insert into climbos_local.directory_applied (change_id, record_key, resolved)
                         select x.change_id, x.record_key, x.resolved from jsonb_to_recordset($1::jsonb) as x(change_id uuid, record_key text, resolved boolean) on conflict (change_id) do nothing",
                        vec![Value::Array(part.iter().cloned().map(Value::Object).collect())],
                    )
                    .await?;
                }
                Ok::<_, Fail>(())
            }
            .await;
            tx.finish(r).await?;
        }
        ctx.stage("Applying team changes made since", "Edits, merges and separations made after the backup", 88.0);
        let c2 = ctx.clone();
        let n = dir.apply_pending(Arc::new(move |d: &str| c2.stage("Applying team changes made since", d, 90.0))).await?;
        ctx.set_result("changes_applied", json!(n));
        ctx.set_cp("phase", json!("finish"));
        ctx.save().await;
    }

    // ------------------------------------------------------------ the whole directory (format 1): every source row back, every record rebuilt
    if phase() == "people" && dataset_id.is_none() && !v2 {
        ctx.stage("Restoring people", if dir.locked() { "Waiting for another change to the directory to finish" } else { "Putting every source row back" }, 5.0);
        let mut d = dir.connect()?;
        load_suppressions(&mut d, pg).await?;
        {
            let _lock = dir.lock().await;
            ctx.check()?;
            let live = dir.source_root();
            let aside = PathBuf::from(format!("{}.before-{}", live.display(), ctx.job.id));
            rm_rf(&aside);
            if live.exists() {
                fs::rename(&live, &aside)?;
            }
            fs::create_dir_all(&live)?;
            if bdir.join("source").exists() {
                link_tree_v1(&bdir.join("source"), &live)?;
            }
            // Rows of people erased or suppressed since stay out (a new file replaces a linked one, so the snapshot keeps its own).
            let mut held = 0;
            for f in parquet_under(&live) {
                let n = d.count(format!("select count(*) as n from read_parquet({}) s where not {}", lit_path(&f), allowed_where(dir, "s"))).await?;
                if n == 0 {
                    continue;
                }
                held += n;
                let tmp = PathBuf::from(format!("{}.tmp", f.display()));
                d.run(format!("copy (select * from read_parquet({}) s where {}) to {} (format parquet, compression zstd, row_group_size 100000)", lit_path(&f), allowed_where(dir, "s"), lit_path(&tmp))).await?;
                let _ = fs::remove_file(&f);
                fs::rename(&tmp, &f)?;
            }
            rm_rf(&aside);
            ctx.set_result("rows_held_back", json!(held));
        }
        ctx.set_cp("phase", json!("rebuild"));
        ctx.save().await;
    }
    if phase() == "rebuild" {
        let (c2, c3) = (ctx.clone(), ctx.clone());
        let n = dir.rebuild(Arc::new(move |st: &str, d: &str, p: f64| c2.stage(st, d, 10.0 + p * 0.85)), Arc::new(move || c3.halt()), env.every_ms).await?;
        ctx.set_result("people", json!(n));
        ctx.set_cp("phase", json!("finish"));
        ctx.save().await;
    }

    ctx.stage("Finishing", "Recording the restore", 97.0);
    let keep: Vec<Map<String, Value>> = match &target {
        Some(t) => vec![t.clone()],
        None => then.clone(),
    };
    for d in &keep {
        record_run(
            pg,
            &RunRecord {
                dataset_id: d.get("id").and_then(Value::as_str).unwrap_or("").into(),
                kind: "restore".into(),
                job_id: dataset_id.as_ref().map(|_| ctx.job.id.clone()),
                rows_total: d.get("rows_read").and_then(Value::as_f64).unwrap_or(0.0) as i64,
                imported_by: ctx.job.requested_by.clone(),
                started_at: ctx.job.started_at.clone(),
                ..Default::default()
            },
        )
        .await?;
    }
    let held = ctx.result_num("rows_held_back") as i64;
    let people = dir.manifest().total("people");
    audit(pg, ctx.job.requested_by.as_deref(), "admin.data_backup_restored", "data_backup", Some(&id), json!({ "dataset_id": dataset_id, "people": people, "rows_held_back": held, "format": format_of(&b) })).await?;
    let big = not_kept_in(&b).len();
    let every = if v2 && dataset_id.is_none() {
        format!(" Every dataset came back ({}{}).", then.len(), if big > 0 { format!(", {big} of them very large, without source rows") } else { String::new() })
    } else {
        String::new()
    };
    let out = if v2 && dataset_id.is_none() && held > 0 { format!(" {} {} erased or suppressed since stay out.", short(held as f64), if held == 1 { "person" } else { "people" }) } else { String::new() };
    Ok(format!("Restored {label} to the snapshot of {when}: {} people in the directory now.{every}{out}", short(people as f64)))
}

// ---------------------------------------------------------------- the weekly test restore

fn test_file(data_dir: &Path) -> PathBuf {
    mac_backup_root(data_dir).join("last-test-restore.json")
}

pub fn read_test_result(data_dir: &Path) -> Option<Value> {
    read_json(&test_file(data_dir))
}

/// A test restore is due when there's a whole-Directory backup and the last test is a week old (or there's none).
pub fn test_restore_due(data_dir: &Path, directory_root: &Path, now: i64) -> bool {
    if !list_backups(data_dir, directory_root).iter().any(|b| format_of(b) == 2) {
        return false;
    }
    match read_test_result(data_dir).and_then(|t| t["at"].as_str().and_then(parse_iso)) {
        None => true,
        Some(at) => now - at >= TEST_EVERY_MS - 3_600_000,
    }
}

/// data_backup_test: restores the newest backup into a scratch folder on its own drive (and its database dump into a
/// scratch database), compares, and deletes them.
pub fn test_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        "data_backup_test",
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move { test_run(&env, &ctx).await })
        }),
        None,
    )
}

enum TestOut {
    Fail(String),
    Yield(String),
    Skip(String),
    Err(Fail),
}

async fn test_run(env: &DataEnv, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let t0 = Instant::now();
    let weekly = ctx.job.payload_str("kind").as_deref() == Some("weekly");
    let Some(b) = list_backups(&env.data_dir, &env.dir.root()).into_iter().find(|x| format_of(x) == 2) else {
        return Ok("There's no backup of the whole Directory to test yet.".into());
    };
    let root = backup_root(&b);
    for e in fs::read_dir(&root).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().starts_with("test-restore-") {
            rm_rf(&e.path());
        }
    }
    let scratch_top = root.join(format!("test-restore-{}", ctx.job.id));
    let scratch = scratch_top.join("directory");
    let where_ = b["location"]["label"].as_str().unwrap_or("").to_string();
    let bid = b["id"].as_str().unwrap_or("").to_string();
    let created = b["created_at"].as_str().unwrap_or("").to_string();
    let mut checks = json!({ "files": 0, "bytes": 0, "people": 0, "companies": 0, "datasets": 0, "sample": 0 });
    let out = test_inner(env, ctx, &b, &root, &scratch, &mut checks, weekly).await;
    rm_rf(&scratch_top);
    let record = |ok: bool, message: &str, checks: &Value| {
        let r = json!({ "at": now_iso(), "backup_id": bid, "backup_created_at": created, "ok": ok, "message": message, "where": where_, "checks": checks, "ms": t0.elapsed().as_millis() as u64 });
        let _ = write_json_atomic(&test_file(&env.data_dir), &r);
        ctx.set_result("ok", json!(ok));
        ctx.set_result("checks", checks.clone());
    };
    match out {
        Ok(msg) => {
            record(true, &msg, &checks);
            audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_backup_tested", "data_backup", Some(&bid), json!({ "people": checks["people"], "files": checks["files"], "bytes": checks["bytes"] })).await?;
            Ok(msg)
        }
        Err(TestOut::Fail(why)) => {
            record(false, &why, &checks);
            alert_admins(env, "The weekly test restore of the Directory backup failed", &format!("The backup of {} on {where_} didn't restore as it should: {why}", when_text(&created))).await;
            let r: String = why.chars().take(500).collect();
            audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_backup_test_failed", "data_backup", Some(&bid), json!({ "reason": r })).await?;
            Err(Fail::Permanent(format!("Test restore failed: {why}")))
        }
        Err(TestOut::Yield(why)) => {
            ctx.set_result("paused", json!(true));
            Ok(format!("Test restore paused: {why} It tries again when the Mac is idle and plugged in."))
        }
        Err(TestOut::Skip(m)) => {
            ctx.set_result("skipped", json!(true));
            Ok(format!("Test restore skipped: {m} It tries again next week."))
        }
        Err(TestOut::Err(f)) => Err(f),
    }
}

impl From<Fail> for TestOut {
    fn from(f: Fail) -> Self {
        TestOut::Err(f)
    }
}

async fn test_inner(env: &DataEnv, ctx: &Arc<Ctx>, b: &Value, root: &Path, scratch: &Path, checks: &mut Value, weekly: bool) -> Result<String, TestOut> {
    let bid = b["id"].as_str().unwrap_or("").to_string();
    let Some(sf) = read_snapshot_files(root, &bid) else { return Err(TestOut::Fail("its file list or counts are missing.".into())) };
    if b.get("counts").map(Value::is_null).unwrap_or(true) {
        return Err(TestOut::Fail("its file list or counts are missing.".into()));
    }
    let total: u64 = sf.files.iter().map(|e| e.size).sum();
    let mat = {
        let (ctx, root, scratch, files, free) = (ctx.clone(), root.to_path_buf(), scratch.to_path_buf(), sf.files.clone(), env.free.clone());
        let may = env.may_run_background.clone().filter(|_| weekly);
        let handle = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || {
            let seen = AtomicU64::new(0);
            let room = room_checker(root.clone(), free, super::util::free_floor());
            let mut last_ask: Option<Instant> = None;
            let c2 = ctx.clone();
            materialize(
                &root,
                &files,
                &scratch,
                &mut |n| {
                    seen.fetch_add(n, Ordering::Relaxed);
                },
                &mut |done, all| {
                    let sn = seen.load(Ordering::Relaxed) as f64;
                    c2.stage(
                        "Restoring the newest backup into a scratch folder",
                        &format!("{} of {} · file {} of {} · checking every checksum", size(sn.max(1.0)), size((total as f64).max(1.0)), grouped(done as i64), grouped(all as i64)),
                        5.0 + if total > 0 { sn / total as f64 * 65.0 } else { 65.0 },
                    );
                },
                &mut || {
                    ctx.check().map_err(CopyError::Halted)?;
                    // The weekly run yields to someone using the Mac (asked at most every 5 s).
                    if let Some(m) = &may {
                        if last_ask.map(|t| t.elapsed().as_millis() >= 5000).unwrap_or(true) {
                            last_ask = Some(Instant::now());
                            if let Some(why) = handle.block_on(m()) {
                                return Err(CopyError::Halted(Fail::Other(format!("yield:{why}"))));
                            }
                        }
                    }
                    Ok(())
                },
                Some(&room),
            )
        })
        .await
        .map_err(|e| TestOut::Err(Fail::Other(e.to_string())))?
    };
    match mat {
        Ok(_) => {}
        Err(CopyError::Damaged(m)) => return Err(TestOut::Fail(m)),
        Err(e @ CopyError::NoSpace { .. }) => return Err(TestOut::Skip(e.message())),
        Err(CopyError::Halted(Fail::Other(m))) if m.starts_with("yield:") => return Err(TestOut::Yield(m.trim_start_matches("yield:").to_string())),
        Err(e) => return Err(TestOut::Err(copy_fail(e))),
    }
    checks["files"] = json!(sf.files.len());
    checks["bytes"] = json!(total);
    ctx.stage("Checking the tables", "Each table file against its checksum", 72.0);
    for (t, te) in &sf.tables {
        let p = root.join(&bid).join("db").join(format!("{t}.ndjson"));
        if !p.exists() || hash_quiet(&p).ok().as_deref() != Some(te.sha256.as_str()) {
            return Err(TestOut::Fail(format!("its {t} table doesn't match its checksum.")));
        }
    }
    // The database dump: its checksum, then restored into a scratch database and its tables counted.
    if let Some(dump) = &sf.pg_dump {
        ctx.stage("Checking the database", "Restoring the database dump into a scratch database", 75.0);
        let file = root.join(&bid).join("db").join(DUMP_FILE);
        if hash_quiet(&file).ok().as_deref() != Some(dump.sha256.as_str()) {
            return Err(TestOut::Fail("its database dump doesn't match its checksum.".into()));
        }
        if let Some(tools) = &env.pg_tools {
            let want: BTreeMap<String, i64> = sf.tables.iter().filter(|(t, _)| BACKUP_TABLES.contains(&t.as_str())).map(|(t, te)| (t.clone(), te.rows)).collect();
            match check_dump(tools, &file, &format!("climbos_test_restore_{}", ctx.job.id.replace('-', "")), &want).await {
                Ok(n) => checks["database_tables"] = json!(n),
                Err(why) => return Err(TestOut::Fail(why)),
            }
        }
    }
    ctx.stage("Comparing with the backup", "People, companies, search rows, each dataset's people and a sample of records", 85.0);
    let ids: Vec<i64> = b["sample"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_i64()).collect()).unwrap_or_default();
    let (got, got_sample) = snapshot_counts(env, scratch, Some(ids)).await?;
    let want = &b["counts"];
    checks["people"] = got["people"].clone();
    checks["companies"] = got["companies"].clone();
    checks["datasets"] = json!(got["per_dataset"].as_object().map(|o| o.len()).unwrap_or(0));
    let nf = |v: &Value| grouped(v.as_i64().unwrap_or(0));
    if got["people"] != want["people"] {
        return Err(TestOut::Fail(format!("it has {} people; the backup recorded {}.", nf(&got["people"]), nf(&want["people"]))));
    }
    if got["companies"] != want["companies"] {
        return Err(TestOut::Fail(format!("it has {} companies; the backup recorded {}.", nf(&got["companies"]), nf(&want["companies"]))));
    }
    if got["search_rows"] != want["search_rows"] {
        return Err(TestOut::Fail(format!("its search table has {} rows; the backup recorded {}.", nf(&got["search_rows"]), nf(&want["search_rows"]))));
    }
    for d in b["datasets"].as_array().cloned().unwrap_or_default() {
        let did = d["id"].as_str().unwrap_or("");
        let n = got["per_dataset"].get(did).and_then(Value::as_i64).unwrap_or(0);
        let w = want["per_dataset"].get(did).and_then(Value::as_i64).unwrap_or(0);
        if n != w {
            return Err(TestOut::Fail(format!("{} has {} people; the backup recorded {}.", d["name"].as_str().unwrap_or(""), grouped(n), grouped(w))));
        }
    }
    let want_sample: HashMap<i64, String> = b["sample"].as_array().map(|a| a.iter().map(|x| (x["id"].as_i64().unwrap_or(0), x["h"].as_str().unwrap_or("").to_string())).collect()).unwrap_or_default();
    for x in &got_sample {
        if want_sample.get(&x["id"].as_i64().unwrap_or(0)).map(String::as_str) != x["h"].as_str() {
            return Err(TestOut::Fail(format!("person {} doesn't match the backup.", x["id"])));
        }
    }
    if got_sample.len() != want_sample.len() {
        return Err(TestOut::Fail(format!("{} of the sampled people are missing.", want_sample.len() - got_sample.len())));
    }
    checks["sample"] = json!(got_sample.len());
    let nd = b["datasets"].as_array().map(|a| a.len()).unwrap_or(0) as i64;
    Ok(format!(
        "Test restore OK: the backup of {} on {} restored {} people, {} companies and {nd} dataset{} ({} files, {}, every checksum right{}), matching the backup.",
        when_text(b["created_at"].as_str().unwrap_or("")),
        b["location"]["label"].as_str().unwrap_or(""),
        short(got["people"].as_f64().unwrap_or(0.0)),
        short(got["companies"].as_f64().unwrap_or(0.0)),
        plural(nd, "", "s"),
        grouped(sf.files.len() as i64),
        size((total as f64).max(1.0)),
        if sf.pg_dump.is_some() && env.pg_tools.is_some() { "; the database restored with every table's rows" } else { "" }
    ))
}

/// Restores a dump into a scratch database of its own with pg_restore and compares the backed-up tables' row counts;
/// the scratch database goes after. How many tables it checked.
pub async fn check_dump(tools: &pgdump::PgTools, file: &Path, scratch_db: &str, want: &BTreeMap<String, i64>) -> Result<usize, String> {
    let t = tools.clone();
    let f = file.to_path_buf();
    tokio::task::spawn_blocking(move || pgdump::check(&t, &f)).await.map_err(|e| e.to_string())??;
    let owner = crate::postgres::owner_client(&tools.socket, &tools.database).await.map_err(|e| format!("its database dump couldn't be checked ({e})"))?;
    let _ = owner.batch_execute(&format!("drop database if exists {scratch_db} with (force)")).await;
    owner.batch_execute(&format!("create database {scratch_db}")).await.map_err(|e| format!("its database dump couldn't be checked ({e})"))?;
    let out = async {
        let mut t = tools.clone();
        t.database = scratch_db.to_string();
        let f = file.to_path_buf();
        tokio::task::spawn_blocking(move || pgdump::restore(&t, &f)).await.map_err(|e| e.to_string())?.map_err(|e| format!("its database dump didn't restore: {}", e.message()))?;
        let c = crate::postgres::owner_client(&tools.socket, scratch_db).await.map_err(|e| format!("the restored database couldn't be opened ({e})"))?;
        for (table, rows) in want {
            let n: i64 = c.query_one(&format!("select count(*) from public.{table}"), &[]).await.map(|r| r.get(0)).map_err(|e| format!("the restored database has no {table} table ({e})"))?;
            if n != *rows {
                return Err(format!("its database dump has {} rows in {table}; the backup recorded {}.", grouped(n), grouped(*rows)));
            }
        }
        Ok(want.len())
    }
    .await;
    let _ = owner.batch_execute(&format!("drop database if exists {scratch_db} with (force)")).await;
    out
}

/// The time in ISO, for callers comparing with manifests.
pub fn iso_now() -> String {
    iso(now_ms())
}
