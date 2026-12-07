//! One-click account connections (desktop-api/connections.ts): climbOS listens on a loopback address, opens the
//! provider's consent screen in the person's browser, takes the code on its callback, exchanges it with the client
//! secret (which never reaches the window), seals the refresh token with the team's key and saves the connection as
//! the person, so row-level security and the database's own checks still apply.
//!
//!   POST /__climbos/connections/start     { provider, slug?, next? } → { flow }
//!   POST /__climbos/connections/status    { flow } → { status, message, next }
//!   POST /__climbos/connections/cancel    { flow }
//!   POST /__climbos/connections/available → { set: [names] }
//!
//! Google (Search Console and Analytics), Google Ads (with its accounts, ads.rs), Meta (Facebook Login for Business:
//! no PKCE and a long-lived access token instead of a refresh token), Gmail, Outlook and the seed mailboxes.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::api::jobs::Abort;
use crate::api::{ApiError, Caller, Ctx, Reply, Request, Router};

use super::admin::{admin_role_of, call_as, readable, seal_for};
use super::ads::{self, AdsUrls};
use super::{env_value, open_in_browser, text};

pub fn register(r: &mut Router) {
    for action in ["start", "status", "cancel", "available"] {
        r.post(&format!("/__climbos/connections/{action}"), connections);
    }
}

const GOOGLE_AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN: &str = "https://oauth2.googleapis.com/token";
const MS_AUTH: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MS_TOKEN: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GOOGLE_SCOPES: [&str; 4] = ["https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/analytics.readonly", "openid", "email"];
/// A team's mailbox: mail, plus read-only calendar so climbOS can mark "Meeting booked" when a lead is on an event
/// (gap G11; adds calendar.readonly to the Google verification). Calendar is optional: someone who unticks it still
/// connects, and the mailbox offers "Allow calendar" later.
const GMAIL_SCOPES: [&str; 4] = ["openid", "email", "https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar.readonly"];
const OUTLOOK_SCOPES: [&str; 6] = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send", "https://graph.microsoft.com/Calendars.Read"];
/// Staff's seed mailboxes (placement tests): mail only.
const SEED_GMAIL_SCOPES: [&str; 3] = ["openid", "email", "https://www.googleapis.com/auth/gmail.modify"];
const SEED_OUTLOOK_SCOPES: [&str; 5] = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"];
const WAIT: Duration = Duration::from_secs(5 * 60);

/// Connections the web app has that the Mac app doesn't run yet.
const NOT_YET: [&str; 6] = ["shopify", "stripe", "woocommerce", "livoform", "bluesky", "social"];
const WEEK_MS: i64 = 7 * 86_400_000;

/// Settings the web app's "is this connection set up?" checks read.
pub const CLIENT_NAMES: [&str; 25] = [
    "CONNECTIONS_KEY", "APP_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET",
    "META_APP_ID", "META_APP_SECRET", "META_ADS_LOGIN_CONFIG_ID", "THREADS_APP_ID", "THREADS_APP_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
    "X_CLIENT_ID", "X_CLIENT_SECRET", "SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "STRIPE_CLIENT_ID", "STRIPE_SECRET_KEY", "LIVOFORM_CLIENT_ID", "LIVOFORM_URL", "BLUESKY_OAUTH_PRIVATE_KEY",
    // Journeys send (tasks/journeys.rs sender()) once both are set.
    "RESEND_API_KEY", "JOURNEYS_FROM_EMAIL",
];

#[derive(Clone, Copy, PartialEq)]
enum Who {
    Editor,
    Owner,
    Staff,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Google,
    Gmail,
    Outlook,
    SeedGmail,
    SeedOutlook,
    GoogleAds,
    Meta,
}

struct Provider {
    kind: Kind,
    label: &'static str,
    who: Who,
    microsoft: bool,
    scopes: &'static [&'static str],
    /// Scopes that must all be granted (Google lets people untick one).
    required: &'static [&'static str],
}

fn provider(id: &str) -> Option<Provider> {
    Some(match id {
        "google-ads" => Provider { kind: Kind::GoogleAds, label: "Google Ads", who: Who::Owner, microsoft: false, scopes: &ads::GOOGLE_ADS_SCOPES, required: &["https://www.googleapis.com/auth/adwords"] },
        "meta-ads" => Provider { kind: Kind::Meta, label: "Meta", who: Who::Owner, microsoft: false, scopes: &[], required: &[] },
        "google" => Provider { kind: Kind::Google, label: "Google", who: Who::Editor, microsoft: false, scopes: &GOOGLE_SCOPES, required: &[] },
        "gmail" => Provider { kind: Kind::Gmail, label: "Gmail", who: Who::Owner, microsoft: false, scopes: &GMAIL_SCOPES, required: &["https://www.googleapis.com/auth/gmail.modify"] },
        "outlook" => Provider { kind: Kind::Outlook, label: "Outlook", who: Who::Owner, microsoft: true, scopes: &OUTLOOK_SCOPES, required: &["mail.readwrite", "mail.send"] },
        "seed-gmail" => Provider { kind: Kind::SeedGmail, label: "Gmail", who: Who::Staff, microsoft: false, scopes: &SEED_GMAIL_SCOPES, required: &["https://www.googleapis.com/auth/gmail.modify"] },
        "seed-outlook" => Provider { kind: Kind::SeedOutlook, label: "Outlook", who: Who::Staff, microsoft: true, scopes: &SEED_OUTLOOK_SCOPES, required: &["mail.readwrite", "mail.send"] },
        _ => return None,
    })
}

#[derive(Clone)]
struct Client {
    id: String,
    secret: String,
}

fn client_for(ctx: &Ctx, p: &Provider) -> Option<Client> {
    if p.kind == Kind::GoogleAds && !super::env_set(ctx, "GOOGLE_ADS_DEVELOPER_TOKEN") {
        return None;
    }
    let (id, secret) = if p.kind == Kind::Meta {
        ("META_APP_ID", "META_APP_SECRET")
    } else if p.microsoft { ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET") } else { ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET") };
    let id = env_value(ctx, id).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())?;
    let secret = env_value(ctx, secret).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())?;
    Some(Client { id, secret })
}

/// Where the providers are: the real addresses, or a test's local server (set on the context, never from the
/// environment).
struct Urls {
    google_token: String,
    ms_token: String,
    ads: AdsUrls,
}

fn urls(ctx: &Ctx) -> Urls {
    let o = |name: &str, default: &str| ctx.env_override(name).unwrap_or_else(|| default.to_string());
    let d = AdsUrls::default();
    Urls {
        google_token: o("TEST_GOOGLE_TOKEN_URL", GOOGLE_TOKEN),
        ms_token: o("TEST_MS_TOKEN_URL", MS_TOKEN),
        ads: AdsUrls { meta_dialog: o("TEST_META_DIALOG", &d.meta_dialog), meta_graph: o("TEST_META_GRAPH", &d.meta_graph), google_ads: o("TEST_GOOGLE_ADS", &d.google_ads) },
    }
}

/// The consent screen's address (connections.ts googleUrl / microsoftUrl; Meta's login dialog).
fn authorize_url(ctx: &Ctx, p: &Provider, client: &Client, redirect: &str, state: &str, challenge: &str) -> String {
    if p.kind == Kind::Meta {
        let config = env_value(ctx, "META_ADS_LOGIN_CONFIG_ID").map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
        return ads::meta_authorize_url(&urls(ctx).ads, &client.id, redirect, state, config.as_deref());
    }
    let scope = p.scopes.join(" ");
    let mut pairs: Vec<(&str, &str)> = vec![("client_id", &client.id), ("redirect_uri", redirect), ("response_type", "code"), ("scope", &scope), ("state", state), ("code_challenge", challenge), ("code_challenge_method", "S256")];
    if p.microsoft {
        pairs.extend([("response_mode", "query"), ("prompt", "select_account")]);
    } else {
        // Always ask, so Google hands over a refresh token even on a second connect.
        pairs.extend([("access_type", "offline"), ("prompt", "consent"), ("include_granted_scopes", "true")]);
    }
    let query: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish();
    format!("{}?{query}", if p.microsoft { MS_AUTH } else { GOOGLE_AUTH })
}

/// The signed-in address from the ID token (display only: the token came straight from the provider).
pub fn address_from_id_token(id_token: Option<&str>) -> Option<String> {
    let part = id_token?.split('.').nth(1)?;
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok()?).ok()?;
    let v = claims.get("email").or_else(|| claims.get("preferred_username")).and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    regex::Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").expect("pattern").is_match(&v).then_some(v)
}

fn scopes_of(t: &Value) -> Vec<String> {
    let raw = t.get("scope").and_then(Value::as_str).unwrap_or("");
    raw.split(|c: char| c.is_whitespace() || c == '+').filter(|s| !s.is_empty()).map(|s| url::form_urlencoded::parse(format!("x={s}").as_bytes()).next().map(|(_, v)| v.to_string()).unwrap_or_else(|| s.to_string())).collect()
}

// ------------------------------------------------------------------------------------------------ flows

#[derive(Clone)]
struct Flow {
    owner: String,
    status: &'static str,
    message: Option<String>,
    next: Option<String>,
    stop: Abort,
}

static FLOWS: Mutex<Option<HashMap<String, Flow>>> = Mutex::new(None);

fn with_flows<T>(f: impl FnOnce(&mut HashMap<String, Flow>) -> T) -> T {
    f(FLOWS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

/// Ends a waiting flow (later calls do nothing); it is kept ten minutes for the window's last status call.
fn finish(id: &str, status: &'static str, message: Option<String>) {
    let ended = with_flows(|m| match m.get_mut(id) {
        Some(f) if f.status == "waiting" => {
            f.status = status;
            f.message = message;
            f.stop.abort();
            true
        }
        _ => false,
    });
    if ended {
        let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(600)).await;
            with_flows(|m| m.remove(&id));
        });
    }
}

fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    let _ = SystemRandom::new().fill(&mut b);
    URL_SAFE_NO_PAD.encode(b)
}

fn page(title: &str, body: &str) -> String {
    format!("<!doctype html><meta charset=\"utf-8\"><title>{title}</title><style>body{{font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;color:#1c1c1a}}main{{max-width:28rem;text-align:center}}</style><main><h1 style=\"font-size:20px\">{title}</h1><p>{body}</p></main>")
}

struct Workspace {
    id: String,
    slug: String,
    team_role: Option<String>,
}

async fn workspace_for(ctx: &Ctx, caller: &Caller, slug: &str) -> Result<Option<Workspace>, ApiError> {
    let ok = (1..=60).contains(&slug.len()) && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok {
        return Ok(None);
    }
    let rows = ctx.query_as(caller, "select w.id, w.slug, public.team_role() as team_role from public.workspaces w where w.slug = $1", &[json!(slug)]).await?;
    Ok(rows.into_iter().next().map(|r| Workspace { id: text(r.get("id")), slug: text(r.get("slug")), team_role: r.get("team_role").and_then(Value::as_str).map(str::to_string) }))
}

async fn connections(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let b = req.json()?;
    let action = req.path.trim_start_matches("/__climbos/connections/").to_string();
    let me = req.caller.sub().unwrap_or("").to_string();
    match action.as_str() {
        "status" | "cancel" => {
            let id = text(b.get("flow"));
            let Some(flow) = with_flows(|m| m.get(&id).cloned()).filter(|f| f.owner == me) else {
                return Ok(Reply::message(404, "That connection attempt has ended. Try again."));
            };
            if flow.owner != me {
                return Ok(Reply::message(404, "That connection attempt has ended. Try again."));
            }
            if action == "cancel" {
                finish(&id, "cancelled", None);
            }
            let flow = with_flows(|m| m.get(&id).cloned()).unwrap_or(flow);
            Ok(Reply::ok(json!({ "status": flow.status, "message": flow.message, "next": flow.next })))
        }
        // Which provider clients this Mac has, by name only (never a value).
        "available" => {
            let set: Vec<&str> = CLIENT_NAMES.iter().copied().filter(|n| env_value(&req.ctx, n).is_some_and(|v| !v.trim().is_empty())).collect();
            Ok(Reply::ok(json!({ "set": set })))
        }
        _ => start(req, b, me).await,
    }
}

async fn start(req: Request, b: Value, me: String) -> Result<Reply, ApiError> {
    let id = text(b.get("provider"));
    if NOT_YET.contains(&id.as_str()) {
        return Ok(Reply::message(501, "Connecting this account isn't available in the Mac app yet."));
    }
    let Some(p) = provider(&id) else { return Ok(Reply::message(404, "Unknown account type.")) };
    let Some(client) = client_for(&req.ctx, &p) else { return Ok(Reply::message(409, &format!("Connecting {} isn't available yet.", p.label))) };
    let (ctx, caller) = (req.ctx.clone(), req.caller.clone());

    let mut ws: Option<Workspace> = None;
    if p.who == Who::Staff {
        if admin_role_of(&ctx, &caller).await.is_none() {
            return Ok(Reply::message(403, "Only an Owner or Admin can do this."));
        }
    } else {
        let Some(w) = workspace_for(&ctx, &caller, &text(b.get("slug"))).await? else { return Ok(Reply::message(404, "Workspace not found.")) };
        let owner = matches!(w.team_role.as_deref(), Some("owner" | "admin"));
        if p.who == Who::Owner && !owner {
            return Ok(Reply::message(403, "Only the Owner or an Admin can connect a mailbox."));
        }
        if w.team_role.is_none() {
            return Ok(Reply::message(403, "You're not on this team."));
        }
        ws = Some(w);
    }
    // Where to come back to: only a page of this workspace (or the Admin area for staff connections).
    let raw_next = text(b.get("next"));
    let next = match &ws {
        Some(w) => {
            let re = regex::Regex::new(r"^/app/[a-z0-9-]+/[a-zA-Z0-9/_-]{1,200}$").expect("pattern");
            (raw_next.starts_with(&format!("/app/{}/", w.slug)) && re.is_match(&raw_next)).then_some(raw_next)
        }
        None => regex::Regex::new(r"^/admin/[a-z0-9/_-]{0,100}$").expect("pattern").is_match(&raw_next).then_some(raw_next),
    };

    let state = random_b64(16);
    let verifier = random_b64(32);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| ApiError::message(500, e.to_string()))?;
    let port = listener.local_addr().map_err(|e| ApiError::message(500, e.to_string()))?.port();
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let flow_id = uuid_v4();
    let stop = Abort::default();
    with_flows(|m| m.insert(flow_id.clone(), Flow { owner: me, status: "waiting", message: None, next, stop: stop.clone() }));

    let to_open = authorize_url(&ctx, &p, &client, &redirect, &state, &challenge);
    let fid = flow_id.clone();
    let ws_id = ws.map(|w| w.id);
    tauri::async_runtime::spawn(async move {
        let serve = async {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { continue };
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let target = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                let u = url::Url::parse(&format!("http://127.0.0.1{target}")).ok();
                let reply = |status: u16, title: &str, body: &str| {
                    let html = page(title, body);
                    format!("HTTP/1.1 {status} {}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{html}", if status == 200 { "OK" } else { "Bad Request" }, html.len())
                };
                let Some(u) = u.filter(|u| u.path() == "/callback") else {
                    let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
                    continue;
                };
                let q: HashMap<String, String> = u.query_pairs().into_owned().collect();
                if q.get("state") != Some(&state) {
                    let _ = sock.write_all(reply(400, "That link has expired", "Go back to climbOS and press Connect again.").as_bytes()).await;
                    continue;
                }
                let Some(code) = q.get("code") else {
                    finish(&fid, "cancelled", Some("Connecting was cancelled.".into()));
                    let _ = sock.write_all(reply(200, "Cancelled", "Nothing was connected. You can close this tab.").as_bytes()).await;
                    return;
                };
                let out = complete(&ctx, &caller, &p, &client, ws_id.as_deref(), code, &redirect, &verifier).await;
                let answer = match out {
                    Ok(label) => {
                        finish(&fid, "done", Some(format!("Connected {label}.")));
                        reply(200, &format!("{} is connected", p.label), "You can close this tab and go back to climbOS.")
                    }
                    Err(message) => {
                        finish(&fid, "failed", Some(message.clone()));
                        reply(200, "Not connected", &format!("{message} You can close this tab."))
                    }
                };
                let _ = sock.write_all(answer.as_bytes()).await;
                return;
            }
        };
        tokio::select! {
            _ = serve => {}
            _ = stop.aborted() => {}
            _ = tokio::time::sleep(WAIT) => finish(&fid, "failed", Some("Connecting took too long. Try again.".into())),
        }
    });
    open_in_browser(&req.ctx, &to_open);
    Ok(Reply::ok(json!({ "flow": flow_id })))
}

fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    let _ = SystemRandom::new().fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default()
}

/// Search Console sites and Analytics properties the Google account can read.
async fn google_lists(token: &str) -> (Vec<String>, Vec<Value>) {
    let get = |url: &'static str| async move {
        match http().get(url).header("authorization", format!("Bearer {token}")).send().await {
            Ok(r) if r.status().is_success() => r.text().await.ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(json!({})),
            _ => json!({}),
        }
    };
    let (sc, ga) = tokio::join!(get("https://www.googleapis.com/webmasters/v3/sites"), get("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200"));
    let sites = sc["siteEntry"].as_array().map(|a| a.iter().filter(|s| s["siteUrl"].is_string() && s["permissionLevel"] != "siteUnverifiedUser").map(|s| text(s.get("siteUrl"))).collect()).unwrap_or_default();
    let properties = ga["accountSummaries"]
        .as_array()
        .map(|a| {
            a.iter()
                .flat_map(|x| x["propertySummaries"].as_array().cloned().unwrap_or_default())
                .filter(|p| p["property"].is_string())
                .map(|p| {
                    let prop = text(p.get("property"));
                    json!({ "id": prop.trim_start_matches("properties/"), "name": p["displayName"].as_str().map(str::to_string).unwrap_or(prop.clone()) })
                })
                .collect()
        })
        .unwrap_or_default();
    (sites, properties)
}

#[allow(clippy::too_many_arguments)]
async fn complete(ctx: &Ctx, caller: &Caller, p: &Provider, client: &Client, ws: Option<&str>, code: &str, redirect: &str, verifier: &str) -> Result<String, String> {
    if p.kind == Kind::Meta {
        return complete_meta(ctx, caller, client, ws, code, redirect).await;
    }
    let u = urls(ctx);
    let token_url = if p.microsoft { u.ms_token.as_str() } else { u.google_token.as_str() };
    let scope = p.scopes.join(" ");
    let mut form: Vec<(&str, &str)> = vec![("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect), ("client_id", &client.id), ("client_secret", &client.secret), ("code_verifier", verifier)];
    if p.microsoft {
        form.push(("scope", &scope));
    }
    let body: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(form).finish();
    let res = http().post(token_url).header("content-type", "application/x-www-form-urlencoded").body(body).send().await;
    let (ok, t) = match res {
        Ok(r) => {
            let ok = r.status().is_success();
            (ok, r.text().await.ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(json!({})))
        }
        Err(e) => {
            eprintln!("[connections] {} failed: {e}", p.label);
            return Err(format!("We couldn't connect {}. Try again.", p.label));
        }
    };
    let access = t.get("access_token").and_then(Value::as_str).filter(|_| ok).ok_or_else(|| format!("{} didn't accept the sign-in. Try again.", p.label))?;
    let refresh = t.get("refresh_token").and_then(Value::as_str).ok_or_else(|| format!("{} didn't give climbOS lasting access. Remove climbOS from your account's connected apps, then connect again.", p.label))?;
    if !p.required.is_empty() {
        let granted: Vec<String> = scopes_of(&t).iter().map(|s| s.to_lowercase().replace("https://graph.microsoft.com/", "")).collect();
        if !p.required.iter().all(|s| granted.contains(&s.to_lowercase())) {
            return Err("Allow every permission on the consent screen, then connect again.".into());
        }
    }
    let address = address_from_id_token(t.get("id_token").and_then(Value::as_str)).ok_or_else(|| format!("{} didn't say which account you signed in with. Try again.", p.label))?;
    let secret = if p.kind == Kind::GoogleAds { json!({ "refresh_token": refresh }).to_string() } else { refresh.to_string() };
    let sealed = seal_for(ctx, &secret).ok_or("This Mac can't encrypt the connection yet. Restart climbOS and try again.")?;
    let scopes = json!(scopes_of(&t));
    let ws = json!(ws);
    let saved = match p.kind {
        Kind::Google => {
            let (sites, properties) = google_lists(access).await;
            call_as(ctx, caller, "save_connection", &[("ws", ws), ("provider_in", json!("google")), ("external_id_in", json!(address)), ("label", json!(address)), ("scopes_in", scopes), ("secret", json!(sealed)), ("settings_in", json!({ "searchConsoleSites": sites, "analyticsProperties": properties }))]).await
        }
        Kind::GoogleAds => {
            let developer = env_value(ctx, "GOOGLE_ADS_DEVELOPER_TOKEN").unwrap_or_default().trim().to_string();
            let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            let settings = match ads::google_discover_customers(&u.ads, access, &developer).await {
                Ok(customers) => json!({ "customers": customers, "discoveredAt": now, "discoveryError": null }),
                Err(_) => json!({ "customers": [], "discoveredAt": now, "discoveryError": "Couldn't list the ad accounts." }),
            };
            call_as(ctx, caller, "save_connection", &[("ws", ws), ("provider_in", json!("google_ads")), ("external_id_in", json!(address)), ("label", json!(address)), ("scopes_in", scopes), ("secret", json!(sealed)), ("settings_in", settings)]).await
        }
        Kind::Meta => unreachable!("Meta saves in complete_meta"),
        Kind::Gmail | Kind::Outlook => {
            let provider = if p.kind == Kind::Gmail { "gmail" } else { "outlook" };
            call_as(ctx, caller, "save_outreach_mailbox", &[("ws", ws), ("provider_in", json!(provider)), ("address_in", json!(address)), ("scopes_in", scopes), ("secret", json!(sealed))]).await
        }
        Kind::SeedGmail | Kind::SeedOutlook => {
            let provider = if p.kind == Kind::SeedGmail { "gmail" } else { "outlook" };
            call_as(ctx, caller, "admin_save_seed_mailbox", &[("provider_in", json!(provider)), ("address_in", json!(address)), ("purposes_in", json!(["placement"])), ("auth_in", json!("oauth")), ("secret_in", json!(sealed)), ("scopes_in", scopes)]).await
        }
    };
    saved.map(|_| address).map_err(|e| readable(&e, &format!("We couldn't connect {}. Try again.", p.label)))
}

/// Meta's exchange (no PKCE, a long-lived access token instead of a refresh token), discovery and save.
async fn complete_meta(ctx: &Ctx, caller: &Caller, client: &Client, ws: Option<&str>, code: &str, redirect: &str) -> Result<String, String> {
    let u = urls(ctx).ads;
    let fallback = "We couldn't connect Meta. Try again.".to_string();
    let log = |e: &ads::AdsError| eprintln!("[connections] meta-ads failed: {e}");
    let (mut token, mut expires) = ads::meta_exchange_code(&u, &client.id, &client.secret, redirect, code).await.map_err(|e| (log(&e), fallback.clone()).1)?;
    // A token from a code is normally long-lived already; swap it if not.
    if expires.is_some_and(|at| at - chrono::Utc::now().timestamp_millis() < WEEK_MS) {
        (token, expires) = ads::meta_long_lived_token(&u, &client.id, &client.secret, &token).await.map_err(|e| (log(&e), fallback.clone()).1)?;
    }
    let proof = ads::meta_app_secret_proof(&token, &client.secret);
    let found = ads::meta_discover(&u, &token, Some(&proof)).await.map_err(|e| (log(&e), fallback.clone()).1)?;
    let user_id = found["user"]["id"].as_str().unwrap_or("").to_string();
    if user_id.is_empty() {
        return Err("Meta didn't say who signed in. Try again.".into());
    }
    let name = found["user"]["name"].as_str().unwrap_or("").to_string();
    let expires_at = expires.and_then(chrono::DateTime::from_timestamp_millis).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    let tokens = json!({ "access_token": token, "expires_at": expires_at });
    let sealed = seal_for(ctx, &tokens.to_string()).ok_or("This Mac can't encrypt the connection yet. Restart climbOS and try again.")?;
    let scopes = if super::env_set(ctx, "META_ADS_LOGIN_CONFIG_ID") { json!([]) } else { json!(ads::META_ADS_SCOPES) };
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let settings = json!({ "adAccounts": found["adAccounts"], "pages": found["pages"], "tokenExpiresAt": expires_at, "discoveredAt": now, "discoveryError": null });
    call_as(ctx, caller, "save_connection", &[("ws", json!(ws)), ("provider_in", json!("meta_ads")), ("external_id_in", json!(user_id)), ("label", json!(name)), ("scopes_in", scopes), ("secret", json!(sealed)), ("settings_in", settings)])
        .await
        .map(|_| name)
        .map_err(|e| readable(&e, &fallback))
}

/// For tests: the flow's state.
#[cfg(test)]
pub fn flow_status(id: &str) -> Option<(&'static str, Option<String>)> {
    with_flows(|m| m.get(id).map(|f| (f.status, f.message.clone())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_urls_and_tokens() {
        let c = Client { id: "cid".into(), secret: "s".into() };
        let ctx = Ctx::new(std::env::temp_dir(), None, None);
        let g = authorize_url(&ctx, &provider("gmail").unwrap(), &c, "http://127.0.0.1:5/callback", "st", "ch");
        assert!(g.starts_with("https://accounts.google.com/o/oauth2/v2/auth?client_id=cid&redirect_uri=http%3A%2F%2F127.0.0.1%3A5%2Fcallback&response_type=code&scope=openid+email+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.modify+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.readonly&state=st&code_challenge=ch&code_challenge_method=S256&access_type=offline&prompt=consent"));
        let m = authorize_url(&ctx, &provider("outlook").unwrap(), &c, "r", "st", "ch");
        assert!(m.contains("response_mode=query&prompt=select_account"));
        assert!(m.contains("Calendars.Read"), "Outlook asks for read-only calendar");
        let seed = authorize_url(&ctx, &provider("seed-gmail").unwrap(), &c, "r", "st", "ch");
        assert!(!seed.contains("calendar"), "seed mailboxes stay mail-only");
        // Calendar isn't required: a sign-in that leaves it unticked still connects.
        assert!(!provider("gmail").unwrap().required.iter().any(|s| s.contains("calendar")));
        assert!(!provider("outlook").unwrap().required.iter().any(|s| s.contains("calendars")));
        let token = format!("x.{}.y", URL_SAFE_NO_PAD.encode(r#"{"email":" Person@Example.com "}"#));
        assert_eq!(address_from_id_token(Some(&token)), Some("person@example.com".into()));
        assert_eq!(address_from_id_token(Some("x.e30.y")), None);
        assert_eq!(scopes_of(&json!({ "scope": "openid email https://www.googleapis.com/auth/gmail.modify" })).len(), 3);
        assert_eq!(scopes_of(&json!({ "scope": "Mail.Send+Mail.ReadWrite" })), vec!["Mail.Send".to_string(), "Mail.ReadWrite".to_string()]);
        assert_eq!(uuid_v4().len(), 36);
    }
}
