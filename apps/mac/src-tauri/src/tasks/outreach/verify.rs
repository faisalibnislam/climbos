//! Address checks before a first email, with a self-hosted Reacher: ports of packages/leads/src/reacher.ts
//! (`reacherVerify`, `parseReacherKey`, `reacherClient`'s waking a sleeping server) and apps/worker/src/{platform-keys.ts
//! `platformSecret`/`loadReacherConfig`, outreach/deps.ts `engineDepsFromEnv`'s verify}. Only the verdict matters here.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::js;
use crate::tasks::db::text;
use crate::tasks::http::{HttpErrorKind, HttpRequest};
use crate::tasks::TaskCtx;

#[derive(Debug, Clone, PartialEq)]
pub struct ReacherConfig {
    pub base_url: String,
    pub secret: Option<String>,
    pub from_email: Option<String>,
    pub hello_name: Option<String>,
}

/// `parseReacherKey`: JSON {"url", "secret"}, or the address and the secret separated by a space or "|".
pub fn parse_reacher_key(raw: &str) -> Option<(String, Option<String>)> {
    let s = js::trim(raw);
    if s.is_empty() {
        return None;
    }
    let (url, secret) = if s.starts_with('{') {
        let j: Value = serde_json::from_str(s).ok()?;
        (j["url"].as_str().map(|x| js::trim(x).to_string()).unwrap_or_default(), j["secret"].as_str().map(|x| js::trim(x).to_string()).unwrap_or_default())
    } else {
        let parts: Vec<&str> = regex::Regex::new(&format!(r"[{s}]*\|[{s}]*|[{s}]+", s = js::SPACE)).unwrap().split(s).collect();
        (parts[0].to_string(), js::trim(&parts[1..].concat()).to_string())
    };
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://"))?;
    if !rest.chars().next().is_some_and(|c| !js::is_space(c) && c != '/') {
        return None;
    }
    Some((url.trim_end_matches('/').to_string(), Some(secret).filter(|x| !x.is_empty())))
}

/// `platformSecret`: the newest active admin-console key for a provider, opened with CONNECTIONS_KEY.
pub async fn platform_secret(ctx: &TaskCtx, provider: &str) -> Option<String> {
    let row = ctx.db.service_row("select ciphertext from public.platform_secrets where active and provider = $1 order by coalesce(rotated_at, created_at) desc limit 1", &[json!(provider)]).await.ok()??;
    let key = crate::api::secrets::parse_key(&ctx.env.get("CONNECTIONS_KEY")?)?;
    let plain = crate::api::secrets::open(&text(&row, "ciphertext")?, &key, None).ok()?;
    Some(js::trim(&plain).to_string()).filter(|s| !s.is_empty())
}

/// `loadReacherConfig`: the admin console's "reacher" key, else REACHER_URL / REACHER_SECRET.
pub async fn reacher_config(ctx: &TaskCtx) -> Option<ReacherConfig> {
    let extra = (ctx.env.get("REACHER_FROM_EMAIL"), ctx.env.get("REACHER_HELLO_NAME"));
    if let Some((base_url, secret)) = platform_secret(ctx, "reacher").await.as_deref().and_then(parse_reacher_key) {
        return Some(ReacherConfig { base_url, secret, from_email: extra.0, hello_name: extra.1 });
    }
    let url = ctx.env.get("REACHER_URL")?;
    Some(ReacherConfig { base_url: url, secret: ctx.env.get("REACHER_SECRET"), from_email: extra.0, hello_name: extra.1 })
}

#[derive(Debug)]
struct ReacherError {
    retryable: bool,
}

/// `reacherVerify`'s verdict in climbOS words: valid, risky, invalid or unknown.
async fn reacher_verify(ctx: &TaskCtx, email: &str, c: &ReacherConfig, timeout_ms: u64) -> Result<String, ReacherError> {
    let base = c.base_url.trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err(ReacherError { retryable: false });
    }
    let mut headers = vec![("content-type".to_string(), "application/json".to_string()), ("accept".to_string(), "application/json".to_string())];
    if let Some(s) = &c.secret {
        headers.push(("x-reacher-secret".into(), s.clone()));
    }
    let mut body = serde_json::Map::new();
    body.insert("to_email".into(), json!(js::trim(email)));
    if let Some(f) = &c.from_email {
        body.insert("from_email".into(), json!(f));
    }
    if let Some(h) = &c.hello_name {
        body.insert("hello_name".into(), json!(h));
    }
    let res = ctx
        .http
        .send(HttpRequest { method: "POST".into(), url: format!("{base}/v1/check_email"), headers, body: Value::Object(body).to_string().into_bytes(), timeout_ms, ..Default::default() })
        .await
        .map_err(|e| ReacherError { retryable: matches!(e.kind, HttpErrorKind::Timeout | HttpErrorKind::Failed) })?;
    if matches!(res.status, 502..=504) {
        return Err(ReacherError { retryable: true });
    }
    if !res.ok() {
        return Err(ReacherError { retryable: false });
    }
    let j = res.json().ok_or(ReacherError { retryable: false })?;
    Ok(match j["is_reachable"].as_str().unwrap_or("unknown") {
        "safe" => "valid",
        "risky" => "risky",
        "invalid" => "invalid",
        _ => "unknown",
    }
    .to_string())
}

/// Whether the last check found the server awake (`reacherClient`'s `warm`).
static WARM: AtomicBool = AtomicBool::new(false);

/// The config, read again every five minutes (deps.ts `engineDepsFromEnv`).
type Cached = Mutex<Option<(Instant, Option<ReacherConfig>)>>;

fn cached() -> &'static Cached {
    static C: OnceLock<Cached> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// Forgets the cached config (tests).
#[cfg(test)]
pub fn forget() {
    *cached().lock().unwrap() = None;
    WARM.store(false, Ordering::SeqCst);
}

/// The engine's `verify`: None when the check failed (the person is tried again later); "unknown" when Reacher isn't set up.
pub async fn verify(ctx: &TaskCtx, email: &str) -> Option<String> {
    let fresh = cached().lock().unwrap().as_ref().filter(|(at, _)| at.elapsed() < Duration::from_secs(300)).map(|(_, c)| c.clone());
    let config = match fresh {
        Some(c) => c,
        None => {
            let c = reacher_config(ctx).await;
            *cached().lock().unwrap() = Some((Instant::now(), c.clone()));
            c
        }
    };
    let Some(config) = config else { return Some("unknown".into()) };
    let backoff = [2_000u64, 5_000, 10_000, 15_000];
    let warm = WARM.load(Ordering::SeqCst);
    let retries = if warm { 1 } else { 3 };
    let mut attempt = 0;
    loop {
        let timeout = if WARM.load(Ordering::SeqCst) { 60_000 } else { 90_000 };
        match reacher_verify(ctx, email, &config, timeout).await {
            Ok(v) => {
                WARM.store(true, Ordering::SeqCst);
                return Some(v);
            }
            Err(e) if e.retryable && attempt < retries && !ctx.stopping() => {
                WARM.store(false, Ordering::SeqCst);
                if !cfg!(test) {
                    tokio::time::sleep(Duration::from_millis(backoff[attempt.min(backoff.len() - 1)])).await;
                }
                attempt += 1;
            }
            Err(_) => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reacher_keys_as_the_console_saves_them() {
        assert_eq!(parse_reacher_key(r#"{"url":"https://r.example/ ","secret":" s "}"#), Some(("https://r.example".into(), Some("s".into()))));
        assert_eq!(parse_reacher_key("https://r.example/ | abc"), Some(("https://r.example".into(), Some("abc".into()))));
        assert_eq!(parse_reacher_key("https://r.example"), Some(("https://r.example".into(), None)));
        assert_eq!(parse_reacher_key("ftp://r.example abc"), None);
        assert_eq!(parse_reacher_key("https:///x"), None);
        assert_eq!(parse_reacher_key("{bad"), None);
    }
}
