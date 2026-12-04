//! Writing outreach email, byte for byte as the background window does: apps/worker/src/outreach/mime.ts `buildMime`
//! and `newMessageId` over packages/platform/src/mail.ts `composeMail` (the window's writer: UTF-8 quoted-printable,
//! RFC 2047 encoded words, CRLF), and imap.ts `envelopeRecipients` for the SMTP envelope. The parity fixtures
//! (fixtures/outreach-send.json) hold the window's bytes for the same inputs.

use std::sync::OnceLock;

use regex::Regex;

use super::js;
use crate::db::values::iso_from_unix_ms;

/// One outgoing email (mime.ts `Outgoing`).
#[derive(Debug, Clone, Default)]
pub struct Outgoing {
    pub from_name: String,
    pub from_address: String,
    pub to: String,
    pub subject: String,
    pub text: String,
    /// Only when open tracking is on (HTML with a pixel).
    pub html: Option<String>,
    pub message_id: String,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    /// RFC 8058 one-click unsubscribe (https only).
    pub unsubscribe_url: Option<String>,
    /// Extra headers, in order (warm-up and placement tests).
    pub headers: Vec<(String, String)>,
    /// Unix milliseconds for the Date header.
    pub date_ms: i64,
    /// Files (Unibox new emails, replies and forwards). None: the message is exactly as before (parity).
    pub attachments: Vec<Attachment>,
}

/// One file on an outgoing email.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Attachment {
    pub name: String,
    pub mime: String,
    pub data: Vec<u8>,
}

/// The message the provider refuses before anything is sent (mime.ts throws it; the engine skips the person).
pub const NOT_AN_ADDRESS: &str = "Not an email address.";

fn address_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r#"^[^@{s}<>"]+@[^@{s}<>"]+\.[^@{s}<>"]+$"#, s = js::SPACE)).unwrap())
}

/// `/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/`.
pub fn is_address(s: &str) -> bool {
    address_re().is_match(s)
}

/// A Message-ID on the sender's own domain: `stable` (cleaned) when given, else a random UUID.
pub fn new_message_id(from_address: &str, stable: Option<&str>) -> String {
    let domain: String = js::second_part(from_address, '@').unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect();
    let domain = if domain.is_empty() { "climbos.app".to_string() } else { domain };
    let local = match stable {
        Some(s) => s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').take(120).collect(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    format!("<{local}@{domain}>")
}

/// A random multipart boundary, as mail.ts makes them.
pub fn new_boundary() -> String {
    let b: [u8; 12] = *uuid::Uuid::new_v4().as_bytes().first_chunk().expect("16 bytes");
    format!("----climbos-{}", hex::encode(b))
}

/// `buildMime`: the raw message, or [`NOT_AN_ADDRESS`].
pub fn build_mime(m: &Outgoing) -> Result<String, String> {
    build_mime_with(m, &new_boundary())
}

/// [`build_mime`] with a given boundary (tests and parity).
pub fn build_mime_with(m: &Outgoing, boundary: &str) -> Result<String, String> {
    if !is_address(&m.to) || !is_address(&m.from_address) {
        return Err(NOT_AN_ADDRESS.into());
    }
    let mut headers = m.headers.clone();
    if let Some(u) = m.unsubscribe_url.as_deref().filter(|u| u.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://"))) {
        // A header set twice keeps its first place (an object's key), with the last value.
        set_header(&mut headers, "List-Unsubscribe", &format!("<{u}>"));
        set_header(&mut headers, "List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
    }
    let from_name = crate::tasks::notification_emails::js_slice(&js::one_line(&m.from_name), 160);
    Ok(compose_mail(&Compose {
        from_name: &from_name,
        from_address: &m.from_address,
        to: &m.to,
        subject: &js::one_line(&m.subject),
        text: &m.text,
        html: m.html.as_deref().filter(|h| !h.is_empty()),
        message_id: &m.message_id,
        in_reply_to: m.in_reply_to.as_deref().filter(|s| !s.is_empty()),
        references: &m.references,
        date_ms: m.date_ms,
        headers: &headers,
        boundary,
        attachments: &m.attachments,
    }))
}

fn set_header(h: &mut Vec<(String, String)>, k: &str, v: &str) {
    match h.iter_mut().find(|(x, _)| x == k) {
        Some(e) => e.1 = v.to_string(),
        None => h.push((k.to_string(), v.to_string())),
    }
}

/// mail.ts `ComposeInput`.
pub struct Compose<'a> {
    pub from_name: &'a str,
    pub from_address: &'a str,
    pub to: &'a str,
    pub subject: &'a str,
    pub text: &'a str,
    pub html: Option<&'a str>,
    pub message_id: &'a str,
    pub in_reply_to: Option<&'a str>,
    pub references: &'a [String],
    pub date_ms: i64,
    pub headers: &'a [(String, String)],
    pub boundary: &'a str,
    pub attachments: &'a [Attachment],
}

fn is_ascii_printable(s: &str) -> bool {
    s.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// An RFC 2047 encoded word list (UTF-8, base64), split on characters so each word's text stays within 45 bytes.
fn encoded_words(s: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut chunk = String::new();
    for ch in s.chars() {
        if chunk.len() + ch.len_utf8() > 45 {
            words.push(std::mem::take(&mut chunk));
        }
        chunk.push(ch);
    }
    if !chunk.is_empty() {
        words.push(chunk);
    }
    words.iter().map(|w| format!("=?UTF-8?B?{}?=", crate::tasks::crypto::b64(w.as_bytes()))).collect::<Vec<_>>().join("\r\n ")
}

/// An unstructured header value: as it is when plain ASCII, else encoded words. Line breaks never survive.
fn header_text(s: &str) -> String {
    let one = js::one_line(s);
    if is_ascii_printable(&one) {
        one
    } else {
        encoded_words(&one)
    }
}

fn mailbox(name: &str, address: &str) -> String {
    let name = js::trim(&js::one_line(name)).to_string();
    if name.is_empty() {
        return address.to_string();
    }
    if !is_ascii_printable(&name) {
        return format!("{} <{address}>", encoded_words(&name));
    }
    let atom = name.chars().all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-/=?^_`{|}~ ".contains(c));
    if atom {
        format!("{name} <{address}>")
    } else {
        let mut q = String::new();
        for c in name.chars() {
            if c == '"' || c == '\\' {
                q.push('\\');
            }
            q.push(c);
        }
        format!("\"{q}\" <{address}>")
    }
}

/// Quoted-printable (RFC 2045) with CRLF line ends and soft breaks at 76 characters.
pub fn quoted_printable(text: &str) -> String {
    let normal = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out: Vec<String> = Vec::new();
    for line in normal.split('\n') {
        let bytes = line.as_bytes();
        let mut cur = String::new();
        for (i, &b) in bytes.iter().enumerate() {
            let last = i == bytes.len() - 1;
            let safe = ((33..=126).contains(&b) && b != 61) || ((b == 32 || b == 9) && !last);
            let piece = if safe { (b as char).to_string() } else { format!("={b:02X}") };
            if cur.len() + piece.len() > 75 {
                out.push(format!("{cur}="));
                cur.clear();
            }
            cur.push_str(&piece);
        }
        out.push(cur);
    }
    out.join("\r\n")
}

const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// An RFC 5322 date in UTC ("Tue, 01 Dec 2026 18:29:55 +0000").
pub fn rfc_date(ms: i64) -> String {
    let iso = iso_from_unix_ms(ms);
    // YYYY-MM-DDTHH:MM:SS.mmmZ for the years email has.
    let (y, mo, d, time) = (&iso[0..4], iso[5..7].parse::<usize>().unwrap_or(1), &iso[8..10], &iso[11..19]);
    let weekday = (ms.div_euclid(86_400_000) + 4).rem_euclid(7) as usize;
    format!("{}, {d} {} {y} {time} +0000", DAYS[weekday], MONTHS[mo - 1])
}

/// mail.ts `composeMail`: a plain-text email, or text and HTML as multipart/alternative.
pub fn compose_mail(m: &Compose<'_>) -> String {
    let mut head: Vec<String> = vec![format!("From: {}", mailbox(m.from_name, m.from_address)), format!("To: {}", m.to), format!("Subject: {}", header_text(m.subject)), format!("Message-ID: {}", m.message_id)];
    if let Some(r) = m.in_reply_to {
        head.push(format!("In-Reply-To: {r}"));
    }
    if !m.references.is_empty() {
        head.push(format!("References: {}", m.references.join(" ")));
    }
    head.push(format!("Date: {}", rfc_date(m.date_ms)));
    for (k, v) in m.headers {
        let k: String = k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        head.push(format!("{k}: {}", header_text(v)));
    }
    head.push("MIME-Version: 1.0".into());
    let text_type = "Content-Type: text/plain; charset=utf-8";
    let qp = "Content-Transfer-Encoding: quoted-printable";
    let (content, body): (Vec<String>, Vec<String>) = match m.html {
        Some(html) => {
            let b = m.boundary;
            let content = vec![format!("Content-Type: multipart/alternative; boundary=\"{b}\"")];
            let body = vec![
                String::new(),
                format!("--{b}"),
                text_type.into(),
                qp.into(),
                String::new(),
                quoted_printable(m.text),
                format!("--{b}"),
                "Content-Type: text/html; charset=utf-8".into(),
                qp.into(),
                String::new(),
                quoted_printable(html),
                format!("--{b}--"),
                String::new(),
            ];
            (content, body)
        }
        None => (vec![text_type.into(), qp.into()], vec![String::new(), quoted_printable(m.text)]),
    };
    if m.attachments.is_empty() {
        head.extend(content);
        head.extend(body);
        return head.join("\r\n");
    }
    // With files: multipart/mixed around the text (or the text and HTML), then each file in base64. The outer
    // boundary is never a prefix of the inner one.
    let mixed = m.boundary.replacen("----climbos-", "----climbos-mix-", 1);
    let mixed = if mixed == m.boundary { format!("mix-{}", m.boundary) } else { mixed };
    head.push(format!("Content-Type: multipart/mixed; boundary=\"{mixed}\""));
    head.push(String::new());
    head.push(format!("--{mixed}"));
    head.extend(content);
    head.extend(body);
    for a in m.attachments {
        head.push(format!("--{mixed}"));
        head.extend(attachment_headers(a));
        head.push(String::new());
        let encoded = crate::tasks::crypto::b64(&a.data);
        let lines: Vec<&str> = encoded.as_bytes().chunks(76).map(|c| std::str::from_utf8(c).unwrap_or("")).collect();
        head.push(lines.join("\r\n"));
    }
    head.push(format!("--{mixed}--"));
    head.push(String::new());
    head.join("\r\n")
}

/// A file part's headers: its type and name, quoted when plain ASCII, else an encoded word and RFC 2231's filename*.
fn attachment_headers(a: &Attachment) -> Vec<String> {
    let mime: String = a.mime.chars().filter(|c| c.is_ascii_alphanumeric() || "/.+-".contains(*c)).collect();
    let mime = if mime.contains('/') { mime } else { "application/octet-stream".into() };
    let name = js::one_line(&a.name);
    let name = if name.trim().is_empty() { "attachment".to_string() } else { name };
    if is_ascii_printable(&name) && !name.contains(['"', '\\']) {
        return vec![
            format!("Content-Type: {mime}; name=\"{name}\""),
            format!("Content-Disposition: attachment; filename=\"{name}\""),
            "Content-Transfer-Encoding: base64".into(),
        ];
    }
    let pct: String = name
        .bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect();
    // The encoded-word form (what Gmail and Outlook send) for readers that skip RFC 2231, which most decode.
    let words = encoded_words(&name).replace("\r\n ", "");
    vec![
        format!("Content-Type: {mime}; name=\"{words}\""),
        format!("Content-Disposition: attachment; filename=\"{words}\"; filename*=UTF-8''{pct}"),
        "Content-Transfer-Encoding: base64".into(),
    ]
}

/// imap.ts `envelopeRecipients`: the first header block's To and Cc addresses, lower case, once each.
pub fn envelope_recipients(raw: &[u8]) -> Vec<String> {
    static ADDR: OnceLock<Regex> = OnceLock::new();
    static LINE: OnceLock<Regex> = OnceLock::new();
    let addr = ADDR.get_or_init(|| Regex::new(&format!(r#"[^{s}<>",;]+@[^{s}<>",;]+\.[^{s}<>",;]+"#, s = js::SPACE)).unwrap());
    let line_re = LINE.get_or_init(|| Regex::new(&format!(r"(?i)^(to|cc):[{s}]*(.*)$", s = js::SPACE)).unwrap());
    let text = String::from_utf8_lossy(&raw[..raw.len().min(64 * 1024)]);
    let head_end = Regex::new(r"\r?\n\r?\n").unwrap().find(&text).map(|m| m.start()).unwrap_or(text.len());
    let unfolded = Regex::new(r"\r?\n[ \t]+").unwrap().replace_all(&text[..head_end], " ").into_owned();
    let mut out: Vec<String> = Vec::new();
    for line in Regex::new(r"\r?\n").unwrap().split(&unfolded) {
        let Some(c) = line_re.captures(line) else { continue };
        for a in addr.find_iter(c.get(2).map(|m| m.as_str()).unwrap_or("")) {
            let a = a.as_str().to_lowercase();
            if !out.contains(&a) {
                out.push(a);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const BOUNDARY: &str = "----climbos-000000000000000000000000";

    fn outgoing(v: &Value) -> Outgoing {
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        Outgoing {
            from_name: s("fromName"),
            from_address: s("fromAddress"),
            to: s("to"),
            subject: s("subject"),
            text: s("text"),
            html: v["html"].as_str().map(String::from),
            message_id: s("messageId"),
            in_reply_to: v["inReplyTo"].as_str().map(String::from),
            references: v["references"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            unsubscribe_url: v["unsubscribeUrl"].as_str().map(String::from),
            headers: v["headers"].as_array().map(|a| a.iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect()).unwrap_or_default(),
            date_ms: v["dateMs"].as_i64().unwrap(),
            attachments: Vec::new(),
        }
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-send.json")).unwrap();
        for c in f["buildMime"].as_array().unwrap() {
            let got = match build_mime_with(&outgoing(&c["in"]), BOUNDARY) {
                Ok(raw) => Value::String(raw),
                Err(e) => serde_json::json!({ "error": e }),
            };
            assert_eq!(got, c["out"], "buildMime {}", c["in"]);
        }
        for c in f["quotedPrintable"].as_array().unwrap() {
            assert_eq!(Value::String(quoted_printable(c["in"].as_str().unwrap())), c["out"], "quotedPrintable {}", c["in"]);
        }
        for c in f["newMessageId"].as_array().unwrap() {
            assert_eq!(Value::String(new_message_id(c["in"][0].as_str().unwrap(), c["in"][1].as_str())), c["out"], "newMessageId {}", c["in"]);
        }
        for c in f["envelopeRecipients"].as_array().unwrap() {
            assert_eq!(serde_json::json!(envelope_recipients(c["in"].as_str().unwrap().as_bytes())), c["out"], "envelopeRecipients {}", c["in"]);
        }
    }

    #[test]
    fn files_go_in_multipart_mixed_and_nothing_changes_without_them() {
        let base = Outgoing { from_name: "Ada".into(), from_address: "ada@acme.test".into(), to: "ann@smile.test".into(), subject: "Plan".into(), text: "See attached".into(), message_id: "<m@acme.test>".into(), date_ms: 0, ..Default::default() };
        let plain = build_mime_with(&base, BOUNDARY).unwrap();
        assert!(plain.ends_with("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nSee attached"));
        let with = Outgoing { attachments: vec![Attachment { name: "plan.txt".into(), mime: "text/plain".into(), data: b"hello".to_vec() }, Attachment { name: "devis é.pdf".into(), mime: "application/pdf".into(), data: vec![0u8; 100] }], ..base };
        let raw = build_mime_with(&with, BOUNDARY).unwrap();
        let mixed = "----climbos-mix-000000000000000000000000";
        assert!(raw.contains(&format!("MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"{mixed}\"\r\n\r\n--{mixed}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nSee attached\r\n--{mixed}\r\n")));
        assert!(raw.contains("Content-Type: text/plain; name=\"plan.txt\"\r\nContent-Disposition: attachment; filename=\"plan.txt\"\r\nContent-Transfer-Encoding: base64\r\n\r\naGVsbG8=\r\n"));
        assert!(raw.contains("filename*=UTF-8''devis%20%C3%A9.pdf"));
        assert!(raw.ends_with(&format!("--{mixed}--\r\n")));
        // Long files wrap at 76 characters.
        assert!(raw.lines().all(|l| l.len() <= 998));
        assert!(raw.contains(&format!("{}\r\n{}==\r\n", "A".repeat(76), "A".repeat(58))));
        // A real reader sees the text and both files.
        let parsed = super::super::parse::parse_mime(raw.as_bytes());
        assert_eq!(parsed.text.trim(), "See attached");
        assert_eq!(parsed.attachments.iter().map(|a| (a.name.as_str(), a.size)).collect::<Vec<_>>(), vec![("plan.txt", 5), ("devis é.pdf", 100)]);
    }

    #[test]
    fn boundaries_and_ids_are_random_and_well_formed() {
        let b = new_boundary();
        assert!(b.starts_with("----climbos-") && b.len() == 36 && b != new_boundary());
        let id = new_message_id("me@team.example", None);
        assert!(id.starts_with('<') && id.ends_with("@team.example>") && id.len() == 36 + 15);
        assert_eq!(rfc_date(0), "Thu, 01 Jan 1970 00:00:00 +0000");
        assert_eq!(rfc_date(1_796_149_795_000), "Tue, 01 Dec 2026 18:29:55 +0000");
    }
}
