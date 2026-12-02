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
            Ok(tree(root).map_err(err)?.into_bytes())
        }
        "stat" => {
            let meta = fs::metadata(path("p")?).map_err(err)?;
            Ok(format!("{} {} {}", if meta.is_dir() { 'd' } else { 'f' }, meta.len(), meta.modified().map(ms).unwrap_or(0)).into_bytes())
        }
        "read" => {
            let (at, n) = (num(q, "at")?, num(q, "n")? as usize);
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
