//! A workspace's own Gmail or Outlook mailbox for the old outreach batches (apps/worker/src/tasks/own-mailbox.ts
//! gmailProvider and outlookProvider): sends through the Gmail API or Microsoft Graph and reads only message headers
//! for replies and bounces. Over the task layer's HTTP (a fake in tests).

use std::sync::Arc;

use base64::Engine as _;
use serde_json::{json, Value};

use super::super::http::{Http, HttpErrorKind, HttpRequest};
use super::super::outreach::mail::{encode_uri_component, MailError};
use super::rules::{build_mime, OutgoingMail, ThreadMessage};

/// A sent email: the Message-ID it went out with and the provider's thread.
#[derive(Debug, Clone, PartialEq)]
pub struct Sent {
    pub message_id: String,
    pub thread_ref: Option<String>,
}

pub struct Mailbox {
    pub provider: String,
    pub address: String,
    token: String,
    http: Arc<dyn Http>,
}

const GMAIL: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const GRAPH: &str = "https://graph.microsoft.com/v1.0/me";

impl Mailbox {
    pub fn new(provider: &str, address: &str, access_token: &str, http: Arc<dyn Http>) -> Self {
        Mailbox { provider: provider.into(), address: address.into(), token: access_token.into(), http }
    }

    /// own-mailbox.ts `call`: Some(json) on success, None for a 404; the provider's refusals as MailError.
    async fn call(&self, url: &str, method: &str, content_type: Option<&str>, body: Option<String>, ok_empty: bool) -> Result<Option<Value>, MailError> {
        let mut headers = vec![("authorization".to_string(), format!("Bearer {}", self.token)), ("accept".into(), "application/json".into())];
        if let Some(ct) = content_type {
            headers.push(("content-type".into(), ct.into()));
        }
        let req = HttpRequest { method: method.into(), url: url.into(), headers, body: body.map(String::into_bytes).unwrap_or_default(), timeout_ms: 30_000, ..Default::default() };
        let res = self.http.send(req).await.map_err(|e| MailError::Provider {
            message: format!("Couldn't reach the mailbox ({}).", if e.kind == HttpErrorKind::Timeout { "TimeoutError" } else { "TypeError" }),
            status: 0,
        })?;
        match res.status {
            401 => return Err(MailError::Reconnect("The mailbox refused the sign-in.".into())),
            403 => {
                let text = res.text();
                let low = text.to_lowercase();
                if ["insufficient", "scope", "permission", "access denied", "accessdenied"].iter().any(|w| low.contains(w)) {
                    return Err(MailError::Reconnect("The mailbox didn't give climbOS permission to send.".into()));
                }
                return Err(MailError::Provider { message: "The mailbox refused the request (403).".into(), status: 403 });
            }
            404 => return Ok(None),
            400 => return Err(MailError::Rejected("The mailbox refused this message.".into())),
            _ => {}
        }
        if !res.ok() {
            return Err(MailError::Provider { message: format!("The mailbox answered {}.", res.status), status: res.status });
        }
        if res.status == 202 || res.status == 204 || ok_empty {
            return Ok(Some(json!({})));
        }
        Ok(Some(res.json().unwrap_or_else(|| json!({}))))
    }

    pub async fn send(&self, mail: &OutgoingMail, thread_ref: Option<&str>) -> Result<Sent, MailError> {
        let mime = build_mime(mail).map_err(MailError::Rejected)?;
        if self.provider == "gmail" {
            let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(mime.as_bytes());
            let body = match thread_ref {
                Some(t) => json!({ "raw": raw, "threadId": t }),
                None => json!({ "raw": raw }),
            };
            let sent = self.call(&format!("{GMAIL}/messages/send"), "POST", Some("application/json"), Some(body.to_string()), false).await?;
            let Some(id) = sent.as_ref().and_then(|s| s.get("id")).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) else {
                return Err(MailError::Provider { message: "Gmail didn't confirm the message.".into(), status: 0 });
            };
            // Read back the Message-ID Gmail actually sent, for the next step's In-Reply-To.
            let mut message_id = mail.message_id.clone();
            if let Ok(Some(meta)) = self.call(&format!("{GMAIL}/messages/{}?format=metadata&metadataHeaders=Message-ID", encode_uri_component(&id)), "GET", None, None, false).await {
                if let Some(h) = header(&meta, "Message-ID") {
                    message_id = h;
                }
            }
            let thread = sent.as_ref().and_then(|s| s.get("threadId")).and_then(Value::as_str).map(String::from).or_else(|| thread_ref.map(String::from));
            return Ok(Sent { message_id, thread_ref: thread });
        }
        self.call(&format!("{GRAPH}/sendMail"), "POST", Some("text/plain"), Some(base64::engine::general_purpose::STANDARD.encode(mime.as_bytes())), true).await?;
        // sendMail answers 202 with no body; the conversation id is looked up now or on the next check.
        let mut thread = thread_ref.map(String::from);
        if thread.is_none() {
            thread = self.conversation_of(&mail.message_id).await.unwrap_or(None);
        }
        Ok(Sent { message_id: mail.message_id.clone(), thread_ref: thread })
    }

    async fn conversation_of(&self, message_id: &str) -> Result<Option<String>, MailError> {
        let filter = encode_uri_component(&format!("internetMessageId eq {}", odata(message_id)));
        let r = self.call(&format!("{GRAPH}/mailFolders/sentitems/messages?$filter={filter}&$select=id,conversationId&$top=1"), "GET", None, None, false).await?;
        Ok(r.and_then(|r| r.get("value").and_then(|v| v.get(0)).and_then(|m| m.get("conversationId")).and_then(Value::as_str).map(String::from)))
    }

    /// Every message in the thread (headers only), or None when it can't be found yet.
    pub async fn thread(&self, thread_ref: Option<&str>, message_ids: &[String]) -> Result<Option<(Option<String>, Vec<ThreadMessage>)>, MailError> {
        if self.provider == "gmail" {
            let Some(t) = thread_ref else { return Ok(None) };
            let headers = ["From", "Date", "Subject", "Auto-Submitted", "Content-Type"].iter().map(|h| format!("metadataHeaders={h}")).collect::<Vec<_>>().join("&");
            let Some(r) = self.call(&format!("{GMAIL}/threads/{}?format=metadata&{headers}", encode_uri_component(t)), "GET", None, None, false).await? else { return Ok(None) };
            let messages = r
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|m| ThreadMessage {
                    from: header(m, "From").unwrap_or_default(),
                    date: m.get("internalDate").and_then(|d| d.as_str().map(String::from).or_else(|| d.as_f64().map(|f| f.to_string()))).and_then(|d| d.parse::<f64>().ok()).map(super::super::js::iso),
                    subject: header(m, "Subject"),
                    auto_submitted: header(m, "Auto-Submitted"),
                    content_type: header(m, "Content-Type"),
                })
                .collect();
            return Ok(Some((Some(t.to_string()), messages)));
        }
        let r#ref = match thread_ref {
            Some(t) => Some(t.to_string()),
            None => match message_ids.first() {
                Some(m) => self.conversation_of(m).await?,
                None => None,
            },
        };
        let Some(r#ref) = r#ref else { return Ok(None) };
        let filter = encode_uri_component(&format!("conversationId eq {}", odata(&r#ref)));
        let r = self.call(&format!("{GRAPH}/messages?$filter={filter}&$select=from,receivedDateTime,subject&$top=50"), "GET", None, None, false).await?;
        let messages = r
            .and_then(|r| r.get("value").and_then(Value::as_array).cloned())
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let e = m.get("from").and_then(|f| f.get("emailAddress"));
                let s = |k: &str| e.and_then(|e| e.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
                ThreadMessage {
                    from: format!("{} <{}>", s("name"), s("address")),
                    date: m.get("receivedDateTime").and_then(Value::as_str).map(String::from),
                    subject: m.get("subject").and_then(Value::as_str).map(String::from),
                    ..Default::default()
                }
            })
            .collect();
        Ok(Some((Some(r#ref), messages)))
    }
}

fn odata(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn header(m: &Value, name: &str) -> Option<String> {
    m.get("payload")?
        .get("headers")?
        .as_array()?
        .iter()
        .find(|h| h.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(name)))
        .and_then(|h| h.get("value").and_then(Value::as_str))
        .map(String::from)
}
