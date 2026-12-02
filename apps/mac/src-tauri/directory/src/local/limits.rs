//! Memory caps, the free-disk floor and DuckDB's resource errors in plain words (src/engine/directory/duck.ts).

use std::path::{Path, PathBuf};

use regex::Regex;

use crate::boost::total_memory;

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

/// The heavy cap: about an eighth of this computer's memory, between 1 and 8 GB (2 GB on a 16 GB Mac). Only imports,
/// rebuilds, deletes and enrichment runs get it (Duck::heavy); searches run within the everyday cap and spill to disk.
pub fn default_memory_limit_for(total: u64) -> String {
    let gb = ((total as f64 / GIB) * 0.125).floor().clamp(1.0, 8.0) as u64;
    format!("{gb}GB")
}

pub fn default_memory_limit() -> String {
    default_memory_limit_for(total_memory())
}

/// Everyday searches and small changes (about 512 MB).
pub const EVERYDAY_LIMIT: &str = "512MB";

/// The everyday cap by the Mac's memory: 512 MB up to 16 GB, 1 GB from 24 GB. A ceiling, not memory taken.
pub fn default_everyday_limit_for(total: u64) -> String {
    if total as f64 >= 24.0 * GIB { "1GB".into() } else { EVERYDAY_LIMIT.into() }
}

pub fn default_everyday_limit() -> String {
    default_everyday_limit_for(total_memory())
}

/// The search cap for a directory of this many people: the everyday cap, and at least 1 GB from 20M people (a keyword
/// search's parallel queries ran out of memory at 512 MB with 50M people). Never above the heavy cap.
pub fn everyday_limit_for(people: u64, heavy: &str, total: u64) -> String {
    let base = default_everyday_limit_for(total);
    let want = if people >= 20_000_000 && parse_bytes(&base) < parse_bytes("1GB") { "1GB".to_string() } else { base };
    if parse_bytes(&want) > parse_bytes(heavy) { heavy.to_string() } else { want }
}

/// What every disk the Directory writes to keeps free, whatever a job needs: 10 GB (the owner, 2026-12-02: "no limit
/// please while importing"). CLIMBOS_DUCK_FREE_FLOOR overrides it (tests).
pub const FREE_FLOOR: f64 = 10e9;

pub fn free_floor() -> f64 {
    match std::env::var("CLIMBOS_DUCK_FREE_FLOOR") {
        Ok(v) if parse_bytes(&v) > 0.0 => parse_bytes(&v),
        _ => FREE_FLOOR,
    }
}

/// CLIMBOS_DUCK_MAX_TEMP: a fixed spill limit (tests).
pub fn explicit_max_temp() -> Option<f64> {
    match std::env::var("CLIMBOS_DUCK_MAX_TEMP") {
        Ok(v) if parse_bytes(&v) > 0.0 => Some(parse_bytes(&v)),
        _ => None,
    }
}

/// DuckDB's spill limit (max_temp_directory_size) in bytes for a database opening now: the free space where it spills
/// less the floor (at least 256 MB). DuckDB alone doesn't hold to it, so the Duck manager also watches every disk the
/// Directory writes to.
pub fn max_temp_for(dir: &Path) -> f64 {
    max_temp_with(free_bytes(dir))
}

pub fn max_temp_with(free: f64) -> f64 {
    if let Some(v) = explicit_max_temp() {
        return v;
    }
    (free - free_floor()).max(256e6)
}

/// Free space on the disk holding `dir` (the nearest folder that exists), in bytes; infinity when it can't be read.
pub fn free_bytes(dir: &Path) -> f64 {
    let mut d: PathBuf = dir.to_path_buf();
    loop {
        if let Some(b) = statvfs_free(&d) {
            return b;
        }
        match d.parent() {
            Some(p) if p != d => d = p.to_path_buf(),
            _ => return f64::INFINITY,
        }
    }
}

#[cfg(unix)]
fn statvfs_free(p: &Path) -> Option<f64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).ok()?;
    unsafe {
        let mut s: libc::statfs = std::mem::zeroed();
        if libc::statfs(c.as_ptr(), &mut s) == 0 {
            Some(s.f_bavail as f64 * s.f_bsize as f64)
        } else {
            None
        }
    }
}

#[cfg(not(unix))]
fn statvfs_free(_p: &Path) -> Option<f64> {
    None
}

/// What the files under `dir` take on disk (allocated blocks, so sparse files count only what they hold).
pub fn disk_used(dir: &Path) -> u64 {
    fn walk(d: &Path, n: &mut u64) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let Ok(m) = std::fs::symlink_metadata(e.path()) else { continue };
            if m.is_dir() {
                walk(&e.path(), n);
            } else if m.is_file() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    *n += m.blocks() * 512;
                }
                #[cfg(not(unix))]
                {
                    *n += m.len();
                }
            }
        }
    }
    let mut n = 0;
    walk(dir, &mut n);
    n
}

/// Sizes of the files under `dir` (store.ts dirBytes): their lengths, 0 for a missing folder.
pub fn dir_bytes(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut total = 0;
    for e in rd.flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => total += dir_bytes(&p),
            Ok(_) => total += std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
            Err(_) => {}
        }
    }
    total
}

fn gb(b: f64) -> String {
    if b < 1e10 { format!("{:.1} GB", b / 1e9) } else { format!("{:.0} GB", b / 1e9) }
}

/// Why climbOS stopped a statement for disk space: the folder whose disk got down to the floor, and the spill so far.
#[derive(Clone, Debug, PartialEq)]
pub struct DiskStop {
    pub dir: PathBuf,
    pub free: f64,
    pub spilled: u64,
    pub limit: Option<f64>,
}

/// Where to choose a working space on another drive, for the out-of-space messages.
pub const WORKING_SPACE_HINT: &str =
    "Choose a working space for big imports on another drive in Admin › Directory › Settings, or free up space, then retry.";

/// DuckDB's resource errors in plain words, for the job's error and the log. Out of memory keeps "Out of memory" at the
/// start (callers retry on it). `stop` is set when climbOS stopped the statement because a disk got down to its floor.
/// Anything else comes back as it was.
pub fn plain_duck_error(msg: &str, memory_cap: &str, stop: Option<&DiskStop>) -> String {
    let first = msg.split('\n').next().unwrap_or("");
    let lower = msg.to_lowercase();
    if let Some(stop) = stop {
        if lower.contains("interrupt") {
            return match stop.limit {
                Some(limit) => format!(
                    "Not enough disk space: this step needed more than {} of temporary files, so climbOS stopped it and deleted them. {WORKING_SPACE_HINT}",
                    gb(limit)
                ),
                None => format!(
                    "Not enough disk space: the disk with {} was down to its last {} ({} free) after this step had written {} of temporary files, and it needed more, so climbOS stopped it and deleted them. {WORKING_SPACE_HINT}",
                    stop.dir.display(),
                    gb(free_floor()),
                    gb(stop.free),
                    gb(stop.spilled as f64)
                ),
            };
        }
    }
    static TEMP: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let temp = TEMP.get_or_init(|| Regex::new(r"(?i)max_temp_directory_size|could not (?:write|offload).*temp|No space left on device").unwrap());
    if temp.is_match(msg) {
        return format!("Not enough disk space for temporary files: this step stopped and its temporary files were deleted. ({first})");
    }
    if lower.starts_with("out of memory error") {
        static CAP: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let cap = CAP.get_or_init(|| Regex::new(r"(?i)(\d)([KMGT]i?B)$").unwrap());
        let cap_text = cap.replace(memory_cap, "$1 $2");
        return format!("Out of memory: this step needed more than the Directory's memory cap ({cap_text}) and stopped. ({first})");
    }
    msg.to_string()
}

/// "2GB", "512MB", "1.5GiB" as bytes (0 when unreadable).
pub fn parse_bytes(v: &str) -> f64 {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)^\s*([\d.]+)\s*([kmgt]?)i?b?\s*$").unwrap());
    let Some(m) = re.captures(v) else { return 0.0 };
    let Ok(n) = m[1].parse::<f64>() else { return 0.0 };
    let unit = m.get(2).map(|u| u.as_str().to_lowercase()).unwrap_or_default();
    let pow = match unit.as_str() {
        "k" => 1,
        "m" => 2,
        "g" => 3,
        "t" => 4,
        _ => 0,
    };
    n * 1024f64.powi(pow)
}

/// Bytes as DuckDB's memory_limit text: whole GB as "12GB", else MB.
pub fn limit_text(b: u64) -> String {
    let gib = 1024u64.pow(3);
    if b.is_multiple_of(gib) { format!("{}GB", b / gib) } else { format!("{}MB", b / 1024u64.pow(2)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps() {
        let g = 1024u64.pow(3);
        assert_eq!(default_memory_limit_for(16 * g), "2GB");
        assert_eq!(default_memory_limit_for(4 * g), "1GB");
        assert_eq!(default_memory_limit_for(128 * g), "8GB");
        assert_eq!(default_everyday_limit_for(16 * g), "512MB");
        assert_eq!(default_everyday_limit_for(32 * g), "1GB");
        assert_eq!(everyday_limit_for(50_000_000, "6GB", 16 * g), "1GB");
        assert_eq!(everyday_limit_for(50_000_000, "512MB", 16 * g), "512MB");
        assert_eq!(parse_bytes("1.5GiB"), 1.5 * 1024f64.powi(3));
        assert_eq!(parse_bytes("512MB"), 512.0 * 1024f64.powi(2));
        assert_eq!(parse_bytes("nope"), 0.0);
    }

    #[test]
    fn plain_errors() {
        assert!(plain_duck_error("Out of Memory Error: failed to allocate", "2GB", None).starts_with("Out of memory: this step needed more than the Directory's memory cap (2 GB)"));
        assert!(plain_duck_error("IO Error: No space left on device", "2GB", None).starts_with("Not enough disk space for temporary files"));
        let stop = DiskStop { dir: "/x".into(), free: 9e9, spilled: 5_000_000_000, limit: None };
        assert!(plain_duck_error("INTERRUPT Error: Interrupted!", "2GB", Some(&stop)).contains("the disk with /x was down to its last 10 GB (9.0 GB free)"));
        assert_eq!(plain_duck_error("Binder Error: x", "2GB", None), "Binder Error: x");
    }
}
