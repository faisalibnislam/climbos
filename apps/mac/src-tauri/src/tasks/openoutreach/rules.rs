//! The pure rules openoutreach_sync uses: packages/leads/src/outreach.ts (templates, composeEmails, the managed
//! pool's warm-up and caps, the own-mailbox sending window and pacing, bridge results) and own-mailbox.ts's MIME,
//! Message-IDs and thread reading. Parity: fixtures/openoutreach.json.

use std::sync::OnceLock;

use base64::Engine as _;
use regex::Regex;
use serde_json::{json, Value};

use super::super::outreach::js::{collapse_spaces, trim, SPACE};
use super::super::outreach::time::local_parts;

pub const OUTREACH_VARIABLES: [&str; 8] = ["first_name", "last_name", "full_name", "company", "title", "website", "city", "first_line"];
pub const TERMINAL_ITEM_STATUSES: [&str; 6] = ["replied", "opted_out", "bounced", "finished", "stopped", "skipped"];

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// `s.replace(/\s+/g, " ").trim()`.
fn squash(s: &str) -> String {
    trim(&collapse_spaces(s)).to_string()
}

/// `renderTemplate`: fills {{ variables }}; missing values use the fallback after "|", or are reported.
pub fn render_template(text: &str, vars: &Value, missing: &mut Vec<String>) -> String {
    static TOKEN: OnceLock<Regex> = OnceLock::new();
    let token = TOKEN.get_or_init(|| Regex::new(&format!(r"\{{\{{[{SPACE}]*([A-Za-z_][A-Za-z0-9_]*)[{SPACE}]*(?:\|[{SPACE}]*([^{{}}]*?)[{SPACE}]*)?\}}\}}")).unwrap());
    token
        .replace_all(text, |c: &regex::Captures| {
            let name = &c[1];
            if !OUTREACH_VARIABLES.contains(&name) {
                return c[0].to_string();
            }
            let value = vars.get(name).and_then(Value::as_str).map(trim).unwrap_or("");
            if !value.is_empty() {
                return value.to_string();
            }
            if let Some(f) = c.get(2).map(|m| m.as_str()).filter(|f| !f.is_empty()) {
                return f.to_string();
            }
            if !missing.iter().any(|m| m == name) {
                missing.push(name.to_string());
            }
            String::new()
        })
        .into_owned()
}

/// `itemSteps`: the batch's steps, with the person's own first email when they have one.
pub fn item_steps(steps: &[Value], message: Option<&Value>) -> Vec<Value> {
    let ok = message.and_then(|m| {
        let s = m.get("subject").and_then(Value::as_str)?;
        let b = m.get("body").and_then(Value::as_str)?;
        (!trim(s).is_empty() && !trim(b).is_empty()).then(|| (s.to_string(), b.to_string()))
    });
    let Some((subject, body)) = ok else { return steps.to_vec() };
    let mut first = steps.first().and_then(Value::as_object).cloned().unwrap_or_default();
    first.insert("subject".into(), json!(subject));
    first.insert("body".into(), json!(body));
    let mut out = vec![Value::Object(first)];
    out.extend(steps.iter().skip(1).cloned());
    out
}

/// `replySubject`.
pub fn reply_subject(first: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let s = trim(first);
    if re(&RE, &format!(r"(?i)^re:[{SPACE}]")).is_match(s) {
        s.to_string()
    } else {
        format!("Re: {s}")
    }
}

fn base_subject(s: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let r = re(&RE, &format!(r"(?i)^[{SPACE}]*((re|fwd?|aw|sv)[{SPACE}]*:[{SPACE}]*)+"));
    squash(&r.replace(s, "")).to_lowercase()
}

pub fn unsubscribe_line(url: &str) -> String {
    format!("Not interested? Unsubscribe here and you won't hear from us again: {url}")
}

/// What `composeEmails` gives: the emails, or the variables that are missing.
#[derive(Debug, Clone, PartialEq)]
pub enum Composed {
    Emails { subject: String, bodies: Vec<String>, subjects: Vec<String>, threaded: Vec<bool> },
    Missing(Vec<String>),
}

impl Composed {
    pub fn to_json(&self) -> Value {
        match self {
            Composed::Emails { subject, bodies, subjects, threaded } => json!({ "subject": subject, "bodies": bodies, "subjects": subjects, "threaded": threaded }),
            Composed::Missing(m) => json!({ "missing": m }),
        }
    }
}

/// `composeEmails(steps, vars, footer, {unsubscribeUrl})`.
pub fn compose_emails(steps: &[Value], vars: &Value, sender_name: &str, postal_address: &str, unsubscribe_url: Option<&str>) -> Composed {
    let mut missing: Vec<String> = Vec::new();
    let text_of = |s: &Value, k: &str| s.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let first_subject = steps.first().map(|s| text_of(s, "subject")).unwrap_or_default();
    let subject = squash(&render_template(&first_subject, vars, &mut missing));
    let sign = format!("{}\n{}", trim(sender_name), trim(postal_address));
    let opt_out = unsubscribe_url.map(|u| format!("\n\n{}", unsubscribe_line(u))).unwrap_or_default();
    let told = match vars.get("notice").and_then(Value::as_str).map(trim).filter(|n| !n.is_empty()) {
        Some(n) => format!("\n\n{}", super::super::js::slice(n, 600)),
        None => String::new(),
    };
    let mut bodies = Vec::new();
    for (i, s) in steps.iter().enumerate() {
        let body = render_template(&text_of(s, "body"), vars, &mut missing);
        bodies.push(format!("{}\n\n--\n{sign}{}{opt_out}", trim(&body), if i == 0 { told.as_str() } else { "" }));
    }
    let mut subjects = Vec::new();
    for (i, s) in steps.iter().enumerate() {
        if i == 0 {
            subjects.push(subject.clone());
            continue;
        }
        let own = squash(&render_template(&text_of(s, "subject"), vars, &mut missing));
        subjects.push(if own.is_empty() { reply_subject(&subject) } else { own });
    }
    let base = base_subject(&subject);
    let threaded = subjects.iter().enumerate().map(|(i, s)| i == 0 || base_subject(s) == base).collect();
    if !missing.is_empty() {
        return Composed::Missing(missing);
    }
    Composed::Emails { subject, bodies, subjects, threaded }
}

/// `managedFromName`: "Ann at Acme via climbOS".
pub fn managed_from_name(sender_name: &str) -> String {
    static CTRL: OnceLock<Regex> = OnceLock::new();
    let s = re(&CTRL, r"[\x00-\x1f\x7f]+").replace_all(sender_name, " ");
    let name = super::super::js::slice(&squash(&s), 108);
    // Trimmed before the cut, as in the TypeScript, so a cut on a space keeps it ("… a  via climbOS").
    if name.is_empty() {
        "climbOS".into()
    } else {
        format!("{name} via climbOS")
    }
}

pub const WARMUP_STAGE_CAPS: [f64; 5] = [5.0, 10.0, 20.0, 30.0, 40.0];

/// `poolMailboxCap`.
pub fn pool_mailbox_cap(daily_cap: f64, warmup_stage: f64, status: &str) -> f64 {
    if status != "active" {
        return 0.0;
    }
    let t = warmup_stage.trunc();
    let stage = if t.is_finite() && t != 0.0 { t } else { 1.0 }.clamp(1.0, 5.0);
    0f64.max(daily_cap.min(WARMUP_STAGE_CAPS[stage as usize - 1]))
}

#[derive(Debug, Clone, PartialEq)]
pub enum Warmup {
    Hold,
    Advance(f64),
    Pause(String),
}

/// `warmupDecision` (`stage_changed_ms` and `now_ms` as milliseconds).
pub fn warmup_decision(stage: f64, stage_changed_ms: f64, sent_7d: f64, bounced_7d: f64, opted_out_7d: f64, now_ms: f64) -> Warmup {
    let sent = sent_7d.max(0.0);
    if sent >= 20.0 {
        if bounced_7d / sent >= 0.08 {
            return Warmup::Pause(format!("Bounces were {}% of sends in the last 7 days.", super::super::ads::rules::js_round(bounced_7d / sent * 100.0)));
        }
        if opted_out_7d / sent >= 0.05 {
            return Warmup::Pause(format!("Opt-outs were {}% of sends in the last 7 days.", super::super::ads::rules::js_round(opted_out_7d / sent * 100.0)));
        }
    }
    if stage >= 5.0 {
        return Warmup::Hold;
    }
    let days = (now_ms - stage_changed_ms) / 86_400_000.0;
    let idx = (stage - 1.0).max(0.0) as usize;
    let stage_cap = WARMUP_STAGE_CAPS.get(idx).copied().unwrap_or(f64::NAN);
    let enough = sent >= 20f64.max(stage_cap * 3.0);
    if days >= 7.0 && enough && bounced_7d / sent < 0.03 && opted_out_7d / sent < 0.02 {
        return Warmup::Advance(stage + 1.0);
    }
    Warmup::Hold
}

/// `inSendWindow`: a weekday between 08:00 and 18:00 where the business is (UTC when unknown).
pub fn in_send_window(now_ms: i64, tz: Option<&str>) -> bool {
    let p = local_parts(now_ms, tz.filter(|t| !t.is_empty()));
    let hour = p.minute / 60;
    (1..=5).contains(&p.iso_day) && (8..18).contains(&hour)
}

/// `firstEmailsThisRun(remaining, now, tz)` with 10-minute runs.
pub fn first_emails_this_run(remaining: f64, now_ms: i64, tz: Option<&str>) -> f64 {
    if remaining <= 0.0 || !in_send_window(now_ms, tz) {
        return 0.0;
    }
    let p = local_parts(now_ms, tz.filter(|t| !t.is_empty()));
    let (hour, minute) = (p.minute / 60, p.minute % 60);
    let minutes_left = 10f64.max(((18 - hour) * 60 - minute) as f64);
    let runs_left = 1f64.max((minutes_left / 10.0).floor());
    remaining.min(1f64.max((remaining / runs_left).ceil()))
}

/// `itemStatusFromBridge`: (status, outcome).
pub fn item_status_from_bridge(l: &Value) -> (&'static str, Option<String>) {
    let truthy = |k: &str| super::super::ads::rules::truthy(l.get(k));
    let outcome = if truthy("outcome") { Some(super::super::ads::rules::js_string(l.get("outcome"))) } else { None };
    if outcome.as_deref() == Some("unsubscribed") || truthy("stop_requested") {
        return ("opted_out", Some(outcome.unwrap_or_else(|| "asked_to_stop".into())));
    }
    if outcome.as_deref() == Some("undeliverable") {
        return ("bounced", outcome);
    }
    if truthy("replied_at") {
        return ("replied", outcome);
    }
    if truthy("stop") {
        return ("stopped", Some(outcome.unwrap_or_else(|| "stopped".into())));
    }
    if l.get("state").and_then(Value::as_str) == Some("Completed") {
        return ("finished", outcome);
    }
    if truthy("emailed_at") || l.get("state").and_then(Value::as_str) == Some("Emailed") {
        return ("emailed", outcome);
    }
    ("pushed", outcome)
}

// ---------------------------------------------------------------- own-mailbox.ts: MIME and threads

fn domain_of(address: &str) -> String {
    let d: String = address.split('@').nth(1).unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect();
    if d.is_empty() {
        "climbos.app".into()
    } else {
        d
    }
}

/// `stableMessageId(fromAddress, itemId, step)`.
pub fn stable_message_id(from_address: &str, item_id: &str, step: i64) -> String {
    let id: String = item_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
    let id = if id.is_empty() { "item".to_string() } else { id };
    format!("<climbos.{id}.{}@{}>", step.max(0), domain_of(from_address))
}

fn ascii(s: &str) -> bool {
    s.chars().all(|c| (' '..='~').contains(&c))
}

fn encode_word(s: &str) -> String {
    if ascii(s) {
        s.to_string()
    } else {
        format!("=?UTF-8?B?{}?=", base64::engine::general_purpose::STANDARD.encode(s.as_bytes()))
    }
}

/// `s.replace(/[\r\n\x00]+/g, " ").trim()`.
fn one_line(s: &str) -> String {
    let mut out = String::new();
    let mut run = false;
    for c in s.chars() {
        if c == '\r' || c == '\n' || c == '\0' {
            if !run {
                out.push(' ');
            }
            run = true;
        } else {
            out.push(c);
            run = false;
        }
    }
    trim(&out).to_string()
}

fn display_name(name: &str) -> String {
    let clean = super::super::js::slice(&one_line(name), 160);
    if clean.is_empty() {
        return String::new();
    }
    if !ascii(&clean) {
        return encode_word(&clean);
    }
    if clean.chars().any(|c| "()<>@,;:\\\".[]".contains(c)) {
        let escaped: String = clean.chars().flat_map(|c| if c == '"' || c == '\\' { vec!['\\', c] } else { vec![c] }).collect();
        format!("\"{escaped}\"")
    } else {
        clean
    }
}

fn is_address(s: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    re(&RE, &format!(r#"^[^@{SPACE}<>"]+@[^@{SPACE}<>"]+\.[^@{SPACE}<>"]+$"#)).is_match(s)
}

/// An email to send from a workspace's own mailbox (own-mailbox.ts `OutgoingMail`).
#[derive(Debug, Clone, Default)]
pub struct OutgoingMail {
    pub from_name: String,
    pub from_address: String,
    pub to: String,
    pub subject: String,
    pub body: String,
    pub message_id: String,
    pub references: Vec<String>,
    pub unsubscribe_url: Option<String>,
    /// ms since the epoch; now when None.
    pub date_ms: Option<i64>,
}

/// `buildMime`: RFC 5322 text, plain UTF-8 body in base64, threading headers, one-click List-Unsubscribe. Err is
/// RejectedError's message.
pub fn build_mime(m: &OutgoingMail) -> Result<String, String> {
    if !is_address(&m.to) || !is_address(&m.from_address) {
        return Err("Not an email address.".into());
    }
    let name = display_name(&m.from_name);
    let date_ms = m.date_ms.unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let date = chrono::DateTime::from_timestamp_millis(date_ms).unwrap_or_default().format("%a, %d %b %Y %H:%M:%S +0000").to_string();
    let mut headers = vec![
        format!("From: {}", if name.is_empty() { m.from_address.clone() } else { format!("{name} <{}>", m.from_address) }),
        format!("To: {}", m.to),
        format!("Subject: {}", encode_word(&one_line(&m.subject))),
        format!("Date: {date}"),
        format!("Message-ID: {}", one_line(&m.message_id)),
    ];
    if let Some(last) = m.references.last() {
        headers.push(format!("In-Reply-To: {}", one_line(last)));
        headers.push(format!("References: {}", m.references.iter().map(|r| one_line(r)).collect::<Vec<_>>().join(" ")));
    }
    if let Some(u) = m.unsubscribe_url.as_deref().filter(|u| u.len() >= 8 && u[..8].eq_ignore_ascii_case("https://")) {
        headers.push(format!("List-Unsubscribe: <{}>", one_line(u)));
        headers.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click".into());
    }
    headers.push("MIME-Version: 1.0".into());
    headers.push("Content-Type: text/plain; charset=\"UTF-8\"".into());
    headers.push("Content-Transfer-Encoding: base64".into());
    let crlf = m.body.replace("\r\n", "\n").replace('\n', "\r\n");
    let b64 = base64::engine::general_purpose::STANDARD.encode(crlf.as_bytes());
    let mut body = String::new();
    for chunk in b64.as_bytes().chunks(76) {
        body.push_str(std::str::from_utf8(chunk).unwrap_or(""));
        body.push_str("\r\n");
    }
    Ok(format!("{}\r\n\r\n{body}", headers.join("\r\n")))
}

/// One message in a thread, from its headers only.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ThreadMessage {
    pub from: String,
    pub date: Option<String>,
    pub subject: Option<String>,
    pub auto_submitted: Option<String>,
    pub content_type: Option<String>,
}

/// `classifyThread`: ("none" | "replied" | "bounced", when).
pub fn classify_thread(messages: &[ThreadMessage], our_address: &str) -> (&'static str, Option<String>) {
    static BOUNCE_FROM: OnceLock<Regex> = OnceLock::new();
    static BOUNCE_SUBJECT: OnceLock<Regex> = OnceLock::new();
    static AUTO_SUBJECT: OnceLock<Regex> = OnceLock::new();
    static REPORT: OnceLock<Regex> = OnceLock::new();
    static AUTO: OnceLock<Regex> = OnceLock::new();
    let us = our_address.to_lowercase();
    let mut replied: Option<Option<String>> = None;
    for m in messages {
        let from = m.from.to_lowercase();
        let subject = m.subject.clone().unwrap_or_default();
        if re(&BOUNCE_FROM, r"(?i)(mailer-daemon|postmaster|mail delivery (subsystem|system)|microsoftexchange)").is_match(&from)
            || re(&BOUNCE_SUBJECT, r"(?i)^(undeliverable|undelivered|delivery status notification|mail delivery failed|returned mail|failure notice)(?-u:\b)").is_match(&subject)
            || re(&REPORT, r"(?i)multipart/report").is_match(m.content_type.as_deref().unwrap_or(""))
        {
            return ("bounced", m.date.clone());
        }
        if from.contains(&us) {
            continue;
        }
        if re(&AUTO, r"(?i)auto-(replied|generated)").is_match(m.auto_submitted.as_deref().unwrap_or(""))
            || re(&AUTO_SUBJECT, &format!(r"(?i)^(automatic reply|auto(-|[{SPACE}])?reply|out of (the )?office)(?-u:\b)")).is_match(&subject)
        {
            continue;
        }
        if replied.is_none() {
            replied = Some(m.date.clone());
        }
    }
    match replied {
        Some(at) => ("replied", at),
        None => ("none", None),
    }
}
