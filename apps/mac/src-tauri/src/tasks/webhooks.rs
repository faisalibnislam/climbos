//! deliver_webhooks: sends due outgoing webhooks. A port of apps/worker/src/tasks/deliver-webhooks.ts and
//! @climbos/webhooks `deliverWebhook` (packages/webhooks/src/index.ts): the same claim, URL and address checks, Svix
//! signature, pinned HTTPS request and attempt record.
//!
//! The claim is a 2 minute lease. A batch must finish well inside it, or a second run would reclaim deliveries still
//! being sent and send them twice. So the batch is small (16, 4 at a time), each request is limited to 10 seconds
//! (plus 5 for DNS), and no new delivery starts after 75 seconds: whatever is left stays claimed and goes out on a
//! later run once the lease has passed. Worst case: 75 s + 15 s = 90 s, under the 120 s lease.

use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Value};

use super::db::text;
use super::http::{HttpErrorKind, HttpRequest};
use super::{TaskCtx, TaskFuture, TaskResult};

pub const WEBHOOK_USER_AGENT: &str = "climbOS-Webhooks/1.0 (+https://climbos.app/docs/api)";
pub const WEBHOOK_BATCH_SIZE: i64 = 16;
pub const WEBHOOK_CONCURRENCY: usize = 4;
pub const WEBHOOK_TIMEOUT_MS: u64 = 10_000;
pub const WEBHOOK_START_DEADLINE_MS: u64 = 75_000;
pub const LOOKUP_TIMEOUT_MS: u64 = 5_000;
/// At most this much of an endpoint's answer is read; its content is ignored.
pub const MAX_RESPONSE_BYTES: usize = 64 * 1024;

// ---------------------------------------------------------------- signing

/// The secret's key bytes: Node's lenient base64 (`Buffer.from(s, "base64")`, both alphabets, stops at padding).
fn secret_key(secret: &str) -> Result<Vec<u8>, String> {
    let s = secret.strip_prefix("whsec_").unwrap_or(secret);
    let mut clean = String::new();
    for c in s.chars() {
        match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '+' | '/' => clean.push(c),
            '-' => clean.push('+'),
            '_' => clean.push('/'),
            '=' => break,
            _ => {}
        }
    }
    // A dangling single character carries no whole byte; Node drops it.
    if clean.len() % 4 == 1 {
        clean.pop();
    }
    let lenient = base64::engine::GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        base64::engine::GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(base64::engine::DecodePaddingMode::RequireNone),
    );
    let key = lenient.decode(&clean).map_err(|_| "Webhook secret is too short.".to_string())?;
    if key.len() < 16 {
        return Err("Webhook secret is too short.".into());
    }
    Ok(key)
}

/// "v1,<base64 HMAC-SHA256>" for one message.
pub fn sign_webhook(secret: &str, id: &str, timestamp: &str, body: &str) -> Result<String, String> {
    let key = secret_key(secret)?;
    Ok(format!("v1,{}", super::crypto::b64(&super::crypto::hmac_sha256(&key, format!("{id}.{timestamp}.{body}").as_bytes()))))
}

/// Message id as sent in headers: "msg_" + the delivery id without dashes.
pub fn webhook_message_id(delivery_id: &str) -> String {
    format!("msg_{}", delivery_id.replace('-', ""))
}

/// The signed headers for one attempt.
pub fn webhook_headers(secret: &str, id: &str, body: &str, unix_secs: i64) -> Result<Vec<(String, String)>, String> {
    let ts = unix_secs.to_string();
    let sig = sign_webhook(secret, id, &ts, body)?;
    Ok(vec![
        ("content-type".into(), "application/json".into()),
        ("user-agent".into(), WEBHOOK_USER_AGENT.into()),
        ("webhook-id".into(), id.into()),
        ("webhook-timestamp".into(), ts.clone()),
        ("webhook-signature".into(), sig.clone()),
        ("svix-id".into(), id.into()),
        ("svix-timestamp".into(), ts),
        ("svix-signature".into(), sig),
    ])
}

// ---------------------------------------------------------------- address checks

fn ipv4_private(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 224
}

fn v4_from(hi: u16, lo: u16) -> Ipv4Addr {
    Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8)
}

/// @climbos/webhooks `isPrivateAddress`: loopback, private, link-local, CGNAT, multicast, documentation and other
/// reserved addresses, IPv4 inside IPv6 (mapped, compatible, 6to4, NAT64, Teredo) and Fly's fdaa::/16. Anything that
/// isn't an IP address counts as private.
pub fn is_private_address(ip: &str) -> bool {
    let v = ip.split('%').next().unwrap_or("");
    match v.parse::<IpAddr>() {
        Ok(IpAddr::V4(a)) if !ip.contains('%') => ipv4_private(a),
        Ok(IpAddr::V6(a)) => {
            let [g0, g1, g2, g3, g4, g5, g6, g7] = a.segments();
            let first_five_zero = g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0;
            if first_five_zero && g5 == 0 {
                return g6 == 0 || ipv4_private(v4_from(g6, g7));
            }
            if first_five_zero && g5 == 0xffff {
                return ipv4_private(v4_from(g6, g7));
            }
            if g0 == 0x64 && g1 == 0xff9b {
                return true; // NAT64
            }
            if g0 == 0x2002 {
                return ipv4_private(v4_from(g1, g2)); // 6to4
            }
            if g0 == 0x2001 && g1 == 0 {
                return true; // Teredo
            }
            if g0 == 0x2001 && g1 == 0xdb8 {
                return true; // documentation
            }
            if g0 == 0x100 && g1 == 0 && g2 == 0 && g3 == 0 {
                return true; // discard
            }
            if (g0 & 0xfe00) == 0xfc00 || (g0 & 0xffc0) == 0xfe80 || (g0 & 0xffc0) == 0xfec0 || (g0 & 0xff00) == 0xff00 {
                return true; // unique local (Fly's fdaa::/16), link-local, site-local, multicast
            }
            g0 == 0 // anything else in ::/16 is reserved
        }
        _ => true,
    }
}

const PRIVATE_SUFFIXES: [&str; 7] = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"];

fn is_ip(host: &str) -> bool {
    host.parse::<IpAddr>().is_ok()
}

/// The URL's host without IPv6 brackets or a trailing dot, lowercased.
fn webhook_host(url: &url::Url) -> String {
    url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_lowercase()
}

/// Why a webhook URL can't be used, or None if it can. Checks the address only, not DNS.
pub fn check_webhook_url(raw: &str) -> Option<&'static str> {
    let Ok(url) = url::Url::parse(raw) else { return Some("That isn't a valid address.") };
    if url.scheme() != "https" {
        return Some("Webhook addresses must start with https://.");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Some("Webhook addresses can't contain a username or password.");
    }
    if let Some(p) = url.port() {
        if p != 443 && p != 8443 {
            return Some("Use port 443 or 8443.");
        }
    }
    let host = webhook_host(&url);
    let public = Some("Webhook addresses must be on the public internet.");
    if host.is_empty() || host == "localhost" || PRIVATE_SUFFIXES.iter().any(|s| host.ends_with(s)) {
        return public;
    }
    if is_ip(&host) && is_private_address(&host) {
        return public;
    }
    if !is_ip(&host) && !host.contains('.') {
        return public;
    }
    if raw.encode_utf16().count() > 2000 {
        return Some("That address is too long.");
    }
    None
}

// ---------------------------------------------------------------- one delivery

#[derive(Debug, Clone, PartialEq)]
pub struct DeliveryResult {
    pub ok: bool,
    pub status_code: Option<u16>,
    pub error: Option<String>,
    pub duration_ms: u64,
}

/// JSON.stringify of the stored payload: jsonb's text with the insignificant spaces taken out, so the keys stay in
/// the order the TypeScript sends them (jsonb's own order) and the body is byte for byte the same.
pub fn compact_json(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_str = false;
    let mut escaped = false;
    for c in text.chars() {
        if in_str {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
        } else if c == '"' {
            in_str = true;
            out.push(c);
        } else if !c.is_whitespace() {
            out.push(c);
        }
    }
    out
}

pub struct Delivery {
    pub id: String,
    pub url: String,
    pub secret: String,
    /// The JSON body as it will be sent.
    pub body: String,
}

/// Sends one signed delivery. Any 2xx counts as delivered; redirects are not followed (they count as failures).
/// Never fails.
pub async fn deliver_webhook(ctx: &TaskCtx, d: &Delivery, now_unix_secs: i64, timeout_ms: u64) -> DeliveryResult {
    let started = Instant::now();
    let done = |ok: bool, status: Option<u16>, error: Option<&str>| DeliveryResult {
        ok,
        status_code: status,
        error: error.map(|e| e.chars().take(500).collect()),
        duration_ms: started.elapsed().as_millis() as u64,
    };
    if let Some(problem) = check_webhook_url(&d.url) {
        return done(false, None, Some(problem));
    }
    let Ok(url) = url::Url::parse(&d.url) else { return done(false, None, Some("That isn't a valid address.")) };
    let host = webhook_host(&url);
    // Resolve once and check every answer; the request then goes to that address.
    let address: IpAddr = if let Ok(ip) = host.parse::<IpAddr>() {
        ip
    } else {
        let found = tokio::time::timeout(Duration::from_millis(LOOKUP_TIMEOUT_MS), ctx.http.lookup(host.clone())).await;
        let addrs = match found {
            Ok(Ok(a)) => a,
            _ => return done(false, None, Some("The host name didn't resolve.")),
        };
        if addrs.is_empty() {
            return done(false, None, Some("The host name didn't resolve."));
        }
        if addrs.iter().any(|a| is_private_address(&a.to_string())) {
            return done(false, None, Some("The host name points to a private network address."));
        }
        addrs[0]
    };
    let Ok(headers) = webhook_headers(&d.secret, &webhook_message_id(&d.id), &d.body, now_unix_secs) else {
        // A broken secret fails this delivery only, never the rest of the batch.
        return done(false, None, Some("The endpoint's signing secret isn't valid. Create the endpoint again."));
    };
    let req = HttpRequest { method: "POST".into(), url: d.url.clone(), headers, body: d.body.as_bytes().to_vec(), timeout_ms, pinned: Some(address), max_bytes: MAX_RESPONSE_BYTES };
    match ctx.http.send(req).await {
        Ok(res) if res.ok() => done(true, Some(res.status), None),
        Ok(res) => done(false, Some(res.status), Some(&format!("The endpoint answered {}.", res.status))),
        Err(e) => match e.kind {
            HttpErrorKind::Timeout => done(false, None, Some("The endpoint didn't answer in time.")),
            HttpErrorKind::Blocked => done(false, None, Some("The host name points to a private network address.")),
            HttpErrorKind::Failed => done(false, None, Some("Couldn't connect to the endpoint.")),
        },
    }
}

// ---------------------------------------------------------------- the task

pub fn deliver_webhooks(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(run(ctx, Opts::default()))
}

pub(crate) struct Opts {
    pub batch: i64,
    pub concurrency: usize,
    pub timeout_ms: u64,
    pub start_deadline_ms: u64,
}

impl Default for Opts {
    fn default() -> Self {
        Opts { batch: WEBHOOK_BATCH_SIZE, concurrency: WEBHOOK_CONCURRENCY, timeout_ms: WEBHOOK_TIMEOUT_MS, start_deadline_ms: WEBHOOK_START_DEADLINE_MS }
    }
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub(crate) async fn run(ctx: TaskCtx, o: Opts) -> TaskResult {
    let claimed_at = Instant::now();
    let rows = ctx.db.service_rows("select id, url, secret, payload::text as payload, event_type from public.claim_webhook_deliveries($1)", &[json!(o.batch)]).await?;
    if rows.is_empty() {
        return Ok(());
    }
    let queue: Mutex<VecDeque<Delivery>> = Mutex::new(
        rows.iter()
            .map(|r| Delivery {
                id: text(r, "id").unwrap_or_default(),
                url: text(r, "url").unwrap_or_default(),
                secret: text(r, "secret").unwrap_or_default(),
                body: text(r, "payload").map(|p| compact_json(&p)).unwrap_or_else(|| "null".into()),
            })
            .collect(),
    );
    let tally = Mutex::new((0i64, 0i64, 0i64)); // sent, failed, deferred
    let workers = (0..o.concurrency.max(1).min(rows.len())).map(|_| async {
        loop {
            let next = queue.lock().unwrap().pop_front();
            let Some(d) = next else { return };
            if claimed_at.elapsed() > Duration::from_millis(o.start_deadline_ms) || ctx.stopping() {
                // Too close to the lease's end, or the worker is stopping: leave it claimed for a later run.
                let mut q = queue.lock().unwrap();
                tally.lock().unwrap().2 += 1 + q.len() as i64;
                q.clear();
                return;
            }
            let result = deliver_webhook(&ctx, &d, unix_now(), o.timeout_ms).await;
            let recorded = ctx
                .db
                .service_rows(
                    "select public.record_webhook_attempt($1, $2, $3, $4, $5)",
                    &[json!(d.id), json!(result.ok), json!(result.status_code), json!(result.error), json!(result.duration_ms)],
                )
                .await;
            let mut t = tally.lock().unwrap();
            match recorded {
                Ok(_) if result.ok => t.0 += 1,
                Ok(_) => t.1 += 1,
                Err(e) => {
                    // One delivery's problem never stops the rest of the batch.
                    t.1 += 1;
                    ctx.log.warn("webhook delivery could not be recorded", Some(json!({ "delivery_id": d.id, "error": e.message })));
                }
            }
        }
    });
    futures_util::future::join_all(workers).await;
    let (sent, failed, deferred) = *tally.lock().unwrap();
    ctx.log.info("webhooks delivered", Some(json!({ "sent": sent, "failed": failed, "deferred": deferred })));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::http::HttpResponse;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    /// Parity with @climbos/webhooks: the same inputs give the same answers in TypeScript
    /// (apps/mac/src/engine/rust-task-parity.test.ts reads the same file).
    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/webhooks.json")).unwrap();
        let cases = |name: &str| f[name].as_array().unwrap().clone();
        for c in cases("isPrivateAddress") {
            assert_eq!(json!(is_private_address(c["in"].as_str().unwrap())), c["out"], "isPrivateAddress {}", c["in"]);
        }
        for c in cases("checkWebhookUrl") {
            assert_eq!(json!(check_webhook_url(c["in"].as_str().unwrap())), c["out"], "checkWebhookUrl {}", c["in"]);
        }
        for c in cases("signWebhook") {
            let s: Vec<&str> = c["in"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            let got = sign_webhook(s[0], s[1], s[2], s[3]);
            assert_eq!(got.ok().map(Value::String).unwrap_or(Value::Null), c["out"], "signWebhook {s:?}");
        }
        for c in cases("compact") {
            assert_eq!(json!(compact_json(c["in"].as_str().unwrap())), c["out"]);
        }
        assert_eq!(webhook_message_id("0a1b2c3d-0000-4000-8000-000000000001"), "msg_0a1b2c3d000040008000000000000001");
    }

    #[test]
    fn delivers_claimed_webhooks_and_records_each_attempt() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "hooks").await;
            let secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSwMfKQ9r8GKYo=";
            let kit = &kit;
            let ep = |url: &str| {
                let url = url.to_string();
                let ws = ws.clone();
                async move {
                    kit.owner(
                        "insert into public.webhook_endpoints (workspace_id, url, secret, events) values ($1::uuid, $2, $3, array['contact.created']) returning id::text",
                        &[json!(ws), json!(url), json!(secret)],
                    )
                    .await[0]["id"]
                        .as_str()
                        .unwrap()
                        .to_string()
                }
            };
            let good = ep("https://hooks.example.com/in").await;
            let private = ep("https://inside.example.com/in").await;
            for e in [&good, &private] {
                kit.owner(
                    "insert into public.webhook_deliveries (workspace_id, endpoint_id, event_type, payload) values ($1::uuid, $2::uuid, 'contact.created', $3::jsonb)",
                    &[json!(ws), json!(e), json!(r#"{"type": "contact.created", "data": {"id": "c1", "name": "Ada"}, "timestamp": "2026-12-03T00:00:00Z"}"#)],
                )
                .await;
            }
            let http = FakeHttp::new(|_| Ok(HttpResponse { status: 204, headers: vec![], body: vec![] }));
            http.resolve("hooks.example.com", &["93.184.215.14"]);
            http.resolve("inside.example.com", &["10.0.0.7"]);
            let (ctx, log) = kit.ctx("deliver_webhooks", http.clone(), &[]);
            run(ctx, Opts::default()).await.unwrap();

            let sent = http.requests();
            assert_eq!(sent.len(), 1, "only the public endpoint is called");
            let r = &sent[0];
            assert_eq!(r.url, "https://hooks.example.com/in");
            assert_eq!(r.pinned, Some("93.184.215.14".parse().unwrap()));
            assert_eq!(r.max_bytes, MAX_RESPONSE_BYTES);
            let body = String::from_utf8(r.body.clone()).unwrap();
            assert_eq!(body, r#"{"data":{"id":"c1","name":"Ada"},"type":"contact.created","timestamp":"2026-12-03T00:00:00Z"}"#);
            let h = |k: &str| r.headers.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).unwrap();
            let id = h("webhook-id");
            assert_eq!(h("svix-id"), id);
            assert_eq!(h("webhook-signature"), sign_webhook(secret, &id, &h("webhook-timestamp"), &body).unwrap());
            assert_eq!(h("user-agent"), WEBHOOK_USER_AGENT);

            let attempts = kit.owner("select a.ok, a.status_code, a.error from public.webhook_attempts a order by a.ok desc", &[]).await;
            assert_eq!(attempts.len(), 2, "{attempts:?}");
            assert_eq!(attempts[0]["ok"], json!(true));
            assert_eq!(attempts[0]["status_code"], json!(204));
            assert_eq!(attempts[1]["error"], json!("The host name points to a private network address."));
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info deliver_webhooks: webhooks delivered {"deferred":0,"failed":1,"sent":1}"#);
        });
    }
}
