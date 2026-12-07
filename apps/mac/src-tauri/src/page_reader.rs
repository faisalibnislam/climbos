//! The page reader: renders a JavaScript-built page in a hidden app window and
//! hands its HTML back to the engine (src/engine/page-reader.ts). It replaces
//! playwright-core driving the user's Google Chrome
//! (docs/mac-architecture-plan.md stage 1).
//!
//! Each render gets its own hidden, off-screen window with a throwaway data
//! store (`incognito`: WKWebsiteDataStore.nonPersistent on macOS, an InPrivate
//! profile with WebView2 on Windows), so no cookies or storage outlive it. Only
//! public http(s) addresses may load (the page and its frames), downloads and
//! pop-ups are refused, at most `MAX_AT_ONCE` pages load at a time, and every
//! window is destroyed by a hard deadline. The windows get no IPC: capabilities
//! name only the "main" window, and Tauri refuses app commands from remote pages.
//!
//! Requests the page itself makes (scripts, fetch, images…) are filtered too, on
//! macOS with a WKContentRuleList (`block_requests` below): nothing to
//! localhost, private or link-local addresses, and no images, fonts or media,
//! as the old headless-Chrome path did. Windows path (stage 6): WebView2's
//! `AddWebResourceRequestedFilter("*", ALL)` plus a `WebResourceRequested`
//! handler that answers those requests with an empty 403, through
//! `with_webview` → `controller()`.
//!
//! Everything else is cross-platform Tauri API (eval_with_callback, incognito,
//! on_navigation, on_new_window, on_download), so Windows (WebView2) takes the
//! same path; only the off-screen position may need a second look there.

use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindowBuilder};

/// Pages rendering at once (the engine caps its own requests the same way).
const MAX_AT_ONCE: usize = 3;
/// Default wait for the page to settle.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);
/// Hard limit on any one render, however long the caller allows.
const MAX_TIMEOUT: Duration = Duration::from_secs(60);
/// Grace after the settle timeout for reading the HTML and closing the window.
const GRACE: Duration = Duration::from_secs(5);
/// The network counts as idle after this long without a request starting or finishing…
const QUIET_MS: f64 = 500.0;
/// …and not before this long after the load event (late scripts kick off their own requests).
const AFTER_LOAD_MS: f64 = 750.0;
const POLL: Duration = Duration::from_millis(200);
/// WebKit content-blocker rules for the page's own requests (macOS). Its regex has no `|`, so one rule per range.
/// Private hostnames are also refused by DNS in the engine; these catch addresses written as numbers.
#[cfg(target_os = "macos")]
const BLOCK_RULES: &str = r#"[
  {"trigger":{"url-filter":"^[a-z]+://localhost[:/]"},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://[a-z0-9.-]+\\.localhost[:/]"},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://[a-z0-9.-]+\\.local[:/]"},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://\\["},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://0\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://10\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://127\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://169\\.254\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://172\\.1[6-9]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://172\\.2[0-9]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://172\\.3[01]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://192\\.168\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://100\\.6[4-9]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://100\\.[7-9][0-9]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://100\\.1[01][0-9]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":"^[a-z]+://100\\.12[0-7]\\."},"action":{"type":"block"}},
  {"trigger":{"url-filter":".*","resource-type":["image","media","font"]},"action":{"type":"block"}}
]"#;

/// Larger pages are refused rather than sent through the engine's pipe.
const MAX_HTML_BYTES: usize = 16 * 1024 * 1024;
/// The engine's own name for itself, as in packages/leads/src/http.ts (BOT_USER_AGENT).
const DEFAULT_USER_AGENT: &str = "ClimbosBot/1.0 (+https://climbos.app/bot)";

/// Runs at document start in the page's main frame: counts fetch/XHR in flight and
/// notes when any request last started or finished. Read by `STATE_JS`.
const TRACKER_JS: &str = r#"(() => {
  if (window.__climbosReader) return;
  const stringify = JSON.stringify, now = () => performance.now();
  let inflight = 0, last = now(), loadedAt = -1;
  const bump = () => { last = now(); };
  addEventListener("load", () => { loadedAt = now(); bump(); }, { once: true });
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function (...args) {
      inflight++; bump();
      let p;
      try { p = nativeFetch.apply(this, args); } catch (e) { inflight--; bump(); throw e; }
      return p.finally(() => { inflight--; bump(); });
    };
  }
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    inflight++; bump();
    this.addEventListener("loadend", () => { inflight--; bump(); }, { once: true });
    try { return send.apply(this, args); } catch (e) { inflight--; bump(); throw e; }
  };
  try { new PerformanceObserver((list) => { if (list.getEntries().length) bump(); }).observe({ type: "resource", buffered: true }); } catch (e) {}
  Object.defineProperty(window, "__climbosReader", {
    value: () => stringify({ ready: document.readyState, inflight: Math.max(0, inflight), quiet: now() - last, sinceLoad: loadedAt < 0 ? -1 : now() - loadedAt, href: location.href }),
    configurable: false, writable: false, enumerable: false,
  });
})();"#;

/// Always evaluates to a primitive string (pages can't change what `typeof` does), so the
/// webview's result conversion never sees an unexpected type.
const STATE_JS: &str = r#"(() => { try { const r = window.__climbosReader; const v = typeof r === "function" ? r() : ""; return typeof v === "string" ? v : ""; } catch (e) { return ""; } })()"#;
const HTML_JS: &str = r#"(() => { try { const h = document.documentElement ? document.documentElement.outerHTML : ""; return typeof h === "string" ? h : ""; } catch (e) { return ""; } })()"#;
const URL_JS: &str = r#"(() => { try { const u = document.URL; return typeof u === "string" ? u : ""; } catch (e) { return ""; } })()"#;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static SLOTS: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// One render slot, given back when dropped (also on early returns and panics).
struct Slot;

impl Slot {
    fn take(until: Instant) -> Option<Slot> {
        let (lock, cv) = &SLOTS;
        let mut busy = lock.lock().unwrap_or_else(|e| e.into_inner());
        while *busy >= MAX_AT_ONCE {
            let left = until.checked_duration_since(Instant::now())?;
            busy = cv.wait_timeout(busy, left).unwrap_or_else(|e| e.into_inner()).0;
        }
        *busy += 1;
        Some(Slot)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let (lock, cv) = &SLOTS;
        let mut busy = lock.lock().unwrap_or_else(|e| e.into_inner());
        *busy = busy.saturating_sub(1);
        cv.notify_one();
    }
}

/// The window, destroyed when dropped, whatever path the render took.
struct ReaderWindow(tauri::WebviewWindow);

impl Drop for ReaderWindow {
    fn drop(&mut self) {
        let _ = self.0.destroy();
    }
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_v4(v4);
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00 // unique local
                || (first & 0xffc0) == 0xfe80) // link local
        }
    }
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let [a, b, ..] = v4.octets();
    !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_multicast()
        || v4.is_documentation()
        || a == 0
        || (a == 100 && (64..128).contains(&b)) // carrier-grade NAT
        || a >= 240)
}

/// Whether the page or one of its frames may go to `url`: public http(s) only, judged by the
/// address as written (the engine checks DNS before and after). about:blank and about:srcdoc
/// frames stay allowed because they load nothing.
pub fn allowed_url(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => {}
        "about" => return matches!(url.path(), "blank" | "srcdoc"),
        _ => return false,
    }
    match url.host() {
        Some(url::Host::Ipv4(v4)) => is_public_v4(v4),
        Some(url::Host::Ipv6(v6)) => is_public_ip(IpAddr::V6(v6)),
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            // climbOS never loads LinkedIn pages (G17), not even in the hidden reader.
            !crate::linkedin_guard::is_linkedin_host(&d) && !(d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local") || d.ends_with(".internal") || !d.contains('.'))
        }
        None => false,
    }
}

/// Evaluates a script that returns a string and waits for its answer, at most until `until`.
fn eval_string(window: &tauri::WebviewWindow, js: &str, until: Instant) -> Option<String> {
    let (tx, rx) = mpsc::channel::<String>();
    window
        .eval_with_callback(js, move |json| {
            let _ = tx.send(json);
        })
        .ok()?;
    let left = until.checked_duration_since(Instant::now())?;
    let json = rx.recv_timeout(left).ok()?;
    // The webview returns the result as JSON: a string literal here (or empty for undefined).
    serde_json::from_str::<String>(&json).ok()
}

#[derive(serde::Deserialize)]
struct PageState {
    ready: String,
    inflight: u32,
    quiet: f64,
    #[serde(rename = "sinceLoad")]
    since_load: f64,
    href: String,
}

/// Adds the request rules to this window's webview (macOS: a compiled WKContentRuleList, cached by WebKit under its
/// identifier). Waits until they're in place, so the page never loads unfiltered.
#[cfg(target_os = "macos")]
fn block_requests(window: &tauri::WebviewWindow, until: Instant) -> Result<(), String> {
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKWebView};

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    window
        .with_webview(move |webview| {
            let Some(mtm) = objc2::MainThreadMarker::new() else {
                let _ = tx.send(Err("not on the main thread".into()));
                return;
            };
            // SAFETY: on macOS `inner()` is the window's live WKWebView, and this closure runs on the main thread.
            let wk: &WKWebView = unsafe { &*(webview.inner() as *const WKWebView) };
            let controller = unsafe { wk.configuration().userContentController() };
            let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
                let _ = tx.send(Err("no content rule store".into()));
                return;
            };
            let handler = block2::RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
                // SAFETY: WebKit passes a valid list or a valid error, on the main thread.
                let outcome = match unsafe { list.as_ref() } {
                    Some(list) => {
                        unsafe { controller.addContentRuleList(list) };
                        Ok(())
                    }
                    None => Err(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "unknown error".into())),
                };
                let _ = tx.send(outcome);
            });
            unsafe {
                store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                    Some(&NSString::from_str("app.climbos.page-reader.v1")),
                    Some(&NSString::from_str(BLOCK_RULES)),
                    Some(&handler),
                );
            }
        })
        .map_err(|e| e.to_string())?;
    let left = until.checked_duration_since(Instant::now()).unwrap_or_default();
    rx.recv_timeout(left).map_err(|_| "timed out".to_string())?.map_err(|e| format!("The page reader's request rules didn't load: {e}"))
}

/// Windows and Linux: not yet (see the module notes); navigation rules and the engine's DNS checks still apply.
#[cfg(not(target_os = "macos"))]
fn block_requests(_window: &tauri::WebviewWindow, _until: Instant) -> Result<(), String> {
    Ok(())
}

fn page_state(window: &tauri::WebviewWindow, until: Instant) -> Option<PageState> {
    let s = eval_string(window, STATE_JS, until)?;
    serde_json::from_str(&s).ok()
}

/// Renders `params.url` (`{url, timeoutMs?, userAgent?}`) and returns `{html, url, timedOut}`.
/// Blocks the calling thread; lib.rs runs it on its own thread.
pub fn render(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let raw = params.get("url").and_then(Value::as_str).ok_or("No address to read.")?;
    let url = Url::parse(raw).map_err(|_| "That address can't be read.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || !allowed_url(&url) {
        return Err("Only public web addresses can be read.".into());
    }
    let settle = params
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .map(Duration::from_millis)
        .unwrap_or(DEFAULT_TIMEOUT)
        .clamp(Duration::from_secs(1), MAX_TIMEOUT);
    let user_agent = params.get("userAgent").and_then(Value::as_str).unwrap_or(DEFAULT_USER_AGENT).to_string();

    let started = Instant::now();
    // Waiting for a free slot counts against the same deadline.
    let settle_by = started + settle;
    let hard_deadline = settle_by + GRACE;
    let _slot = Slot::take(settle_by).ok_or("Too many pages are being read; try again shortly.")?;

    let label = format!("page-reader-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    // Opened on a blank page; the address loads once the request rules are in place.
    let blank = Url::parse("about:blank").expect("valid");
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank))
        .title("climbOS page reader")
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(1280.0, 900.0)
        // Off screen as well as hidden, in case anything ever shows it.
        .position(-32000.0, -32000.0)
        .incognito(true)
        .user_agent(&user_agent)
        .initialization_script(TRACKER_JS)
        .on_navigation(allowed_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()
        .map_err(|e| format!("Couldn't open the page reader: {e}"))?;
    let window = ReaderWindow(window);
    block_requests(&window.0, settle_by)?;
    window.0.navigate(url).map_err(|e| format!("Couldn't open the page: {e}"))?;

    // Wait for the network to go quiet after the load event, or the settle time.
    let mut last: Option<PageState> = None;
    let mut idle = false;
    while Instant::now() < settle_by {
        std::thread::sleep(POLL);
        if let Some(state) = page_state(&window.0, settle_by) {
            let on_page = state.href.starts_with("http://") || state.href.starts_with("https://");
            if on_page && state.ready == "complete" && state.inflight == 0 && state.quiet >= QUIET_MS && state.since_load >= AFTER_LOAD_MS {
                idle = true;
                last = Some(state);
                break;
            }
            if on_page {
                last = Some(state);
            }
        }
    }
    // Nothing of the page ever ran (it didn't load, or was refused).
    let Some(state) = last else {
        return Err("The page didn't load in time.".into());
    };
    if state.ready == "loading" {
        return Err("The page didn't finish loading in time.".into());
    }

    let html = eval_string(&window.0, HTML_JS, hard_deadline).filter(|h| !h.is_empty()).ok_or("The page couldn't be read.")?;
    if html.len() > MAX_HTML_BYTES {
        return Err("The page is too large to read.".into());
    }
    let final_url = eval_string(&window.0, URL_JS, hard_deadline).filter(|u| !u.is_empty()).unwrap_or(state.href);
    // Redirects stay on public addresses (the engine checks again with DNS).
    if Url::parse(&final_url).map(|u| !allowed_url(&u)).unwrap_or(true) {
        return Err("The page moved to an address that can't be read.".into());
    }
    drop(window);
    Ok(json!({ "html": html, "url": final_url, "timedOut": !idle, "ms": started.elapsed().as_millis() as u64 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(s: &str) -> bool {
        allowed_url(&Url::parse(s).unwrap())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn request_rules_are_valid_json() {
        let rules: Vec<Value> = serde_json::from_str(BLOCK_RULES).unwrap();
        assert!(rules.len() > 10);
    }

    #[test]
    fn only_public_web_addresses() {
        assert!(ok("https://example.com/"));
        assert!(ok("http://93.184.216.34/"));
        assert!(ok("about:blank"));
        assert!(ok("about:srcdoc"));
        for bad in [
            "file:///etc/passwd",
            "tauri://localhost/",
            "ipc://localhost/",
            "data:text/html,hi",
            "blob:https://example.com/x",
            "mailto:a@b.c",
            "about:config",
            "http://localhost:3000/",
            "http://app.localhost/",
            "http://printer.local/",
            "http://intranet/",
            "http://127.0.0.1:54321/",
            "http://10.0.0.1/",
            "http://172.16.5.4/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data",
            "http://100.64.0.1/",
            "http://0.0.0.0/",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
            "http://[::ffff:127.0.0.1]/",
        ] {
            assert!(!ok(bad), "{bad} should be refused");
        }
    }
}
