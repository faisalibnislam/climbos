//! SMTP and IMAP for the outreach engine in the background window (docs/mac-architecture-plan.md stage 5). A web
//! view has no raw TCP, so the engine's mailbox client (apps/worker/src/outreach/imap.ts) reaches mail servers
//! through these two commands, by way of `@climbos/platform/mail` (packages/platform/src/mail.ts).
//!
//! * `mail_smtp` sends one message per connection, as the engine did with nodemailer: implicit TLS on 465,
//!   STARTTLS required elsewhere, plain text only to this computer (test fixtures). It is driven step by step
//!   (connect, sign in, MAIL FROM, RCPT TO, DATA, the message) so errors say whether the server refused before the
//!   message was handed over (`beforeSend`, `EENVELOPE`), which the engine needs: resending a delivered email is the
//!   worse mistake. Errors carry nodemailer's codes (EAUTH, EENVELOPE, EMESSAGE, ECONNECTION, ETIMEDOUT) and the
//!   server's reply code.
//! * `mail_imap` keeps a signed-in session per connection (`connect` → an id, then `list`, `select`, `search`,
//!   `fetch`, `flags_add`, `move`, `logout`): the part of ImapFlow the engine uses. Sessions idle for 5 minutes are
//!   dropped. Search takes a structured query (a header and its value, or UIDs from n), never raw IMAP.

use std::collections::HashMap;
use std::net::{Ipv4Addr, ToSocketAddrs};
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use base64::Engine as _;
use futures_util::StreamExt;
use lettre::address::Address;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{SmtpConnection, TlsParameters};
use lettre::transport::smtp::commands::{Data, Mail, Rcpt};
use lettre::transport::smtp::extension::ClientId;
use rustls::pki_types::ServerName;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Webview;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const TIMEOUT: Duration = Duration::from_secs(60);

fn fail(code: &str, message: impl std::fmt::Display, extra: Value) -> String {
    let mut v = json!({ "code": code, "message": message.to_string() });
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        for (k, x) in e {
            o.insert(k.clone(), x.clone());
        }
    }
    v.to_string()
}

fn is_loopback(host: &str) -> bool {
    let h = host.trim_matches(|c| c == '[' || c == ']');
    h.eq_ignore_ascii_case("localhost") || h.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

// ---------------------------------------------------------------- SMTP

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpRequest {
    op: String,
    host: String,
    port: u16,
    secure: bool,
    #[serde(default)]
    require_tls: bool,
    #[serde(default)]
    ignore_tls: bool,
    user: String,
    pass: String,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Vec<String>,
    /// The message, base64.
    #[serde(default)]
    raw: Option<String>,
}

fn smtp_error(e: &lettre::transport::smtp::Error, code: &str, command: Option<&str>, before_send: bool) -> String {
    let status = e.status().map(u16::from);
    let code = if status == Some(535) || status == Some(534) { "EAUTH" } else if e.is_timeout() { "ETIMEDOUT" } else { code };
    fail(code, e, json!({ "responseCode": status, "command": command, "beforeSend": before_send }))
}

/// One connection: connects, upgrades to TLS as the port says, signs in. Errors are all "before send".
fn smtp_open(r: &SmtpRequest) -> Result<SmtpConnection, String> {
    let hello = ClientId::Ipv4(Ipv4Addr::LOCALHOST);
    let tls = || TlsParameters::new_rustls(r.host.clone()).map_err(|e| fail("ECONNECTION", e, json!({ "beforeSend": true })));
    let addr = (r.host.as_str(), r.port).to_socket_addrs().map_err(|e| fail("EDNS", e, json!({ "beforeSend": true })))?.next().ok_or_else(|| fail("EDNS", format!("No address for {}", r.host), json!({ "beforeSend": true })))?;
    let implicit = if r.secure { Some(tls()?) } else { None };
    let mut c = SmtpConnection::connect(addr, Some(TIMEOUT), &hello, implicit.as_ref(), None).map_err(|e| smtp_error(&e, "ECONNECTION", Some("CONN"), true))?;
    if !r.secure {
        let local = is_loopback(&r.host);
        if c.can_starttls() && !(r.ignore_tls && local) {
            c.starttls(&tls()?, &hello).map_err(|e| smtp_error(&e, "ETLS", Some("STARTTLS"), true))?;
        } else if r.require_tls || !local {
            // STARTTLS required everywhere but this computer.
            return Err(fail("ETLS", format!("{} doesn't offer STARTTLS", r.host), json!({ "beforeSend": true, "command": "STARTTLS" })));
        }
    }
    let creds = Credentials::new(r.user.clone(), r.pass.clone());
    c.auth(&[Mechanism::Plain, Mechanism::Login], &creds).map_err(|e| smtp_error(&e, "EAUTH", Some("AUTH"), true))?;
    Ok(c)
}

/// Also the Rust outreach engine's SMTP send (tasks/outreach/mail.rs), built from the same JSON request.
pub(crate) fn smtp_run(r: SmtpRequest) -> Result<Value, String> {
    let mut c = smtp_open(&r)?;
    if r.op == "verify" {
        let _ = c.quit();
        return Ok(json!({ "ok": true }));
    }
    let from: Address = r.from.as_deref().unwrap_or(&r.user).parse().map_err(|e| fail("EENVELOPE", e, json!({ "beforeSend": true, "command": "MAIL FROM" })))?;
    let raw = B64.decode(r.raw.as_deref().unwrap_or("")).map_err(|e| fail("EINVAL", e, json!({ "beforeSend": true })))?;
    if r.to.is_empty() {
        return Err(fail("EENVELOPE", "No recipients", json!({ "beforeSend": true })));
    }
    let res = (|| {
        c.command(Mail::new(Some(from), vec![])).map_err(|e| smtp_error(&e, "EENVELOPE", Some("MAIL FROM"), true))?;
        for t in &r.to {
            let a: Address = t.parse().map_err(|e| fail("EENVELOPE", e, json!({ "beforeSend": true, "command": "RCPT TO" })))?;
            c.command(Rcpt::new(a, vec![])).map_err(|e| smtp_error(&e, "EENVELOPE", Some("RCPT TO"), true))?;
        }
        c.command(Data).map_err(|e| smtp_error(&e, "EENVELOPE", Some("DATA"), true))?;
        // From here the message is being handed over: a failure can't say whether it left.
        let reply = c.message(&raw).map_err(|e| smtp_error(&e, if e.status().is_some() { "EMESSAGE" } else { "ECONNECTION" }, Some("DATA"), false))?;
        Ok::<_, String>(reply.message().collect::<Vec<_>>().join(" "))
    })();
    match res {
        Ok(reply) => {
            let _ = c.quit();
            Ok(json!({ "ok": true, "response": reply }))
        }
        Err(e) => {
            c.abort();
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn mail_smtp(webview: Webview, request: SmtpRequest) -> Result<Value, String> {
    crate::background::guard(&webview)?;
    tokio::task::spawn_blocking(move || smtp_run(request)).await.map_err(|e| fail("ECONNECTION", e, json!({ "beforeSend": false })))?
}

// ---------------------------------------------------------------- IMAP

/// A plain (loopback only) or TLS connection, as async-imap's stream.
enum ImapStream {
    Plain(TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<TcpStream>>),
}

impl std::fmt::Debug for ImapStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ImapStream::Plain(_) => "ImapStream::Plain",
            ImapStream::Tls(_) => "ImapStream::Tls",
        })
    }
}

impl AsyncRead for ImapStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for ImapStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            ImapStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Plain(s) => Pin::new(s).poll_flush(cx),
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

type Session = async_imap::Session<ImapStream>;

struct Entry {
    session: Session,
    used: Instant,
}

type Sessions = Mutex<HashMap<u64, Arc<tokio::sync::Mutex<Entry>>>>;
static SESSIONS: OnceLock<Sessions> = OnceLock::new();
static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
const IDLE: Duration = Duration::from_secs(300);

fn sessions() -> &'static Sessions {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Drops sessions nobody used for 5 minutes (a window that reloaded mid-job never logs out).
fn sweep() {
    let mut stale = Vec::new();
    if let Ok(map) = sessions().lock() {
        for (id, e) in map.iter() {
            if let Ok(g) = e.try_lock() {
                if g.used.elapsed() > IDLE {
                    stale.push(*id);
                }
            }
        }
    }
    if let Ok(mut map) = sessions().lock() {
        for id in stale {
            map.remove(&id);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapRequest {
    op: String,
    #[serde(default)]
    session: Option<u64>,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    secure: Option<bool>,
    #[serde(default)]
    user: Option<String>,
    #[serde(default)]
    pass: Option<String>,
    #[serde(default)]
    path: Option<String>,
    /// search: a header and the value it must contain.
    #[serde(default)]
    header: Option<(String, String)>,
    /// search: UIDs from this one up.
    #[serde(default)]
    uid_from: Option<u32>,
    /// fetch, flags_add, move: a UID set (digits, commas, colons, *).
    #[serde(default)]
    uids: Option<String>,
    #[serde(default)]
    flags: Option<Vec<String>>,
}

fn imap_err(code: &str, e: impl std::fmt::Display) -> String {
    fail(code, e, json!({}))
}

/// A quoted IMAP string; CR, LF and NUL aren't allowed in one.
fn quoted(s: &str) -> Result<String, String> {
    if s.chars().any(|c| c == '\r' || c == '\n' || c == '\0') || s.len() > 1000 {
        return Err(imap_err("EINVAL", "Not a valid search value"));
    }
    Ok(format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")))
}

fn uid_set(s: &str) -> Result<&str, String> {
    if s.is_empty() || s.len() > 2000 || !s.chars().all(|c| c.is_ascii_digit() || c == ',' || c == ':' || c == '*') {
        return Err(imap_err("EINVAL", "Not a UID set"));
    }
    Ok(s)
}

fn flag(s: &str) -> Result<&str, String> {
    if s.is_empty() || s.len() > 64 || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '\\' || c == '$' || c == '_' || c == '-') {
        return Err(imap_err("EINVAL", "Not a flag"));
    }
    Ok(s)
}

/// A folder name as async-imap takes it: it quotes the name itself (quoting here too sent `"\"INBOX\""`, a folder
/// no server has).
fn mailbox(s: &str) -> Result<String, String> {
    if s.is_empty() || s.len() > 500 || s.chars().any(|c| c == '\r' || c == '\n' || c == '\0') {
        return Err(imap_err("EINVAL", "Not a folder name"));
    }
    Ok(s.to_string())
}

async fn imap_connect(r: &ImapRequest) -> Result<Value, String> {
    let host = r.host.clone().ok_or_else(|| imap_err("EINVAL", "No host"))?;
    let port = r.port.unwrap_or(993);
    let secure = r.secure.unwrap_or(true);
    if !secure && !is_loopback(&host) {
        return Err(imap_err("ETLS", "Plain IMAP is only for this computer"));
    }
    let tcp = tokio::time::timeout(TIMEOUT, TcpStream::connect((host.as_str(), port))).await.map_err(|_| imap_err("ETIMEDOUT", "Connection timed out"))?.map_err(|e| imap_err("ECONNECTION", e))?;
    let stream = if secure {
        let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|e| imap_err("ETLS", e))?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let name = ServerName::try_from(host.clone()).map_err(|e| imap_err("EINVAL", e))?;
        let tls = tokio::time::timeout(TIMEOUT, tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp)).await.map_err(|_| imap_err("ETIMEDOUT", "TLS timed out"))?.map_err(|e| imap_err("ETLS", e))?;
        ImapStream::Tls(Box::new(tls))
    } else {
        ImapStream::Plain(tcp)
    };
    let mut client = async_imap::Client::new(stream);
    // The server's greeting.
    let _ = tokio::time::timeout(TIMEOUT, client.read_response()).await.map_err(|_| imap_err("ETIMEDOUT", "No greeting"))?;
    let session = tokio::time::timeout(TIMEOUT, client.login(r.user.clone().unwrap_or_default(), r.pass.clone().unwrap_or_default()))
        .await
        .map_err(|_| imap_err("ETIMEDOUT", "Sign-in timed out"))?
        .map_err(|(e, _)| fail("EAUTH", format!("Authentication failed: {e}"), json!({ "authenticationFailed": true })))?;
    sweep();
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    sessions().lock().map_err(|e| imap_err("EINTERNAL", e))?.insert(id, Arc::new(tokio::sync::Mutex::new(Entry { session, used: Instant::now() })));
    Ok(json!({ "session": id }))
}

fn attribute(a: &async_imap::types::NameAttribute<'_>) -> String {
    match a {
        async_imap::types::NameAttribute::Extension(s) => s.to_string(),
        other => format!("\\{other:?}"),
    }
}

/// Also the Rust outreach engine's pool check (tasks/outreach/check.rs): connect and log out.
pub(crate) async fn imap_op(r: ImapRequest) -> Result<Value, String> {
    if r.op == "connect" {
        return imap_connect(&r).await;
    }
    let id = r.session.ok_or_else(|| imap_err("EINVAL", "No session"))?;
    let entry = sessions().lock().map_err(|e| imap_err("EINTERNAL", e))?.get(&id).cloned().ok_or_else(|| imap_err("ENOSESSION", "The IMAP session has ended"))?;
    if r.op == "logout" {
        sessions().lock().map_err(|e| imap_err("EINTERNAL", e))?.remove(&id);
        let mut e = entry.lock().await;
        let _ = tokio::time::timeout(Duration::from_secs(10), e.session.logout()).await;
        return Ok(json!({ "ok": true }));
    }
    let mut e = entry.lock().await;
    e.used = Instant::now();
    let s = &mut e.session;
    let work = async {
        match r.op.as_str() {
            "list" => {
                let names: Vec<_> = s.list(Some(""), Some("*")).await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                let out: Vec<Value> = names
                    .into_iter()
                    .filter_map(Result::ok)
                    .map(|n| {
                        let special = n.attributes().iter().map(attribute).find(|a| matches!(a.as_str(), "\\All" | "\\Archive" | "\\Drafts" | "\\Flagged" | "\\Junk" | "\\Sent" | "\\Trash"));
                        json!({ "path": n.name(), "specialUse": special })
                    })
                    .collect();
                Ok(json!(out))
            }
            "select" => {
                let path = r.path.as_deref().ok_or_else(|| imap_err("EINVAL", "No folder"))?;
                let m = s.select(mailbox(path)?).await.map_err(|e| imap_err("ENOTFOUND", e))?;
                Ok(json!({ "path": path, "uidValidity": m.uid_validity, "uidNext": m.uid_next }))
            }
            "search" => {
                let query = if let Some((h, v)) = &r.header {
                    if !h.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || h.is_empty() || h.len() > 64 {
                        return Err(imap_err("EINVAL", "Not a header name"));
                    }
                    format!("HEADER {h} {}", quoted(v)?)
                } else if let Some(n) = r.uid_from {
                    format!("UID {n}:*")
                } else {
                    return Err(imap_err("EINVAL", "Unsupported search"));
                };
                let mut uids: Vec<u32> = s.uid_search(query).await.map_err(|e| imap_err("EIMAP", e))?.into_iter().collect();
                uids.sort_unstable();
                Ok(json!(uids))
            }
            "fetch" => {
                let set = uid_set(r.uids.as_deref().unwrap_or(""))?;
                let fetched: Vec<_> = s.uid_fetch(set, "(UID BODY.PEEK[])").await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                let first = fetched.into_iter().filter_map(Result::ok).find_map(|f| f.body().map(|b| B64.encode(b)));
                Ok(json!({ "source": first }))
            }
            "flags_add" => {
                let set = uid_set(r.uids.as_deref().unwrap_or(""))?;
                let flags = r.flags.as_deref().unwrap_or(&[]).iter().map(|f| flag(f)).collect::<Result<Vec<_>, _>>()?;
                let _: Vec<_> = s.uid_store(set, format!("+FLAGS.SILENT ({})", flags.join(" "))).await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                Ok(json!(true))
            }
            "move" => {
                let set = uid_set(r.uids.as_deref().unwrap_or(""))?;
                let dest = mailbox(r.path.as_deref().ok_or_else(|| imap_err("EINVAL", "No folder"))?)?;
                let caps = s.capabilities().await.map_err(|e| imap_err("EIMAP", e))?;
                if caps.has_str("MOVE") {
                    s.uid_mv(set, dest).await.map_err(|e| imap_err("EIMAP", e))?;
                } else {
                    // Without MOVE: copy, mark deleted, expunge those (UIDPLUS) or the folder.
                    s.uid_copy(set, dest).await.map_err(|e| imap_err("EIMAP", e))?;
                    let _: Vec<_> = s.uid_store(set, "+FLAGS.SILENT (\\Deleted)").await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                    if caps.has_str("UIDPLUS") {
                        let _: Vec<_> = s.uid_expunge(set).await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                    } else {
                        let _: Vec<_> = s.expunge().await.map_err(|e| imap_err("EIMAP", e))?.collect().await;
                    }
                }
                Ok(json!(true))
            }
            other => Err(imap_err("EINVAL", format!("Unknown IMAP operation {other:?}"))),
        }
    };
    tokio::time::timeout(TIMEOUT, work).await.map_err(|_| imap_err("ETIMEDOUT", "The mail server didn't answer"))?
}

#[tauri::command]
pub async fn mail_imap(webview: Webview, request: ImapRequest) -> Result<Value, String> {
    crate::background::guard(&webview)?;
    imap_op(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn imap_inputs_are_checked() {
        assert_eq!(quoted("<a\"b@x>").unwrap(), "\"<a\\\"b@x>\"");
        assert!(quoted("a\r\nb").is_err());
        assert!(uid_set("1:*").is_ok());
        assert!(uid_set("1 OR").is_err());
        assert!(flag("\\Seen").is_ok());
        assert!(flag("\\Seen) (x").is_err());
        assert_eq!(mailbox("[Gmail]/Spam").unwrap(), "[Gmail]/Spam");
        assert!(mailbox("a\r\nb").is_err());
    }

    /// A scripted SMTP server on this computer: answers each command with the given replies.
    fn smtp_server(replies: Vec<(&'static str, &'static str)>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut seen = Vec::new();
            s.write_all(b"220 test ESMTP\r\n").unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut in_data = false;
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                if in_data {
                    if line == ".\r\n" {
                        in_data = false;
                        seen.push("<message>".into());
                        let reply = replies.iter().find(|(c, _)| *c == ".").map(|x| x.1).unwrap_or("250 queued");
                        s.write_all(format!("{reply}\r\n").as_bytes()).unwrap();
                    }
                    continue;
                }
                let cmd = line.trim_end().to_string();
                seen.push(cmd.clone());
                let verb = cmd.split([' ', ':']).next().unwrap_or("").to_uppercase();
                let reply = replies.iter().find(|(c, _)| *c == verb).map(|x| x.1.to_string()).unwrap_or_else(|| match verb.as_str() {
                    "EHLO" => "250-test\r\n250 AUTH PLAIN LOGIN".into(),
                    "AUTH" => "235 ok".into(),
                    "DATA" => "354 go".into(),
                    "QUIT" => "221 bye".into(),
                    _ => "250 ok".into(),
                });
                if verb == "DATA" && reply.starts_with("354") {
                    in_data = true;
                }
                s.write_all(format!("{reply}\r\n").as_bytes()).unwrap();
                if verb == "QUIT" {
                    break;
                }
            }
            seen
        });
        (port, h)
    }

    fn req(port: u16, op: &str) -> SmtpRequest {
        SmtpRequest { op: op.into(), host: "127.0.0.1".into(), port, secure: false, require_tls: false, ignore_tls: true, user: "a@example.com".into(), pass: "pw".into(), from: Some("a@example.com".into()), to: vec!["b@example.org".into()], raw: Some(B64.encode(b"Subject: hi\r\n\r\n.dot line\r\nbody\r\n")) }
    }

    #[test]
    fn smtp_sends_step_by_step() {
        let (port, h) = smtp_server(vec![]);
        let out = smtp_run(req(port, "send")).unwrap();
        assert_eq!(out["ok"], true);
        let seen = h.join().unwrap();
        assert!(seen.iter().any(|l| l.starts_with("AUTH PLAIN")));
        assert!(seen.iter().any(|l| l == "MAIL FROM:<a@example.com>"));
        assert!(seen.iter().any(|l| l == "RCPT TO:<b@example.org>"));
        assert!(seen.iter().any(|l| l == "<message>"));
    }

    #[test]
    fn smtp_errors_say_whether_the_message_was_handed_over() {
        let (port, h) = smtp_server(vec![("AUTH", "535 5.7.8 bad credentials")]);
        let e: Value = serde_json::from_str(&smtp_run(req(port, "send")).unwrap_err()).unwrap();
        assert_eq!((e["code"].as_str(), e["responseCode"].as_u64(), e["beforeSend"].as_bool()), (Some("EAUTH"), Some(535), Some(true)));
        let _ = h.join();
        let (port, h) = smtp_server(vec![("RCPT", "550 5.1.1 no such user")]);
        let e: Value = serde_json::from_str(&smtp_run(req(port, "send")).unwrap_err()).unwrap();
        assert_eq!((e["code"].as_str(), e["responseCode"].as_u64(), e["command"].as_str()), (Some("EENVELOPE"), Some(550), Some("RCPT TO")));
        let _ = h.join();
        let (port, h) = smtp_server(vec![(".", "554 5.7.1 rejected as spam")]);
        let e: Value = serde_json::from_str(&smtp_run(req(port, "send")).unwrap_err()).unwrap();
        assert_eq!((e["code"].as_str(), e["beforeSend"].as_bool()), (Some("EMESSAGE"), Some(false)));
        let _ = h.join();
    }

    #[test]
    fn smtp_requires_starttls_away_from_this_computer() {
        let mut r = req(1, "verify");
        r.host = "smtp.example.invalid".into();
        r.require_tls = true;
        r.ignore_tls = false;
        let e = smtp_run(r).unwrap_err();
        assert!(e.contains("beforeSend"));
    }
}
