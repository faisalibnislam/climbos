//! Admin › Directory's disk space (disk.ts; owner's decisions 2026-12-02): what the Directory takes on this Mac,
//! measured from its files (never estimated), split into people data, search index, companies, clean-up data, rejected
//! rows and leftovers; each dataset's share, with people in several datasets split between them so the datasets add
//! up to the total; and the leftovers that are safe to delete (never a running job's files).
//!
//! The folder (store.root):
//!   people/v<N>/, delta/, source/ds=<id>/, manifest.json   people data (merged people, their deltas, source rows)
//!   search/, index/, rebuild-dirty/, rebuild-state.json     search index (search table, keyword index, key indexes)
//!   companies/                                              merged companies
//!   aiclean/                                                AI clean-up data
//!   rejects/<dataset>.csv                                   rejected rows, one file per import
//!   imports/<job>/                                          an import's staging files
//!   tmp/p<gen>-<pid>/, tmp/*                                DuckDB's spill folder, rebuild and matching work files
//!
//! Backups live outside this folder (data/backup_files.rs): their own line (`backups`), never in the total or the
//! leftovers.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};

use serde_json::{json, Map, Value};

use climbos_directory::local::limits::{dir_bytes, free_bytes};
use climbos_directory::local::working_space::WorkingSpace;
use climbos_directory::local::DirectoryStore;

use super::rpc::{jnum, js_str};
use super::types::iso_now;

/// Leftovers older than this are fair game (a just-created work folder may belong to a job starting now).
const SETTLE_MS: f64 = 10.0 * 60_000.0;

/// A job as the disk report needs it.
#[derive(Clone, Debug)]
pub struct JobInfo {
    pub id: String,
    pub kind: String,
    pub dataset_id: Option<String>,
    pub status: String,
}

impl JobInfo {
    fn active(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "running")
    }

    pub fn of(r: &Map<String, Value>) -> JobInfo {
        let s = |k: &str| r.get(k).and_then(Value::as_str).map(str::to_string);
        JobInfo { id: s("id").unwrap_or_default(), kind: s("kind").unwrap_or_default(), dataset_id: s("dataset_id"), status: s("status").unwrap_or_default() }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Leftover {
    pub path: String,
    /// "import", "spill", "work", "version" or "restore".
    pub kind: &'static str,
    pub bytes: u64,
    pub job_id: Option<String>,
    pub dataset_id: Option<String>,
}

impl Leftover {
    fn json(&self, path: &str) -> Value {
        json!({ "path": path, "kind": self.kind, "bytes": self.bytes, "job_id": self.job_id, "dataset_id": self.dataset_id })
    }
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

fn mtime(p: &Path) -> f64 {
    std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// A folder's entries by name (sorted, so the report is stable); none when it can't be read.
fn list(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    v.sort();
    v
}

fn file_bytes(p: &Path) -> u64 {
    std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0)
}

fn bytes_of(p: &Path) -> u64 {
    match dir_bytes(p) {
        0 => file_bytes(p),
        n => n,
    }
}

/// Whether a process is running (kill(pid, 0); "not allowed" means it is).
pub fn process_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return false };
    // SAFETY: signal 0 only checks that the process exists.
    if unsafe { libc::kill(pid, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// "p<gen>-<pid>": the pid of a DuckDB spill folder's engine.
fn spill_owner(name: &str) -> Option<u32> {
    let rest = name.strip_prefix('p')?;
    let (gen, pid) = rest.split_once('-')?;
    (!gen.is_empty() && gen.chars().all(|c| c.is_ascii_digit()) && !pid.is_empty() && pid.chars().all(|c| c.is_ascii_digit())).then(|| pid.parse().ok())?
}

pub struct LeftoverOptions<'a> {
    pub jobs: &'a [JobInfo],
    pub current_people: Option<&'a str>,
    pub pid: Option<u32>,
    pub now: Option<f64>,
    pub alive: Option<&'a dyn Fn(u32) -> bool>,
}

/// Files the Directory no longer needs, and safe to delete now:
/// - an import's staging folder (imports/<job>) once that job is done, failed or stopped, or its row is gone;
/// - DuckDB spill folders of an engine that isn't running any more (tmp/p<gen>-<pid>, another pid, not alive);
/// - other work files in tmp/ and people versions other than the current one, only while no Directory job is
///   running and once they're a few minutes old;
/// - copies an interrupted restore left (source.before-*), and source row files a failed import left half written;
/// - the same staging and spill folders in the working space for big imports (<working space>/climbos-work).
///
/// A queued or running job's files are never listed.
pub fn find_leftovers(root: &Path, o: &LeftoverOptions) -> Vec<Leftover> {
    let pid = o.pid.unwrap_or_else(std::process::id);
    let now = o.now.unwrap_or_else(now_ms);
    let alive = |p: u32| o.alive.map(|f| f(p)).unwrap_or_else(|| process_alive(p));
    let by_id: HashMap<&str, &JobInfo> = o.jobs.iter().map(|j| (j.id.as_str(), j)).collect();
    let any_active = o.jobs.iter().any(JobInfo::active);
    let settled = |p: &Path| now - mtime(p) > SETTLE_MS;
    let mut out = vec![];
    let add = |out: &mut Vec<Leftover>, path: PathBuf, kind: &'static str, job: Option<&JobInfo>| {
        out.push(Leftover { bytes: bytes_of(&path), path: path.to_string_lossy().into_owned(), kind, job_id: job.map(|j| j.id.clone()), dataset_id: job.and_then(|j| j.dataset_id.clone()) });
    };

    let work = WorkingSpace::new(root).get().map(|ws| Path::new(&ws).join("climbos-work")).filter(|w| w.exists());
    let mut import_dirs = vec![root.join("imports")];
    if let Some(w) = &work {
        import_dirs.push(w.join("imports"));
    }
    for dir in import_dirs {
        for name in list(&dir) {
            let p = dir.join(&name);
            let job = by_id.get(name.as_str()).copied();
            let skip = match job {
                Some(j) => j.active(),
                None => !settled(&p),
            };
            if !skip {
                add(&mut out, p, "import", job);
            }
        }
    }
    if let Some(w) = &work {
        for name in list(&w.join("spill")) {
            if let Some(owner) = spill_owner(&name) {
                if owner != pid && !alive(owner) {
                    add(&mut out, w.join("spill").join(&name), "spill", None);
                }
            }
        }
    }
    for name in list(&root.join("tmp")) {
        let p = root.join("tmp").join(&name);
        if let Some(owner) = spill_owner(&name) {
            if owner != pid && !alive(owner) {
                add(&mut out, p, "spill", None);
            }
            continue;
        }
        if !any_active && settled(&p) {
            add(&mut out, p, "work", None);
        }
    }
    let current = o.current_people.map(|c| Path::new(c).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default());
    if !any_active {
        for name in list(&root.join("people")) {
            let p = root.join("people").join(&name);
            if Some(&name) != current.as_ref() && settled(&p) {
                add(&mut out, p, "version", None);
            }
        }
        for name in list(root) {
            if name.starts_with("source.before-") {
                add(&mut out, root.join(&name), "restore", None);
            }
        }
        for ds in list(&root.join("source")).into_iter().filter(|d| d.starts_with("ds=")) {
            for name in list(&root.join("source").join(&ds)) {
                if name.ends_with(".tmp") {
                    add(&mut out, root.join("source").join(&ds).join(&name), "work", None);
                }
            }
        }
    }
    out
}

const CATEGORIES: [&str; 7] = ["people", "search", "companies", "cleanup", "rejects", "leftovers", "other"];

fn category(name: &str) -> &'static str {
    match name {
        "people" | "delta" | "source" | "manifest.json" => "people",
        "search" | "index" | "rebuild-dirty" | "rebuild-state.json" => "search",
        "companies" => "companies",
        "aiclean" => "cleanup",
        "rejects" => "rejects",
        _ => "other",
    }
}

/// Each dataset's weight in the merged people: a person in k datasets counts 1/k in each, so the weights add up to
/// the number of people. Read from the people's dataset_ids (one column of the Parquet files).
pub fn dataset_weights(store: &DirectoryStore) -> Result<HashMap<String, f64>, String> {
    if store.manifest().people.is_none() {
        return Ok(HashMap::new());
    }
    let c = store.duck.connect()?;
    let r = c.rows(
        &format!("select ds, sum(w) as w from (select unnest(dataset_ids) as ds, 1.0 / len(dataset_ids) as w from {} where len(dataset_ids) > 0) group by ds", store.people_sql()),
        &[],
    )?;
    Ok(r.iter().map(|x| (js_str(x.get("ds")), x.get("w").and_then(Value::as_f64).unwrap_or(0.0))).collect())
}

pub struct MeasureOptions<'a> {
    pub datasets: &'a [String],
    pub jobs: &'a [JobInfo],
    pub weights: &'a HashMap<String, f64>,
    pub pid: Option<u32>,
    pub now: Option<f64>,
    pub alive: Option<&'a dyn Fn(u32) -> bool>,
}

/// Math.round
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Measures the Directory's folder at `root` (current people version `current_people`, source rows under
/// `source_root`). `weights` (dataset_weights) splits the shared space; datasets without people get their own files
/// only. The report as Admin › Directory reads it (DiskReport), without `last_job` (the RPC adds it).
pub fn measure_disk(root: &Path, current_people: Option<&str>, source_root: Option<&Path>, backups: Option<Value>, o: &MeasureOptions) -> Map<String, Value> {
    let t0 = Instant::now();
    let leftovers = find_leftovers(root, &LeftoverOptions { jobs: o.jobs, current_people, pid: o.pid, now: o.now, alive: o.alive });
    let leftover_bytes: u64 = leftovers.iter().map(|l| l.bytes).sum();
    let mut categories: HashMap<&str, f64> = CATEGORIES.iter().map(|c| (*c, 0.0)).collect();
    *categories.get_mut("leftovers").unwrap() = leftover_bytes as f64;
    for name in list(root) {
        let p = root.join(&name);
        let ps = p.to_string_lossy().into_owned();
        let bytes = bytes_of(&p) as f64;
        let within: u64 = leftovers.iter().filter(|l| l.path == ps || l.path.starts_with(&format!("{ps}/"))).map(|l| l.bytes).sum();
        *categories.get_mut(category(&name)).unwrap() += bytes - within as f64;
    }
    let total: f64 = CATEGORIES.iter().map(|c| categories[c]).sum();

    let source_root = source_root.map(Path::to_path_buf).unwrap_or_else(|| root.join("source"));
    struct Own {
        id: String,
        source: f64,
        rejects: f64,
        left: f64,
    }
    let own: Vec<Own> = o
        .datasets
        .iter()
        .map(|id| Own {
            id: id.clone(),
            source: dir_bytes(&source_root.join(format!("ds={id}"))) as f64,
            rejects: file_bytes(&root.join("rejects").join(format!("{id}.csv"))) as f64,
            left: leftovers.iter().filter(|l| l.dataset_id.as_deref() == Some(id.as_str())).map(|l| l.bytes as f64).sum(),
        })
        .collect();
    let own_total: f64 = own.iter().map(|d| d.source + d.rejects + d.left).sum();
    let weight_total: f64 = o.datasets.iter().map(|id| o.weights.get(id).copied().unwrap_or(0.0)).sum();
    let shared_total = (total - own_total).max(0.0);
    let people_shared = (categories["people"] - own.iter().map(|d| d.source).sum::<f64>()).max(0.0);
    // With no people yet (every dataset still importing), the shared space is split evenly.
    let share_of = |id: &str| {
        if weight_total > 0.0 {
            o.weights.get(id).copied().unwrap_or(0.0) / weight_total
        } else if !o.datasets.is_empty() {
            1.0 / o.datasets.len() as f64
        } else {
            0.0
        }
    };

    // Whole bytes that still add up: each dataset's share is rounded down and what's left goes to the largest shares.
    let shares: Vec<(f64, f64)> = own.iter().map(|d| (share_of(&d.id), share_of(&d.id) * shared_total)).collect();
    let mut rounded: Vec<f64> = shares.iter().map(|s| s.1.floor()).collect();
    let mut rest = if o.datasets.is_empty() { 0.0 } else { shared_total - rounded.iter().sum::<f64>() };
    let mut order: Vec<usize> = (0..shares.len()).collect();
    // A stable sort by the fraction left over, largest first (Array.prototype.sort is stable).
    order.sort_by(|a, b| (shares[*b].1 % 1.0).partial_cmp(&(shares[*a].1 % 1.0)).unwrap_or(std::cmp::Ordering::Equal));
    for i in order {
        if rest <= 0.0 {
            break;
        }
        rounded[i] += 1.0;
        rest -= 1.0;
    }

    let datasets: Vec<Value> = own
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let share = shares[i].0;
            let shared_part = rounded[i];
            let people = d.source + shared_part.min(round(share * people_shared));
            let search = (shared_part - (people - d.source)).min(round(share * categories["search"]));
            let bytes = d.source + d.rejects + d.left + shared_part;
            json!({
                "id": d.id, "bytes": jnum(bytes), "people": jnum(people), "search": jnum(search),
                "shared": jnum(bytes - people - search - d.rejects - d.left), "rejects": jnum(d.rejects), "leftovers": jnum(d.left), "share": share,
            })
        })
        .collect();

    let root_s = root.to_string_lossy().into_owned();
    let free = free_bytes(if root.exists() { root } else { Path::new("/") });
    let mut out = Map::new();
    out.insert("measured_at".into(), json!(iso_now()));
    out.insert("ms".into(), json!(t0.elapsed().as_millis() as u64));
    out.insert("total".into(), jnum(total));
    out.insert("free".into(), if free.is_finite() { jnum(free) } else { Value::Null });
    out.insert("categories".into(), Value::Object(CATEGORIES.iter().map(|c| (c.to_string(), jnum(categories[c]))).collect()));
    out.insert("datasets".into(), json!(datasets));
    // In the Directory's folder: relative; in the working space on another drive: the full path.
    out.insert(
        "leftovers".into(),
        json!(leftovers.iter().map(|l| l.json(l.path.strip_prefix(&format!("{root_s}/")).unwrap_or(&l.path))).collect::<Vec<_>>()),
    );
    out.insert("leftover_bytes".into(), json!(leftover_bytes));
    out.insert("backups".into(), backups.unwrap_or(Value::Null));
    out
}

/// The backups of the Directory at `root` (its data folder is the parent: <data>/directory).
pub fn measure_backups(root: &Path) -> Option<Value> {
    let data = root.parent()?;
    serde_json::to_value(crate::data::backup_files::backup_use(data, root)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::directory::testing::Scratch;
    use std::time::Duration;

    const HOUR: u64 = 3_600_000;

    struct Folder(Scratch);

    impl Folder {
        fn new(name: &str) -> Folder {
            Folder(Scratch::new(name))
        }
        fn root(&self) -> PathBuf {
            self.0 .0.clone()
        }
        /// A file of `bytes` bytes, it and its folder last changed `age_ms` ago.
        fn file(&self, rel: &str, bytes: usize, age_ms: u64) {
            let p = self.root().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "x".repeat(bytes)).unwrap();
            let t = SystemTime::now() - Duration::from_millis(age_ms);
            std::fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
            std::fs::File::open(p.parent().unwrap()).unwrap().set_modified(t).unwrap();
        }
    }

    fn job(id: &str, status: &str, ds: Option<&str>) -> JobInfo {
        JobInfo { id: id.into(), kind: "directory_import".into(), dataset_id: ds.map(str::to_string), status: status.into() }
    }

    fn opts<'a>(jobs: &'a [JobInfo], current: Option<&'a str>, alive: &'a dyn Fn(u32) -> bool) -> LeftoverOptions<'a> {
        LeftoverOptions { jobs, current_people: current, pid: None, now: None, alive: Some(alive) }
    }

    #[test]
    fn lists_a_finished_failed_or_forgotten_imports_staging_never_a_queued_or_running_one() {
        let f = Folder::new("disk-imports");
        f.file("imports/run/stage-000000.parquet", 100, HOUR);
        f.file("imports/wait/stage-000000.parquet", 100, HOUR);
        f.file("imports/fail/stage-000000.parquet", 300, HOUR);
        f.file("imports/gone/stage-000000.parquet", 50, HOUR);
        f.file("imports/new/stage-000000.parquet", 50, 1000);
        let jobs = [job("run", "running", Some("d1")), job("wait", "queued", None), job("fail", "failed", Some("d2"))];
        let found = find_leftovers(&f.root(), &opts(&jobs, Some("people/v3"), &process_alive));
        let got: Vec<(String, &str, u64, Option<String>)> = found.iter().map(|l| (l.path.rsplit('/').next().unwrap().to_string(), l.kind, l.bytes, l.dataset_id.clone())).collect();
        assert_eq!(got, vec![("fail".into(), "import", 300, Some("d2".into())), ("gone".into(), "import", 50, None)]);
    }

    #[test]
    fn keeps_this_engines_spill_and_a_live_ones_and_lists_a_quit_engines() {
        let f = Folder::new("disk-spill");
        f.file(&format!("tmp/p1-{}/spill.tmp", std::process::id()), 10, HOUR);
        f.file("tmp/p2-424242/spill.tmp", 20, HOUR);
        f.file("tmp/p1-99/spill.tmp", 30, HOUR);
        let found = find_leftovers(&f.root(), &opts(&[], None, &|pid| pid == 424242));
        let got: Vec<(String, &str)> = found.iter().map(|l| (l.path.rsplit('/').next().unwrap().to_string(), l.kind)).collect();
        assert_eq!(got, vec![("p1-99".into(), "spill")]);
    }

    #[test]
    fn lists_old_versions_and_work_files_only_while_no_job_runs_and_never_the_current_version() {
        let f = Folder::new("disk-versions");
        f.file("people/v3/part.parquet", 100, HOUR);
        f.file("people/v4/part.parquet", 100, HOUR);
        f.file("people/v4.countries/part.parquet", 100, HOUR);
        f.file("tmp/rebuild-1/a.parquet", 10, HOUR);
        f.file("source.before-restore/x.parquet", 10, HOUR);
        assert!(find_leftovers(&f.root(), &opts(&[job("j", "running", None)], Some("people/v3"), &process_alive)).is_empty());
        let idle = find_leftovers(&f.root(), &opts(&[job("j", "done", None)], Some("people/v3"), &process_alive));
        let root = f.root().to_string_lossy().into_owned();
        let mut got: Vec<String> = idle.iter().map(|l| l.path[root.len() + 1..].to_string()).collect();
        got.sort();
        assert_eq!(got, vec!["people/v4", "people/v4.countries", "source.before-restore", "tmp/rebuild-1"]);
    }

    #[test]
    fn lists_leftovers_on_the_working_space_with_their_full_paths() {
        let f = Folder::new("disk-ws");
        let space = Folder::new("disk-ws-drive");
        let job_id = "11111111-1111-4111-8111-111111111111";
        space.file(&format!("climbos-work/imports/{job_id}/stage-000000.parquet"), 1000, HOUR);
        std::fs::create_dir_all(space.root().join("climbos-work/spill/p1-999999")).unwrap();
        WorkingSpace::new(&f.root()).set(Some(&space.root().to_string_lossy())).unwrap();
        let jobs = [JobInfo { id: job_id.into(), kind: "directory_import".into(), dataset_id: None, status: "failed".into() }];
        let found = find_leftovers(&f.root(), &opts(&jobs, None, &|_| false));
        let got: Vec<(&str, String)> = found.iter().map(|l| (l.kind, l.path.clone())).collect();
        let w = space.root().join("climbos-work");
        assert!(got.contains(&("import", w.join("imports").join(job_id).to_string_lossy().into_owned())), "{got:?}");
        assert!(got.contains(&("spill", w.join("spill/p1-999999").to_string_lossy().into_owned())), "{got:?}");
    }

    #[test]
    fn the_split_adds_up_shared_space_by_weight_own_files_exactly() {
        let f = Folder::new("disk-split");
        for (rel, n) in [
            ("manifest.json", 4),
            ("people/v3/part.parquet", 1000),
            ("delta/d1.parquet", 200),
            ("source/ds=A/s.parquet", 300),
            ("source/ds=B/s.parquet", 100),
            ("search/v1/rows.parquet", 700),
            ("index/k.parquet", 99),
            ("companies/c.parquet", 50),
            ("aiclean/x.parquet", 25),
            ("rejects/A.csv", 40),
            ("imports/fail/stage.parquet", 500),
            ("tmp/p1-99/spill.tmp", 33),
        ] {
            f.file(rel, n, HOUR);
        }
        let weights: HashMap<String, f64> = [("A".to_string(), 2.0), ("B".to_string(), 1.0)].into();
        let datasets = ["A".to_string(), "B".to_string()];
        let jobs = [job("fail", "failed", Some("B"))];
        let r = measure_disk(&f.root(), Some("people/v3"), None, None, &MeasureOptions { datasets: &datasets, jobs: &jobs, weights: &weights, pid: None, now: None, alive: Some(&|_| false) });
        assert_eq!(r["categories"], json!({ "people": 1604, "search": 799, "companies": 50, "cleanup": 25, "rejects": 40, "leftovers": 533, "other": 0 }));
        assert_eq!(r["total"], json!(3051));
        let ds = r["datasets"].as_array().unwrap();
        assert_eq!(ds.iter().map(|d| d["bytes"].as_i64().unwrap()).sum::<i64>(), 3051);
        assert_eq!(ds[0]["rejects"], json!(40));
        assert_eq!(ds[1]["leftovers"], json!(500));
        assert!((ds[0]["share"].as_f64().unwrap() - 2.0 / 3.0).abs() < 1e-9);
        for d in ds {
            let n = |k: &str| d[k].as_i64().unwrap();
            assert_eq!(n("people") + n("search") + n("shared") + n("rejects") + n("leftovers"), n("bytes"));
        }
        // Own source rows plus two thirds of the merged people (1604 - 400 of source rows).
        assert_eq!(ds[0]["people"], json!(300 + ((2.0 / 3.0) * 1204.0_f64).round() as i64));
        assert_eq!(r["leftover_bytes"], json!(533));
        assert_eq!(r["leftovers"].as_array().unwrap().iter().map(|l| l["path"].as_str().unwrap()).collect::<Vec<_>>(), vec!["imports/fail", "tmp/p1-99"]);
    }
}
