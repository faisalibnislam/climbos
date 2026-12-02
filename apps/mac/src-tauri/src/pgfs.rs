//! PGlite's files on disk, read and written on demand (docs/mac-architecture-plan.md stage 5, "the database in
//! memory"). Stage 3 ran PGlite on an in-memory filesystem that held every file of the database in the background
//! window and saved the changes after each query (`pgfs_load`/`pgfs_apply` in background.rs), so the window's
//! memory grew with the database. Here PGlite's filesystem calls (src/window/pg-direct.ts, a PGlite
//! `BaseFilesystem`) are answered straight from `<data>/pg`: a read reads the bytes asked for, a write writes them,
//! in the order Postgres makes them, like the Node engine's NodeFS. Nothing is kept in memory here.
//!
//! PGlite's filesystem is synchronous, so the window calls a custom protocol with synchronous requests:
//! `pgfs://localhost/<op>?p=<path>&…`, the body for writes. Only the background window may (its label is checked;
//! any other page gets 403), and every path stays inside `<data>/pg`.
//!
//! Ops: `tree` (every path with its kind, size and mtime, once at start), `read` (p, at, n), `write` (p, at; body),
//! `writefile` (p; body), `truncate` (p, n), `mkdir` (p), `rmdir` (p), `unlink` (p), `rename` (p, to), `utimes`
//! (p, m), `stat` (p). Errors: 404 for a missing path, 409 when it exists, 400 for anything else; the body says why.

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::http::{Request, Response, StatusCode};
use tauri::{Runtime, UriSchemeContext, UriSchemeResponder};

use crate::background::{data_root, inside_root, LABEL};

pub const SCHEME: &str = "pgfs";

type Answer = Result<Vec<u8>, (StatusCode, String)>;

fn err(e: std::io::Error) -> (StatusCode, String) {
    let code = match e.kind() {
        std::io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
        std::io::ErrorKind::AlreadyExists => StatusCode::CONFLICT,
        _ => StatusCode::BAD_REQUEST,
    };
    (code, e.to_string())
}

fn bad(m: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, m.into())
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Every directory and file under `root`: one line each, `d|f <size> <mtime ms> <path>` (paths relative, "/" first).
pub fn tree(root: &Path) -> std::io::Result<String> {
    let mut out = String::new();
    fn walk(root: &Path, dir: &Path, out: &mut String) -> std::io::Result<()> {
        let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let meta = e.metadata()?;
            let rel = e.path().strip_prefix(root).unwrap_or(Path::new("")).to_string_lossy().replace('\\', "/");
            let kind = if meta.is_dir() { 'd' } else { 'f' };
            out.push_str(&format!("{kind} {} {} /{rel}\n", meta.len(), meta.modified().map(ms).unwrap_or(0)));
            if meta.is_dir() {
                walk(root, &e.path(), out)?;
            }
        }
        Ok(())
    }
    if root.is_dir() {
        walk(root, root, &mut out)?;
    }
    Ok(out)
}

// ---------------------------------------------------------------- replay progress at launch
// PGlite never checkpoints by itself, and the window replays the log written since the last checkpoint each time it
// opens the database (window/checkpoint.ts). The replay blocks the window's thread, so it can't report progress; the
// log reads it makes come through here, so this side does: from global/pg_control (state and where the replay starts)
// and the pg_wal segment names, as the launch screen's progress bar.

/// Postgres's default (and PGlite's) WAL segment size.
const SEGMENT: u64 = 16 * 1024 * 1024;
/// Smaller replays take seconds: no progress for them.
const SHOW_REPLAY_FROM: u64 = 128 * 1024 * 1024;

/// The log a launch will replay: segment numbers `first..=last`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Replay {
    pub first: u64,
    pub last: u64,
}

impl Replay {
    pub fn total(&self) -> u64 {
        (self.last - self.first + 1) * SEGMENT
    }
    /// Bytes replayed once segment `seg` has been read up to `upto`.
    pub fn done(&self, seg: u64, upto: u64) -> u64 {
        ((seg.saturating_sub(self.first)) * SEGMENT + upto.min(SEGMENT)).min(self.total())
    }
}

/// A WAL segment's number from its file name (timeline, then the number split in two 8-digit halves).
pub fn segment_number(name: &str) -> Option<u64> {
    if name.len() != 24 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let hi = u64::from_str_radix(&name[8..16], 16).ok()?;
    let lo = u64::from_str_radix(&name[16..24], 16).ok()?;
    Some(hi * (0x1_0000_0000 / SEGMENT) + lo)
}

/// What the next open will replay, or None when the database was shut down cleanly or the replay is small. Segments
/// are counted from the one holding the checkpoint's redo point up to the newest written since (recycled segments
/// waiting for reuse carry older times).
pub fn replay_plan(root: &Path) -> Option<Replay> {
    let control = fs::read(root.join("global/pg_control")).ok()?;
    if control.len() < 48 {
        return None;
    }
    let state = u32::from_le_bytes(control[16..20].try_into().ok()?);
    // 1: shut down, 2: shut down in recovery.
    if state == 1 || state == 2 {
        return None;
    }
    let redo = u64::from_le_bytes(control[40..48].try_into().ok()?);
    let first = redo / SEGMENT;
    let mut segs: Vec<(u64, SystemTime)> = Vec::new();
    for e in fs::read_dir(root.join("pg_wal")).ok()?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if let (Some(n), Ok(m)) = (segment_number(&name), e.metadata()) {
            segs.push((n, m.modified().unwrap_or(UNIX_EPOCH)));
        }
    }
    let since = segs.iter().find(|(n, _)| *n == first)?.1;
    let last = segs.iter().filter(|(n, m)| *n >= first && *m >= since).map(|(n, _)| *n).max()?;
    let plan = Replay { first, last };
    (plan.total() >= SHOW_REPLAY_FROM).then_some(plan)
}

type ReplayReport = Box<dyn Fn(u64, u64) + Send + Sync>;
static REPLAY_REPORT: std::sync::OnceLock<ReplayReport> = std::sync::OnceLock::new();
static REPLAY: std::sync::Mutex<Option<(Replay, std::time::Instant)>> = std::sync::Mutex::new(None);

/// Where replay progress goes (`done`, `total` in bytes): lib.rs sends it to the launch screen.
pub fn on_replay_progress(f: impl Fn(u64, u64) + Send + Sync + 'static) {
    let _ = REPLAY_REPORT.set(Box::new(f));
}

fn note_tree(root: &Path) {
    let plan = replay_plan(root);
    if let Some(p) = plan {
        eprintln!("[pgfs] the database will replay {} MB of log (segments {:X}..={:X})", p.total() / 1_000_000, p.first, p.last);
        if let Some(f) = REPLAY_REPORT.get() {
            f(0, p.total());
        }
    }
    *REPLAY.lock().unwrap() = plan.map(|p| (p, std::time::Instant::now() - Duration::from_secs(1)));
}

fn note_read(p: &str, at: u64, n: u64) {
    let Some(name) = p.strip_prefix("/pg_wal/") else { return };
    let Some(seg) = segment_number(name) else { return };
    let mut guard = REPLAY.lock().unwrap();
    let Some((plan, last)) = guard.as_mut() else { return };
    if seg < plan.first || seg > plan.last || last.elapsed() < Duration::from_millis(500) {
        return;
    }
    *last = std::time::Instant::now();
    let (done, total) = (plan.done(seg, at + n), plan.total());
    // The last segment: the replay is about to end; the window reports what comes next itself.
    if seg == plan.last && at + n >= SEGMENT {
        *guard = None;
    }
    drop(guard);
    if let Some(f) = REPLAY_REPORT.get() {
        f(done, total);
    }
}

fn query(req: &Request<Vec<u8>>) -> Vec<(String, String)> {
    url::form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes()).into_owned().collect()
}

fn get<'a>(q: &'a [(String, String)], k: &str) -> Option<&'a str> {
    q.iter().find(|(a, _)| a == k).map(|(_, v)| v.as_str())
}

fn num(q: &[(String, String)], k: &str) -> Result<u64, (StatusCode, String)> {
    get(q, k).and_then(|v| v.parse().ok()).ok_or_else(|| bad(format!("{k} is missing")))
}

/// Answers one request against `root` (the database folder).
pub fn handle(root: &Path, op: &str, q: &[(String, String)], body: &[u8]) -> Answer {
    let path = |k: &str| -> Result<PathBuf, (StatusCode, String)> { inside_root(root, get(q, k).ok_or_else(|| bad(format!("{k} is missing")))?).map_err(bad) };
    match op {
        "tree" => {
            note_tree(root);
            Ok(tree(root).map_err(err)?.into_bytes())
        }
        "stat" => {
            let meta = fs::metadata(path("p")?).map_err(err)?;
            Ok(format!("{} {} {}", if meta.is_dir() { 'd' } else { 'f' }, meta.len(), meta.modified().map(ms).unwrap_or(0)).into_bytes())
        }
        "read" => {
            let (at, n) = (num(q, "at")?, num(q, "n")? as usize);
            if let Some(p) = get(q, "p") {
                note_read(p, at, n as u64);
            }
            let mut f = fs::File::open(path("p")?).map_err(err)?;
            f.seek(SeekFrom::Start(at)).map_err(err)?;
            let mut buf = vec![0u8; n];
            let mut got = 0;
            while got < n {
                let k = f.read(&mut buf[got..]).map_err(err)?;
                if k == 0 {
                    break;
                }
                got += k;
            }
            buf.truncate(got);
            Ok(buf)
        }
        "write" => {
            let at = num(q, "at")?;
            let mut f = OpenOptions::new().write(true).create(true).truncate(false).open(path("p")?).map_err(err)?;
            f.seek(SeekFrom::Start(at)).map_err(err)?;
            f.write_all(body).map_err(err)?;
            Ok(body.len().to_string().into_bytes())
        }
        "writefile" => {
            fs::write(path("p")?, body).map_err(err)?;
            Ok(Vec::new())
        }
        "truncate" => {
            let f = OpenOptions::new().write(true).open(path("p")?).map_err(err)?;
            f.set_len(num(q, "n")?).map_err(err)?;
            Ok(Vec::new())
        }
        "mkdir" => {
            let p = path("p")?;
            if p.exists() {
                return Err((StatusCode::CONFLICT, "exists".into()));
            }
            fs::create_dir_all(p).map_err(err)?;
            Ok(Vec::new())
        }
        "rmdir" => fs::remove_dir(path("p")?).map(|_| Vec::new()).map_err(err),
        "unlink" => fs::remove_file(path("p")?).map(|_| Vec::new()).map_err(err),
        "rename" => fs::rename(path("p")?, path("to")?).map(|_| Vec::new()).map_err(err),
        "utimes" => {
            let f = fs::File::options().write(true).open(path("p")?).map_err(err)?;
            let t = UNIX_EPOCH + Duration::from_millis(num(q, "m")?);
            f.set_modified(t).map_err(err)?;
            Ok(Vec::new())
        }
        _ => Err(bad(format!("unknown op {op}"))),
    }
}

/// The `pgfs://` protocol. Answers off the main thread; only the background window is served.
pub fn protocol<R: Runtime>(ctx: UriSchemeContext<'_, R>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let allowed = ctx.webview_label() == LABEL;
    tauri::async_runtime::spawn_blocking(move || {
        let reply = |status: StatusCode, body: Vec<u8>| {
            Response::builder()
                .status(status)
                // The window's origin differs from pgfs://; nothing else may read these answers (label checked above).
                .header("Access-Control-Allow-Origin", "*")
                .header("Content-Type", "application/octet-stream")
                .header("Cache-Control", "no-store")
                .body(body)
                .unwrap_or_default()
        };
        if req.method() == "OPTIONS" {
            return responder.respond(reply(StatusCode::NO_CONTENT, Vec::new()));
        }
        if !allowed {
            return responder.respond(reply(StatusCode::FORBIDDEN, b"Not allowed here.".to_vec()));
        }
        let op = req.uri().path().trim_start_matches('/').to_string();
        let q = query(&req);
        let answer = data_root().and_then(|d| {
            let dir = get(&q, "dir").unwrap_or("pg");
            inside_root(d, dir)
        });
        let out = match answer {
            Ok(root) => handle(&root, &op, &q, req.body()),
            Err(e) => Err(bad(e)),
        };
        responder.respond(match out {
            Ok(body) => reply(StatusCode::OK, body),
            Err((code, m)) => reply(code, m.into_bytes()),
        })
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_plan_counts_the_log_since_the_checkpoint() {
        assert_eq!(segment_number("000000010000000000000003"), Some(3));
        assert_eq!(segment_number("0000000100000001000000AC"), Some(256 + 0xAC));
        assert_eq!(segment_number("archive_status"), None);
        let root = std::env::temp_dir().join(format!("climbos-pgfs-replay-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("global")).unwrap();
        fs::create_dir_all(root.join("pg_wal")).unwrap();
        let mut control = vec![0u8; 64];
        control[16..20].copy_from_slice(&4u32.to_le_bytes()); // in crash recovery
        control[40..48].copy_from_slice(&(3 * SEGMENT + 100).to_le_bytes()); // redo in segment 3
        fs::write(root.join("global/pg_control"), &control).unwrap();
        let old = UNIX_EPOCH + Duration::from_secs(1_000);
        let new = UNIX_EPOCH + Duration::from_secs(2_000);
        for (n, t) in [(2u64, old), (3, new), (4, new), (12, new), (13, old)] {
            let path = root.join("pg_wal").join(format!("{:08X}{:08X}{:08X}", 1, n / 256, n % 256));
            fs::File::create(&path).unwrap().set_modified(t).unwrap();
        }
        let plan = replay_plan(&root).unwrap();
        assert_eq!(plan, Replay { first: 3, last: 12 });
        assert_eq!(plan.total(), 10 * SEGMENT);
        assert_eq!(plan.done(4, SEGMENT / 2), SEGMENT + SEGMENT / 2);
        // A clean shutdown: nothing to replay.
        control[16..20].copy_from_slice(&1u32.to_le_bytes());
        fs::write(root.join("global/pg_control"), &control).unwrap();
        assert_eq!(replay_plan(&root), None);
        let _ = fs::remove_dir_all(&root);
    }

    fn q(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn reads_and_writes_in_place_and_stays_inside() {
        let root = std::env::temp_dir().join(format!("climbos-pgfs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        handle(&root, "mkdir", &q(&[("p", "/base/1")]), b"").unwrap();
        assert_eq!(handle(&root, "mkdir", &q(&[("p", "/base/1")]), b"").unwrap_err().0, StatusCode::CONFLICT);
        handle(&root, "write", &q(&[("p", "/base/1/1259"), ("at", "8192")]), &[7u8; 10]).unwrap();
        let back = handle(&root, "read", &q(&[("p", "/base/1/1259"), ("at", "8190"), ("n", "20")]), b"").unwrap();
        assert_eq!(back, [vec![0u8, 0], vec![7u8; 10]].concat());
        assert_eq!(String::from_utf8(handle(&root, "stat", &q(&[("p", "/base/1/1259")]), b"").unwrap()).unwrap().split(' ').nth(1), Some("8202"));
        let t = String::from_utf8(handle(&root, "tree", &[], b"").unwrap()).unwrap();
        assert!(t.contains("d 0 ") || t.contains("d "));
        assert!(t.lines().any(|l| l.starts_with("f 8202 ") && l.ends_with(" /base/1/1259")));
        handle(&root, "truncate", &q(&[("p", "/base/1/1259"), ("n", "100")]), b"").unwrap();
        handle(&root, "rename", &q(&[("p", "/base/1/1259"), ("to", "/base/1/x")]), b"").unwrap();
        assert_eq!(handle(&root, "read", &q(&[("p", "/base/1/1259"), ("at", "0"), ("n", "1")]), b"").unwrap_err().0, StatusCode::NOT_FOUND);
        assert!(handle(&root, "read", &q(&[("p", "/../etc/passwd"), ("at", "0"), ("n", "1")]), b"").is_err());
        handle(&root, "unlink", &q(&[("p", "/base/1/x")]), b"").unwrap();
        handle(&root, "rmdir", &q(&[("p", "/base/1")]), b"").unwrap();
        let _ = fs::remove_dir_all(&root);
    }
}
