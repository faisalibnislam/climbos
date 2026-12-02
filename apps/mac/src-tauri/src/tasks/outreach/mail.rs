//! Sending from a mailbox: ports of apps/worker/src/outreach/{providers.ts (Gmail API and Microsoft Graph `send`),
//! imap.ts (`connectionOptions` and the SMTP `send` of climbOS's pool mailboxes), deps.ts (`openClient` with sealed
//! connections, `needsSignIn`, the pool checks)} and apps/worker/src/tasks/own-mailbox.ts (`refreshAccessToken` and
//! the three errors).
//!
//! Gmail and Graph go through the task's HTTP client (a fake in tests); SMTP through the shell's mail.rs (lettre, step
//! by step, so a refusal before DATA is told apart from a failure after it). Tests send SMTP to a local fake server.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::mime::envelope_recipients;
use crate::tasks::crypto::{b64, b64url};
use crate::tasks::db::text;
use crate::tasks::http::{HttpErrorKind, HttpRequest, HttpResponse};
use crate::tasks::{TaskCtx, TaskError};

/// Why a mailbox didn't send (own-mailbox.ts's errors, deps.ts `NotReady`).
#[derive(Debug, Clone, PartialEq)]
pub enum MailError {
    /// The provider refused the sign-in: the owner connects the mailbox again (ReconnectError).
    Reconnect(String),
    /// The provider refused this one message (RejectedError): skip the person, go on.
    Rejected(String),
    /// Anything else (ProviderError): stop and try again later. `status` 0 means nobody knows whether it left.
    Provider { message: String, status: u16 },
    /// Sending can't start now (NotReady): switched off, a pool mailbox paused or being reconnected.
    NotReady(String),
    /// The database failed: the job fails and the runner retries.
    Db(String),
}

impl MailError {
    pub fn message(&self) -> &str {
        match self {
            MailError::Reconnect(m) | MailError::Rejected(m) | MailError::NotReady(m) | MailError::Db(m) => m,
            MailError::Provider { message, .. } => message,
        }
    }

    /// Refused before anything left (engine.ts `refused`): the claim is freed and the email can go again later.
    pub fn refused(&self) -> bool {
        match self {
            MailError::Reconnect(_) | MailError::Rejected(_) | MailError::NotReady(_) => true,
            MailError::Provider { status, .. } => (400..500).contains(status) && *status != 408,
            MailError::Db(_) => false,
        }
    }
}

impl From<TaskError> for MailError {
    fn from(e: TaskError) -> Self {
        MailError::Db(e.0)
    }
}

impl From<crate::db::DbError> for MailError {
    fn from(e: crate::db::DbError) -> Self {
        MailError::Db(e.message)
    }
}

fn provider_err(message: impl Into<String>, status: u16) -> MailError {
    MailError::Provider { message: message.into(), status }
}

/// What the provider says about a sent message.
#[derive(Debug, Clone, PartialEq)]
pub struct SentRef {
    pub provider_message_id: Option<String>,
    pub provider_thread_id: Option<String>,
    pub rfc_message_id: String,
}

/// SMTP settings for a pool mailbox (imap.ts `connectionOptions`, the SMTP half).
#[derive(Debug, Clone, PartialEq)]
pub struct Smtp {
    pub host: String,
    pub port: u16,
    pub secure: bool,
    pub require_tls: bool,
    pub ignore_tls: bool,
    pub user: String,
    pub pass: String,
}

fn is_loopback_name(h: &str) -> bool {
    let h = h.to_ascii_lowercase();
    if h == "localhost" || h == "::1" || h == "[::1]" {
        return true;
    }
    let parts: Vec<&str> = h.split('.').collect();
    parts.len() == 4 && parts[0] == "127" && parts[1..].iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// imap.ts `connectionOptions` for SMTP: TLS on 465, STARTTLS elsewhere; plain text only to this computer.
pub fn smtp_options(provider: &str, address: &str, password: &str, smtp_host: Option<&str>, smtp_port: Option<u16>) -> Smtp {
    let (default_host, default_port) = match provider {
        "yahoo" => ("smtp.mail.yahoo.com", 465),
        "gmail" => ("smtp.gmail.com", 465),
        "outlook" => ("smtp.office365.com", 587),
        _ => ("", 465),
    };
    let given = smtp_host.map(str::trim).filter(|h| !h.is_empty());
    let host = given.unwrap_or(default_host).to_string();
    let port = smtp_port.unwrap_or(if given.is_some() { 465 } else { default_port });
    let local = is_loopback_name(&host);
    Smtp { secure: port == 465, require_tls: port != 465 && !local, ignore_tls: port != 465 && local, host, port, user: address.into(), pass: password.into() }
}

/// IMAP settings for a pool or seed mailbox (imap.ts `connectionOptions`, the IMAP half).
#[derive(Debug, Clone, PartialEq)]
pub struct Imap {
    pub host: String,
    pub port: u16,
    pub secure: bool,
    pub user: String,
    pub pass: String,
}

/// imap.ts `connectionOptions` for IMAP: TLS on 993, and anywhere but this computer.
pub fn imap_options(provider: &str, address: &str, password: &str, imap_host: Option<&str>, imap_port: Option<u16>) -> Imap {
    let default_host = match provider {
        "yahoo" => "imap.mail.yahoo.com",
        "gmail" => "imap.gmail.com",
        "outlook" => "outlook.office365.com",
        _ => "",
    };
    let host = imap_host.map(str::trim).filter(|h| !h.is_empty()).unwrap_or(default_host).to_string();
    let port = imap_port.unwrap_or(993);
    Imap { secure: port == 993 || !is_loopback_name(&host), host, port, user: address.into(), pass: password.into() }
}

/// Graph's Inbox and Junk Email folder ids, read once per client.
pub type GraphFolders = std::sync::Arc<Mutex<Option<(String, String)>>>;

/// A mailbox that can send and read.
#[derive(Clone)]
pub enum Client {
    Gmail { token: String },
    Graph { token: String, folders: GraphFolders },
    /// climbOS's pool mailboxes and staff's seed mailboxes: SMTP sends, IMAP reads.
    Smtp { address: String, smtp: Smtp, imap: Imap },
}

/// providers.ts `api`: one call with the access token, its errors as the engine reads them.
async fn api(ctx: &TaskCtx, token: &str, method: &str, url: &str, content_type: Option<&str>, body: Vec<u8>) -> Result<(u16, Option<Value>), MailError> {
    api_with(ctx, token, method, url, content_type, body, &[]).await.map(|(status, json, _)| (status, json))
}

/// `api` with extra headers (they replace `accept`), also giving a body that isn't JSON (Graph's `$value`).
pub(crate) async fn api_with(ctx: &TaskCtx, token: &str, method: &str, url: &str, content_type: Option<&str>, body: Vec<u8>, extra: &[(&str, &str)]) -> Result<(u16, Option<Value>, Option<Vec<u8>>), MailError> {
    let mut headers = vec![("authorization".to_string(), format!("Bearer {token}"))];
    if !extra.iter().any(|(k, _)| k.eq_ignore_ascii_case("accept")) {
        headers.push(("accept".to_string(), "application/json".to_string()));
    }
    if let Some(t) = content_type {
        headers.push(("content-type".into(), t.into()));
    }
    headers.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    let res: HttpResponse = ctx
        .http
        .send(HttpRequest { method: method.into(), url: url.into(), headers, body, timeout_ms: 30_000, ..Default::default() })
        .await
        .map_err(|e| provider_err(format!("Couldn't reach the mailbox ({}).", if e.kind == HttpErrorKind::Timeout { "TimeoutError" } else { "TypeError" }), 0))?;
    let status = res.status;
    match status {
        401 => return Err(MailError::Reconnect("The mailbox refused the sign-in.".into())),
        403 => {
            let t = res.text().to_lowercase();
            let permission = ["insufficient", "scope", "permission", "erroraccessdenied"].iter().any(|w| t.contains(w)) || t.contains("access denied") || t.contains("accessdenied");
            if permission {
                return Err(MailError::Reconnect("The mailbox didn't give climbOS permission for this.".into()));
            }
            return Err(provider_err("The mailbox refused the request (403).", 403));
        }
        429 => return Err(provider_err("The mailbox asked climbOS to slow down.", 429)),
        404 => return Ok((404, None, None)),
        400 => return Err(MailError::Rejected("The mailbox refused this request.".into())),
        s if !(200..300).contains(&s) => return Err(provider_err(format!("The mailbox answered {s}."), s)),
        202 | 204 => return Ok((status, Some(json!({})), None)),
        _ => {}
    }
    let json_type = res.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("content-type") && v.to_ascii_lowercase().contains("json"));
    if json_type {
        return Ok((status, Some(res.json().unwrap_or_else(|| json!({}))), None));
    }
    Ok((status, None, Some(res.body)))
}

impl Client {
    /// Sends one RFC 5322 message. `thread_id` keeps a Gmail reply in its thread.
    pub async fn send(&self, ctx: &TaskCtx, raw: &[u8], thread_id: Option<&str>, rfc_message_id: &str) -> Result<SentRef, MailError> {
        match self {
            Client::Gmail { token } => {
                let base = "https://gmail.googleapis.com/gmail/v1/users/me";
                let body = match thread_id {
                    Some(t) if !t.is_empty() => json!({ "raw": b64url(raw), "threadId": t }),
                    _ => json!({ "raw": b64url(raw) }),
                };
                let (_, r) = api(ctx, token, "POST", &format!("{base}/messages/send"), Some("application/json"), body.to_string().into_bytes()).await?;
                let r = r.unwrap_or(Value::Null);
                let Some(id) = r["id"].as_str().filter(|s| !s.is_empty()).map(String::from) else {
                    return Err(provider_err("Gmail didn't confirm the message.", 0));
                };
                // The Message-ID Gmail kept (it may replace ours); ours when that can't be read.
                let mut rfc = rfc_message_id.to_string();
                let url = format!("{base}/messages/{}?format=metadata&metadataHeaders=Message-ID", encode_uri_component(&id));
                if let Ok((_, Some(meta))) = api(ctx, token, "GET", &url, None, Vec::new()).await {
                    if let Some(v) = meta["payload"]["headers"].as_array().and_then(|h| h.iter().find(|x| x["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case("message-id")))).and_then(|x| x["value"].as_str()) {
                        rfc = v.to_string();
                    }
                }
                let thread = r["threadId"].as_str().filter(|s| !s.is_empty()).map(String::from).or_else(|| thread_id.filter(|s| !s.is_empty()).map(String::from));
                Ok(SentRef { provider_message_id: Some(id), provider_thread_id: thread, rfc_message_id: rfc })
            }
            Client::Graph { token, .. } => {
                let base = "https://graph.microsoft.com/v1.0/me";
                api(ctx, token, "POST", &format!("{base}/sendMail"), Some("text/plain"), b64(raw).into_bytes()).await?;
                // sendMail answers 202 with no body; the copy in Sent Items carries the ids (it may take a moment).
                let filter = format!("internetMessageId eq '{}'", rfc_message_id.replace('\'', "''"));
                let q = format!("$filter={}&$select=id,conversationId,parentFolderId&$top=1", encode_uri_component(&filter));
                let found = match api(ctx, token, "GET", &format!("{base}/mailFolders/sentitems/messages?{q}"), None, Vec::new()).await {
                    Ok((_, Some(v))) => v["value"].get(0).cloned(),
                    _ => None,
                };
                let found = found.unwrap_or(Value::Null);
                Ok(SentRef {
                    provider_message_id: found["id"].as_str().map(String::from),
                    provider_thread_id: found["conversationId"].as_str().map(String::from).or_else(|| thread_id.filter(|s| !s.is_empty()).map(String::from)),
                    rfc_message_id: rfc_message_id.into(),
                })
            }
            Client::Smtp { address, smtp, .. } => {
                let to = envelope_recipients(raw);
                if to.is_empty() {
                    return Err(MailError::Rejected("The email has no recipient.".into()));
                }
                let req = json!({ "op": "send", "host": smtp.host, "port": smtp.port, "secure": smtp.secure, "requireTls": smtp.require_tls, "ignoreTls": smtp.ignore_tls,
                                  "user": smtp.user, "pass": smtp.pass, "from": address, "to": to, "raw": b64(raw) });
                let req: crate::mail::SmtpRequest = serde_json::from_value(req).map_err(|e| provider_err(e.to_string(), 0))?;
                let out = tokio::task::spawn_blocking(move || crate::mail::smtp_run(req)).await.map_err(|e| provider_err(format!("The mail server didn't confirm the email ({e})."), 0))?;
                match out {
                    Ok(_) => Ok(SentRef { provider_message_id: None, provider_thread_id: None, rfc_message_id: rfc_message_id.into() }),
                    Err(e) => Err(smtp_error(&e)),
                }
            }
        }
    }
}

/// encodeURIComponent.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// imap.ts `send`'s catch: the shell's SMTP error as the engine reads it.
pub fn smtp_error(raw: &str) -> MailError {
    let e: Value = serde_json::from_str(raw).unwrap_or_else(|_| json!({ "message": raw }));
    let code = e["code"].as_str().unwrap_or("");
    let response = e["responseCode"].as_u64().map(|n| n as u16);
    if code == "EAUTH" || response == Some(535) || response == Some(534) {
        return MailError::Reconnect("The mailbox refused its password.".into());
    }
    let before_data = e["beforeSend"].as_bool() == Some(true) || code == "EENVELOPE";
    if before_data {
        if response.unwrap_or(0) >= 500 && e["command"].as_str().is_some_and(|c| c.to_ascii_uppercase().contains("RCPT")) {
            return MailError::Rejected("The mail server refused this address.".into());
        }
        let what = match response {
            Some(r) => r.to_string(),
            None if !code.is_empty() => code.to_string(),
            None => "no answer".to_string(),
        };
        return provider_err(format!("The mail server didn't take the email ({what})."), if response == Some(421) || response == Some(451) { 429 } else { 421 });
    }
    // Handed over, or the connection broke while handing it over: nobody knows whether it left.
    provider_err(format!("The mail server didn't confirm the email ({}).", if code.is_empty() { "Error" } else { code }), 0)
}

// ---------------------------------------------------------------- tokens (own-mailbox.ts)

/// Must match apps/web/src/lib/outreach-mailbox.ts.
pub const OUTLOOK_SCOPES: [&str; 5] = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.Send", "https://graph.microsoft.com/Mail.ReadBasic"];

/// A fresh access token, and Microsoft's new refresh token when it handed one back.
pub async fn refresh_access_token(ctx: &TaskCtx, provider: &str, refresh_token: &str, client_id: &str, client_secret: &str, granted: &[String]) -> Result<(String, Option<String>), MailError> {
    let (url, mut form) = if provider == "gmail" {
        ("https://oauth2.googleapis.com/token", vec![("grant_type", "refresh_token".to_string())])
    } else {
        ("https://login.microsoftonline.com/common/oauth2/v2.0/token", vec![("grant_type", "refresh_token".to_string())])
    };
    form.push(("refresh_token", refresh_token.into()));
    form.push(("client_id", client_id.into()));
    form.push(("client_secret", client_secret.into()));
    if provider != "gmail" {
        let graph = granted.iter().any(|s| s.to_ascii_lowercase().contains("graph.microsoft.com/"));
        let scopes: Vec<String> = if graph { granted.to_vec() } else { OUTLOOK_SCOPES.iter().map(|s| s.to_string()).collect() };
        form.push(("scope", scopes.join(" ")));
    }
    let body = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(form.iter().map(|(k, v)| (*k, v.as_str()))).finish();
    let res = ctx
        .http
        .send(HttpRequest {
            method: "POST".into(),
            url: url.into(),
            headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into()), ("accept".into(), "application/json".into())],
            body: body.into_bytes(),
            timeout_ms: 20_000,
            ..Default::default()
        })
        .await
        .map_err(|e| provider_err(format!("Couldn't reach the sign-in service ({}).", if e.kind == HttpErrorKind::Timeout { "TimeoutError" } else { "TypeError" }), 0))?;
    let j = res.json().unwrap_or_else(|| json!({}));
    let access = j["access_token"].as_str().filter(|s| !s.is_empty());
    let Some(access) = access.filter(|_| res.ok()) else {
        let err = j["error"].as_str().unwrap_or("");
        if err == "invalid_grant" || err == "interaction_required" || res.status == 401 {
            return Err(MailError::Reconnect("The mailbox's sign-in expired or was revoked.".into()));
        }
        let extra = if err.is_empty() { String::new() } else { format!(" ({err})") };
        return Err(provider_err(format!("The sign-in service answered {}{extra}.", res.status), res.status));
    };
    let new_refresh = if provider == "gmail" { None } else { j["refresh_token"].as_str().filter(|r| !r.is_empty() && *r != refresh_token).map(String::from) };
    Ok((access.to_string(), new_refresh))
}

/// Access tokens per mailbox, kept 45 minutes (deps.ts `tokens`).
fn tokens() -> &'static Mutex<HashMap<String, (String, Instant)>> {
    static T: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

/// Forgets cached access tokens (tests).
#[cfg(test)]
pub fn clear_token_cache() {
    tokens().lock().unwrap().clear();
}

// ---------------------------------------------------------------- opening a mailbox (deps.ts)

/// The mailbox fields `openClient` and `needsSignIn` read.
#[derive(Debug, Clone, Default)]
pub struct MailboxRef {
    pub id: String,
    pub workspace_id: String,
    pub connection_id: Option<String>,
    pub source: String,
    pub pool_mailbox_id: Option<String>,
    pub provider: String,
    pub address: String,
}

fn provider_name(p: &str) -> &'static str {
    if p == "gmail" {
        "Gmail"
    } else {
        "Outlook"
    }
}

/// CONNECTIONS_KEY from the worker's environment.
pub fn key_of(ctx: &TaskCtx) -> Option<[u8; 32]> {
    crate::api::secrets::parse_key(&ctx.env.get("CONNECTIONS_KEY")?)
}

/// `needsSignIn`: marks a mailbox as needing a new sign-in, once, and tells the owners.
pub async fn needs_sign_in(ctx: &TaskCtx, m: &MailboxRef) -> Result<(), MailError> {
    if m.source == "managed" {
        return pool_refused(ctx, m).await;
    }
    let why = format!("{} needs you to sign in again.", provider_name(&m.provider));
    let mut tx = ctx.db.as_service().await?;
    let rows = tx
        .query("update public.outreach_mailboxes set status = 'error', status_reason = $3, updated_at = now() where id = $1 and workspace_id = $2 and status <> 'error' returning id", &[json!(m.id), json!(m.workspace_id), json!(why)])
        .await?;
    if let Some(c) = &m.connection_id {
        tx.query("update public.connections set status = 'error', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2", &[json!(c), json!(m.workspace_id), json!(why)]).await?;
    }
    if !rows.is_empty() {
        tx.query(
            "select public.notify($1, 'outreach.reconnect', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')",
            &[json!(m.workspace_id), json!(format!("Sign in to {} again", m.address)), json!(format!("{} stopped letting climbOS use this mailbox. Sending from it is on hold until you sign in again.", provider_name(&m.provider)))],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `poolRefused`: a climbOS pool mailbox refused its password. It's paused for staff and Admins are told once.
pub async fn pool_refused(ctx: &TaskCtx, m: &MailboxRef) -> Result<(), MailError> {
    let Some(pool) = &m.pool_mailbox_id else { return Ok(()) };
    let mut tx = ctx.db.as_service().await?;
    let rows = tx
        .query(
            "update public.outreach_pool_mailboxes set status = 'paused', status_reason = 'The mail server refused its password.', last_error = 'The mail server refused its password.', updated_at = now()
             where id = $1 and status = 'active' returning id",
            &[json!(pool)],
        )
        .await?;
    if !rows.is_empty() {
        tx.query(
            "select public.notify($1, 'outreach.reconnect', $2, $3, '/admin/outreach', 'owners')",
            &[json!(m.workspace_id), json!(format!("climbOS sending mailbox {} needs its password again", m.address)), json!("Its mail server refused the saved app password, so it's paused. An Admin can enter a new one in Admin › Managed sending.")],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `openPoolClient`: SMTP for one of climbOS's pool mailboxes, or NotReady when managed sending can't use it now.
async fn open_pool_client(ctx: &TaskCtx, m: &MailboxRef, key: &[u8; 32]) -> Result<Client, MailError> {
    let mut tx = ctx.db.as_service().await?;
    let on = tx.row("select public.outreach_managed_enabled() as on", &[]).await?.is_some_and(|r| r["on"] == json!(true));
    if !on {
        return Err(MailError::NotReady("climbOS managed sending is switched off.".into()));
    }
    let p = tx.row("select id, status, password_ciphertext, smtp_host, smtp_port, imap_host, imap_port from public.outreach_pool_mailboxes where id = $1", &[json!(m.pool_mailbox_id)]).await?;
    tx.commit().await?;
    let Some(p) = p else { return Err(MailError::NotReady("This climbOS sending mailbox was removed from the pool.".into())) };
    if text(&p, "status").as_deref() != Some("active") {
        return Err(MailError::NotReady("climbOS paused this sending mailbox.".into()));
    }
    let Some(sealed) = text(&p, "password_ciphertext").filter(|s| !s.is_empty()) else {
        return Err(MailError::NotReady("climbOS is reconnecting this sending mailbox.".into()));
    };
    let password = crate::api::secrets::open(&sealed, key, None)
        .map_err(|_| MailError::NotReady("This climbOS sending mailbox's password was saved on another team key. An Admin enters it again in Admin › Managed sending.".into()))?;
    let port = p["smtp_port"].as_u64().filter(|n| *n > 0).map(|n| n as u16);
    let imap_port = p["imap_port"].as_u64().filter(|n| *n > 0).map(|n| n as u16);
    Ok(Client::Smtp {
        address: m.address.clone(),
        smtp: smtp_options(&m.provider, &m.address, &password, text(&p, "smtp_host").as_deref(), port),
        imap: imap_options(&m.provider, &m.address, &password, text(&p, "imap_host").as_deref(), imap_port),
    })
}

/// `openClient`: a client for one mailbox, with a fresh access token (kept 45 minutes).
pub async fn open_client(ctx: &TaskCtx, m: &MailboxRef) -> Result<Client, MailError> {
    let Some(key) = key_of(ctx) else { return Err(MailError::NotReady("Sending from mailboxes isn't switched on yet.".into())) };
    if m.source == "managed" {
        return open_pool_client(ctx, m, &key).await;
    }
    let (id_var, secret_var) = if m.provider == "gmail" { ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET") } else { ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET") };
    let (Some(client_id), Some(client_secret)) = (ctx.env.get(id_var), ctx.env.get(secret_var)) else {
        return Err(MailError::NotReady("Sending from mailboxes isn't switched on yet.".into()));
    };
    let make = |token: String| if m.provider == "gmail" { Client::Gmail { token } } else { Client::Graph { token, folders: Default::default() } };
    if let Some((t, until)) = tokens().lock().unwrap().get(&m.id) {
        if *until > Instant::now() {
            return Ok(make(t.clone()));
        }
    }
    let conn = ctx.db.service_row("select id, secret_ciphertext, scopes from public.connections where id = $1 and workspace_id = $2", &[json!(m.connection_id), json!(m.workspace_id)]).await?;
    let sealed = conn.as_ref().and_then(|c| text(c, "secret_ciphertext")).filter(|s| !s.is_empty());
    let Some(sealed) = sealed else {
        needs_sign_in(ctx, m).await?;
        return Err(MailError::Reconnect("The mailbox's sign-in is missing.".into()));
    };
    let conn = conn.unwrap_or(Value::Null);
    let Ok(refresh) = crate::api::secrets::open(&sealed, &key, None) else {
        needs_sign_in(ctx, m).await?;
        return Err(MailError::Reconnect("The mailbox's saved sign-in couldn't be opened.".into()));
    };
    let scopes: Vec<String> = conn["scopes"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default();
    match refresh_access_token(ctx, &m.provider, &refresh, &client_id, &client_secret, &scopes).await {
        Ok((access, new_refresh)) => {
            if let Some(r) = new_refresh {
                let sealed = crate::api::secrets::seal(&r, &key, None).map_err(MailError::Db)?;
                ctx.db.service_rows("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", &[conn["id"].clone(), json!(m.workspace_id), json!(sealed)]).await?;
            }
            tokens().lock().unwrap().insert(m.id.clone(), (access.clone(), Instant::now() + Duration::from_secs(45 * 60)));
            Ok(make(access))
        }
        Err(e) => {
            if matches!(e, MailError::Reconnect(_)) {
                needs_sign_in(ctx, m).await?;
            }
            Err(e)
        }
    }
}

/// A pool mailbox's send with deps.ts's guard: a refused password pauses the pool mailbox for staff.
pub async fn send_guarded(ctx: &TaskCtx, m: &MailboxRef, c: &Client, raw: &[u8], thread_id: Option<&str>, rfc: &str) -> Result<SentRef, MailError> {
    let out = c.send(ctx, raw, thread_id, rfc).await;
    if m.source == "managed" {
        if let Err(MailError::Reconnect(_)) = &out {
            pool_refused(ctx, m).await?;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smtp_options_follow_the_port_and_host() {
        let o = smtp_options("gmail", "a@x.test", "pw", None, None);
        assert_eq!((o.host.as_str(), o.port, o.secure, o.require_tls), ("smtp.gmail.com", 465, true, false));
        let o = smtp_options("outlook", "a@x.test", "pw", None, None);
        assert_eq!((o.host.as_str(), o.port, o.secure, o.require_tls, o.ignore_tls), ("smtp.office365.com", 587, false, true, false));
        let o = smtp_options("outlook", "a@x.test", "pw", Some(" mail.x.test "), None);
        assert_eq!((o.host.as_str(), o.port, o.secure), ("mail.x.test", 465, true));
        let o = smtp_options("gmail", "a@x.test", "pw", Some("127.0.0.1"), Some(2525));
        assert_eq!((o.secure, o.require_tls, o.ignore_tls), (false, false, true));
    }

    #[test]
    fn smtp_errors_as_the_engine_reads_them() {
        assert!(matches!(smtp_error(r#"{"code":"EAUTH","message":"x","beforeSend":true}"#), MailError::Reconnect(_)));
        assert_eq!(smtp_error(r#"{"code":"EENVELOPE","responseCode":550,"command":"RCPT TO","beforeSend":true}"#), MailError::Rejected("The mail server refused this address.".into()));
        assert_eq!(smtp_error(r#"{"code":"EENVELOPE","responseCode":451,"command":"MAIL FROM","beforeSend":true}"#), provider_err("The mail server didn't take the email (451).", 429));
        assert_eq!(smtp_error(r#"{"code":"ECONNECTION","command":"CONN","beforeSend":true}"#), provider_err("The mail server didn't take the email (ECONNECTION).", 421));
        let after = smtp_error(r#"{"code":"EMESSAGE","responseCode":554,"command":"DATA","beforeSend":false}"#);
        assert_eq!(after, provider_err("The mail server didn't confirm the email (EMESSAGE).", 0));
        assert!(!after.refused());
        assert!(provider_err("x", 421).refused() && !provider_err("x", 408).refused() && !provider_err("x", 500).refused());
        assert_eq!(encode_uri_component("internetMessageId eq '<a@b>'"), "internetMessageId%20eq%20'%3Ca%40b%3E'");
    }
}
