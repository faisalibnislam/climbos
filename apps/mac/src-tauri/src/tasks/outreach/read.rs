//! Reading a mailbox: the rest of providers.ts's `MailClient` (`changes`, `fetchRaw`, `findByRfcId`, `modify`) for
//! Gmail (history, raw messages, rfc822msgid search, labels) and Microsoft Graph (message delta on Inbox and Junk
//! Email, `$value`, PATCH and move), and imap.ts's IMAP side for climbOS's pool and staff's seed mailboxes (by UID,
//! through the shell's mail.rs `imap_op`: the cursor keeps each folder's UIDVALIDITY and UIDNEXT, ids are
//! "<folder>:<uid>").
//!
//! Gmail and Graph go through the task's HTTP client (a fake in tests); IMAP tests use a scripted server on this
//! computer.

use serde_json::{json, Value};

use super::mail::{api_with, encode_uri_component, Client, GraphFolders, Imap, MailError, MailboxRef};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::TaskCtx;

/// providers.ts `Folder`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Folder {
    Inbox,
    Spam,
    Promotions,
    Other,
}

impl Folder {
    pub fn as_str(self) -> &'static str {
        match self {
            Folder::Inbox => "inbox",
            Folder::Spam => "spam",
            Folder::Promotions => "promotions",
            Folder::Other => "other",
        }
    }
}

/// providers.ts `MessageRef`.
#[derive(Debug, Clone, PartialEq)]
pub struct MessageRef {
    pub provider_message_id: String,
    pub provider_thread_id: Option<String>,
    pub folder: Folder,
}

/// What `changes` found: new messages, the next cursor, and whether the old cursor was too old.
#[derive(Debug, Clone, PartialEq)]
pub struct Changes {
    pub refs: Vec<MessageRef>,
    pub cursor: String,
    pub reset: bool,
}

/// `modify`'s change.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Change {
    pub read: bool,
    pub important: bool,
    pub to_inbox: bool,
}

const GMAIL: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const GRAPH: &str = "https://graph.microsoft.com/v1.0/me";
const SPAM_FOLDERS: [&str; 7] = ["[Gmail]/Spam", "Junk", "Junk Email", "Junk E-mail", "Bulk", "Bulk Mail", "Spam"];
const MAX_REFS: usize = 500;

fn provider_err(message: impl Into<String>) -> MailError {
    MailError::Provider { message: message.into(), status: 0 }
}

async fn get(ctx: &TaskCtx, token: &str, url: &str) -> Result<(u16, Value), MailError> {
    let (status, json, _) = api_with(ctx, token, "GET", url, None, Vec::new(), &[]).await?;
    Ok((status, json.unwrap_or(Value::Null)))
}

fn s(v: &Value) -> Option<String> {
    match v {
        Value::String(x) => Some(x.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn gmail_folder(labels: &Value) -> Folder {
    let has = |l: &str| labels.as_array().is_some_and(|a| a.iter().any(|x| x == l));
    if has("SPAM") {
        Folder::Spam
    } else if has("CATEGORY_PROMOTIONS") {
        Folder::Promotions
    } else if has("INBOX") {
        Folder::Inbox
    } else {
        Folder::Other
    }
}

/// `Buffer.from(s, "base64url")`: padding and stray characters are tolerated.
pub fn from_b64url(s: &str) -> Vec<u8> {
    use base64::Engine as _;
    let clean: String = s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '+' || *c == '/').map(|c| if c == '+' { '-' } else if c == '/' { '_' } else { c }).collect();
    let engine = base64::engine::GeneralPurpose::new(&base64::alphabet::URL_SAFE, base64::engine::GeneralPurposeConfig::new().with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true));
    let usable = clean.len() - if clean.len() % 4 == 1 { 1 } else { 0 };
    engine.decode(&clean[..usable]).unwrap_or_default()
}

fn odata(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

// ---------------------------------------------------------------- IMAP

fn imap_req(v: Value) -> Result<crate::mail::ImapRequest, MailError> {
    serde_json::from_value(v).map_err(|e| provider_err(e.to_string()))
}

/// An IMAP operation's failure: the job fails and the runner tries again later (the window's `mailError`).
fn imap_failed(e: String) -> MailError {
    let v: Value = serde_json::from_str(&e).unwrap_or_else(|_| json!({ "message": e }));
    MailError::Db(v["message"].as_str().unwrap_or("The mail server failed.").to_string())
}

struct Session {
    id: Value,
}

impl Session {
    async fn connect(o: &Imap) -> Result<Session, MailError> {
        let req = imap_req(json!({ "op": "connect", "host": o.host, "port": o.port, "secure": o.secure, "user": o.user, "pass": o.pass }))?;
        match crate::mail::imap_op(req).await {
            Ok(v) => Ok(Session { id: v["session"].clone() }),
            Err(e) => {
                let v: Value = serde_json::from_str(&e).unwrap_or_else(|_| json!({ "message": e }));
                let msg = v["message"].as_str().unwrap_or("").to_lowercase();
                if ["auth", "login", "credential", "password"].iter().any(|w| msg.contains(w)) || v["authenticationFailed"] == json!(true) {
                    return Err(MailError::Reconnect("The mailbox refused its password.".into()));
                }
                Err(provider_err(format!("Couldn't reach {}.", o.host)))
            }
        }
    }

    async fn op(&self, mut v: Value) -> Result<Value, MailError> {
        v["session"] = self.id.clone();
        crate::mail::imap_op(imap_req(v)?).await.map_err(imap_failed)
    }

    async fn logout(self) {
        if let Ok(r) = imap_req(json!({ "op": "logout", "session": self.id })) {
            let _ = crate::mail::imap_op(r).await;
        }
    }

    /// The special-use Junk folder, else the first of the usual names that exists.
    async fn spam_folder(&self) -> Option<String> {
        let all = self.op(json!({ "op": "list" })).await.unwrap_or(json!([]));
        let all = all.as_array().cloned().unwrap_or_default();
        if let Some(j) = all.iter().find(|b| b["specialUse"] == "\\Junk") {
            return j["path"].as_str().map(String::from);
        }
        SPAM_FOLDERS.iter().find(|name| all.iter().any(|b| b["path"].as_str().is_some_and(|p| p.to_lowercase() == name.to_lowercase()))).map(|n| n.to_string())
    }

    async fn select(&self, folder: &str) -> Result<(u64, u64), MailError> {
        let r = self.op(json!({ "op": "select", "path": folder })).await?;
        Ok((r["uidValidity"].as_u64().unwrap_or(0), r["uidNext"].as_u64().unwrap_or(0)))
    }

    async fn locate(&self, rfc: &str) -> Option<(String, u64)> {
        let spam = self.spam_folder().await;
        let mut folders = vec!["INBOX".to_string()];
        match spam {
            Some(s) => folders.push(s),
            None => folders.extend(SPAM_FOLDERS.iter().map(|s| s.to_string())),
        }
        for folder in folders {
            if self.select(&folder).await.is_err() {
                continue;
            }
            if let Ok(uids) = self.op(json!({ "op": "search", "header": ["message-id", rfc] })).await {
                if let Some(uid) = uids.as_array().and_then(|a| a.first()).and_then(Value::as_u64) {
                    return Some((folder, uid));
                }
            }
        }
        None
    }
}

/// Runs `f` on a signed-in session, logging out after.
async fn with_session<T, F, Fut>(o: &Imap, f: F) -> Result<T, MailError>
where
    F: FnOnce(std::sync::Arc<Session>) -> Fut,
    Fut: std::future::Future<Output = Result<T, MailError>>,
{
    let s = std::sync::Arc::new(Session::connect(o).await?);
    let out = f(s.clone()).await;
    if let Ok(s) = std::sync::Arc::try_unwrap(s) {
        s.logout().await;
    }
    out
}

/// `"<folder>:<uid>"` as (folder, uid).
fn split_id(id: &str) -> Option<(String, u64)> {
    let at = id.rfind(':')?;
    let (folder, uid) = (&id[..at], &id[at + 1..]);
    if uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((folder.to_string(), uid.parse().ok()?))
}

/// imap.ts `changes`'s cursor: `{ folder: { v, n } }` in the order the folders were read.
fn imap_cursor(next: &[(String, u64, u64)]) -> String {
    let parts: Vec<String> = next.iter().map(|(f, v, n)| format!("{}:{{\"v\":{v},\"n\":{n}}}", Value::String(f.clone()))).collect();
    format!("{{{}}}", parts.join(","))
}

async fn imap_changes(o: &Imap, cursor: Option<&str>) -> Result<Changes, MailError> {
    let prev: Value = cursor.filter(|c| c.starts_with('{')).and_then(|c| serde_json::from_str(c).ok()).unwrap_or(json!({}));
    with_session(o, |c| async move {
        let spam = c.spam_folder().await;
        let mut folders = vec![("INBOX".to_string(), Folder::Inbox)];
        if let Some(s) = spam {
            folders.push((s, Folder::Spam));
        }
        let mut next: Vec<(String, u64, u64)> = Vec::new();
        let mut refs = Vec::new();
        let mut reset = false;
        for (folder, kind) in folders {
            let (v, n) = c.select(&folder).await?;
            let was = prev.get(&folder).filter(|w| w.is_object());
            next.push((folder.clone(), v, n));
            let (was_v, was_n) = match was {
                Some(w) => (w["v"].as_f64(), w["n"].as_f64().unwrap_or(0.0)),
                None => (None, 0.0),
            };
            if was.is_none() || was_v != Some(v as f64) {
                // First look (or the server renumbered the folder): start from now.
                if was.is_some() {
                    reset = true;
                }
                continue;
            }
            if (n as f64) <= was_n {
                continue;
            }
            let from = was_n as u64;
            let found = c.op(json!({ "op": "search", "uidFrom": from })).await?;
            let mut uids: Vec<u64> = found.as_array().map(|a| a.iter().filter_map(Value::as_u64).filter(|u| *u >= from).collect()).unwrap_or_default();
            uids.sort_unstable();
            for uid in uids {
                if refs.len() >= MAX_REFS {
                    // The rest next time.
                    if let Some(last) = next.last_mut() {
                        last.2 = uid;
                    }
                    break;
                }
                refs.push(MessageRef { provider_message_id: format!("{folder}:{uid}"), provider_thread_id: None, folder: kind });
            }
        }
        Ok(Changes { refs, cursor: imap_cursor(&next), reset })
    })
    .await
}

// ---------------------------------------------------------------- Graph

async fn graph_folders(ctx: &TaskCtx, token: &str, cache: &GraphFolders) -> Result<(String, String), MailError> {
    if let Some(f) = cache.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Ok(f);
    }
    let (_, inbox) = get(ctx, token, &format!("{GRAPH}/mailFolders/inbox?$select=id")).await?;
    let (_, junk) = get(ctx, token, &format!("{GRAPH}/mailFolders/junkemail?$select=id")).await?;
    let f = (inbox["id"].as_str().unwrap_or("").to_string(), junk["id"].as_str().unwrap_or("").to_string());
    *cache.lock().unwrap_or_else(|e| e.into_inner()) = Some(f.clone());
    Ok(f)
}

async fn graph_by_rfc(ctx: &TaskCtx, token: &str, rfc: &str, folder: Option<&str>) -> Result<Value, MailError> {
    let q = format!("$filter={}&$select=id,conversationId,parentFolderId&$top=1", encode_uri_component(&format!("internetMessageId eq {}", odata(rfc))));
    let path = folder.map(|f| format!("/mailFolders/{f}")).unwrap_or_default();
    let (_, r) = get(ctx, token, &format!("{GRAPH}{path}/messages?{q}")).await?;
    Ok(r["value"].get(0).cloned().unwrap_or(Value::Null))
}

async fn graph_changes(ctx: &TaskCtx, token: &str, cursor: Option<&str>, since_ms: i64) -> Result<Changes, MailError> {
    let links: Value = cursor.and_then(|c| serde_json::from_str(c).ok()).filter(Value::is_object).unwrap_or(json!({}));
    let mut refs = Vec::new();
    let mut next: Vec<(&str, String)> = Vec::new();
    for (key, well) in [("inbox", "inbox"), ("junk", "junkemail")] {
        let mut url = s(&links[key]).or_else(|| {
            Some(format!("{GRAPH}/mailFolders/{well}/messages/delta?$select=id,conversationId,parentFolderId&$filter={}", encode_uri_component(&format!("receivedDateTime ge {}", iso_from_unix_ms(since_ms)))))
        });
        let mut link: Option<String> = None;
        for _ in 0..20 {
            let Some(u) = url.take() else { break };
            let (status, j, _) = api_with(ctx, token, "GET", &u, None, Vec::new(), &[("prefer", "odata.maxpagesize=100")]).await?;
            if status == 404 {
                break;
            }
            let j = j.unwrap_or(Value::Null);
            for m in j["value"].as_array().into_iter().flatten() {
                if let Some(id) = m["id"].as_str().filter(|x| !x.is_empty()) {
                    if m.get("@removed").is_none_or(Value::is_null) {
                        refs.push(MessageRef { provider_message_id: id.into(), provider_thread_id: m["conversationId"].as_str().map(String::from), folder: if key == "junk" { Folder::Spam } else { Folder::Inbox } });
                    }
                }
            }
            if let Some(d) = j["@odata.deltaLink"].as_str().filter(|x| !x.is_empty()) {
                link = Some(d.into());
            } else {
                url = j["@odata.nextLink"].as_str().filter(|x| !x.is_empty()).map(String::from);
            }
        }
        if let Some(l) = link.or_else(|| s(&links[key])) {
            next.push((key, l));
        }
    }
    let parts: Vec<String> = next.iter().map(|(k, l)| format!("\"{k}\":{}", Value::String(l.clone()))).collect();
    Ok(Changes { refs, cursor: format!("{{{}}}", parts.join(",")), reset: false })
}

// ---------------------------------------------------------------- the client

impl Client {
    /// New messages since the cursor (None: start from now). `since_ms` bounds Graph's first look.
    pub async fn changes(&self, ctx: &TaskCtx, cursor: Option<&str>, since_ms: i64) -> Result<Changes, MailError> {
        let cursor = cursor.filter(|c| !c.is_empty());
        match self {
            Client::Gmail { token } => {
                let fresh = || async {
                    let (_, p) = get(ctx, token, &format!("{GMAIL}/profile")).await?;
                    s(&p["historyId"]).filter(|h| !h.is_empty()).ok_or_else(|| provider_err("Gmail didn't say where its history starts."))
                };
                let Some(cursor) = cursor else { return Ok(Changes { refs: vec![], cursor: fresh().await?, reset: false }) };
                let mut refs = Vec::new();
                let mut page: Option<String> = None;
                let mut latest = cursor.to_string();
                for _ in 0..10 {
                    let mut url = format!("{GMAIL}/history?startHistoryId={}&historyTypes=messageAdded&maxResults=500", encode_uri_component(cursor));
                    if let Some(p) = &page {
                        url.push_str(&format!("&pageToken={}", encode_uri_component(p)));
                    }
                    let (status, j) = get(ctx, token, &url).await?;
                    if status == 404 {
                        return Ok(Changes { refs: vec![], cursor: fresh().await?, reset: true });
                    }
                    for h in j["history"].as_array().into_iter().flatten() {
                        for a in h["messagesAdded"].as_array().into_iter().flatten() {
                            let m = &a["message"];
                            let labels = &m["labelIds"];
                            let has = |l: &str| labels.as_array().is_some_and(|x| x.iter().any(|y| y == l));
                            if let Some(id) = m["id"].as_str().filter(|x| !x.is_empty()) {
                                if !has("SENT") && !has("DRAFT") {
                                    refs.push(MessageRef { provider_message_id: id.into(), provider_thread_id: m["threadId"].as_str().map(String::from), folder: gmail_folder(labels) });
                                }
                            }
                        }
                    }
                    if let Some(h) = s(&j["historyId"]).filter(|h| !h.is_empty()) {
                        latest = h;
                    }
                    match j["nextPageToken"].as_str().filter(|x| !x.is_empty()) {
                        Some(t) => page = Some(t.into()),
                        None => break,
                    }
                }
                Ok(Changes { refs, cursor: latest, reset: false })
            }
            Client::Graph { token, .. } => graph_changes(ctx, token, cursor, since_ms).await,
            Client::Smtp { imap, .. } => imap_changes(imap, cursor).await,
        }
    }

    /// The message's full MIME, or None when it's gone.
    pub async fn fetch_raw(&self, ctx: &TaskCtx, id: &str) -> Result<Option<Vec<u8>>, MailError> {
        match self {
            Client::Gmail { token } => {
                let (_, r) = get(ctx, token, &format!("{GMAIL}/messages/{}?format=raw", encode_uri_component(id))).await?;
                Ok(r["raw"].as_str().filter(|x| !x.is_empty()).map(from_b64url))
            }
            Client::Graph { token, .. } => {
                let url = format!("{GRAPH}/messages/{}/$value", encode_uri_component(id));
                let (_, _, body) = api_with(ctx, token, "GET", &url, None, Vec::new(), &[("accept", "message/rfc822, text/plain, */*")]).await?;
                Ok(body)
            }
            Client::Smtp { imap, .. } => {
                let Some((folder, uid)) = split_id(id) else { return Ok(None) };
                with_session(imap, |c| async move {
                    c.select(&folder).await?;
                    let r = c.op(json!({ "op": "fetch", "uids": uid.to_string() })).await?;
                    Ok(r["source"].as_str().map(|b| {
                        use base64::Engine as _;
                        base64::engine::general_purpose::STANDARD.decode(b).unwrap_or_default()
                    }))
                })
                .await
            }
        }
    }

    /// Where a message we know by Message-ID landed, or None when it hasn't arrived.
    pub async fn find_by_rfc_id(&self, ctx: &TaskCtx, rfc: &str) -> Result<Option<MessageRef>, MailError> {
        match self {
            Client::Gmail { token } => {
                let bare = rfc.strip_prefix('<').unwrap_or(rfc);
                let bare = bare.strip_suffix('>').unwrap_or(bare);
                let q = encode_uri_component(&format!("rfc822msgid:{bare}"));
                let (_, list) = get(ctx, token, &format!("{GMAIL}/messages?q={q}&includeSpamTrash=true&maxResults=1")).await?;
                let Some(id) = list["messages"].get(0).and_then(|m| m["id"].as_str()).filter(|x| !x.is_empty()).map(String::from) else { return Ok(None) };
                let (_, m) = get(ctx, token, &format!("{GMAIL}/messages/{}?format=minimal", encode_uri_component(&id))).await?;
                Ok(Some(MessageRef { provider_thread_id: m["threadId"].as_str().map(String::from), folder: gmail_folder(&m["labelIds"]), provider_message_id: id }))
            }
            Client::Graph { token, folders } => {
                let m = graph_by_rfc(ctx, token, rfc, None).await?;
                let Some(id) = m["id"].as_str().filter(|x| !x.is_empty()) else { return Ok(None) };
                let (inbox, junk) = graph_folders(ctx, token, folders).await?;
                let parent = m["parentFolderId"].as_str().filter(|x| !x.is_empty());
                let folder = match parent {
                    Some(p) if p == junk => Folder::Spam,
                    Some(p) if p == inbox => Folder::Inbox,
                    _ => Folder::Other,
                };
                Ok(Some(MessageRef { provider_message_id: id.into(), provider_thread_id: m["conversationId"].as_str().map(String::from), folder }))
            }
            Client::Smtp { imap, .. } => {
                let rfc = rfc.to_string();
                with_session(imap, |c| async move {
                    Ok(c.locate(&rfc).await.map(|(folder, uid)| MessageRef {
                        folder: if folder == "INBOX" { Folder::Inbox } else { Folder::Spam },
                        provider_message_id: format!("{folder}:{uid}"),
                        provider_thread_id: None,
                    }))
                })
                .await
            }
        }
    }

    /// Marks a message read or important, or moves it out of spam.
    pub async fn modify(&self, ctx: &TaskCtx, id: &str, c: Change) -> Result<(), MailError> {
        match self {
            Client::Gmail { token } => {
                let (mut add, mut remove): (Vec<&str>, Vec<&str>) = (vec![], vec![]);
                if c.read {
                    remove.push("UNREAD");
                }
                if c.important {
                    add.push("IMPORTANT");
                }
                if c.to_inbox {
                    add.push("INBOX");
                    remove.push("SPAM");
                }
                if add.is_empty() && remove.is_empty() {
                    return Ok(());
                }
                let body = format!("{{\"addLabelIds\":{},\"removeLabelIds\":{}}}", json!(add), json!(remove));
                api_with(ctx, token, "POST", &format!("{GMAIL}/messages/{}/modify", encode_uri_component(id)), Some("application/json"), body.into_bytes(), &[]).await?;
                Ok(())
            }
            Client::Graph { token, .. } => {
                let mut patch = Vec::new();
                if c.read {
                    patch.push("\"isRead\":true");
                }
                if c.important {
                    patch.push("\"flag\":{\"flagStatus\":\"flagged\"}");
                }
                let url = format!("{GRAPH}/messages/{}", encode_uri_component(id));
                if !patch.is_empty() {
                    api_with(ctx, token, "PATCH", &url, Some("application/json"), format!("{{{}}}", patch.join(",")).into_bytes(), &[]).await?;
                }
                if c.to_inbox {
                    api_with(ctx, token, "POST", &format!("{url}/move"), Some("application/json"), b"{\"destinationId\":\"inbox\"}".to_vec(), &[]).await?;
                }
                Ok(())
            }
            Client::Smtp { imap, .. } => {
                let Some((folder, uid)) = split_id(id) else { return Ok(()) };
                with_session(imap, |s| async move {
                    s.select(&folder).await?;
                    if c.read {
                        s.op(json!({ "op": "flags_add", "uids": uid.to_string(), "flags": ["\\Seen"] })).await?;
                    }
                    if c.important {
                        s.op(json!({ "op": "flags_add", "uids": uid.to_string(), "flags": ["\\Flagged"] })).await?;
                    }
                    if c.to_inbox && folder != "INBOX" {
                        s.op(json!({ "op": "move", "uids": uid.to_string(), "path": "INBOX" })).await?;
                    }
                    Ok(())
                })
                .await
            }
        }
    }
}

/// deps.ts's guard for climbOS's pool mailboxes: a refused password at any step pauses the pool mailbox for staff.
pub async fn guarded<T>(ctx: &TaskCtx, m: &MailboxRef, out: Result<T, MailError>) -> Result<T, MailError> {
    if m.source == "managed" {
        if let Err(MailError::Reconnect(_)) = &out {
            super::mail::pool_refused(ctx, m).await?;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cursors_and_base64() {
        assert_eq!(split_id("INBOX:42"), Some(("INBOX".into(), 42)));
        assert_eq!(split_id("[Gmail]/Spam:7"), Some(("[Gmail]/Spam".into(), 7)));
        assert_eq!(split_id("a:b:9"), Some(("a:b".into(), 9)));
        assert_eq!(split_id("INBOX"), None);
        assert_eq!(split_id("INBOX:"), None);
        assert_eq!(imap_cursor(&[("INBOX".into(), 5, 10), ("Bulk Mail".into(), 1, 2)]), r#"{"INBOX":{"v":5,"n":10},"Bulk Mail":{"v":1,"n":2}}"#);
        assert_eq!(from_b64url("aGVsbG8"), b"hello");
        assert_eq!(from_b64url("aGVsbG8="), b"hello");
        assert_eq!(from_b64url("-_8"), vec![0xfb, 0xff]);
    }

    /// A scripted IMAP server on this computer: INBOX and a special-use Junk folder, UIDVALIDITY 7, UIDNEXT 12, UIDs
    /// 9 to 11, and one message (UID 10) found by Message-ID in Junk. Records every command.
    fn imap_server(connections: usize) -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            for _ in 0..connections {
                let Ok((stream, _)) = listener.accept() else { return };
                let mut out = stream.try_clone().unwrap();
                let mut reader = BufReader::new(stream);
                out.write_all(b"* OK [CAPABILITY IMAP4rev1] ready\r\n").unwrap();
                let mut folder = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    let line = line.trim_end().to_string();
                    let (tag, cmd) = line.split_once(' ').unwrap_or((&line, ""));
                    seen.lock().unwrap().push(cmd.to_string());
                    let upper = cmd.to_uppercase();
                    let reply = if upper.starts_with("LOGIN") {
                        if cmd.contains("wrong") { format!("{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n") } else { format!("{tag} OK LOGIN done\r\n") }
                    } else if upper.starts_with("LIST") {
                        format!("* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n* LIST (\\HasNoChildren \\Junk) \"/\" \"Junk\"\r\n{tag} OK LIST done\r\n")
                    } else if upper.starts_with("SELECT") {
                        folder = cmd[7..].trim_matches('"').to_string();
                        format!("* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 12] ok\r\n{tag} OK [READ-WRITE] SELECT done\r\n")
                    } else if upper.starts_with("UID SEARCH HEADER") {
                        if folder == "Junk" { format!("* SEARCH 10\r\n{tag} OK SEARCH done\r\n") } else { format!("* SEARCH\r\n{tag} OK SEARCH done\r\n") }
                    } else if upper.starts_with("UID SEARCH") {
                        format!("* SEARCH 9 10 11\r\n{tag} OK SEARCH done\r\n")
                    } else if upper.starts_with("UID FETCH") {
                        let body = "Subject: hi\r\n\r\nhello\r\n";
                        format!("* 1 FETCH (UID 10 BODY[] {{{}}}\r\n{body})\r\n{tag} OK FETCH done\r\n", body.len())
                    } else if upper.starts_with("CAPABILITY") {
                        format!("* CAPABILITY IMAP4rev1 MOVE\r\n{tag} OK done\r\n")
                    } else if upper.starts_with("LOGOUT") {
                        out.write_all(format!("* BYE\r\n{tag} OK LOGOUT done\r\n").as_bytes()).unwrap();
                        break;
                    } else {
                        format!("{tag} OK done\r\n")
                    };
                    out.write_all(reply.as_bytes()).unwrap();
                }
            }
        });
        (port, log)
    }

    #[test]
    fn imap_reads_by_uid_finds_by_message_id_and_engages() {
        let (port, log) = imap_server(6);
        let imap = Imap { host: "127.0.0.1".into(), port, secure: false, user: "seed@yahoo.test".into(), pass: "pw".into() };
        let client = Client::Smtp { address: "seed@yahoo.test".into(), smtp: super::super::mail::smtp_options("yahoo", "seed@yahoo.test", "pw", Some("127.0.0.1"), Some(2525)), imap: imap.clone() };
        // The IMAP paths never touch the database; the kit gives a context.
        let Some(kit) = crate::tasks::testkit::Kit::start() else { return };
        let (kit_ctx, _) = kit.ctx("outreach_sync", crate::tasks::http::fake::FakeHttp::status(500), &[]);
        let ctx = &kit_ctx;
        tauri::async_runtime::block_on(async {
            // First look: start from now.
            let first = client.changes(ctx, None, 0).await.unwrap();
            assert_eq!((first.refs.len(), first.reset), (0, false));
            assert_eq!(first.cursor, r#"{"INBOX":{"v":7,"n":12},"Junk":{"v":7,"n":12}}"#);
            // Then what arrived since UID 9; Junk was renumbered, so it starts again from now.
            let next = client.changes(ctx, Some(r#"{"INBOX":{"v":7,"n":9},"Junk":{"v":6,"n":3}}"#), 0).await.unwrap();
            let ids: Vec<&str> = next.refs.iter().map(|r| r.provider_message_id.as_str()).collect();
            assert_eq!(ids, ["INBOX:9", "INBOX:10", "INBOX:11"]);
            assert!(next.reset);
            assert_eq!(client.fetch_raw(ctx, "INBOX:10").await.unwrap().as_deref(), Some(&b"Subject: hi\r\n\r\nhello\r\n"[..]));
            assert_eq!(client.fetch_raw(ctx, "no-uid").await.unwrap(), None);
            let found = client.find_by_rfc_id(ctx, "<warm-1@zeta.test>").await.unwrap().unwrap_or_else(|| panic!("{:?}", log.lock().unwrap()));
            assert_eq!((found.provider_message_id.as_str(), found.folder), ("Junk:10", Folder::Spam));
            client.modify(ctx, "Junk:10", Change { read: true, important: false, to_inbox: true }).await.unwrap();
            let wrong = Client::Smtp { address: "seed@yahoo.test".into(), smtp: super::super::mail::smtp_options("yahoo", "x", "x", None, None), imap: Imap { pass: "wrong".into(), ..imap.clone() } };
            assert_eq!(wrong.changes(ctx, None, 0).await, Err(MailError::Reconnect("The mailbox refused its password.".into())));
        });
        let log = log.lock().unwrap().clone();
        assert!(log.iter().any(|c| c == "UID SEARCH UID 9:*"), "{log:?}");
        assert!(log.iter().any(|c| c.starts_with("UID SEARCH HEADER message-id \"<warm-1@zeta.test>\"")), "{log:?}");
        assert!(log.iter().any(|c| c == "UID STORE 10 +FLAGS.SILENT (\\Seen)"), "{log:?}");
        assert!(log.iter().any(|c| c == "UID MOVE 10 \"INBOX\""), "{log:?}");
        assert_eq!(log.iter().filter(|c| c.starts_with("LOGOUT")).count(), 5);
    }
}

