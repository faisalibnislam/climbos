//! Local Supabase Storage (storage-core.ts and src/window/storage.ts): objects under `<data>/storage/<bucket>/<path>`
//! with their type in a `.__meta` file beside them (the files background.rs's storage_* commands keep), and signed
//! links (HMAC-SHA-256 over kind, object and expiry, the tokens the TypeScript side has always made).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::hmac;

use super::auth::{b64url, from_b64};
use super::json::{number_to_string, Js};

/// Why a storage call failed. `Shell` errors came from the shell in the window (a string, not an Error), which the
/// TypeScript gateway answered without a message; `Msg` errors carry one.
#[derive(Debug)]
pub enum StoreError {
    Msg { status: u16, message: String },
    Shell,
}

impl StoreError {
    fn msg(m: impl Into<String>) -> Self {
        StoreError::Msg { status: 400, message: m.into() }
    }
}

pub struct ObjectStore {
    root: PathBuf,
    key: hmac::Key,
}

/// Bucket and path checks every store applies: no way out of the bucket's folder (storage-core.ts checkObjectPath).
pub fn check_object_path(bucket: &str, path: &str) -> Result<(), StoreError> {
    let parts: Vec<&str> = path.split(['\\', '/']).filter(|p| !p.is_empty()).collect();
    if bucket.is_empty() || bucket.contains(['\\', '/']) || bucket == "." || bucket == ".." || parts.is_empty() || parts.iter().any(|p| *p == ".." || *p == ".") || path.contains('\0') {
        return Err(StoreError::msg("Invalid object path"));
    }
    Ok(())
}

fn meta_path(p: &Path) -> PathBuf {
    let mut m = p.as_os_str().to_owned();
    m.push(".__meta");
    PathBuf::from(m)
}

fn iso(t: Option<SystemTime>) -> String {
    let ms = t.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
    iso_ms(ms)
}

/// `new Date(ms).toISOString()`.
pub fn iso_ms(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil from days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

impl ObjectStore {
    pub fn new(root: PathBuf, secret: &str) -> ObjectStore {
        ObjectStore { root, key: hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()) }
    }

    /// background.rs's storage_path: inside the storage folder, never a `.__meta` file.
    /// The error is the shell's message (the window passed it on only for uploads).
    fn file(&self, key: &str) -> Result<PathBuf, String> {
        if key.ends_with(".__meta") {
            return Err("Invalid object path".into());
        }
        inside_root(&self.root, key)
    }

    pub fn put(&self, bucket: &str, path: &str, data: &[u8], content_type: &str, upsert: bool) -> Result<String, StoreError> {
        check_object_path(bucket, path)?;
        let key = format!("{bucket}/{path}");
        let file = self.file(&key).map_err(StoreError::msg)?;
        if !upsert && file.exists() {
            return Err(StoreError::Msg { status: 409, message: "The resource already exists".into() });
        }
        let io = |e: std::io::Error| StoreError::msg(format!("Couldn't save the file: {e}"));
        if let Some(p) = file.parent() {
            fs::create_dir_all(p).map_err(io)?;
        }
        fs::write(&file, data).map_err(io)?;
        fs::write(meta_path(&file), Js::obj().with("contentType", Js::str(content_type)).stringify()).map_err(io)?;
        Ok(key)
    }

    /// The object's bytes and type, or None when it isn't there.
    pub fn get(&self, bucket: &str, path: &str) -> Result<Option<(Vec<u8>, String)>, StoreError> {
        check_object_path(bucket, path)?;
        let file = self.file(&format!("{bucket}/{path}")).map_err(|_| StoreError::Shell)?;
        let Ok(data) = fs::read(&file) else { return Ok(None) };
        let ty = fs::read_to_string(meta_path(&file))
            .ok()
            .and_then(|s| super::json::parse(&s).ok())
            .and_then(|v| v.get("contentType").and_then(Js::as_str).map(str::to_string))
            .unwrap_or_else(|| "application/octet-stream".into());
        Ok(Some((data, ty)))
    }

    pub fn list(&self, bucket: &str, prefix: &str) -> Result<Vec<Js>, StoreError> {
        let dir = self.file(&format!("{bucket}/{prefix}")).map_err(|_| StoreError::Shell)?;
        let Ok(rd) = fs::read_dir(&dir) else { return Ok(Vec::new()) };
        let mut out = Vec::new();
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.ends_with(".__meta") {
                continue;
            }
            let Ok(m) = e.metadata() else { continue };
            let mtime = m.modified().ok();
            let ctime = m.created().ok().filter(|t| t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() > 0).unwrap_or(false)).or(mtime);
            let item = Js::obj().with("name", Js::str(name.clone()));
            let item = if m.is_dir() {
                item.with("id", Js::str("")).with("updated_at", Js::Str(iso(mtime))).with("created_at", Js::Str(iso(ctime))).with("metadata", Js::Null)
            } else {
                let inner = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
                let ty = self.get(bucket, &inner).ok().flatten().map(|(_, t)| t).unwrap_or_else(|| "application/octet-stream".into());
                item.with("id", Js::Str(format!("{bucket}/{prefix}/{name}")))
                    .with("updated_at", Js::Str(iso(mtime)))
                    .with("created_at", Js::Str(iso(ctime)))
                    .with("metadata", Js::obj().with("size", Js::Num(m.len() as f64)).with("mimetype", Js::Str(ty)))
            };
            out.push(item);
        }
        Ok(out)
    }

    pub fn remove(&self, bucket: &str, paths: &[String]) -> Result<Vec<Js>, StoreError> {
        for p in paths {
            check_object_path(bucket, p)?;
        }
        let files = paths.iter().map(|p| self.file(&format!("{bucket}/{p}"))).collect::<Result<Vec<_>, _>>().map_err(|_| StoreError::Shell)?;
        for f in files {
            let _ = fs::remove_file(&f);
            let _ = fs::remove_file(meta_path(&f));
        }
        Ok(paths.iter().map(|p| Js::obj().with("name", Js::str(p.clone()))).collect())
    }

    fn mac(&self, kind: &str, bucket: &str, path: &str, exp: &str) -> hmac::Tag {
        hmac::sign(&self.key, format!("{kind}:{bucket}/{path}:{exp}").as_bytes())
    }

    /// A signed link token: `<expiry>.<HMAC>`.
    pub fn sign(&self, bucket: &str, path: &str, expires_in_s: f64, kind: &str) -> String {
        let exp = number_to_string((super::auth::now_s() as f64) + expires_in_s);
        format!("{exp}.{}", b64url(self.mac(kind, bucket, path, &exp).as_ref()))
    }

    pub fn check_signed(&self, bucket: &str, path: &str, token: &str, kind: &str) -> bool {
        let mut parts = token.split('.');
        let (exp_s, mac) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let exp = super::json::js_number(exp_s);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
        if mac.is_empty() || !exp.is_finite() || exp < now {
            return false;
        }
        let Some(given) = from_b64(mac) else { return false };
        hmac::verify(&self.key, format!("{kind}:{bucket}/{path}:{}", number_to_string(exp)).as_bytes(), &given).is_ok()
    }
}

/// A path inside `root` for a stored key, with no way out of it (no `..`, no absolute parts, no NUL).
fn inside_root(root: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, String> {
    let rel = rel.trim_start_matches('/');
    if rel.contains('\0') {
        return Err("Invalid path.".into());
    }
    let p = std::path::Path::new(rel);
    if p.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err(format!("Invalid path: {rel:?}"));
    }
    Ok(root.join(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_dates_like_to_iso_string() {
        assert_eq!(iso_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_ms(1_764_763_200_123), "2025-12-03T12:00:00.123Z");
        assert_eq!(iso_ms(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn keeps_objects_inside_their_bucket_and_signs_links() {
        let dir = std::env::temp_dir().join(format!("climbos-gw-store-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let s = ObjectStore::new(dir.clone(), "secret");
        assert_eq!(s.put("exports", "a/b.csv", b"x,y", "text/csv", false).unwrap(), "exports/a/b.csv");
        assert!(matches!(s.put("exports", "a/b.csv", b"x", "text/csv", false), Err(StoreError::Msg { status: 409, .. })));
        assert_eq!(s.get("exports", "a/b.csv").unwrap().unwrap(), (b"x,y".to_vec(), "text/csv".to_string()));
        assert!(s.get("exports", "nothing").unwrap().is_none());
        for (b, p) in [("exports", "../x"), ("..", "x"), ("a/b", "x"), ("exports", ""), ("exports", "a/./b")] {
            assert!(s.put(b, p, b"", "t", true).is_err(), "{b} {p}");
        }
        let listed = s.list("exports", "a").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].get("id").and_then(Js::as_str), Some("exports/a/b.csv"));
        assert_eq!(listed[0].get("metadata").and_then(|m| m.get("mimetype")).and_then(Js::as_str), Some("text/csv"));
        let top = s.list("exports", "").unwrap();
        assert!(top[0].get("metadata").unwrap().is_null());
        let t = s.sign("exports", "a/b.csv", 60.0, "read");
        assert!(s.check_signed("exports", "a/b.csv", &t, "read"));
        assert!(!s.check_signed("exports", "a/b.csv", &t, "upload"));
        assert!(!s.check_signed("exports", "a/c.csv", &t, "read"));
        assert!(!s.check_signed("exports", "a/b.csv", &s.sign("exports", "a/b.csv", -5.0, "read"), "read"));
        assert!(!ObjectStore::new(dir.clone(), "other").check_signed("exports", "a/b.csv", &t, "read"));
        s.remove("exports", &["a/b.csv".into()]).unwrap();
        assert!(s.get("exports", "a/b.csv").unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
