//! Google sign-in for the Mac app: the Rust side of apps/mac/src/engine/account/signin-core.ts and window/account.ts
//! (apps/auth/README.md, "Sign-in flow"):
//! 1. a loopback server on 127.0.0.1 at a random port;
//! 2. the browser opens `<auth>/google/start` with that port, a state and a PKCE challenge (base64url SHA-256 of a
//!    verifier only this Mac knows);
//! 3. after Google, the browser comes back to `/climbos/google?state&ticket` (or `&error=`), checked against the state;
//! 4. the ticket and verifier are redeemed for a session (POST /session/redeem), and the browser is answered with a
//!    page that says how it went.

use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{oneshot, Notify};

use super::service::{AuthService, Redeemed};
use super::AccountError;
use crate::sync::crypto;
use crate::sync::lan::{read_request, write_response_typed};

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub type OpenBrowser = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
pub type Progress = Arc<dyn Fn(&str) + Send + Sync>;

pub struct SignInOptions {
    pub service: Arc<AuthService>,
    pub device_id: String,
    pub device_name: String,
    pub open_browser: OpenBrowser,
    pub on_progress: Progress,
    /// Notified when the person chooses Cancel, or quits.
    pub cancel: Arc<Notify>,
    pub timeout: Duration,
}

/// A PKCE verifier (43 base64url characters from 32 random bytes) and its S256 challenge.
pub fn pkce() -> (String, String) {
    let verifier = crypto::to_base64_url(&crypto::random_bytes(32));
    let challenge = crypto::to_base64_url(&crypto::sha256(verifier.as_bytes()));
    (verifier, challenge)
}

/// A state value the service accepts (16–128 of [A-Za-z0-9_-]).
pub fn new_state() -> String {
    crypto::to_base64_url(&crypto::random_bytes(24))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The page the browser shows after Google: climbOS's own look, light and dark (signin-core.ts's answerPage).
pub fn answer_page(title: &str, text: &str) -> String {
    format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{} · climbOS</title>
<style>
:root{{color-scheme:light dark;--bg:#f2f2f0;--card:#fff;--line:rgb(22 24 21/.1);--fg:rgb(22 24 21/.92);--fg2:rgb(22 24 21/.64);--pine:#2f5d3a}}
@media (prefers-color-scheme:dark){{:root{{--bg:#161815;--card:#1e211d;--line:rgb(255 255 255/.1);--fg:rgb(255 255 255/.92);--fg2:rgb(255 255 255/.64);--pine:#8fbf8a}}}}
body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);font:14px/20px -apple-system,system-ui,"Inter",sans-serif;color:var(--fg)}}
.c{{width:min(360px,calc(100vw - 32px));box-sizing:border-box;padding:24px;border:1px solid var(--line);border-radius:12px;background:var(--card)}}
.b{{font-weight:600;font-size:12px;letter-spacing:.02em;color:var(--pine)}}
h1{{margin:8px 0 0;font-size:18px;line-height:24px;font-weight:600}}
p{{margin:4px 0 0;color:var(--fg2)}}
</style>
<div class="c"><div class="b">climbOS</div><h1>{}</h1><p>{}</p></div></html>"#,
        esc(title),
        esc(title),
        esc(text)
    )
}

struct Flow {
    state: String,
    verifier: String,
    handled: AtomicBool,
    done: Mutex<Option<oneshot::Sender<Result<Redeemed, AccountError>>>>,
}

impl Flow {
    fn settle(&self, r: Result<Redeemed, AccountError>) {
        if let Some(tx) = self.done.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(r);
        }
    }
}

fn google_error(code: &str) -> (&'static str, &'static str) {
    match code {
        "cancelled" => ("cancelled", "Sign-in was cancelled in the browser."),
        "unverified" => ("unverified", "Your Google account's email address isn't verified. Verify it with Google, then try again."),
        _ => ("google", "Google couldn't sign you in. Try again."),
    }
}

/// One request from the browser: (status, html).
fn on_request(flow: &Flow, opts: &SignInOptions, method: &str, path: &str) -> (u16, String) {
    let url = url::Url::parse(&format!("http://127.0.0.1{path}")).ok();
    let (pathname, q) = match &url {
        Some(u) => (u.path().to_string(), u.query_pairs().into_owned().collect::<std::collections::HashMap<String, String>>()),
        None => (String::new(), Default::default()),
    };
    if method != "GET" || pathname != "/climbos/google" {
        return (404, "Not found".into());
    }
    // Only the browser that left with our state may finish this sign-in.
    if q.get("state") != Some(&flow.state) {
        if !flow.handled.swap(true, Ordering::SeqCst) {
            flow.settle(Err(AccountError::SignIn { reason: "state".into(), message: "The browser came back from a different sign-in. Try again.".into() }));
        }
        return (400, answer_page("This sign-in doesn't match", "Go back to climbOS and choose Sign in with Google again."));
    }
    if flow.handled.swap(true, Ordering::SeqCst) {
        return (409, answer_page("This sign-in has already finished", "You can close this tab and go back to climbOS."));
    }
    let ticket = q.get("ticket").filter(|t| !t.is_empty());
    if q.contains_key("error") || ticket.is_none() {
        let (reason, message) = google_error(q.get("error").map(String::as_str).unwrap_or(""));
        flow.settle(Err(AccountError::SignIn { reason: reason.into(), message: message.into() }));
        return (200, answer_page(if reason == "cancelled" { "Sign-in cancelled" } else { "Sign-in didn't work" }, &format!("{message} You can go back to climbOS.")));
    }
    (opts.on_progress)("Checking your invite");
    let r = tauri::async_runtime::block_on(opts.service.redeem(ticket.map(String::as_str).unwrap_or(""), &flow.verifier, &opts.device_id, &opts.device_name));
    let page = match &r {
        Ok(Redeemed::Ok { .. }) => (200, answer_page("You're signed in", "You can go back to climbOS.")),
        Ok(Redeemed::NotInvited { email }) => (403, answer_page("You need an invite to sign in", &format!("Ask your climbOS admin to invite {email}."))),
        Ok(Redeemed::Expired) => (400, answer_page("This sign-in has expired", "Go back to climbOS and choose Sign in with Google again.")),
        Err(_) => (502, answer_page("climbOS couldn't finish signing you in", "Go back to climbOS and try again.")),
    };
    flow.settle(r);
    page
}

/// Runs one Google sign-in from start to finish: the service's answer (signed in, not invited, or expired), or why it
/// never got one (cancelled, timed out, wrong state, Google's error, offline).
pub async fn sign_in_with_google(opts: SignInOptions) -> Result<Redeemed, AccountError> {
    let (verifier, challenge) = pkce();
    let state = new_state();
    let (tx, rx) = oneshot::channel();
    let flow = Arc::new(Flow { state: state.clone(), verifier, handled: AtomicBool::new(false), done: Mutex::new(Some(tx)) });
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| AccountError::Other(format!("Couldn't start the sign-in listener: {e}")))?;
    let port = listener.local_addr().map_err(|e| AccountError::Other(e.to_string()))?.port();
    let stopped = Arc::new(AtomicBool::new(false));
    let opts = Arc::new(opts);
    {
        let (flow, opts, stopped) = (flow.clone(), opts.clone(), stopped.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let (flow, opts) = (flow.clone(), opts.clone());
                std::thread::spawn(move || {
                    let Some((method, path, _)) = read_request(&stream) else { return };
                    let (status, html) = on_request(&flow, &opts, &method, &path);
                    let ty = if status == 404 { "text/plain; charset=utf-8" } else { "text/html; charset=utf-8" };
                    write_response_typed(stream, status, ty, &html);
                });
            }
        });
    }
    let close = || {
        stopped.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().expect("an address"), Duration::from_millis(200));
    };
    let mut start = url::Url::parse(&format!("{}/google/start", opts.service.base_url)).map_err(|e| AccountError::Other(e.to_string()))?;
    start.query_pairs_mut().append_pair("port", &port.to_string()).append_pair("state", &state).append_pair("challenge", &challenge);
    (opts.on_progress)("Opening Google in your browser");
    if (opts.open_browser)(start.as_str()).is_err() {
        close();
        return Err(AccountError::SignIn { reason: "browser".into(), message: "climbOS couldn't open your browser. Check that a default browser is set, then try again.".into() });
    }
    (opts.on_progress)("Waiting for Google in your browser…");
    let out = tokio::select! {
        r = rx => r.unwrap_or_else(|_| Err(AccountError::SignIn { reason: "cancelled".into(), message: "Sign-in was cancelled.".into() })),
        _ = tokio::time::sleep(opts.timeout) => {
            flow.handled.store(true, Ordering::SeqCst);
            Err(AccountError::SignIn { reason: "timeout".into(), message: "Sign-in timed out after 5 minutes. Choose Sign in with Google to try again.".into() })
        }
        _ = opts.cancel.notified() => {
            flow.handled.store(true, Ordering::SeqCst);
            Err(AccountError::SignIn { reason: "cancelled".into(), message: "Sign-in was cancelled.".into() })
        }
    };
    // A moment for the answer page to go out, then stop listening.
    tokio::time::sleep(Duration::from_millis(200)).await;
    close();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// A sign-in service on 127.0.0.1 that redeems ticket "good" (never the real one).
    fn fake_service() -> String {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let Some((_, path, body)) = read_request(&s) else { continue };
                let b: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let answer = if path == "/session/redeem" && b["ticket"] == "good" && b["verifier"].as_str().is_some_and(|v| v.len() == 43) {
                    serde_json::json!({ "status": "ok", "session": "sess", "email": "me@example.com", "name": "Me", "role": "member", "team": null })
                } else {
                    serde_json::json!({ "status": "expired" })
                };
                write_response_typed(s, 200, "application/json", &answer.to_string());
            }
        });
        url
    }

    /// The browser: follows the start URL's port and state back to the loopback with `ticket`.
    fn browser(ticket: &'static str, seen: Arc<Mutex<String>>) -> OpenBrowser {
        Arc::new(move |url: &str| {
            let u = url::Url::parse(url).unwrap();
            let q: std::collections::HashMap<_, _> = u.query_pairs().into_owned().collect();
            *seen.lock().unwrap() = url.to_string();
            let (port, state) = (q["port"].clone(), q["state"].clone());
            std::thread::spawn(move || {
                let mut s = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
                write!(s, "GET /climbos/google?state={state}&ticket={ticket} HTTP/1.1\r\nhost: x\r\n\r\n").unwrap();
                let mut out = String::new();
                let _ = s.read_to_string(&mut out);
            });
            Ok(())
        })
    }

    fn opts(url: &str, ticket: &'static str, seen: Arc<Mutex<String>>) -> SignInOptions {
        SignInOptions { service: Arc::new(AuthService::new(url)), device_id: "aaaa000000000001".into(), device_name: "Mac".into(), open_browser: browser(ticket, seen), on_progress: Arc::new(|_| {}), cancel: Arc::new(Notify::new()), timeout: Duration::from_secs(10) }
    }

    #[test]
    fn signs_in_through_the_browser_with_pkce() {
        let url = fake_service();
        let seen = Arc::new(Mutex::new(String::new()));
        let r = tauri::async_runtime::block_on(sign_in_with_google(opts(&url, "good", seen.clone()))).unwrap();
        assert!(matches!(r, Redeemed::Ok { ref session, .. } if session == "sess"));
        let start = seen.lock().unwrap().clone();
        assert!(start.starts_with(&format!("{url}/google/start?port=")) && start.contains("&challenge="), "{start}");
        let r = tauri::async_runtime::block_on(sign_in_with_google(opts(&url, "stale", seen))).unwrap();
        assert_eq!(r, Redeemed::Expired);
    }

    #[test]
    fn cancel_and_timeout_end_the_wait() {
        let url = fake_service();
        let mut o = opts(&url, "good", Arc::new(Mutex::new(String::new())));
        o.open_browser = Arc::new(|_| Ok(()));
        o.timeout = Duration::from_millis(100);
        let e = tauri::async_runtime::block_on(sign_in_with_google(o)).unwrap_err();
        assert!(matches!(e, AccountError::SignIn { ref reason, .. } if reason == "timeout"));
        let mut o = opts(&url, "good", Arc::new(Mutex::new(String::new())));
        o.open_browser = Arc::new(|_| Err("no browser".into()));
        let e = tauri::async_runtime::block_on(sign_in_with_google(o)).unwrap_err();
        assert!(matches!(e, AccountError::SignIn { ref reason, .. } if reason == "browser"));
        assert!(answer_page("A <b>", "x").contains("A &lt;b&gt;"));
    }
}
