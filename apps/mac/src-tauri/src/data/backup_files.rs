//! The files of Directory backups (format 2, the owner's decisions 2026-12-02; backup-files.ts): every backup can
//! bring back every dataset on its own, including very large ones imported without their source rows
//! (import.ts NOT_KEPT.json), because it holds the whole Directory's files (merged people and their deltas, source rows
//! where they were kept, key indexes, the search table and keyword index, companies, AI clean-up) and never depends on
//! rebuilding from source rows.
//!
//! A backup root (the working space's climbos-backups/ when one is set and can be written, else <data>/backups):
//!   files/<aa>/<sha256><ext>   every file once, named by its checksum (immutable, shared by every snapshot)
//!   <id>/manifest.json         a snapshot: what's in it, counts for the weekly test restore, where it went
//!   <id>/files.json            its files: Directory path, size, checksum, the shared file it points at
//!   <id>/db/<table>.ndjson     the data tables at the time, one JSON row per line
//!   <id>/db/postgres.dump      the whole native database (pg_dump, custom format; new with native Postgres)
//!   .incoming-<id>/            a backup in progress (files being copied, and done.ndjson for a resume)
//!   test-restore-<job>/        the weekly test restore's scratch copy (deleted after)
//! Snapshot folders of format 1 (<id>/source/…, <id>/db/…) are still listed and restored.
//!
//! Incremental: a file with the same Directory path, size and modification time as in the last backup on that root
//! reuses its shared file and checksum without being read again (Directory files are never changed in place: a change
//! writes a new file and renames it over); any other file is read once, checksummed as it's copied, and kept only when
//! no shared file has that checksum. Keeping the last N is then cheap, and pruning removes a shared file only when no
//! kept snapshot uses it. On the same disk as the Directory, Parquet and keyword-index files are hard links (no space
//! until the live file changes); across disks they're streamed (4 MB at a time) and read back to check the copy.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::util::{device_of, file_mtime_ms, free_bytes, free_floor, read_json, rm_rf, size, unusable, working_space, write_json_atomic};

pub const BACKUP_FORMAT: i64 = 2;
/// The folder backups take on the working space drive.
pub const DRIVE_FOLDER: &str = "climbos-backups";
const POOL: &str = "files";
const CHUNK: usize = 4 * 1024 * 1024;

/// One Directory file in a snapshot. `obj` is the shared file under files/ (relative to the backup root).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub obj: String,
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TableEntry {
    pub rows: i64,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SnapshotFiles {
    pub files: Vec<FileEntry>,
    pub tables: BTreeMap<String, TableEntry>,
    /// The native database's dump (db/postgres.dump), checksummed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pg_dump: Option<TableEntry>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BackupLocation {
    pub root: PathBuf,
    /// "drive" or "mac".
    pub kind: &'static str,
    pub label: String,
}

/// Why copying stopped.
#[derive(Debug, Clone)]
pub enum CopyError {
    /// A checksum didn't match (the backup or the disk is damaged).
    Damaged(String),
    /// Writing would go below the disk's floor.
    NoSpace { dir: PathBuf, free: f64, floor: f64, need: f64 },
    /// The job was stopped or climbOS is closing.
    Halted(super::jobs::Fail),
    Io(String),
}

impl CopyError {
    pub fn message(&self) -> String {
        match self {
            CopyError::Damaged(m) | CopyError::Io(m) => m.clone(),
            CopyError::NoSpace { dir, free, floor, need } => format!(
                "The disk with {} has {:.1} GB free and keeps its last {:.0} GB free; the backup needed {:.1} GB more.",
                dir.display(),
                free / 1e9,
                floor / 1e9,
                need / 1e9
            ),
            CopyError::Halted(f) => f.message().to_string(),
        }
    }
}

impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        CopyError::Io(e.to_string())
    }
}

/// <data>/backups: the Mac's own backup folder (and where the test restore's last result is kept).
pub fn mac_backup_root(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

/// The working space's backup folder (even when the drive is unplugged), and why it can't be used now.
pub fn drive_backup_root(directory_root: &Path) -> (Option<PathBuf>, Option<String>) {
    match working_space(directory_root) {
        None => (None, None),
        Some(ws) => (Some(Path::new(&ws).join(DRIVE_FOLDER)), unusable(&ws)),
    }
}

pub fn location_label(root: &Path, kind: &str) -> String {
    if kind == "drive" {
        format!("the working space drive ({})", root.display())
    } else {
        format!("this Mac's data folder ({})", root.display())
    }
}

/// Every backup root that can be read now: the Mac's, and the drive's when it's plugged in.
pub fn reachable_roots(data_dir: &Path, directory_root: &Path) -> Vec<BackupLocation> {
    let mac = mac_backup_root(data_dir);
    let mut out = vec![BackupLocation { label: location_label(&mac, "mac"), root: mac, kind: "mac" }];
    if let (Some(d), _) = drive_backup_root(directory_root) {
        if d.exists() {
            out.push(BackupLocation { label: location_label(&d, "drive"), root: d, kind: "drive" });
        }
    }
    out
}

/// Files that never change once written (Parquet, the keyword index's segments): hard-linked on the same disk.
pub fn linkable(rel: &str) -> bool {
    [".parquet", ".idx", ".pos", ".term", ".store", ".fast", ".fieldnorm", ".del"].iter().any(|e| rel.ends_with(e))
}

// ---------------------------------------------------------------- which files a backup holds

/// Top-level names in the Directory's folder that a backup leaves out and a restore leaves where they are.
pub fn kept_in_place(name: &str) -> bool {
    ["imports", "tmp", "rejects", "trash", "working-space.json", "connections.json", ".schema"].contains(&name) || name.starts_with("source.before-") || name.starts_with("restore-aside-")
}

#[derive(Debug, Clone)]
pub struct LiveFile {
    pub rel: String,
    pub abs: PathBuf,
    pub size: u64,
    pub mtime: i64,
}

/// The Directory's files a restore needs: everything in its folder except staging, spill and work files, rejected-row
/// files, the trash, this Mac's settings (working space, database connections), schema stubs (written when the
/// Directory opens), people versions other than the current one, delta files the manifest doesn't list, and anything
/// half written (*.tmp) or a lock.
pub fn durable_files(root: &Path, people: Option<&str>, delta: &[String]) -> Vec<LiveFile> {
    let deltas: HashSet<String> = delta.iter().map(|d| d.replace('\\', "/")).collect();
    let keys = regex::Regex::new(r"^index/keys-.*\.parquet$").unwrap();
    let skip_dir = |rel: &str, name: &str| {
        name == ".schema"
            || name.ends_with(".split")
            || name.ends_with(".countries")
            || rel == "aiclean/work"
            || (rel.starts_with("people/") && rel.split('/').count() == 2 && Some(rel) != people)
    };
    let skip_file = |rel: &str, name: &str| {
        name.ends_with(".tmp") || name.ends_with(".lock") || name.starts_with(".climbos-probe") || (rel.starts_with("delta/") && !deltas.contains(rel)) || keys.is_match(rel)
    };
    let mut out = Vec::new();
    fn walk(dir: &Path, rel: &str, out: &mut Vec<LiveFile>, skip_dir: &dyn Fn(&str, &str) -> bool, skip_file: &dyn Fn(&str, &str) -> bool) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        let mut names: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        for name in names {
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if rel.is_empty() && kept_in_place(&name) {
                continue;
            }
            let abs = dir.join(&name);
            let Ok(st) = fs::metadata(&abs) else { continue };
            if st.is_dir() {
                if !skip_dir(&r, &name) {
                    walk(&abs, &r, out, skip_dir, skip_file);
                }
            } else if st.is_file() && !skip_file(&r, &name) {
                out.push(LiveFile { mtime: file_mtime_ms(&abs).unwrap_or(0), size: st.len(), rel: r, abs });
            }
        }
    }
    walk(root, "", &mut out, &skip_dir, &skip_file);
    out
}

// ---------------------------------------------------------------- checksums and streamed copies

/// sha256 of a file, streamed (4 MB at a time); `on_bytes` hears each chunk's length.
pub fn hash_file(path: &Path, on_bytes: &mut dyn FnMut(u64)) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        on_bytes(n as u64);
    }
    Ok(hex::encode(h.finalize()))
}

pub fn hash_quiet(path: &Path) -> std::io::Result<String> {
    hash_file(path, &mut |_| {})
}

/// Copies `src` to `dst` in one streamed pass, returning the checksum of the bytes copied.
pub fn copy_hashed(src: &Path, dst: &Path, on_bytes: &mut dyn FnMut(u64)) -> std::io::Result<String> {
    if let Some(d) = dst.parent() {
        fs::create_dir_all(d)?;
    }
    let mut f = File::open(src)?;
    let mut out = File::create(dst)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        out.write_all(&buf[..n])?;
        on_bytes(n as u64);
    }
    out.flush()?;
    Ok(hex::encode(h.finalize()))
}

/// The extension as Node's extname gives it (".parquet", or "" for none), at most 12 characters.
fn extname(rel: &str) -> String {
    let base = rel.rsplit('/').next().unwrap_or(rel);
    match base.rfind('.') {
        Some(i) if i > 0 => base[i..].chars().take(12).collect(),
        _ => String::new(),
    }
}

fn obj_path(sha: &str, rel: &str) -> String {
    format!("{POOL}/{}/{sha}{}", &sha[..2], extname(rel))
}

// ---------------------------------------------------------------- snapshots on a root

pub fn snapshot_id_ok(id: &str) -> bool {
    (10..=40).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit() || c == 'T' || c == 'Z' || c == '-')
}

pub fn read_snapshot_files(root: &Path, id: &str) -> Option<SnapshotFiles> {
    read_json(&root.join(id).join("files.json")).and_then(|v| serde_json::from_value(v).ok())
}

pub fn write_snapshot_files(root: &Path, id: &str, s: &SnapshotFiles) -> std::io::Result<()> {
    write_json_atomic(&root.join(id).join("files.json"), &serde_json::to_value(s).unwrap_or(Value::Null))
}

/// Snapshot ids on a root that have a finished manifest, oldest first.
pub fn snapshot_ids(root: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(root) else { return vec![] };
    let mut ids: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| snapshot_id_ok(n) && root.join(n).join("manifest.json").exists()).collect();
    ids.sort();
    ids
}

/// What a new backup on a root can reuse: the newest snapshot's files by path, and every shared file by checksum.
#[derive(Default)]
pub struct PoolIndex {
    pub by_path: HashMap<String, FileEntry>,
    pub by_sha: HashMap<String, FileEntry>,
}

pub fn pool_index(root: &Path) -> PoolIndex {
    let mut idx = PoolIndex::default();
    // Oldest first, so the newest snapshot's entry for a path wins.
    for id in snapshot_ids(root) {
        let Some(s) = read_snapshot_files(root, &id) else { continue };
        for e in s.files {
            idx.by_path.insert(e.path.clone(), e.clone());
            idx.by_sha.insert(e.sha256.clone(), e);
        }
    }
    idx
}

fn size_of(p: &Path) -> i64 {
    fs::metadata(p).map(|m| m.len() as i64).unwrap_or(-1)
}

fn same_disk(a: &Path, b: &Path) -> bool {
    matches!((device_of(a), device_of(b)), (Some(x), Some(y)) if x == y)
}

/// The bytes a backup of `live` would write on `root` (unchanged files and, on the same disk, hard links cost nothing).
pub fn bytes_needed(root: &Path, live: &[LiveFile]) -> u64 {
    let index = pool_index(root);
    let same = live.first().map(|f| same_disk(root, &f.abs)).unwrap_or_else(|| same_disk(root, root));
    let mut n = 0;
    for f in live {
        if let Some(prev) = index.by_path.get(&f.rel) {
            if prev.size == f.size && prev.mtime == f.mtime && size_of(&root.join(&prev.obj)) == prev.size as i64 {
                continue;
            }
        }
        if same && linkable(&f.rel) {
            continue;
        }
        n += f.size;
    }
    n
}

pub struct IngestResult {
    pub entry: FileEntry,
    pub written: u64,
    pub reused: bool,
    pub linked: bool,
}

/// Throws when writing n more bytes would go below the floor (roomChecker).
pub type Room<'a> = &'a dyn Fn(u64) -> Result<(), CopyError>;

/// A room check against the disk holding `dir`.
pub fn room_checker(dir: PathBuf, free: super::util::FreeFn, floor: f64) -> impl Fn(u64) -> Result<(), CopyError> {
    move |n: u64| {
        let f = free(&dir);
        if f - (n as f64) < floor {
            return Err(CopyError::NoSpace { dir: dir.clone(), free: f, floor, need: n as f64 });
        }
        Ok(())
    }
}

/// Puts one frozen Directory file into the root's shared files: reused when unchanged since the last backup (by path,
/// size and modification time), else checksummed as it's copied (or hard-linked on the same disk) and kept only when no
/// shared file has its checksum. A copy is read back and checked.
#[allow(clippy::too_many_arguments)]
pub fn ingest(root: &Path, f: &LiveFile, frozen: &Path, index: &mut PoolIndex, incoming: &Path, same: bool, on_bytes: &mut dyn FnMut(u64), room: Option<Room>) -> Result<IngestResult, CopyError> {
    if let Some(prev) = index.by_path.get(&f.rel) {
        if prev.size == f.size && prev.mtime == f.mtime && size_of(&root.join(&prev.obj)) == prev.size as i64 {
            on_bytes(f.size);
            let mut e = prev.clone();
            e.path = f.rel.clone();
            e.mtime = f.mtime;
            return Ok(IngestResult { entry: e, written: 0, reused: true, linked: false });
        }
    }
    fs::create_dir_all(incoming)?;
    let tmp = incoming.join(format!("{}-{}{}", std::process::id(), &super::util::uuid()[..8], extname(&f.rel)));
    let out = (|| {
        let mut linked = false;
        let mut written = 0;
        if same && linkable(&f.rel) && fs::hard_link(frozen, &tmp).is_ok() {
            linked = true;
        }
        let sha = if linked {
            hash_file(&tmp, on_bytes)?
        } else {
            if let Some(r) = room {
                r(f.size)?;
            }
            let sha = copy_hashed(frozen, &tmp, on_bytes)?;
            written = f.size;
            // Read back: what's on the backup disk must be what was read.
            let back = hash_quiet(&tmp)?;
            if back != sha {
                return Err(CopyError::Damaged(format!(
                    "The copy of {} on the backup disk didn't match what was read (checksum {}… instead of {}…). The disk may be failing.",
                    f.rel,
                    &back[..12],
                    &sha[..12]
                )));
            }
            sha
        };
        if let Some(known) = index.by_sha.get(&sha) {
            if size_of(&root.join(&known.obj)) == f.size as i64 {
                return Ok(IngestResult { entry: FileEntry { path: f.rel.clone(), size: f.size, sha256: sha, obj: known.obj.clone(), mtime: f.mtime }, written: 0, reused: true, linked: false });
            }
        }
        let obj = obj_path(&sha, &f.rel);
        let dst = root.join(&obj);
        if let Some(d) = dst.parent() {
            fs::create_dir_all(d)?;
        }
        fs::rename(&tmp, &dst)?;
        let entry = FileEntry { path: f.rel.clone(), size: f.size, sha256: sha.clone(), obj, mtime: f.mtime };
        index.by_sha.insert(sha, entry.clone());
        Ok(IngestResult { entry, written, reused: false, linked })
    })();
    let _ = fs::remove_file(&tmp);
    out
}

/// Checksums a snapshot's table file (db/<table>.ndjson).
pub fn table_entry(file: &Path, rows: i64) -> std::io::Result<TableEntry> {
    Ok(TableEntry { rows, size: fs::metadata(file)?.len(), sha256: hash_quiet(file)? })
}

// ---------------------------------------------------------------- pruning

/// Removes shared files no snapshot on `root` uses any more, and copies a stopped backup left. Snapshots of format 1
/// hold their own files and aren't touched here. `except` keeps the in-progress backup's incoming folder.
pub fn collect_garbage(root: &Path, except: Option<&str>) -> (u64, u64) {
    let mut used = HashSet::new();
    for id in snapshot_ids(root) {
        for e in read_snapshot_files(root, &id).map(|s| s.files).unwrap_or_default() {
            used.insert(e.obj);
        }
    }
    let (mut removed, mut bytes) = (0u64, 0u64);
    let pool = root.join(POOL);
    if let Ok(subs) = fs::read_dir(&pool) {
        for sub in subs.flatten() {
            let dir = sub.path();
            let sname = sub.file_name().to_string_lossy().to_string();
            for f in fs::read_dir(&dir).into_iter().flatten().flatten() {
                let obj = format!("{POOL}/{sname}/{}", f.file_name().to_string_lossy());
                if used.contains(&obj) {
                    continue;
                }
                bytes += size_of(&f.path()).max(0) as u64;
                let _ = fs::remove_file(f.path());
                removed += 1;
            }
            if fs::read_dir(&dir).map(|mut r| r.next().is_none()).unwrap_or(false) {
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }
    let keep_snap = except.map(|e| e.trim_start_matches(".incoming-").to_string());
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if (name.starts_with(".incoming-") && Some(name.as_str()) != except) || name.starts_with(".recount-") {
            rm_rf(&e.path());
        }
        // A snapshot folder without a manifest is a backup that stopped before it finished.
        if snapshot_id_ok(&name) && !root.join(&name).join("manifest.json").exists() && Some(&name) != keep_snap.as_ref() {
            rm_rf(&e.path());
        }
    }
    (removed, bytes)
}

// ---------------------------------------------------------------- restoring files

pub struct Materialized {
    pub bytes: u64,
    pub written: u64,
    pub linked: u64,
}

/// Writes a snapshot's Directory files into `dest`, checking every checksum as it goes: hard links when the backup is
/// on the same disk (the shared file is read to check it), else streamed copies. Fails with Damaged naming the first
/// file that doesn't match. `between` runs after each file (the test restore yields there).
pub fn materialize(
    root: &Path,
    files: &[FileEntry],
    dest: &Path,
    on_bytes: &mut dyn FnMut(u64),
    on_file: &mut dyn FnMut(usize, usize),
    between: &mut dyn FnMut() -> Result<(), CopyError>,
    room: Option<Room>,
) -> Result<Materialized, CopyError> {
    let same = same_disk(root, dest);
    let (mut bytes, mut written, mut linked) = (0, 0, 0);
    for (i, e) in files.iter().enumerate() {
        between()?;
        let src = root.join(&e.obj);
        let dst = dest.join(&e.path);
        if !src.exists() {
            return Err(CopyError::Damaged(format!("The backup is missing {} (its shared file {} is gone).", e.path, e.obj)));
        }
        if let Some(d) = dst.parent() {
            fs::create_dir_all(d)?;
        }
        let _ = fs::remove_file(&dst);
        let sha = if same && linkable(&e.path) && fs::hard_link(&src, &dst).is_ok() {
            linked += e.size;
            hash_file(&dst, on_bytes)?
        } else {
            if let Some(r) = room {
                r(e.size)?;
            }
            written += e.size;
            copy_hashed(&src, &dst, on_bytes)?
        };
        if sha != e.sha256 {
            return Err(CopyError::Damaged(format!(
                "{} in the backup doesn't match its checksum ({}… instead of {}…): the backup is damaged.",
                e.path,
                &sha[..12],
                &e.sha256[..12.min(e.sha256.len())]
            )));
        }
        bytes += e.size;
        on_file(i + 1, files.len());
    }
    Ok(Materialized { bytes, written, linked })
}

/// Checks every file of a snapshot against its checksum without restoring it; what didn't match.
pub fn verify_files(root: &Path, s: &SnapshotFiles, id: &str) -> Vec<String> {
    let mut bad = Vec::new();
    for e in &s.files {
        let p = root.join(&e.obj);
        if !p.exists() {
            bad.push(format!("{} (missing)", e.path));
        } else if hash_quiet(&p).ok().as_deref() != Some(e.sha256.as_str()) {
            bad.push(e.path.clone());
        }
    }
    for (t, te) in &s.tables {
        let p = root.join(id).join("db").join(format!("{t}.ndjson"));
        if !p.exists() {
            bad.push(format!("db/{t}.ndjson (missing)"));
        } else if hash_quiet(&p).ok().as_deref() != Some(te.sha256.as_str()) {
            bad.push(format!("db/{t}.ndjson"));
        }
    }
    if let Some(d) = &s.pg_dump {
        let p = root.join(id).join("db").join(super::pgdump::DUMP_FILE);
        if hash_quiet(&p).ok().as_deref() != Some(d.sha256.as_str()) {
            bad.push(format!("db/{}", super::pgdump::DUMP_FILE));
        }
    }
    bad
}

// ---------------------------------------------------------------- erasure inside backups

/// After an erasure rewrote shared files or table files on `root` (privacy.rs), records their new size and checksum in
/// every snapshot that uses them, so the weekly test restore still checks them.
pub fn refresh_checksums(root: &Path, objs: &HashSet<String>, tables: &[(String, String)]) {
    let mut fresh: HashMap<String, (u64, String)> = HashMap::new();
    for obj in objs {
        let p = root.join(obj);
        if let (Ok(m), Ok(h)) = (fs::metadata(&p), hash_quiet(&p)) {
            fresh.insert(obj.clone(), (m.len(), h));
        }
    }
    let mut tables_by: HashMap<&str, Vec<&str>> = HashMap::new();
    for (id, t) in tables {
        tables_by.entry(id.as_str()).or_default().push(t.as_str());
    }
    for id in snapshot_ids(root) {
        let Some(mut s) = read_snapshot_files(root, &id) else { continue };
        let mut changed = false;
        for e in s.files.iter_mut() {
            if let Some((sz, sha)) = fresh.get(&e.obj) {
                if *sha != e.sha256 || *sz != e.size {
                    e.sha256 = sha.clone();
                    e.size = *sz;
                    changed = true;
                }
            }
        }
        for t in tables_by.get(id.as_str()).cloned().unwrap_or_default() {
            let p = root.join(&id).join("db").join(format!("{t}.ndjson"));
            if !p.exists() || !s.tables.contains_key(t) {
                continue;
            }
            let lines = fs::read_to_string(&p).map(|x| x.lines().filter(|l| !l.is_empty()).count()).unwrap_or(0) as i64;
            if let Ok(te) = table_entry(&p, lines) {
                s.tables.insert(t.to_string(), te);
                changed = true;
            }
        }
        if changed {
            let _ = write_snapshot_files(root, &id, &s);
        }
    }
}

// ---------------------------------------------------------------- disk use

/// Bytes under `dir` whose inode isn't also under one of `shared` (hard links count once).
#[cfg(unix)]
pub fn unique_bytes(dir: &Path, shared: &[PathBuf]) -> u64 {
    use std::os::unix::fs::MetadataExt;
    let mut seen = HashSet::new();
    for s in shared {
        for e in walkdir::WalkDir::new(s).into_iter().flatten() {
            if let Ok(m) = e.metadata() {
                if m.is_file() {
                    seen.insert((m.dev(), m.ino()));
                }
            }
        }
    }
    let mut total = 0;
    for e in walkdir::WalkDir::new(dir).into_iter().flatten() {
        if let Ok(m) = e.metadata() {
            if m.is_file() && seen.insert((m.dev(), m.ino())) {
                total += m.len();
            }
        }
    }
    total
}

#[cfg(not(unix))]
pub fn unique_bytes(dir: &Path, _shared: &[PathBuf]) -> u64 {
    super::util::dir_bytes(dir)
}

#[derive(Debug, Clone, Serialize)]
pub struct NextPlace {
    pub root: PathBuf,
    pub kind: &'static str,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RootUse {
    pub root: PathBuf,
    pub kind: &'static str,
    pub label: String,
    pub bytes: u64,
    pub snapshots: usize,
    pub free: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BackupUse {
    /// Where the next backup goes (the working space drive when it can be written, else this Mac).
    pub next: NextPlace,
    /// Each folder holding backups now, with what it takes beyond the live Directory's own files.
    pub roots: Vec<RootUse>,
    pub bytes: u64,
    pub snapshots: usize,
    /// Set when the working space drive is chosen but can't be read: its backups aren't counted.
    pub note: Option<String>,
}

/// Where backups live and what they take (Admin › Directory's disk card, Admin › Data › Storage).
pub fn backup_use(data_dir: &Path, directory_root: &Path) -> BackupUse {
    let (d, why) = drive_backup_root(directory_root);
    let next = match (&d, &why) {
        (Some(r), None) => NextPlace { root: r.clone(), kind: "drive", note: None },
        _ => NextPlace { root: mac_backup_root(data_dir), kind: "mac", note: d.as_ref().map(|_| format!("{} Backups go to this Mac until it's back.", why.clone().unwrap_or_default())) },
    };
    let roots: Vec<RootUse> = reachable_roots(data_dir, directory_root)
        .into_iter()
        .map(|l| {
            let count = snapshot_ids(&l.root).len();
            let free = if l.root.exists() { Some(free_bytes(&l.root)).filter(|f| f.is_finite()) } else { None };
            RootUse { bytes: unique_bytes(&l.root, &[directory_root.to_path_buf()]), snapshots: count, free, root: l.root, kind: l.kind, label: l.label }
        })
        .filter(|r| r.snapshots > 0)
        .collect();
    let note = d.as_ref().filter(|r| !r.exists()).map(|r| format!("Backups on the working space drive ({}) aren't counted: the drive isn't plugged in.", r.display()));
    BackupUse { bytes: roots.iter().map(|r| r.bytes).sum(), snapshots: roots.iter().map(|r| r.snapshots).sum(), roots, next, note }
}

/// Copies a small file (a frozen JSON), or hard-links a large never-changed one, into the backup's frozen folder.
pub fn freeze_file(src: &Path, dst: &Path, rel: &str) -> std::io::Result<()> {
    if let Some(d) = dst.parent() {
        fs::create_dir_all(d)?;
    }
    if linkable(rel) && fs::hard_link(src, dst).is_ok() {
        return Ok(());
    }
    // A disk without hard links: copied (under the lock, so it can't change meanwhile).
    fs::copy(src, dst).map(|_| ())
}

/// `relative(root, p)` with "/".
pub fn rel_path(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_else(|_| p.to_string_lossy().to_string())
}

/// "about 2.2 GB needed" text helpers for chooseBackupPlace.
pub fn floor_text(floor: f64) -> String {
    size(floor)
}

pub fn default_floor() -> f64 {
    free_floor()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live_dir() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("directory");
        for (p, body) in [
            ("manifest.json", "{\"people\":\"people/v2\",\"delta\":[\"delta/d1.parquet\"]}"),
            ("people/v2/part-0.parquet", "people v2"),
            ("people/v1/part-0.parquet", "old version"),
            ("delta/d1.parquet", "delta one"),
            ("delta/d0.parquet", "unlisted delta"),
            ("source/ds=a/1.parquet", "rows of a"),
            ("source/ds=b/NOT_KEPT.json", "{}"),
            ("index/email.parquet", "index"),
            ("index/keys-123.parquet", "work keys"),
            ("search/text/seg.idx", "segment"),
            ("aiclean/work/x.parquet", "work"),
            ("aiclean/state.json", "{}"),
            ("imports/job/stage.parquet", "staging"),
            ("tmp/x", "tmp"),
            ("rejects/a.csv", "rejects"),
            ("trash/t/entry.json", "{}"),
            ("working-space.json", "{}"),
            ("x.split/part", "split"),
            ("manifest.json.tmp", "half"),
            ("restore-aside-j/manifest.json", "{}"),
        ] {
            let f = root.join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, body).unwrap();
        }
        (t, root)
    }

    fn back_up(root: &Path, live: &Path, id: &str) -> (SnapshotFiles, u64, usize) {
        let files = durable_files(live, Some("people/v2"), &["delta/d1.parquet".into()]);
        let mut index = pool_index(root);
        let incoming = root.join(format!(".incoming-{id}"));
        let same = same_disk(root, live);
        let (mut written, mut reused, mut entries) = (0, 0, vec![]);
        for f in &files {
            let r = ingest(root, f, &f.abs, &mut index, &incoming, same, &mut |_| {}, None).unwrap();
            written += r.written;
            if r.reused {
                reused += 1;
            }
            entries.push(r.entry);
        }
        let s = SnapshotFiles { files: entries, tables: BTreeMap::new(), pg_dump: None };
        write_snapshot_files(root, id, &s).unwrap();
        write_json_atomic(&root.join(id).join("manifest.json"), &serde_json::json!({ "id": id })).unwrap();
        rm_rf(&incoming);
        (s, written, reused)
    }

    #[test]
    fn a_backup_holds_what_a_restore_needs_and_leaves_out_work_files() {
        let (_t, live) = live_dir();
        let rels: Vec<String> = durable_files(&live, Some("people/v2"), &["delta/d1.parquet".into()]).into_iter().map(|f| f.rel).collect();
        assert_eq!(
            rels,
            vec!["aiclean/state.json", "delta/d1.parquet", "index/email.parquet", "manifest.json", "people/v2/part-0.parquet", "search/text/seg.idx", "source/ds=a/1.parquet", "source/ds=b/NOT_KEPT.json"]
        );
    }

    #[test]
    fn second_backup_copies_nothing_and_pruning_keeps_shared_files() {
        let (t, live) = live_dir();
        let root = t.path().join("backups");
        let (s1, _w1, reused1) = back_up(&root, &live, "2026-12-01T00-00-00-000Z");
        // Two files with the same bytes share one copy.
        assert_eq!(reused1, 1);
        let (_s2, w2, reused2) = back_up(&root, &live, "2026-12-02T00-00-00-000Z");
        assert_eq!(w2, 0);
        assert_eq!(reused2, s1.files.len());
        // A new file: only it is new.
        fs::write(live.join("source/ds=a/2.parquet"), "more rows").unwrap();
        let files = durable_files(&live, Some("people/v2"), &["delta/d1.parquet".into()]);
        assert!(bytes_needed(&root, &files) <= 9);
        // Drop the first snapshot: the second still has every shared file.
        rm_rf(&root.join("2026-12-01T00-00-00-000Z"));
        let (removed, _) = collect_garbage(&root, None);
        assert_eq!(removed, 0);
        let s2 = read_snapshot_files(&root, "2026-12-02T00-00-00-000Z").unwrap();
        assert!(verify_files(&root, &s2, "2026-12-02T00-00-00-000Z").is_empty());
        // A stopped backup's leftovers go.
        fs::create_dir_all(root.join(".incoming-x")).unwrap();
        fs::create_dir_all(root.join("2026-12-03T00-00-00-000Z")).unwrap();
        collect_garbage(&root, None);
        assert!(!root.join(".incoming-x").exists() && !root.join("2026-12-03T00-00-00-000Z").exists());
        // Only one snapshot left after removing it: its files go too.
        rm_rf(&root.join("2026-12-02T00-00-00-000Z"));
        let (removed, _) = collect_garbage(&root, None);
        assert_eq!(removed as usize, s2.files.iter().map(|e| &e.obj).collect::<HashSet<_>>().len());
    }

    #[test]
    fn a_restore_checks_every_checksum_and_names_a_damaged_file() {
        let (t, live) = live_dir();
        let root = t.path().join("backups");
        let (s, _, _) = back_up(&root, &live, "2026-12-01T00-00-00-000Z");
        let dest = t.path().join("restored");
        let m = materialize(&root, &s.files, &dest, &mut |_| {}, &mut |_, _| {}, &mut || Ok(()), None).unwrap();
        assert_eq!(m.bytes, s.files.iter().map(|e| e.size).sum::<u64>());
        assert_eq!(fs::read_to_string(dest.join("people/v2/part-0.parquet")).unwrap(), "people v2");
        // Damage a shared copy (not a hard link to the live file: replace it).
        let e = s.files.iter().find(|e| e.path == "manifest.json").unwrap();
        fs::remove_file(root.join(&e.obj)).unwrap();
        fs::write(root.join(&e.obj), "{\"people\":\"people/vX\",\"delta\":[]} ").unwrap();
        let err = materialize(&root, &s.files, &t.path().join("r2"), &mut |_| {}, &mut |_, _| {}, &mut || Ok(()), None).err().unwrap();
        assert!(matches!(&err, CopyError::Damaged(m) if m.starts_with("manifest.json in the backup doesn't match its checksum")));
        assert_eq!(verify_files(&root, &s, "2026-12-01T00-00-00-000Z"), vec!["manifest.json".to_string()]);
        // Erasure rewrote it on purpose: the new checksum is recorded.
        refresh_checksums(&root, &HashSet::from([e.obj.clone()]), &[]);
        let s2 = read_snapshot_files(&root, "2026-12-01T00-00-00-000Z").unwrap();
        assert!(verify_files(&root, &s2, "2026-12-01T00-00-00-000Z").is_empty());
    }

    #[test]
    fn the_floor_stops_a_copy() {
        let room = room_checker(PathBuf::from("/x"), std::sync::Arc::new(|_: &Path| 11e9), 10e9);
        assert!(room(500_000_000).is_ok());
        let e = room(2_000_000_000).err().unwrap();
        assert_eq!(e.message(), "The disk with /x has 11.0 GB free and keeps its last 10 GB free; the backup needed 2.0 GB more.");
    }

    #[test]
    fn backups_count_once_and_hard_links_to_live_files_not_at_all() {
        let (t, live) = live_dir();
        let root = t.path().join("data").join("backups");
        back_up(&root, &live, "2026-12-01T00-00-00-000Z");
        let u = backup_use(&t.path().join("data"), &live);
        assert_eq!(u.snapshots, 1);
        assert_eq!(u.next.kind, "mac");
        // Linkable files are hard links to live files: only JSON copies and files.json/manifest count.
        assert!(u.bytes < 4000, "{}", u.bytes);
        assert!(snapshot_id_ok("2026-12-02T10-00-00-000Z"));
        assert!(!snapshot_id_ok("../x"));
        assert_eq!(extname("a/b.tar.parquet"), ".parquet");
        assert_eq!(extname("a/.hidden"), "");
    }
}
