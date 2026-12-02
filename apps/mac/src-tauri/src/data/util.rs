//! Small helpers Admin › Data shares: the plain numbers and times its messages use (directory/import.ts short, size,
//! left), disk space and the 10 GB floor (directory/duck.ts freeBytes, freeFloor), folder sizes (store.ts dirBytes),
//! the working space setting (directory/working-space.ts), dates, ids and SQL literals for DuckDB.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

/// 1,234 · 12k · 1.2M · 3.4B.
pub fn short(n: f64) -> String {
    if n >= 1e9 {
        format!("{:.1}B", n / 1e9)
    } else if n >= 1e6 {
        format!("{:.1}M", n / 1e6)
    } else if n >= 1e4 {
        format!("{}k", (n / 1e3).round() as i64)
    } else {
        grouped(n.round() as i64)
    }
}

/// 1,234,567 (en-GB grouping).
pub fn grouped(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 {
        format!("-{out}")
    } else {
        out
    }
}

/// 2.1 GB · 34 MB · 7 kB.
pub fn size(b: f64) -> String {
    if b >= 1e9 {
        format!("{:.1} GB", b / 1e9)
    } else if b >= 1e6 {
        format!("{} MB", (b / 1e6).round() as i64)
    } else {
        format!("{} kB", ((b / 1e3).round() as i64).max(1))
    }
}

/// "about 2 min left", or "" when it can't tell.
pub fn left(ms: f64) -> String {
    if !ms.is_finite() || ms <= 0.0 {
        return String::new();
    }
    let s = (ms / 1000.0).round() as i64;
    if s < 60 {
        format!("about {} s left", ((s as f64 / 5.0).ceil() as i64 * 5).max(5))
    } else if s < 3600 {
        format!("about {} min left", (s as f64 / 60.0).round() as i64)
    } else {
        format!("about {} h {} min left", s / 3600, ((s % 3600) as f64 / 60.0).round() as i64)
    }
}

/// Joins the non-empty parts with " · ".
pub fn dots(parts: &[&str]) -> String {
    parts.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join(" · ")
}

pub fn plural(n: i64, one: &str, many: &str) -> String {
    if n == 1 {
        one.into()
    } else {
        many.into()
    }
}

// ---------------------------------------------------------------- time

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// An ISO time as JavaScript writes it (`2026-12-02T10:00:00.000Z`).
pub fn iso(ms: i64) -> String {
    crate::db::values::iso_from_unix_ms(ms)
}

pub fn now_iso() -> String {
    iso(now_ms())
}

/// Milliseconds of an ISO time (`Date.parse`); NaN-like None when it can't be read.
pub fn parse_iso(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .map(|d| d.timestamp_millis())
        .ok()
        .or_else(|| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z").ok().map(|d| d.and_utc().timestamp_millis()))
        .or_else(|| chrono::DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z").ok().map(|d| d.timestamp_millis()))
}

/// The local hour now (housekeeping's nightly backup waits for 02:00).
pub fn local_hour(ms: i64) -> u32 {
    use chrono::Timelike;
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.with_timezone(&chrono::Local).hour()).unwrap_or(0)
}

pub fn file_mtime_ms(p: &Path) -> Option<i64> {
    // Rounded to the millisecond as Node's Math.round(stat.mtimeMs).
    fs::metadata(p).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok().map(|d| (d.as_nanos() as f64 / 1e6).round() as i64)
}

/// A random v4 id (`crypto.randomUUID()`).
pub fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

// ---------------------------------------------------------------- DuckDB SQL

/// A DuckDB string literal.
pub fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub fn lit_path(p: &Path) -> String {
    lit(&p.to_string_lossy())
}

// ---------------------------------------------------------------- disks

/// What every disk the Directory writes to keeps free (10 GB; CLIMBOS_DUCK_FREE_FLOOR overrides it, tests).
pub const FREE_FLOOR: f64 = 10e9;

pub fn parse_bytes(s: &str) -> f64 {
    let t = s.trim().to_ascii_uppercase();
    let (num, mult) = if let Some(x) = t.strip_suffix("TB") {
        (x, 1e12)
    } else if let Some(x) = t.strip_suffix("GB") {
        (x, 1e9)
    } else if let Some(x) = t.strip_suffix("MB") {
        (x, 1e6)
    } else if let Some(x) = t.strip_suffix("KB") {
        (x, 1e3)
    } else if let Some(x) = t.strip_suffix('B') {
        (x, 1.0)
    } else {
        (t.as_str(), 1.0)
    };
    num.trim().parse::<f64>().map(|n| n * mult).unwrap_or(0.0)
}

pub fn free_floor() -> f64 {
    match std::env::var("CLIMBOS_DUCK_FREE_FLOOR") {
        Ok(v) if parse_bytes(&v) > 0.0 => parse_bytes(&v),
        _ => FREE_FLOOR,
    }
}

/// Free space of the disk holding `dir` (from the nearest folder that exists); infinite when nothing can be read.
pub fn free_bytes(dir: &Path) -> f64 {
    let mut d = dir.to_path_buf();
    loop {
        if let Some(n) = statfs_free(&d) {
            return n;
        }
        if !d.pop() {
            return f64::INFINITY;
        }
    }
}

#[cfg(unix)]
fn statfs_free(p: &Path) -> Option<f64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut s) } != 0 {
        return None;
    }
    Some(s.f_bavail as f64 * s.f_bsize as f64)
}

#[cfg(not(unix))]
fn statfs_free(p: &Path) -> Option<f64> {
    if p.exists() {
        Some(f64::INFINITY)
    } else {
        None
    }
}

/// The free-space reader jobs use (tests swap in small disks).
pub type FreeFn = std::sync::Arc<dyn Fn(&Path) -> f64 + Send + Sync>;

pub fn real_free() -> FreeFn {
    std::sync::Arc::new(free_bytes)
}

/// Bytes of the files under `dir` (0 when it's missing).
pub fn dir_bytes(dir: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let mut total = 0;
    for e in rd.flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => total += dir_bytes(&p),
            Ok(_) => total += fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
            Err(_) => {}
        }
    }
    total
}

/// Every file under `dir` (recursively), relative paths with "/".
pub fn walk_files(dir: &Path) -> Vec<PathBuf> {
    walkdir::WalkDir::new(dir).into_iter().flatten().filter(|e| e.file_type().is_file()).map(|e| e.into_path()).collect()
}

/// The disk (device number) a path is on, from the nearest folder that exists.
#[cfg(unix)]
pub fn device_of(path: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let mut p = path.to_path_buf();
    loop {
        if let Ok(m) = fs::metadata(&p) {
            return Some(m.dev());
        }
        if !p.pop() {
            return None;
        }
    }
}

#[cfg(not(unix))]
pub fn device_of(_path: &Path) -> Option<u64> {
    None
}

/// Writes JSON next to the file and renames it over (never half written).
pub fn write_json_atomic(file: &Path, value: &Value) -> std::io::Result<()> {
    if let Some(d) = file.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    fs::write(&tmp, serde_json::to_vec(value).unwrap_or_default())?;
    fs::rename(&tmp, file)
}

/// The same, indented (trash entries, as TypeScript wrote them).
pub fn write_json_pretty(file: &Path, value: &Value) -> std::io::Result<()> {
    if let Some(d) = file.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    fs::write(&tmp, serde_json::to_vec_pretty(value).unwrap_or_default())?;
    fs::rename(&tmp, file)
}

pub fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

pub fn rm_rf(p: &Path) {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => {
            let _ = fs::remove_dir_all(p);
        }
        Ok(_) => {
            let _ = fs::remove_file(p);
        }
        Err(_) => {}
    }
}

// ---------------------------------------------------------------- the working space (directory/working-space.ts)

/// The working space folder chosen for this Mac (`<directory>/working-space.json`), or None.
pub fn working_space(directory_root: &Path) -> Option<String> {
    let v = read_json(&directory_root.join("working-space.json"))?;
    v.get("path").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Why a folder can't be the working space (missing, not a folder, read-only), or None when it can.
pub fn unusable(path: &str) -> Option<String> {
    if !path.starts_with('/') {
        return Some("Choose a folder on a drive (a full path).".into());
    }
    let p = Path::new(path);
    if !p.exists() {
        return Some(format!("The working space {path} isn't there (is the drive plugged in?)."));
    }
    let probe = p.join(format!(".climbos-probe-{}", std::process::id()));
    match fs::metadata(p) {
        Ok(m) if !m.is_dir() => return Some(format!("The working space {path} isn't a folder.")),
        Ok(_) => {}
        Err(_) => return Some(format!("climbOS can't write to the working space {path} (it may be read-only).")),
    }
    if fs::write(&probe, b"").is_err() {
        return Some(format!("climbOS can't write to the working space {path} (it may be read-only)."));
    }
    let _ = fs::remove_file(&probe);
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_numbers_and_times() {
        assert_eq!(short(1234.0), "1,234");
        assert_eq!(short(12_345.0), "12k");
        assert_eq!(short(38_667_633.0), "38.7M");
        assert_eq!(size(2.1e9), "2.1 GB");
        assert_eq!(size(34e6), "34 MB");
        assert_eq!(size(10.0), "1 kB");
        assert_eq!(left(f64::NAN), "");
        assert_eq!(left(3_000.0), "about 5 s left");
        assert_eq!(left(125_000.0), "about 2 min left");
        assert_eq!(left(3_700_000.0), "about 1 h 2 min left");
        assert!(is_uuid(&uuid()));
        assert!(!is_uuid("nope"));
        assert_eq!(lit("it's"), "'it''s'");
        assert_eq!(parse_iso("2026-12-02T10:00:00.000Z"), Some(1_796_205_600_000));
        assert_eq!(parse_iso(&iso(1_796_205_600_123)), Some(1_796_205_600_123));
    }
}
