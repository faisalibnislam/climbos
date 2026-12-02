//! Share and drag-out (docs/native-rust-plan.md section 5, item 7d), after Folevi for Mac's Sharing.swift:
//!
//! - `Share.show {text?, url?, fileText?, path?, name?, rect}`: the Mac's Share menu under the page's button, for a
//!   record's text and web address, or a file: `fileText` (an export the page built, through the scheme when large) or
//!   `path` (a stored file's address in the app, read as the person signed in), shared from a temporary copy;
//! - `Share.dragFile {name, path?}` → `{token}`: while the mouse button is down on an export, it drags out of the window
//!   as a file. The file is written only where it's dropped (a file promise): from `path`, or from what the page sends
//!   with `Share.provide {token, fileText}` (the page builds the export while the drag goes on).

use std::collections::HashMap;
use std::ffi::{c_char, CStr};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::bridge::{self, BridgeError};
use super::{chrome, native};

/// Where a dragged file's bytes come from.
#[derive(Clone)]
enum Source {
    /// A stored file's address in the app.
    Path(String),
    /// What the page sends (None until it has).
    Page(Option<Vec<u8>>),
}

/// Drags waiting for their drop: token → (source, when).
static PROMISES: Mutex<Option<HashMap<String, (Source, Instant)>>> = Mutex::new(None);
static PROVIDED: std::sync::Condvar = std::sync::Condvar::new();
const PROMISE_TTL: Duration = Duration::from_secs(600);
/// How long a drop waits for the page to finish the file.
const WAIT_FOR_PAGE: Duration = Duration::from_secs(120);

pub fn install() {
    native::set_promise_writer(write_promised);
}

/// An address in the app that holds a file: an export or another stored file, read as the person signed in.
pub fn file_path_ok(path: &str) -> bool {
    super::safe_path(path) && (path.starts_with("/storage/v1/object/") || path.starts_with("/__climbos/"))
}

/// A file name that's safe to write: no folders, at most 120 characters, with an extension.
pub fn safe_name(name: &str) -> Option<String> {
    let cleaned: String = name.chars().map(|c| if c.is_alphanumeric() || " ._-()".contains(c) { c } else { '-' }).collect();
    let cleaned = cleaned.trim().trim_start_matches('.').chars().take(120).collect::<String>();
    (cleaned.contains('.') && !cleaned.ends_with('.') && !cleaned.is_empty()).then_some(cleaned)
}

fn fetch(app: &AppHandle, path: &str) -> Result<Vec<u8>, String> {
    match crate::app_scheme::internal(app, "GET", path, Vec::new())? {
        (200, body) => Ok(body),
        (status, _) => Err(format!("climbOS couldn't read that file ({status}).")),
    }
}

pub fn call(app: &AppHandle, label: &str, method: &str, o: &Value) -> Result<Value, BridgeError> {
    let window = app.get_webview_window(label).ok_or_else(|| BridgeError::io("That window has closed."))?;
    match method {
        "show" => {
            let rect = chrome::parse_rects(Some(&json!([o.get("rect").cloned().unwrap_or(Value::Null)])), 1).first().copied().unwrap_or([0.0, 0.0, 1.0, 1.0]);
            let text = Some(bridge::text(o, "text", 5000)).filter(|t| !t.trim().is_empty());
            let url = Some(bridge::text(o, "url", 2000)).filter(|u| u.starts_with("https://") || u.starts_with("http://") || u.starts_with("mailto:"));
            let mut file = None;
            let path = bridge::text(o, "path", 1000);
            let file_text = o.get("fileText").and_then(Value::as_str);
            if !path.is_empty() || file_text.is_some() {
                let name = safe_name(&bridge::text(o, "name", 200)).ok_or_else(|| BridgeError::invalid("That file needs a name."))?;
                let bytes = match file_text {
                    Some(t) => t.as_bytes().to_vec(),
                    None if file_path_ok(&path) => fetch(app, &path)?,
                    None => return Err(BridgeError::invalid("That file isn't one climbOS can share.")),
                };
                let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("share").join(format!("{}", std::process::id()));
                std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                let target: PathBuf = dir.join(name);
                std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
                file = Some(target.display().to_string());
            }
            if text.is_none() && url.is_none() && file.is_none() {
                return Err(BridgeError::invalid("There's nothing to share."));
            }
            let shown = native::share(&window, rect, text.as_deref(), url.as_deref(), file.as_deref());
            Ok(json!({ "shown": shown }))
        }
        "dragFile" => {
            let path = bridge::text(o, "path", 1000);
            let source = if path.is_empty() {
                Source::Page(None)
            } else if file_path_ok(&path) {
                Source::Path(path)
            } else {
                return Err(BridgeError::invalid("That file can't be dragged out."));
            };
            let name = safe_name(&bridge::text(o, "name", 200)).ok_or_else(|| BridgeError::invalid("That file needs a name."))?;
            static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
            let token = format!("d{}x{:x}", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed), now_nanos());
            {
                let mut g = PROMISES.lock().unwrap_or_else(|e| e.into_inner());
                let map = g.get_or_insert_with(HashMap::new);
                map.retain(|_, (_, at)| at.elapsed() < PROMISE_TTL);
                map.insert(token.clone(), (source, Instant::now()));
            }
            Ok(json!({ "started": native::drag_file(&window, &token, &name), "token": token }))
        }
        "provide" => {
            let token = bridge::text(o, "token", 80);
            let text = o.get("fileText").and_then(Value::as_str).ok_or_else(|| BridgeError::invalid("There's no file to give."))?;
            let mut g = PROMISES.lock().unwrap_or_else(|e| e.into_inner());
            match g.as_mut().and_then(|m| m.get_mut(&token)) {
                Some((Source::Page(slot), _)) => {
                    *slot = Some(text.as_bytes().to_vec());
                    PROVIDED.notify_all();
                    Ok(json!({}))
                }
                _ => Err(BridgeError::invalid("That drag has ended.")),
            }
        }
        other => Err(BridgeError::unavailable(&format!("Share.{other}"))),
    }
}

fn now_nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

/// Writes a dropped file (Swift asks on its own queue, off the main thread).
extern "C" fn write_promised(token: *const c_char, dest: *const c_char) -> bool {
    if token.is_null() || dest.is_null() {
        return false;
    }
    // SAFETY: Swift passes two NUL-terminated strings that live for this call.
    let (token, dest) = unsafe { (CStr::from_ptr(token).to_string_lossy().into_owned(), CStr::from_ptr(dest).to_string_lossy().into_owned()) };
    let bytes = match take_when_ready(&token, WAIT_FOR_PAGE) {
        Some(Source::Path(path)) => {
            let Some(app) = super::app() else { return false };
            fetch(app, &path)
        }
        Some(Source::Page(Some(bytes))) => Ok(bytes),
        _ => Err("The file wasn't ready in time.".to_string()),
    };
    match bytes {
        Ok(bytes) => std::fs::write(&dest, bytes).is_ok(),
        Err(e) => {
            eprintln!("Drag out: {e}");
            false
        }
    }
}

/// Takes a drag's source, waiting up to `wait` for the page to send its file.
fn take_when_ready(token: &str, wait: Duration) -> Option<Source> {
    let deadline = Instant::now() + wait;
    let mut g = PROMISES.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        let ready = match g.as_ref().and_then(|m| m.get(token)) {
            None => return None,
            Some((Source::Page(None), _)) => false,
            Some(_) => true,
        };
        if ready {
            return g.as_mut().and_then(|m| m.remove(token)).map(|(s, _)| s);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            g.as_mut().and_then(|m| m.remove(token));
            return None;
        }
        g = PROVIDED.wait_timeout(g, left).unwrap_or_else(|e| e.into_inner()).0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_own_files_go_out() {
        assert!(file_path_ok("/storage/v1/object/exports/acme/leads.csv"));
        assert!(file_path_ok("/__climbos/export/123.csv"));
        assert!(!file_path_ok("/app/acme/leads"));
        assert!(!file_path_ok("//evil.example/x.csv"));
        assert!(!file_path_ok("https://evil.example/x.csv"));
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(safe_name("Leads 2026-12-02.csv").as_deref(), Some("Leads 2026-12-02.csv"));
        assert_eq!(safe_name("../../etc/passwd.csv").as_deref(), Some("-..-etc-passwd.csv"));
        assert_eq!(safe_name("no extension"), None);
        assert_eq!(safe_name(".hidden"), None);
        assert_eq!(safe_name(&format!("{}.csv", "a".repeat(300))).map(|n| n.len()), None);
    }

    #[test]
    fn a_drop_waits_for_the_page_to_finish_the_file() {
        {
            let mut g = PROMISES.lock().unwrap();
            let map = g.get_or_insert_with(HashMap::new);
            map.insert("t-wait".into(), (Source::Page(None), Instant::now()));
            map.insert("t-gone".into(), (Source::Page(None), Instant::now()));
        }
        let waiter = std::thread::spawn(|| take_when_ready("t-wait", Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(50));
        {
            let mut g = PROMISES.lock().unwrap();
            if let Some((Source::Page(slot), _)) = g.as_mut().unwrap().get_mut("t-wait") {
                *slot = Some(b"a,b\n".to_vec());
            }
            PROVIDED.notify_all();
        }
        assert!(matches!(waiter.join().unwrap(), Some(Source::Page(Some(b))) if b == b"a,b\n"));
        // Nothing came: the drop gives up (and the token is gone).
        assert!(take_when_ready("t-gone", Duration::from_millis(20)).is_none());
        assert!(take_when_ready("t-gone", Duration::from_millis(20)).is_none());
    }
}
