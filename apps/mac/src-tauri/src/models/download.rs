//! Model downloads: streamed into `<dest>.part` (resumed where an earlier try
//! stopped), checked against the manifest's size and SHA-256, then moved into
//! place. Progress is reported as it goes. Only https (and http on this
//! computer, for tests) or a `file://` folder (the CLIMBOS_MODELS_URL override).
//!
//! Every verified file gets its pin next to it (`<file>.sha256`: its SHA-256
//! and size), written only after the checksum matched (a download, or
//! `models.verify` for Re-check). Model files live in a folder named by their
//! SHA-256 (`models/<name>/<sha256>/<file>`), and the app loads none whose pin
//! is missing or disagrees (`check_pinned`): a file whose checksum isn't
//! recorded is never loaded.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

static CANCELLED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);
/// Bytes received so far for each file downloading now (`models.download_progress`, which the engine polls when
/// streamed events are late), updated on every read.
static PROGRESS: Mutex<Option<HashMap<PathBuf, (u64, u64)>>> = Mutex::new(None);

fn set_progress(dest: &Path, received: u64, total: u64) {
    PROGRESS.lock().unwrap().get_or_insert_with(HashMap::new).insert(dest.to_path_buf(), (received, total));
}

fn clear_progress(dest: &Path) {
    if let Some(m) = PROGRESS.lock().unwrap().as_mut() {
        m.remove(dest);
    }
}

/// The bytes received so far and the file's size, while `dest` is downloading; None when it isn't.
pub fn progress_of(dest: &Path) -> Option<(u64, u64)> {
    PROGRESS.lock().unwrap().as_ref().and_then(|m| m.get(dest).copied())
}

pub struct Request {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub dest: PathBuf,
}

/// Stops a download in progress (it keeps its .part file, so the next try resumes).
pub fn cancel(dest: &Path) {
    CANCELLED.lock().unwrap().get_or_insert_with(HashSet::new).insert(dest.to_path_buf());
}

fn take_cancel(dest: &Path) -> bool {
    CANCELLED.lock().unwrap().as_mut().is_some_and(|s| s.remove(dest))
}

fn allowed(url: &str) -> Result<(), String> {
    let u = url::Url::parse(url).map_err(|_| format!("Not a download address: {url}"))?;
    match u.scheme() {
        "https" | "file" => Ok(()),
        "http" if matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) => Ok(()),
        s => Err(format!("Models download over https only, not {s}.")),
    }
}

fn hash_file(path: &Path, hasher: &mut Sha256) -> Result<u64, String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        let read = f.read(&mut buf).map_err(|e| e.to_string())?;
        if read == 0 {
            return Ok(n);
        }
        hasher.update(&buf[..read]);
        n += read as u64;
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Where a verified file's pin is kept.
pub fn pin_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.sha256", path.display()))
}

/// Records that `path` matched `sha256` and `size`.
pub fn write_pin(path: &Path, sha256: &str, size: u64) -> Result<(), String> {
    fs::write(pin_path(path), json!({ "sha256": sha256.to_ascii_lowercase(), "size": size }).to_string()).map_err(|e| format!("Couldn't record the model's checksum: {e}"))
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// Ok when `path` is a model file whose checksum was recorded: it sits in a folder named by its SHA-256, its pin says
/// the same SHA-256, and its size hasn't changed since. Anything else is refused before it is loaded.
pub fn check_pinned(path: &Path) -> Result<(), String> {
    let dir = path.parent().and_then(Path::file_name).and_then(|n| n.to_str()).unwrap_or("");
    if !is_sha256(dir) {
        return Err(format!("{} isn't a pinned model file (it must be in a folder named by its SHA-256), so it isn't loaded.", path.display()));
    }
    let pin: Value = fs::read_to_string(pin_path(path))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or_else(|| format!("{} has no recorded checksum, so it isn't loaded. Re-check it in Admin › Local AI models.", path.display()))?;
    if pin.get("sha256").and_then(Value::as_str).map(str::to_ascii_lowercase).as_deref() != Some(&dir.to_ascii_lowercase()) {
        return Err(format!("{}'s recorded checksum doesn't match its folder, so it isn't loaded.", path.display()));
    }
    if pin.get("size").and_then(Value::as_u64) != fs::metadata(path).ok().map(|m| m.len()) {
        return Err(format!("{} changed since its checksum was checked, so it isn't loaded. Re-check it in Admin › Local AI models.", path.display()));
    }
    Ok(())
}

/// Re-check: hashes the file again; on a match records its pin, otherwise removes the pin (it won't load) and says so.
pub fn verify(path: &Path, size: u64, sha256: &str, progress: &dyn Fn(u64, u64)) -> Result<Value, String> {
    if !is_sha256(sha256) {
        return Err("The model's checksum isn't a SHA-256.".into());
    }
    let mut f = File::open(path).map_err(|e| format!("The model file isn't there: {e}"))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    let mut last = Instant::now();
    loop {
        let read = f.read(&mut buf).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        h.update(&buf[..read]);
        n += read as u64;
        if last.elapsed() >= Duration::from_millis(250) {
            progress(n, size);
            last = Instant::now();
        }
    }
    progress(n, size);
    let got = hex(&h.finalize());
    let ok = n == size && got == sha256.to_ascii_lowercase();
    if ok {
        write_pin(path, &got, n)?;
    } else {
        fs::remove_file(pin_path(path)).ok();
    }
    Ok(json!({ "ok": ok, "sha256": got, "bytes": n }))
}

/// Whether `path` already holds exactly this file.
pub fn verified(path: &Path, size: u64, sha256: &str) -> bool {
    if fs::metadata(path).map(|m| m.len()).ok() != Some(size) {
        return false;
    }
    let mut h = Sha256::new();
    hash_file(path, &mut h).is_ok() && hex(&h.finalize()) == sha256.to_ascii_lowercase()
}

/// Downloads one file; `progress(received, total)` is called about four times a second, and `progress_of(dest)`
/// answers with the bytes so far at any moment. A stop (`cancel`) keeps the `.part` file, and the next try asks the
/// server for the rest only (an HTTP Range request; a file:// source seeks).
pub fn install(req: &Request, progress: &dyn Fn(u64, u64)) -> Result<Value, String> {
    // A stop that came after this file's last download ended (late, or after it was done) doesn't stop this one; the
    // engine repeats a stop every second until the download has ended.
    take_cancel(&req.dest);
    set_progress(&req.dest, 0, req.size);
    let out = install_file(req, progress);
    clear_progress(&req.dest);
    take_cancel(&req.dest);
    out
}

fn install_file(req: &Request, progress: &dyn Fn(u64, u64)) -> Result<Value, String> {
    allowed(&req.url)?;
    if req.sha256.len() != 64 || !req.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("The model's checksum in the manifest isn't a SHA-256.".into());
    }
    if verified(&req.dest, req.size, &req.sha256) {
        write_pin(&req.dest, &req.sha256, req.size)?;
        progress(req.size, req.size);
        return Ok(json!({ "path": req.dest, "bytes": req.size, "downloaded": false }));
    }
    let dir = req.dest.parent().ok_or("No folder for the model")?;
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't make the models folder: {e}"))?;
    let part = PathBuf::from(format!("{}.part", req.dest.display()));
    let mut hasher = Sha256::new();
    let mut have = if part.exists() { hash_file(&part, &mut hasher)? } else { 0 };
    if have > req.size {
        fs::remove_file(&part).map_err(|e| e.to_string())?;
        hasher = Sha256::new();
        have = 0;
    }
    let mut reader: Box<dyn Read> = if req.url.starts_with("file://") {
        let path = url::Url::parse(&req.url).ok().and_then(|u| u.to_file_path().ok()).ok_or("Bad file address")?;
        let mut f = File::open(&path).map_err(|e| format!("The model isn't in {}: {e}", path.display()))?;
        f.seek(SeekFrom::Start(have)).map_err(|e| e.to_string())?;
        Box::new(f)
    } else {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(None)
            .user_agent(concat!("climbOS/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| e.to_string())?;
        let mut r = client.get(&req.url);
        if have > 0 {
            r = r.header("Range", format!("bytes={have}-"));
        }
        let resp = r.send().map_err(|e| format!("The model download couldn't start: {e}"))?;
        let status = resp.status();
        if have > 0 && status.as_u16() == 200 {
            // The server ignored the range: start again.
            hasher = Sha256::new();
            have = 0;
            fs::remove_file(&part).ok();
        } else if !status.is_success() {
            return Err(format!("The model download failed (HTTP {}).", status.as_u16()));
        }
        Box::new(resp)
    };
    let mut out = OpenOptions::new().create(true).append(true).open(&part).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let mut last = Instant::now();
    set_progress(&req.dest, have, req.size);
    progress(have, req.size);
    loop {
        if take_cancel(&req.dest) {
            return Err("Download stopped.".into());
        }
        let n = reader.read(&mut buf).map_err(|e| format!("The model download broke off: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("Couldn't save the model: {e}"))?;
        hasher.update(&buf[..n]);
        have += n as u64;
        set_progress(&req.dest, have, req.size);
        if have > req.size {
            fs::remove_file(&part).ok();
            return Err("The model download is bigger than the manifest says.".into());
        }
        if last.elapsed() >= Duration::from_millis(250) {
            progress(have, req.size);
            last = Instant::now();
        }
    }
    out.sync_all().map_err(|e| e.to_string())?;
    drop(out);
    let got = hex(&hasher.finalize());
    if have != req.size || got != req.sha256.to_ascii_lowercase() {
        fs::remove_file(&part).ok();
        return Err(format!("The model download didn't match its checksum ({have} of {} bytes); it was deleted.", req.size));
    }
    fs::rename(&part, &req.dest).map_err(|e| e.to_string())?;
    write_pin(&req.dest, &got, have)?;
    progress(have, req.size);
    Ok(json!({ "path": req.dest, "bytes": have, "downloaded": true }))
}

/// Deletes an installed model's folder; only folders inside a `models` folder.
pub fn remove(path: &Path) -> Result<Value, String> {
    if !path.components().any(|c| c.as_os_str() == "models") || !path.is_absolute() {
        return Err("Only installed models can be removed.".into());
    }
    let freed = dir_size(path);
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| e.to_string())?;
    } else if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "freed": freed }))
}

pub fn dir_size(path: &Path) -> u64 {
    match fs::metadata(path) {
        Ok(m) if m.is_file() => m.len(),
        Ok(m) if m.is_dir() => fs::read_dir(path).map(|it| it.flatten().map(|e| dir_size(&e.path())).sum()).unwrap_or(0),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("climbos-models-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    #[test]
    fn installs_from_a_local_folder_and_checks_the_sum() {
        let d = temp("ok");
        let src = d.join("source.bin");
        let data = vec![7u8; 3 << 20];
        fs::write(&src, &data).unwrap();
        let dest = d.join("models/x/model.bin");
        let url = url::Url::from_file_path(&src).unwrap().to_string();
        let seen = Mutex::new(Vec::new());
        let r = install(&Request { url: url.clone(), sha256: sha(&data), size: data.len() as u64, dest: dest.clone() }, &|a, b| seen.lock().unwrap().push((a, b))).unwrap();
        assert_eq!(r["downloaded"], true);
        assert_eq!(fs::read(&dest).unwrap(), data);
        assert!(pin_path(&dest).is_file(), "the checksum is recorded next to the file");
        assert_eq!(*seen.lock().unwrap().last().unwrap(), (data.len() as u64, data.len() as u64));
        // Already there: not fetched again.
        let again = install(&Request { url, sha256: sha(&data), size: data.len() as u64, dest }, &|_, _| {}).unwrap();
        assert_eq!(again["downloaded"], false);
    }

    #[test]
    fn resumes_a_partial_download() {
        let d = temp("resume");
        let src = d.join("source.bin");
        let data: Vec<u8> = (0..2_000_000u32).map(|i| (i % 251) as u8).collect();
        fs::write(&src, &data).unwrap();
        let dest = d.join("models/y/model.bin");
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(format!("{}.part", dest.display()), &data[..700_000]).unwrap();
        let url = url::Url::from_file_path(&src).unwrap().to_string();
        install(&Request { url, sha256: sha(&data), size: data.len() as u64, dest: dest.clone() }, &|_, _| {}).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), data);
    }

    #[test]
    fn refuses_a_wrong_checksum_and_deletes_the_download() {
        let d = temp("bad");
        let src = d.join("source.bin");
        fs::write(&src, b"not the model").unwrap();
        let dest = d.join("models/z/model.bin");
        let url = url::Url::from_file_path(&src).unwrap().to_string();
        let e = install(&Request { url, sha256: "0".repeat(64), size: 13, dest: dest.clone() }, &|_, _| {}).unwrap_err();
        assert!(e.contains("checksum"), "{e}");
        assert!(!dest.exists() && !PathBuf::from(format!("{}.part", dest.display())).exists());
    }

    #[test]
    fn loads_only_files_whose_checksum_is_recorded() {
        let d = temp("pins");
        let data = b"weights".to_vec();
        let sum = sha(&data);
        let file = d.join("models/m").join(&sum).join("model.gguf");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, &data).unwrap();
        // Downloaded or copied in without a check: refused.
        let e = check_pinned(&file).unwrap_err();
        assert!(e.contains("no recorded checksum"), "{e}");
        // Re-check records it.
        let r = verify(&file, data.len() as u64, &sum, &|_, _| {}).unwrap();
        assert_eq!(r["ok"], true);
        assert!(check_pinned(&file).is_ok());
        // Changed afterwards: refused again.
        fs::write(&file, b"weights, edited").unwrap();
        assert!(check_pinned(&file).unwrap_err().contains("changed since"));
        // Re-check of a wrong file drops its pin.
        let r = verify(&file, data.len() as u64, &sum, &|_, _| {}).unwrap();
        assert_eq!(r["ok"], false);
        assert!(!pin_path(&file).exists());
        // Not in a folder named by a checksum: refused whatever its pin says.
        let loose = d.join("models/m/model.gguf");
        fs::write(&loose, &data).unwrap();
        write_pin(&loose, &sum, data.len() as u64).unwrap();
        assert!(check_pinned(&loose).unwrap_err().contains("isn't a pinned model file"));
        // A pin with another checksum than the folder: refused.
        let other = d.join("models/m").join("a".repeat(64)).join("model.gguf");
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(&other, &data).unwrap();
        write_pin(&other, &sum, data.len() as u64).unwrap();
        assert!(check_pinned(&other).unwrap_err().contains("doesn't match its folder"));
    }

    /// A small HTTP server on this computer that sends `data` slowly (so a download is caught mid-file), honours
    /// `Range: bytes=N-` with a 206, and records the start of every range asked for (None: the whole file).
    fn slow_server(data: Vec<u8>) -> (String, std::sync::Arc<Mutex<Vec<Option<u64>>>>) {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;
        use std::sync::Arc;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/model.bin", listener.local_addr().unwrap().port());
        let ranges = Arc::new(Mutex::new(Vec::new()));
        let seen = ranges.clone();
        let data = Arc::new(data);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (data, seen) = (data.clone(), seen.clone());
                std::thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut start: Option<u64> = None;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                            start = v.trim().trim_end_matches('-').parse().ok();
                        }
                    }
                    seen.lock().unwrap().push(start);
                    let from = start.unwrap_or(0) as usize;
                    let head = match start {
                        Some(s) => format!("HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {s}-{}/{}\r\nConnection: close\r\n\r\n", data.len() - from, data.len() - 1, data.len()),
                        None => format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", data.len()),
                    };
                    let mut out = stream;
                    if out.write_all(head.as_bytes()).is_err() {
                        return;
                    }
                    for chunk in data[from..].chunks(32 << 10) {
                        if out.write_all(chunk).is_err() {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(3));
                    }
                });
            }
        });
        (url, ranges)
    }

    #[test]
    fn reports_bytes_during_a_file_and_resumes_a_stopped_download_with_a_range_request() {
        let d = temp("http");
        let data: Vec<u8> = (0..4_000_000u32).map(|i| (i % 253) as u8).collect();
        let sum = sha(&data);
        let (url, ranges) = slow_server(data.clone());
        let dest = d.join("models/v").join(&sum).join("model.bin");
        let req = Request { url: url.clone(), sha256: sum.clone(), size: data.len() as u64, dest: dest.clone() };

        // 1. Bytes so far, during the one big file (polled, as the engine does when events are late), then a stop.
        let (r, polled) = std::thread::scope(|s| {
            let run = s.spawn(|| install(&req, &|_, _| {}));
            let mut polled = Vec::new();
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(20) {
                if let Some((got, total)) = progress_of(&dest) {
                    assert_eq!(total, data.len() as u64);
                    polled.push(got);
                    if got > 1_000_000 {
                        cancel(&dest);
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            (run.join().unwrap(), polled)
        });
        assert_eq!(r.unwrap_err(), "Download stopped.");
        assert!(polled.iter().any(|&b| b > 0 && b < data.len() as u64), "progress inside the file: {polled:?}");
        assert!(polled.windows(2).all(|w| w[0] <= w[1]), "progress only moves forward");
        assert_eq!(progress_of(&dest), None, "nothing reported once it stopped");
        let part = PathBuf::from(format!("{}.part", dest.display()));
        let kept = fs::metadata(&part).unwrap().len();
        assert!(kept > 1_000_000 && kept < data.len() as u64, "the partial file is kept ({kept} bytes)");

        // 2. The next try asks only for the rest, with progress events, and the whole file matches its checksum.
        let events = Mutex::new(Vec::new());
        let r = install(&req, &|a, b| events.lock().unwrap().push((a, b))).unwrap();
        assert_eq!(r["downloaded"], true);
        assert_eq!(fs::read(&dest).unwrap(), data);
        assert!(check_pinned(&dest).is_ok(), "pinned after the checksum matched");
        assert_eq!(*ranges.lock().unwrap(), vec![None, Some(kept)], "the second request is a Range request from the kept bytes");
        let events = events.lock().unwrap();
        assert_eq!(events.first().unwrap().0, kept, "progress starts from the kept bytes");
        assert_eq!(*events.last().unwrap(), (data.len() as u64, data.len() as u64));

        // 3. A stop that arrives after a file is done doesn't stop its next download.
        cancel(&dest);
        fs::remove_file(&dest).unwrap();
        let mut fresh = req;
        fresh.url = url;
        assert_eq!(install(&fresh, &|_, _| {}).unwrap()["downloaded"], true, "a stale stop was dropped");
    }

    #[test]
    fn only_safe_addresses_and_model_folders() {
        assert!(allowed("https://updates.climbos.app/models/e5/abc/model.onnx").is_ok());
        assert!(allowed("http://127.0.0.1:8080/x").is_ok());
        assert!(allowed("http://example.com/x").is_err());
        assert!(allowed("ftp://example.com/x").is_err());
        assert!(remove(Path::new("/Users/someone/Documents")).is_err());
        let d = temp("rm");
        let m = d.join("models/e5-small");
        fs::create_dir_all(&m).unwrap();
        fs::write(m.join("a"), b"1234").unwrap();
        assert_eq!(remove(&m).unwrap()["freed"], 4);
        assert!(!m.exists());
    }
}
