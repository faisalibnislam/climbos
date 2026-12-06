//! A self-hosted Reacher backend (packages/leads/src/reacher.ts): POST {base}/v1/check_email, the header secret,
//! and a client that waits for a server that sleeps when idle (longer first time limit, retries after 2, 5 and 10 s).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::Fut;
use crate::ejs;
use crate::tasks::http::{Http, HttpErrorKind, HttpRequest};
use crate::tasks::outreach::js;

#[derive(Debug, Clone, PartialEq)]
pub struct ReacherVerdict {
    pub email: String,
    /// safe, risky, invalid or unknown.
    pub reachable: String,
    /// valid, risky, invalid or unknown.
    pub status: String,
    pub catch_all: Option<bool>,
    pub disposable: Option<bool>,
    pub role: Option<bool>,
    pub deliverable: Option<bool>,
    pub mx_accepts_mail: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ReacherConfig {
    pub base_url: String,
    pub secret: Option<String>,
    pub from_email: Option<String>,
    pub hello_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReacherError {
    pub message: String,
    pub retryable: bool,
}

pub type ReacherFn = Arc<dyn Fn(String) -> Fut<Result<ReacherVerdict, String>> + Send + Sync>;

const SECRET_REFUSED: &str = "Reacher refused the request; check its secret (Admin › API keys, Reacher, or REACHER_SECRET).";

fn err(m: impl Into<String>, retryable: bool) -> ReacherError {
    ReacherError { message: m.into(), retryable }
}

/// Reacher's answer in climbOS's email status words: valid, catch_all (risky because the server accepts every
/// address), risky, invalid or unknown. Catch-alls are kept apart so a campaign can choose them (gap G18).
pub fn reacher_status(j: &Value) -> &'static str {
    match j["is_reachable"].as_str().unwrap_or("unknown") {
        "safe" => "valid",
        "risky" if j["smtp"]["is_catch_all"].as_bool() == Some(true) => "catch_all",
        "risky" => "risky",
        "invalid" => "invalid",
        _ => "unknown",
    }
}

pub async fn reacher_verify(http: &dyn Http, email: &str, cfg: &ReacherConfig, timeout_ms: u64) -> Result<ReacherVerdict, ReacherError> {
    let base = cfg.base_url.trim_end_matches('/').to_string();
    if !js::test(ejs!(r"^https?://"), &base) {
        return Err(err("Reacher's address must start with http:// or https://.", false));
    }
    let mut headers = vec![("content-type".to_string(), "application/json".to_string()), ("accept".to_string(), "application/json".to_string())];
    if let Some(s) = cfg.secret.as_ref().filter(|s| !s.is_empty()) {
        headers.push(("x-reacher-secret".into(), s.clone()));
    }
    let mut body = serde_json::Map::new();
    body.insert("to_email".into(), json!(js::trim(email)));
    if let Some(f) = cfg.from_email.as_ref().filter(|s| !s.is_empty()) {
        body.insert("from_email".into(), json!(f));
    }
    if let Some(h) = cfg.hello_name.as_ref().filter(|s| !s.is_empty()) {
        body.insert("hello_name".into(), json!(h));
    }
    let req = HttpRequest { method: "POST".into(), url: format!("{base}/v1/check_email"), headers, body: Value::Object(body).to_string().into_bytes(), timeout_ms, pinned: None, max_bytes: 4_000_000 };
    let res = match http.send(req).await {
        Ok(r) => r,
        Err(e) => return Err(err(if e.kind == HttpErrorKind::Timeout { "Reacher took too long to answer.".to_string() } else { format!("Couldn't reach Reacher: {}", e.message) }, true)),
    };
    match res.status {
        401 | 403 => return Err(err(SECRET_REFUSED, false)),
        400 => return Err(err(if js::test(ejs!("x-reacher-secret", "i"), &res.text()) { SECRET_REFUSED.to_string() } else { "Reacher answered 400.".into() }, false)),
        429 => return Err(err("Reacher is over its throttle; try again later.", false)),
        502..=504 => return Err(err(format!("Reacher answered {}.", res.status), true)),
        s if !(200..300).contains(&s) => return Err(err(format!("Reacher answered {s}."), false)),
        _ => {}
    }
    let Some(j) = res.json() else { return Err(err("Reacher's answer wasn't JSON.", false)) };
    let reachable = match &j["is_reachable"] {
        Value::Null => "unknown".to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let b = |v: &Value| v.as_bool();
    let status = match reachable.as_str() {
        "safe" => "valid",
        "risky" => "risky",
        "invalid" => "invalid",
        _ => "unknown",
    };
    Ok(ReacherVerdict {
        email: j["input"].as_str().map(str::to_string).unwrap_or_else(|| js::trim(email).to_string()),
        reachable: if ["safe", "risky", "invalid", "unknown"].contains(&reachable.as_str()) { reachable.clone() } else { "unknown".into() },
        status: status.into(),
        catch_all: b(&j["smtp"]["is_catch_all"]),
        disposable: b(&j["misc"]["is_disposable"]),
        role: b(&j["misc"]["is_role_account"]),
        deliverable: b(&j["smtp"]["is_deliverable"]),
        mx_accepts_mail: b(&j["mx"]["accepts_mail"]),
    })
}

/// Reacher's address and secret as saved in Admin › API keys ("reacher").
pub fn parse_reacher_key(raw: Option<&str>) -> Option<ReacherConfig> {
    let s = js::trim(raw?);
    if s.is_empty() {
        return None;
    }
    let (url, secret) = if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        (j["url"].as_str().map(|x| js::trim(x).to_string()).unwrap_or_default(), j["secret"].as_str().map(|x| js::trim(x).to_string()).unwrap_or_default())
    } else {
        let parts: Vec<&str> = ejs!(r"\s*\|\s*|\s+").split(s).filter_map(|x| x.ok()).collect();
        (parts.first().map(|x| x.to_string()).unwrap_or_default(), js::trim(&parts.iter().skip(1).copied().collect::<String>()).to_string())
    };
    if !js::test(ejs!(r"^https?://[^\s/]+", "i"), &url) {
        return None;
    }
    Some(ReacherConfig { base_url: url.trim_end_matches('/').to_string(), secret: Some(secret).filter(|s| !s.is_empty()), ..Default::default() })
}

/// reacherClient: the first check may wait while a sleeping server starts (90 s limit, 3 retries after 2, 5 and 10 s),
/// told once through `on_waking`; later checks use the normal 60 s limit.
pub fn reacher_client(http: Arc<dyn Http>, cfg: ReacherConfig, on_waking: Option<Arc<dyn Fn() + Send + Sync>>, backoff_ms: [u64; 4]) -> ReacherFn {
    let warm = Arc::new(AtomicBool::new(false));
    let told = Arc::new(AtomicBool::new(false));
    Arc::new(move |email: String| {
        let (http, cfg, warm, told, on_waking) = (http.clone(), cfg.clone(), warm.clone(), told.clone(), on_waking.clone());
        Box::pin(async move {
            let tell = || {
                if !told.swap(true, Ordering::SeqCst) {
                    if let Some(f) = &on_waking {
                        f();
                    }
                }
            };
            let retries = if warm.load(Ordering::SeqCst) { 1 } else { 3 };
            let mut attempt = 0;
            loop {
                let is_warm = warm.load(Ordering::SeqCst);
                let call = reacher_verify(&*http, &email, &cfg, if is_warm { 60_000 } else { 90_000 });
                tokio::pin!(call);
                let r = if is_warm {
                    call.await
                } else {
                    tokio::select! {
                        r = &mut call => r,
                        _ = tokio::time::sleep(Duration::from_millis(3_000)) => { tell(); call.await }
                    }
                };
                match r {
                    Ok(v) => {
                        warm.store(true, Ordering::SeqCst);
                        return Ok(v);
                    }
                    Err(e) if !e.retryable || attempt >= retries => return Err(e.message),
                    Err(_) => {
                        warm.store(false, Ordering::SeqCst);
                        tell();
                        tokio::time::sleep(Duration::from_millis(backoff_ms[attempt.min(3)])).await;
                        attempt += 1;
                    }
                }
            }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catch_all_is_its_own_status() {
        let a = |reachable: &str, catch_all: Option<bool>| reacher_status(&json!({ "is_reachable": reachable, "smtp": { "is_catch_all": catch_all } }));
        assert_eq!(a("safe", Some(false)), "valid");
        assert_eq!(a("risky", Some(true)), "catch_all");
        assert_eq!(a("risky", Some(false)), "risky");
        assert_eq!(a("risky", None), "risky");
        assert_eq!(a("invalid", None), "invalid");
        assert_eq!(a("whatever", None), "unknown");
    }
}
