//! The one bridge between the interface and the app (docs/native-rust-plan.md section 5, item 6), after Folevi for
//! Mac's mac-bridge.js and MessageRouter.swift.
//!
//! The page's client (apps/web/src/lib/desktop/bridge.ts) sends `{plugin, method, options}` with the `desktop_call`
//! command and gets a promise of the answer:
//!
//! - `{ok: true, value}`: the answer;
//! - `{ok: true, bodyId}`: an answer over [`LIMIT`], kept for one `GET climbos://localhost/__climbos/bridge/<id>`;
//! - `{ok: false, error: {code, message}}`: a refusal or a failure, in words a person can read.
//!
//! Options over [`LIMIT`] go the same way the other direction: the page POSTs them to `/__climbos/bridge/<id>` first
//! and sends `{plugin, method, bodyId}`. Events from the app reach the page through `window.__climbosDesktopEmit`
//! (see [`emit`]); what the app offers is listed at startup ([`capabilities`], in the page's boot object).
//!
//! Only the app's own interface may call: the main window or the quick-add panel, while it shows `climbos://localhost`
//! in its main frame (an `Origin` other than that is refused, and the scheme sends `X-Frame-Options: DENY`, so no
//! climbOS page can be framed). In Phase 2 and 3 the same contract reaches Rust code that replaces the Node engine:
//! a plugin the shell doesn't answer itself goes to the engine as `desktop.call` (see `desktop::route`).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// Options or answers bigger than this travel through the scheme instead of the message.
pub const LIMIT: usize = 256 * 1024;
/// The most a body may be (a large export dragged out goes by its path, not its bytes).
pub const BODY_MAX: usize = 64 * 1024 * 1024;
/// Bodies nobody fetched are dropped after this.
const BODY_TTL: Duration = Duration::from_secs(60);
/// Windows that show the interface and may use the bridge.
pub const WINDOWS: [&str; 2] = ["main", "quick-add"];

/// A refusal or failure the page reads as `{code, message}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeError {
    pub code: &'static str,
    pub message: String,
}

impl BridgeError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_argument", message)
    }
    pub fn unavailable(what: &str) -> Self {
        Self::new("unavailable", format!("{what} isn't in this build of climbOS for Mac."))
    }
    pub fn io(message: impl Into<String>) -> Self {
        Self::new("io", message)
    }
}

impl From<String> for BridgeError {
    fn from(message: String) -> Self {
        Self::io(message)
    }
}

/// A call the app may answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub plugin: String,
    pub method: String,
    pub options: Value,
}

/// Why a call was refused before anything ran.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    NotAllowed,
    Malformed,
    MissingBody,
}

impl Refusal {
    pub fn error(&self) -> BridgeError {
        match self {
            Refusal::NotAllowed => BridgeError::new("not_allowed", "Only climbOS's own window may ask that."),
            Refusal::Malformed => BridgeError::invalid("climbOS couldn't read that call."),
            Refusal::MissingBody => BridgeError::invalid("That call's body went missing."),
        }
    }
}

/// Who is asking: the window's label, the address it shows and the request's `Origin` header (when it has one).
pub struct Caller<'a> {
    pub label: &'a str,
    pub scheme: &'a str,
    pub host: Option<&'a str>,
    pub origin: Option<&'a str>,
}

/// Whether `caller` is the interface on `climbos://localhost`, in a window that shows it.
pub fn allowed(caller: &Caller) -> bool {
    WINDOWS.contains(&caller.label)
        && caller.scheme == "climbos"
        && caller.host == Some("localhost")
        && caller.origin.is_none_or(|o| o == "climbos://localhost")
}

fn name_ok(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.as_bytes()[0].is_ascii_alphabetic() && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Checks who asks and what (pure, tested below): a well-formed `{plugin, method, options | bodyId}` from the interface.
pub fn accept(caller: &Caller, body: &Value, bodies: &Bodies) -> Result<Call, Refusal> {
    if !allowed(caller) {
        return Err(Refusal::NotAllowed);
    }
    let plugin = body.get("plugin").and_then(Value::as_str).filter(|p| name_ok(p, 40)).ok_or(Refusal::Malformed)?;
    let method = body.get("method").and_then(Value::as_str).filter(|m| name_ok(m, 80)).ok_or(Refusal::Malformed)?;
    let options = match body.get("bodyId") {
        Some(id) => {
            let id = id.as_str().ok_or(Refusal::Malformed)?;
            let raw = bodies.take(Kind::Call, id).ok_or(Refusal::MissingBody)?;
            serde_json::from_slice::<Value>(&raw).map_err(|_| Refusal::Malformed)?
        }
        None => body.get("options").cloned().unwrap_or_else(|| json!({})),
    };
    if !options.is_object() {
        return Err(Refusal::Malformed);
    }
    Ok(Call { plugin: plugin.to_string(), method: method.to_string(), options })
}

/// The reply for an answer: inline when small, else kept for one GET.
pub fn envelope(result: Result<Value, BridgeError>, bodies: &Bodies) -> Value {
    match result {
        Ok(value) => {
            let text = value.to_string();
            if text.len() > LIMIT {
                match bodies.put(Kind::Reply, text.into_bytes()) {
                    Some(id) => json!({ "ok": true, "bodyId": id }),
                    None => json!({ "ok": false, "error": { "code": "io", "message": "That answer is too large." } }),
                }
            } else {
                json!({ "ok": true, "value": value })
            }
        }
        Err(e) => json!({ "ok": false, "error": { "code": e.code, "message": e.message } }),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// Options the page POSTed before its call.
    Call,
    /// An answer waiting for the page's GET.
    Reply,
}

type Store = HashMap<(Kind, String), (Vec<u8>, Instant)>;

/// Large bodies in flight, each read once.
#[derive(Default)]
pub struct Bodies {
    inner: Mutex<Store>,
}

impl Bodies {
    fn prune(map: &mut Store) {
        map.retain(|_, (_, at)| at.elapsed() < BODY_TTL);
    }

    /// Keeps `data` under a new id (None when too large).
    pub fn put(&self, kind: Kind, data: Vec<u8>) -> Option<String> {
        if data.len() > BODY_MAX {
            return None;
        }
        let id = new_id();
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::prune(&mut map);
        map.insert((kind, id.clone()), (data, Instant::now()));
        Some(id)
    }

    /// Keeps `data` under the page's own id (a POSTed call body). False when the id or size isn't acceptable.
    pub fn put_as(&self, kind: Kind, id: &str, data: Vec<u8>) -> bool {
        if !id_ok(id) || data.len() > BODY_MAX {
            return false;
        }
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::prune(&mut map);
        map.insert((kind, id.to_string()), (data, Instant::now()));
        true
    }

    pub fn take(&self, kind: Kind, id: &str) -> Option<Vec<u8>> {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::prune(&mut map);
        map.remove(&(kind, id.to_string())).map(|(d, _)| d)
    }
}

/// Body ids: 8 to 64 letters, digits, `-` or `_`.
pub fn id_ok(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("r{}x{:x}", N.fetch_add(1, Ordering::Relaxed), t)
}

/// `/__climbos/bridge/<id>`: POST keeps a call's options, GET hands back a large answer (once).
pub fn scheme(bodies: &Bodies, method: &str, path: &str, body: &[u8]) -> (u16, Vec<u8>) {
    let Some(id) = path.strip_prefix("/__climbos/bridge/").filter(|id| id_ok(id)) else {
        return (404, br#"{"message":"No such body."}"#.to_vec());
    };
    match method {
        "POST" | "PUT" => {
            if bodies.put_as(Kind::Call, id, body.to_vec()) {
                (204, Vec::new())
            } else {
                (413, br#"{"message":"That is too large."}"#.to_vec())
            }
        }
        "GET" => match bodies.take(Kind::Reply, id) {
            Some(data) => (200, data),
            None => (404, br#"{"message":"That answer has gone."}"#.to_vec()),
        },
        _ => (405, br#"{"message":"Not allowed."}"#.to_vec()),
    }
}

/// The optional features this build offers, listed in the page's boot object at startup.
pub fn capabilities() -> Vec<&'static str> {
    let mut list = vec!["menu", "theme", "notifications"];
    if cfg!(target_os = "macos") {
        list.extend(["windowButtons", "dragRegions", "tray", "quickAdd", "share", "dragOut", "notificationActions"]);
    }
    list
}

/// The script run at document start in every web view of the app; it acts only on the interface's main frame:
/// `<html data-desktop="mac">` before the first paint, the boot object, and a queue for events that arrive before the
/// page's client has loaded.
pub fn init_script(version: &str) -> String {
    let boot = json!({ "platform": if cfg!(target_os = "macos") { "mac" } else { "windows" }, "version": version, "capabilities": capabilities() });
    format!(
        r#"(function(){{try{{if(location.protocol!=="climbos:"||window.top!==window)return;var r=document.documentElement;var b={boot};var m=window.__TAURI_INTERNALS__&&window.__TAURI_INTERNALS__.metadata;var w=m&&m.currentWindow&&m.currentWindow.label;b.window=w||"main";if(r){{r.setAttribute("data-desktop",b.platform);if(w==="quick-add")r.setAttribute("data-mac-panel","quick-add");}}Object.defineProperty(window,"__CLIMBOS_DESKTOP__",{{value:Object.freeze(b)}});var q=[];window.__climbosDesktopQueue=q;window.__climbosDesktopEmit=function(p,e,d){{q.push([p,e,d]);}};}}catch(e){{}}}})();"#
    )
}

/// JavaScript that hands an event to the page (its client replaces the queue with its own listener).
pub fn emit_script(plugin: &str, event: &str, data: &Value) -> String {
    format!("window.__climbosDesktopEmit&&window.__climbosDesktopEmit({},{},{})", json!(plugin), json!(event), data)
}

/// A string option, trimmed to `max` characters.
pub fn text(options: &Value, key: &str, max: usize) -> String {
    options.get(key).and_then(Value::as_str).unwrap_or("").chars().take(max).collect()
}

/// A number option that is finite.
pub fn number(options: &Value, key: &str) -> Option<f64> {
    options.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn main_window() -> Caller<'static> {
        Caller { label: "main", scheme: "climbos", host: Some("localhost"), origin: Some("climbos://localhost") }
    }

    #[test]
    fn only_the_interface_may_call() {
        let bodies = Bodies::default();
        let call = json!({ "plugin": "Window", "method": "setTheme", "options": { "theme": "dark" } });
        assert!(accept(&main_window(), &call, &bodies).is_ok());
        let panel = Caller { label: "quick-add", ..main_window() };
        assert!(accept(&panel, &call, &bodies).is_ok());
        // The background window, a page reader, the launch page and other sites are refused.
        for (label, scheme, host, origin) in [
            ("background", "climbos", Some("localhost"), None),
            ("reader-1", "https", Some("example.com"), None),
            ("main", "tauri", Some("localhost"), None),
            ("main", "https", Some("evil.example"), Some("https://evil.example")),
            ("main", "climbos", Some("other"), None),
            // An iframe of another site inside the interface: its own Origin.
            ("main", "climbos", Some("localhost"), Some("https://evil.example")),
        ] {
            let c = Caller { label, scheme, host, origin };
            assert_eq!(accept(&c, &call, &bodies), Err(Refusal::NotAllowed), "{label} {scheme}");
        }
        // No Origin header (some IPC paths have none): the window and its address still decide.
        let no_origin = Caller { origin: None, ..main_window() };
        assert!(accept(&no_origin, &call, &bodies).is_ok());
    }

    #[test]
    fn calls_must_be_well_formed() {
        let bodies = Bodies::default();
        for bad in [
            json!({ "method": "x" }),
            json!({ "plugin": "Window" }),
            json!({ "plugin": "Win dow", "method": "x" }),
            json!({ "plugin": "Window", "method": "set.theme" }),
            json!({ "plugin": "1Window", "method": "x" }),
            json!({ "plugin": "Window", "method": "x", "options": [1, 2] }),
            json!({ "plugin": "W".repeat(41), "method": "x" }),
            json!("Window.setTheme"),
        ] {
            assert_eq!(accept(&main_window(), &bad, &bodies), Err(Refusal::Malformed), "{bad}");
        }
        let ok = accept(&main_window(), &json!({ "plugin": "Host", "method": "hello" }), &bodies).unwrap();
        assert_eq!(ok.options, json!({}));
    }

    #[test]
    fn large_options_come_through_the_scheme_once() {
        let bodies = Bodies::default();
        let big = json!({ "text": "x".repeat(LIMIT + 10) }).to_string();
        assert_eq!(scheme(&bodies, "POST", "/__climbos/bridge/c1abcdefgh", big.as_bytes()).0, 204);
        let call = json!({ "plugin": "Share", "method": "show", "bodyId": "c1abcdefgh" });
        let got = accept(&main_window(), &call, &bodies).unwrap();
        assert_eq!(got.options["text"].as_str().unwrap().len(), LIMIT + 10);
        // Read once: a second call with the same id finds nothing.
        assert_eq!(accept(&main_window(), &call, &bodies), Err(Refusal::MissingBody));
        // Ids are checked; other methods are refused.
        assert_eq!(scheme(&bodies, "POST", "/__climbos/bridge/../../etc", b"{}").0, 404);
        assert_eq!(scheme(&bodies, "POST", "/__climbos/bridge/short", b"{}").0, 404);
        assert_eq!(scheme(&bodies, "DELETE", "/__climbos/bridge/c1abcdefgh", b"").0, 405);
    }

    #[test]
    fn large_answers_wait_for_one_get() {
        let bodies = Bodies::default();
        let small = envelope(Ok(json!({ "a": 1 })), &bodies);
        assert_eq!(small, json!({ "ok": true, "value": { "a": 1 } }));
        let big = envelope(Ok(json!({ "rows": "y".repeat(LIMIT) })), &bodies);
        let id = big["bodyId"].as_str().unwrap().to_string();
        let (status, data) = scheme(&bodies, "GET", &format!("/__climbos/bridge/{id}"), b"");
        assert_eq!(status, 200);
        assert_eq!(serde_json::from_slice::<Value>(&data).unwrap()["rows"].as_str().unwrap().len(), LIMIT);
        assert_eq!(scheme(&bodies, "GET", &format!("/__climbos/bridge/{id}"), b"").0, 404);
        let err = envelope(Err(BridgeError::invalid("No.")), &bodies);
        assert_eq!(err, json!({ "ok": false, "error": { "code": "invalid_argument", "message": "No." } }));
    }

    #[test]
    fn the_boot_script_lists_what_the_app_offers_and_acts_only_on_the_interface() {
        let s = init_script("1.5.0");
        assert!(s.contains(r#"location.protocol!=="climbos:""#));
        assert!(s.contains("window.top!==window"));
        assert!(s.contains(r#""version":"1.5.0""#));
        assert!(s.contains("data-desktop"));
        for c in capabilities() {
            assert!(s.contains(c), "{c}");
        }
        assert_eq!(emit_script("Menu", "command", &json!({ "id": "go.leads" })), r#"window.__climbosDesktopEmit&&window.__climbosDesktopEmit("Menu","command",{"id":"go.leads"})"#);
    }
}
