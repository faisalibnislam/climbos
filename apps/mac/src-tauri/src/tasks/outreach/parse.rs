//! Reading one raw message as the outreach engine does: apps/worker/src/outreach/mime.ts `parseMime` over the window's
//! packages/platform/src/mail.ts `parseMail` (postal-mime there; Stalwart's mail-parser here) and `htmlToText`.
//! fixtures/outreach-parse.json holds the window's answers for a set of real-shaped messages (replies, HTML only,
//! encoded words, bounces with a delivery report, spam complaints).

use std::sync::OnceLock;

use mail_parser::{MessageParser, MimeHeaders, PartType};
use regex::Regex;
use serde_json::{json, Map, Value};

use super::js;
use crate::db::values::iso_from_unix_ms;

/// mime.ts `Inbound`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Inbound {
    pub rfc_message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub from: String,
    pub from_name: Option<String>,
    pub to: Vec<String>,
    pub subject: String,
    pub text: String,
    /// Unix milliseconds.
    pub date_ms: Option<i64>,
    /// Lower-case names, unfolded values, repeats joined with ", ".
    pub headers: Vec<(String, String)>,
    pub content_type: String,
    pub delivery_status: Option<String>,
    pub returned_message_id: Option<String>,
    /// (Feedback-Type, the recipient) of a spam complaint.
    pub feedback: Option<(String, Option<String>)>,
    /// The files on the message, for the Unibox (not part of the window's shape: to_json leaves them out).
    pub attachments: Vec<MailFile>,
}

/// One file on a received message. `data` is None when it was too large to keep ([`FILE_MAX`], [`FILES_MAX_TOTAL`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MailFile {
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub data: Option<Vec<u8>>,
}

/// The largest file kept (outreach_attachments allows 10 MB).
pub const FILE_MAX: usize = 10_000_000;
/// The most kept for one message; files past it keep their name and size only.
pub const FILES_MAX_TOTAL: usize = 25_000_000;
/// Files listed for one message.
pub const FILES_MAX_COUNT: usize = 20;

/// A file name without folders or control characters, at most 200 characters (outreach_file_name in SQL).
pub fn clean_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = base.chars().filter(|c| !c.is_control() && *c != '"').collect();
    s.trim().chars().take(200).collect()
}

/// The message's files: its attachments, not its text, HTML, delivery reports, or inline images without a name.
fn files_of(m: &mail_parser::Message<'_>) -> Vec<MailFile> {
    let mut out = Vec::new();
    let mut kept = 0usize;
    for p in m.attachments() {
        if out.len() >= FILES_MAX_COUNT {
            break;
        }
        let t = part_type(p);
        if t.starts_with("message/delivery-status") || t.starts_with("message/global-delivery") || t == "message/feedback-report" || t.ends_with("rfc822-headers") {
            continue;
        }
        let named = p.attachment_name().map(clean_file_name).filter(|n| !n.is_empty());
        let name = match (named, &p.body) {
            (Some(n), _) => n,
            (None, PartType::Message(_)) => "message.eml".to_string(),
            // An inline picture with no name (a signature logo): not a file anyone sent.
            (None, _) if p.content_id().is_some() => continue,
            (None, _) => "attachment".to_string(),
        };
        let bytes: Vec<u8> = match &p.body {
            PartType::Message(inner) => inner.raw_message().to_vec(),
            _ => p.contents().to_vec(),
        };
        let size = bytes.len();
        let keep = size > 0 && size <= FILE_MAX && kept + size <= FILES_MAX_TOTAL;
        if keep {
            kept += size;
        }
        let mime = if t.contains('/') && t.len() <= 200 { t } else { "application/octet-stream".to_string() };
        out.push(MailFile { name, mime, size, data: keep.then_some(bytes) });
    }
    out
}

impl Inbound {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// The shape the TypeScript returns (for parity and logs).
    pub fn to_json(&self) -> Value {
        let headers: Map<String, Value> = self.headers.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        json!({
            "rfcMessageId": self.rfc_message_id, "inReplyTo": self.in_reply_to, "references": self.references, "from": self.from, "fromName": self.from_name,
            "to": self.to, "subject": self.subject, "text": self.text, "date": self.date_ms.map(iso_from_unix_ms), "headers": headers, "contentType": self.content_type,
            "deliveryStatus": self.delivery_status, "returnedMessageId": self.returned_message_id,
            "feedback": self.feedback.as_ref().map(|(t, r)| json!({ "type": t, "recipient": r })),
        })
    }
}

/// The first `<...>` in a header, else the trimmed value, else None (mail.ts `angle`).
fn angle(v: Option<&str>) -> Option<String> {
    let v = v?;
    bracketed(v).into_iter().next().or_else(|| Some(js::trim(v).to_string()).filter(|s| !s.is_empty()))
}

fn bracketed(v: &str) -> Vec<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"<[^>]+>").unwrap()).find_iter(v).map(|m| m.as_str().to_string()).collect()
}

/// mail.ts `htmlToText`: line breaks where blocks end, no markup, entities decoded, blank runs collapsed.
pub fn html_to_text(html: &str) -> String {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    let r = R.get_or_init(|| {
        [
            r"(?is)<script\b.*?</script\s*>|<style\b.*?</style\s*>|<head\b.*?</head\s*>|<title\b.*?</title\s*>",
            r"(?s)<!--.*?-->",
            r"(?i)<br\s*/?>",
            r"(?i)</(p|div|li|tr|h[1-6]|blockquote|pre|table|ul|ol)\s*>",
            r"(?i)<li\b[^>]*>",
            r"<[^>]+>",
            r"(?i)&(#x[0-9a-f]+|#\d+|[a-z]+);",
            r"[ \t\u{a0}]+",
            r" *\n *",
            r"\n{3,}",
        ]
        .iter()
        .map(|p| Regex::new(p).unwrap())
        .collect()
    });
    let s = r[0].replace_all(html, "");
    let s = r[1].replace_all(&s, "");
    let s = r[2].replace_all(&s, "\n");
    let s = r[3].replace_all(&s, "\n");
    let s = r[4].replace_all(&s, "* ");
    let s = r[5].replace_all(&s, "");
    let s = r[6].replace_all(&s, |c: &regex::Captures| {
        let e = &c[1];
        if let Some(num) = e.strip_prefix('#') {
            let n = if num.starts_with(['x', 'X']) { u32::from_str_radix(&num[1..], 16).ok() } else { num.parse::<u32>().ok() };
            return n.filter(|n| *n > 0 && *n < 0x110000).and_then(char::from_u32).map(|ch| ch.to_string()).unwrap_or_else(|| c[0].to_string());
        }
        let v = match e.to_ascii_lowercase().as_str() {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            "apos" => "'",
            "nbsp" => "\u{a0}",
            "ndash" => "–",
            "mdash" => "—",
            "hellip" => "…",
            "rsquo" => "’",
            "lsquo" => "‘",
            "rdquo" => "”",
            "ldquo" => "“",
            "copy" => "©",
            "reg" => "®",
            "trade" => "™",
            _ => return c[0].to_string(),
        };
        v.to_string()
    });
    let s = r[7].replace_all(&s, " ");
    let s = r[8].replace_all(&s, "\n");
    let s = r[9].replace_all(&s, "\n\n");
    js::trim(&s).to_string()
}

/// mime.ts `parseFeedbackReport`.
pub fn parse_feedback_report(text: &str) -> (String, Option<String>) {
    let field = |name: &str| -> Option<String> {
        let re = Regex::new(&format!(r"(?im)^{name}:[{s}]*(.+)$", s = js::SPACE)).unwrap();
        re.captures(text).map(|c| js::trim(&c[1]).to_string())
    };
    let rcpt = field("Original-Rcpt-To").or_else(|| field("Removal-Recipient"));
    let kind = crate::tasks::notification_emails::js_slice(&field("Feedback-Type").unwrap_or_else(|| "abuse".into()).to_lowercase(), 40);
    let rcpt = rcpt.map(|r| {
        let r = Regex::new(&format!(r"(?i)^rfc822;[{s}]*", s = js::SPACE)).unwrap().replace(&r, "").replace(['<', '>'], "").to_lowercase();
        crate::tasks::notification_emails::js_slice(&r, 320)
    });
    (kind, rcpt)
}

fn part_type(p: &mail_parser::MessagePart<'_>) -> String {
    match p.content_type() {
        Some(ct) => match &ct.c_subtype {
            Some(sub) => format!("{}/{}", ct.c_type, sub).to_lowercase(),
            None => ct.c_type.to_lowercase(),
        },
        None => match p.body {
            PartType::Message(_) => "message/rfc822".into(),
            _ => "text/plain".into(),
        },
    }
}

fn decode(bytes: &[u8], n: usize) -> String {
    String::from_utf8_lossy(&bytes[..bytes.len().min(n)]).into_owned()
}

/// `parseMime`: one raw message; attachments aren't kept, except what a bounce or a complaint needs.
pub fn parse_mime(raw: &[u8]) -> Inbound {
    let Some(m) = MessageParser::default().parse(raw) else { return Inbound::default() };
    let mut headers: Vec<(String, String)> = Vec::new();
    let unfold = Regex::new(r"\r?\n([ \t])").unwrap();
    for (k, v) in m.headers_raw() {
        let key = k.to_lowercase();
        // postal-mime unfolds by dropping the line break and keeping the space or tab after it.
        let value = js::trim(&unfold.replace_all(v, "$1")).to_string();
        match headers.iter_mut().find(|(x, _)| *x == key) {
            Some(e) => e.1 = format!("{}, {value}", e.1),
            None => headers.push((key, value)),
        }
    }
    let raw_header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());

    // The message's own text: its text/plain bodies, else its HTML as text.
    let mut text_parts: Vec<String> = Vec::new();
    for id in &m.text_body {
        if let Some(PartType::Text(t)) = m.parts.get(*id as usize).map(|p| &p.body) {
            // postal-mime gives text with LF line ends.
            let mut t = t.replace("\r\n", "\n");
            // A single-part message's text always ends with a line break in postal-mime.
            if *id == 0 && !t.is_empty() && !t.ends_with('\n') {
                t.push('\n');
            }
            text_parts.push(t);
        }
    }
    let mut text = text_parts.join("\n");
    if text.is_empty() {
        if let Some(html) = m.html_body.first().and_then(|id| m.parts.get(*id as usize)).and_then(|p| p.text_contents()) {
            text = html_to_text(&html.replace("\r\n", "\n"));
        }
    }
    let (mut returned, mut feedback) = (None, None);
    let mut statuses: Vec<String> = Vec::new();
    for (i, p) in m.parts.iter().enumerate() {
        if i == 0 || m.text_body.contains(&(i as u32)) || m.html_body.contains(&(i as u32)) || matches!(p.body, PartType::Multipart(_)) {
            continue;
        }
        let t = part_type(p);
        let bytes: Vec<u8> = match &p.body {
            PartType::Message(inner) => inner.raw_message().to_vec(),
            _ => p.contents().to_vec(),
        };
        if t == "message/delivery-status" || t == "message/global-delivery-status" {
            statuses.push(String::from_utf8_lossy(&bytes).into_owned());
            continue;
        }
        if t == "message/feedback-report" {
            feedback = Some(parse_feedback_report(&decode(&bytes, 20_000)));
        }
        if t == "message/rfc822" || t == "text/rfc822-headers" || t == "message/rfc822-headers" {
            static ID: OnceLock<Regex> = OnceLock::new();
            let re = ID.get_or_init(|| Regex::new(&format!(r"(?im)^Message-ID:[{s}]*(<[^>]+>)", s = js::SPACE)).unwrap());
            if let Some(c) = re.captures(&decode(&bytes, 50_000)) {
                returned = Some(c[1].to_string());
            }
        }
    }
    for s in statuses {
        text = if text.is_empty() { s } else { format!("{text}\n{s}") };
    }
    let from = m.from().and_then(|a| a.first());
    let mut to: Vec<String> = Vec::new();
    if let Some(list) = m.to() {
        for a in list.iter() {
            if let Some(x) = a.address().filter(|x| !x.is_empty()) {
                to.push(x.to_lowercase());
            }
        }
    }
    Inbound {
        rfc_message_id: angle(raw_header("message-id").as_deref()),
        in_reply_to: angle(raw_header("in-reply-to").as_deref()),
        references: raw_header("references").map(|r| bracketed(&r)).unwrap_or_default(),
        from: from.and_then(|a| a.address()).unwrap_or("").to_lowercase(),
        from_name: from.and_then(|a| a.name()).filter(|n| !n.is_empty()).map(String::from),
        to,
        subject: m.subject().unwrap_or("").to_string(),
        text: crate::tasks::notification_emails::js_slice(&text, 100_000),
        date_ms: m.date().map(|d| d.to_timestamp() * 1000),
        content_type: raw_header("content-type").unwrap_or_default(),
        headers,
        // The window's parseMail reads a delivery report into the text, so this stays empty there too.
        delivery_status: None,
        returned_message_id: returned,
        feedback,
        attachments: files_of(&m),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_named_files_and_skips_unnamed_inline_pictures() {
        let raw = "From: Ann <ann@smile.test>\r\nTo: ada@acme.test\r\nSubject: Re: Pricing\r\nMessage-ID: <r1@smile.test>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nQuote attached.\r\n--b1\r\nContent-Type: application/pdf; name=\"../quote.pdf\"\r\nContent-Disposition: attachment; filename=\"../quote.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--b1\r\nContent-Type: image/png\r\nContent-ID: <logo@smile>\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw==\r\n--b1--\r\n";
        let m = parse_mime(raw.as_bytes());
        assert_eq!(m.text.trim(), "Quote attached.");
        assert_eq!(m.attachments, vec![MailFile { name: "quote.pdf".into(), mime: "application/pdf".into(), size: 5, data: Some(b"%PDF-".to_vec()) }]);
        assert!(m.to_json().get("attachments").is_none());
        assert_eq!(clean_file_name("C:\\docs\\a\"b\u{7}.txt"), "ab.txt");
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-parse.json")).unwrap();
        let mut bad = Vec::new();
        for c in f["parseMime"].as_array().unwrap() {
            let got = parse_mime(c["in"].as_str().unwrap().as_bytes()).to_json();
            for (k, v) in c["out"].as_object().unwrap() {
                if got[k] != *v {
                    bad.push(format!("{k}: rust {} / window {v}", got[k]));
                }
            }
        }
        assert!(bad.is_empty(), "parseMime differs:\n{}", bad.join("\n"));
        for c in f["htmlToText"].as_array().unwrap() {
            assert_eq!(json!(html_to_text(c["in"].as_str().unwrap())), c["out"], "htmlToText {}", c["in"]);
        }
    }
}
