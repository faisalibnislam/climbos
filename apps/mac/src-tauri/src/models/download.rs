//! Model downloads: streamed into `<dest>.part` (resumed where an earlier try
//! stopped), checked against the manifest's size and SHA-256, then moved into
//! place. Progress is reported as it goes. Only https (and http on this
//! computer, for tests) or a `file://` folder (the CLIMBOS_MODELS_URL override).

use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

static CANCELLED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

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

/// Whether `path` already holds exactly this file.
pub fn verified(path: &Path, size: u64, sha256: &str) -> bool {
    if fs::metadata(path).map(|m| m.len()).ok() != Some(size) {
        return false;
    }
    let mut h = Sha256::new();
    hash_file(path, &mut h).is_ok() && hex(&h.finalize()) == sha256.to_ascii_lowercase()
}

/// Downloads one file; `progress(received, total)` is called about four times a second.
pub fn install(req: &Request, progress: &dyn Fn(u64, u64)) -> Result<Value, String> {
    allowed(&req.url)?;
    if req.sha256.len() != 64 || !req.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("The model's checksum in the manifest isn't a SHA-256.".into());
    }
    if verified(&req.dest, req.size, &req.sha256) {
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
