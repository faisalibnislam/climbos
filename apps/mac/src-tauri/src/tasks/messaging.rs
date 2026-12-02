//! The parts of @climbos/messaging (packages/messaging/src) the journey runner uses, ported line for line: the
//! schedule with quiet hours, eligibility, the send guard, rendering with the legal footer, idempotency keys,
//! unsubscribe tokens and headers. Parity fixtures: tasks/fixtures/messaging.json.
//!
//! Local time in a journey's time zone comes from the database (`at time zone`, Postgres's own time zone data), where
//! the TypeScript asks `Intl.DateTimeFormat`; both are the IANA database.

use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::json;

use super::crypto::{b64url, hmac_sha256, sha256_hex};

pub const HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Clone, PartialEq)]
pub struct Contact {
    pub id: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub first_name: Option<String>,
    /// opted_in | customer | legitimate_interest | none
    pub consent: String,
    /// business | consumer
    pub kind: String,
    pub country: Option<String>,
    pub unsubscribed: bool,
    pub marketing_channels: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub id: String,
    pub wait_hours: f64,
    /// email | sms | whatsapp
    pub channel: String,
    pub subject: Option<String>,
    pub body: String,
    /// always | not_purchased | not_opened (None: always)
    pub condition: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Quiet {
    pub start: i64,
    pub end: i64,
    pub tz: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Journey {
    pub id: String,
    pub steps: Vec<Step>,
    pub quiet_hours: Option<Quiet>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    pub step_id: String,
    /// Unix milliseconds of when it was sent (or written).
    pub sent_at_ms: i64,
    pub opened: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub due: Option<Step>,
    pub at_ms: Option<i64>,
    pub done: bool,
}

// ---------------------------------------------------------------- time zones

pub type TzFuture<'a> = Pin<Box<dyn Future<Output = Result<(u32, u32, u32), String>> + Send + 'a>>;

/// Hour (0–23), minute and second at an instant in an IANA time zone (Intl.DateTimeFormat with hourCycle h23).
pub trait LocalTime: Send + Sync {
    fn local(&self, unix_ms: i64, tz: &str) -> TzFuture<'_>;
}

/// Local time from the database.
pub struct DbLocalTime(pub super::db::Db);

impl LocalTime for DbLocalTime {
    fn local(&self, unix_ms: i64, tz: &str) -> TzFuture<'_> {
        let tz = tz.to_string();
        Box::pin(async move {
            let row = self
                .0
                .service_row(
                    "select extract(hour from l)::int as h, extract(minute from l)::int as m, floor(extract(second from l))::int as s
                       from (select to_timestamp($1::float8 / 1000) at time zone $2 as l) x",
                    &[json!(unix_ms), json!(tz)],
                )
                .await
                .map_err(|e| e.message)?
                .ok_or_else(|| "no local time".to_string())?;
            let n = |k: &str| row.get(k).and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            Ok((n("h") % 24, n("m"), n("s")))
        })
    }
}

pub async fn in_quiet_hours(lt: &dyn LocalTime, unix_ms: i64, q: &Quiet) -> Result<bool, String> {
    if q.start == q.end {
        return Ok(false);
    }
    let (hour, _, _) = lt.local(unix_ms, &q.tz).await?;
    let hour = hour as i64;
    Ok(if q.start < q.end { hour >= q.start && hour < q.end } else { hour >= q.start || hour < q.end })
}

/// The first moment at or after `t` that is outside quiet hours (the top of a local hour).
pub async fn after_quiet_hours(lt: &dyn LocalTime, unix_ms: i64, q: &Quiet) -> Result<i64, String> {
    let mut t = unix_ms;
    let mut i = 0;
    while i < 48 && in_quiet_hours(lt, t, q).await? {
        let (_, minute, second) = lt.local(t, &q.tz).await?;
        let ms = t.rem_euclid(1000);
        t += (60 - minute as i64) * 60_000 - second as i64 * 1000 - ms;
        i += 1;
    }
    Ok(t)
}

fn skip(step: &Step, purchased: bool, last_opened: Option<bool>) -> bool {
    match step.condition.as_deref().unwrap_or("always") {
        "not_purchased" => purchased,
        "not_opened" => last_opened == Some(true),
        _ => false,
    }
}

/// Works out the next step of a journey for one contact (messaging's `schedule`).
pub async fn schedule(lt: &dyn LocalTime, journey: &Journey, started_at_ms: i64, progress: &[Progress], purchased: bool, now_ms: i64) -> Result<Plan, String> {
    let mut anchor = started_at_ms;
    let mut last_opened: Option<bool> = None;
    for step in &journey.steps {
        // A Map from the progress list: a later entry for the same step wins.
        if let Some(record) = progress.iter().rev().find(|p| p.step_id == step.id) {
            anchor = record.sent_at_ms;
            last_opened = Some(record.opened);
            continue;
        }
        let wait = (step.wait_hours.max(0.0) * HOUR_MS as f64) as i64;
        let scheduled = anchor + wait;
        if skip(step, purchased, last_opened) {
            anchor = scheduled;
            continue;
        }
        let mut at = scheduled;
        if let Some(q) = &journey.quiet_hours {
            at = after_quiet_hours(lt, at, q).await?;
        }
        if at <= now_ms {
            if let Some(q) = &journey.quiet_hours {
                if in_quiet_hours(lt, now_ms, q).await? {
                    return Ok(Plan { due: None, at_ms: Some(after_quiet_hours(lt, now_ms, q).await?), done: false });
                }
            }
            return Ok(Plan { due: Some(step.clone()), at_ms: Some(at), done: false });
        }
        return Ok(Plan { due: None, at_ms: Some(at), done: false });
    }
    Ok(Plan { due: None, at_ms: None, done: true })
}

// ---------------------------------------------------------------- eligibility

const CONSENT_ONLY_COUNTRIES: [&str; 2] = ["CA", "AU"];

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("regex"))
}

/// JavaScript's `\s` class (ECMAScript WhiteSpace and LineTerminator).
const JS_SPACE: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}')
}

/// Whether a marketing or review message may go to this contact on this channel: Ok, or why not.
pub fn eligibility(contact: &Contact, channel: &str, suppressed: bool, shared_domain: bool) -> Result<(), String> {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static PHONE: OnceLock<Regex> = OnceLock::new();
    static PHONE_STRIP: OnceLock<Regex> = OnceLock::new();
    let no = |s: &str| Err(s.to_string());
    if contact.unsubscribed {
        return no("This contact has unsubscribed.");
    }
    if suppressed {
        return no("This address is on the suppression list (an earlier bounce or complaint).");
    }
    let opted_in = match &contact.marketing_channels {
        Some(ch) => ch.iter().any(|c| c == channel),
        None => contact.consent == "opted_in",
    };
    if contact.consent == "none" && !opted_in {
        return no("This contact hasn't agreed to hear from you.");
    }
    if channel == "email" {
        let email_re = re(&EMAIL, &format!("^[^{JS_SPACE}@]+@[^{JS_SPACE}@]+\\.[^{JS_SPACE}@]+$"));
        match contact.email.as_deref() {
            Some(e) if !e.is_empty() && email_re.is_match(js_trim(e)) => {}
            _ => return no("This contact has no valid email address."),
        }
        if opted_in || contact.consent == "customer" {
            return Ok(());
        }
        if contact.consent == "opted_in" || contact.consent == "none" {
            return no("This contact hasn't agreed to marketing emails.");
        }
        if contact.kind != "business" {
            return no("Consumers need to opt in or be customers before you can email them.");
        }
        let country = contact.country.as_deref().map(|c| js_trim(c).to_uppercase());
        if let Some(c) = country.as_deref().filter(|c| !c.is_empty()) {
            if CONSENT_ONLY_COUNTRIES.contains(&c) {
                return Err(format!("Contacts in {c} need to opt in first: legitimate interest isn't enough there."));
            }
        }
        if shared_domain {
            return no("Business contacts without opt-in can't be emailed from the shared sending domain. Verify your own domain, or send from your own mailbox.");
        }
        return Ok(());
    }
    let label = if channel == "sms" { "text messages" } else { "WhatsApp messages" };
    if !opted_in {
        return Err(format!("This contact needs to opt in to {label} first."));
    }
    let strip = re(&PHONE_STRIP, &format!("[{JS_SPACE}()-]"));
    let phone_re = re(&PHONE, "^\\+[1-9][0-9]{6,14}$");
    match contact.phone.as_deref() {
        Some(p) if !p.is_empty() && phone_re.is_match(&strip.replace_all(p, "")) => Ok(()),
        _ => no("This contact has no valid mobile number (use the +country code format)."),
    }
}

// ---------------------------------------------------------------- the send guard

#[derive(Debug, Clone, Copy, Default)]
pub struct Limits {
    pub max_per_day: Option<f64>,
    pub max_bounce_rate: Option<f64>,
    pub max_complaint_rate: Option<f64>,
}

/// `Number(v.toFixed(v < 1 ? 2 : 1))` + "%".
fn pct(r: f64) -> String {
    let v = r * 100.0;
    let fixed = if v < 1.0 { format!("{v:.2}") } else { format!("{v:.1}") };
    format!("{}%", fixed.parse::<f64>().unwrap_or(v))
}

fn js_number(n: f64) -> String {
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    format!("{n}")
}

/// Ok, or the reason sending pauses (messaging's `sendGuard`; the stats are never negative here).
pub fn send_guard(sent: f64, bounced: f64, complaints: f64, window_hours: f64, limits: Limits) -> Result<(), String> {
    let max_per_day = limits.max_per_day.unwrap_or(50.0);
    let max_bounce = limits.max_bounce_rate.unwrap_or(0.04);
    let max_complaint = limits.max_complaint_rate.unwrap_or(0.001);
    if sent > 0.0 {
        let complaint_rate = complaints / sent;
        if complaint_rate > max_complaint {
            return Err(format!("Sending is paused: {} of recent messages were marked as spam (the limit is {}).", pct(complaint_rate), pct(max_complaint)));
        }
        let bounce_rate = bounced / sent;
        if bounce_rate > max_bounce {
            return Err(format!("Sending is paused: {} of recent messages bounced (the limit is {}). Clean the list before sending again.", pct(bounce_rate), pct(max_bounce)));
        }
    }
    let cap = (max_per_day * window_hours) / 24.0;
    if sent >= cap {
        return Err(format!(
            "The daily limit of {} messages is used up. Sending starts again tomorrow, or verify your own domain to raise the limit.",
            js_number(max_per_day)
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------- tokens and headers

/// A stable key for one send, so a retry can't send twice. 64 hex characters.
pub fn idempotency_key(workspace_id: &str, journey_id: &str, contact_id: &str, step_id: &str) -> String {
    let input = serde_json::to_string(&["climbos.send.v1", workspace_id, journey_id, contact_id, step_id]).unwrap_or_default();
    sha256_hex(input.as_bytes())
}

/// A URL-safe, signed token that names one contact in one workspace.
pub fn unsubscribe_token(secret: &str, workspace_id: &str, contact_id: &str) -> Result<String, String> {
    if secret.encode_utf16().count() < 32 {
        return Err("The unsubscribe secret must be at least 32 characters.".into());
    }
    if workspace_id.is_empty() || contact_id.is_empty() {
        return Err("workspaceId and contactId are required.".into());
    }
    let payload = format!("v1.{}.{}", b64url(workspace_id.as_bytes()), b64url(contact_id.as_bytes()));
    let sig = b64url(&hmac_sha256(secret.as_bytes(), payload.as_bytes()));
    Ok(format!("{payload}.{sig}"))
}

/// The one-click unsubscribe headers (RFC 8058).
pub fn unsubscribe_headers(url: &str) -> Result<Vec<(String, String)>, String> {
    if !url.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) {
        return Err("One-click unsubscribe needs an https URL.".into());
    }
    Ok(vec![("List-Unsubscribe".into(), format!("<{url}>")), ("List-Unsubscribe-Post".into(), "List-Unsubscribe=One-Click".into())])
}

// ---------------------------------------------------------------- rendering

#[derive(Debug, Clone, PartialEq)]
pub struct Rendered {
    pub subject: Option<String>,
    pub text: String,
    pub html: Option<String>,
}

pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

fn text_to_html(text: &str) -> String {
    static URL: OnceLock<Regex> = OnceLock::new();
    static PARAS: OnceLock<Regex> = OnceLock::new();
    let url_re = re(&URL, &format!("https?://[^{JS_SPACE}<>\"']+[^{JS_SPACE}<>\"'.,;:!?)\\]]"));
    let paras = re(&PARAS, "\n{2,}");
    paras
        .split(text)
        .map(|para| {
            let mut parts = String::new();
            let mut last = 0;
            for m in url_re.find_iter(para) {
                parts.push_str(&escape_html(&para[last..m.start()]));
                let u = escape_html(m.as_str());
                parts.push_str(&format!("<a href=\"{u}\">{u}</a>"));
                last = m.end();
            }
            parts.push_str(&escape_html(&para[last..]));
            format!("<p>{}</p>", parts.replace('\n', "<br>"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn html_email(subject: &str, body: &str, business: &str, address: &str, unsubscribe_url: &str) -> String {
    [
        "<!doctype html>".to_string(),
        "<html><head><meta charset=\"utf-8\">".to_string(),
        format!("<title>{}</title></head>", escape_html(subject)),
        "<body style=\"font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:560px;margin:0 auto;padding:24px\">".to_string(),
        text_to_html(body),
        "<hr style=\"border:none;border-top:1px solid #ddd;margin:32px 0 16px\">".to_string(),
        format!("<p style=\"font-size:13px;color:#666\">{}<br>{}<br>", escape_html(business), escape_html(address).replace('\n', "<br>")),
        format!("<a href=\"{}\" style=\"color:#666\">Unsubscribe</a></p>", escape_html(unsubscribe_url)),
        "</body></html>".to_string(),
    ]
    .join("\n")
}

fn required(vars: &[(String, String)], name: &str) -> Result<String, String> {
    match vars.iter().find(|(k, _)| k == name).map(|(_, v)| js_trim(v)) {
        Some(v) if !v.is_empty() => Ok(v.to_string()),
        _ => Err(format!("Missing value for {{{{{name}}}}}.")),
    }
}

fn fill(template: &str, vars: &[(String, String)]) -> Result<String, String> {
    static PLACEHOLDER: OnceLock<Regex> = OnceLock::new();
    let ph = re(&PLACEHOLDER, &format!("\\{{\\{{[{JS_SPACE}]*([a-zA-Z][a-zA-Z0-9_]*)[{JS_SPACE}]*\\}}\\}}"));
    let mut out = String::new();
    let mut last = 0;
    for c in ph.captures_iter(template) {
        let m = c.get(0).expect("match");
        let name = &c[1];
        let v = vars.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
        match v {
            Some(v) if !js_trim(v).is_empty() => {
                out.push_str(&template[last..m.start()]);
                out.push_str(v);
                last = m.end();
            }
            _ => return Err(format!("Missing value for {{{{{name}}}}}.")),
        }
    }
    out.push_str(&template[last..]);
    Ok(out)
}

/// Fills a step's placeholders and adds the footer. Fails when a placeholder has no value.
pub fn render(step: &Step, vars: &[(&str, &str)]) -> Result<Rendered, String> {
    let mut values: Vec<(String, String)> = vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let first = values.iter().find(|(k, _)| k == "firstName").map(|(_, v)| js_trim(v).is_empty()).unwrap_or(true);
    if first {
        values.retain(|(k, _)| k != "firstName");
        values.push(("firstName".into(), "there".into()));
    }
    let business = required(&values, "business")?;
    let body = js_trim(&fill(&step.body, &values)?).to_string();
    if step.channel == "email" {
        static CRLF: OnceLock<Regex> = OnceLock::new();
        let address = required(&values, "address")?;
        let unsubscribe_url = required(&values, "unsubscribeUrl")?;
        let lower = unsubscribe_url.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            return Err("unsubscribeUrl must be an http(s) URL.".into());
        }
        let subject_raw = step.subject.as_deref().unwrap_or("");
        if js_trim(subject_raw).is_empty() {
            return Err(format!("Email step \"{}\" has no subject.", step.id));
        }
        let subject = js_trim(&re(&CRLF, "[\r\n]+").replace_all(&fill(subject_raw, &values)?, " ")).to_string();
        let text = format!("{body}\n\n--\n{}\n", [business.as_str(), address.as_str(), &format!("Unsubscribe: {unsubscribe_url}")].join("\n"));
        let html = html_email(&subject, &body, &business, &address, &unsubscribe_url);
        return Ok(Rendered { subject: Some(subject), text, html: Some(html) });
    }
    if step.channel == "sms" {
        return Ok(Rendered { subject: None, text: format!("{business}: {body}\nReply STOP to opt out"), html: None });
    }
    Ok(Rendered { subject: None, text: body, html: None })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::Value;

    pub fn contact_from(v: &Value) -> Contact {
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(String::from);
        Contact {
            id: s("id").unwrap_or_default(),
            email: s("email"),
            phone: s("phone"),
            first_name: s("firstName"),
            consent: s("consent").unwrap_or_default(),
            kind: s("kind").unwrap_or_default(),
            country: s("country"),
            unsubscribed: v.get("unsubscribed").and_then(|x| x.as_bool()).unwrap_or(false),
            marketing_channels: v.get("marketingChannels").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect()),
        }
    }

    pub fn step_from(v: &Value) -> Step {
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(String::from);
        Step {
            id: s("id").unwrap_or_default(),
            wait_hours: v.get("waitHours").and_then(|x| x.as_f64()).unwrap_or(0.0),
            channel: s("channel").unwrap_or_else(|| "email".into()),
            subject: s("subject"),
            body: s("body").unwrap_or_default(),
            condition: s("condition"),
        }
    }

    pub fn journey_from(v: &Value) -> Journey {
        Journey {
            id: v["id"].as_str().unwrap_or("j").into(),
            steps: v["steps"].as_array().map(|a| a.iter().map(step_from).collect()).unwrap_or_default(),
            quiet_hours: v.get("quietHours").filter(|q| q.is_object()).map(|q| Quiet { start: q["start"].as_i64().unwrap(), end: q["end"].as_i64().unwrap(), tz: q["tz"].as_str().unwrap().into() }),
        }
    }

    fn fixture() -> Value {
        serde_json::from_str(include_str!("fixtures/messaging.json")).unwrap()
    }

    fn cases(f: &Value, name: &str) -> Vec<Value> {
        f[name].as_array().unwrap_or_else(|| panic!("{name}")).clone()
    }

    /// Everything but `schedule` (which needs a database for local time: journeys.rs tests it on a cluster).
    #[test]
    fn parity_fixture() {
        let f = fixture();
        for c in cases(&f, "eligibility") {
            let i = &c["in"];
            let got = eligibility(&contact_from(&i["contact"]), i["channel"].as_str().unwrap(), i["suppressed"].as_bool().unwrap(), i["sharedDomain"].as_bool().unwrap_or(true));
            let want = match got {
                Ok(()) => json!({ "ok": true }),
                Err(r) => json!({ "ok": false, "reason": r }),
            };
            assert_eq!(want, c["out"], "eligibility {i}");
        }
        for c in cases(&f, "sendGuard") {
            let i = &c["in"];
            let l = &i["limits"];
            let limits = Limits { max_per_day: l["maxPerDay"].as_f64(), max_bounce_rate: l["maxBounceRate"].as_f64(), max_complaint_rate: l["maxComplaintRate"].as_f64() };
            let got = send_guard(i["sent"].as_f64().unwrap(), i["bounced"].as_f64().unwrap(), i["complaints"].as_f64().unwrap(), i["windowHours"].as_f64().unwrap(), limits);
            let want = match got {
                Ok(()) => json!({ "ok": true }),
                Err(r) => json!({ "ok": false, "pause": true, "reason": r }),
            };
            assert_eq!(want, c["out"], "sendGuard {i}");
        }
        for c in cases(&f, "render") {
            let i = &c["in"];
            let vars: Vec<(String, String)> = i["vars"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
            let refs: Vec<(&str, &str)> = vars.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            let want = match render(&step_from(&i["step"]), &refs) {
                Ok(r) => {
                    let mut o = serde_json::Map::new();
                    if let Some(s) = r.subject {
                        o.insert("subject".into(), json!(s));
                    }
                    o.insert("text".into(), json!(r.text));
                    if let Some(h) = r.html {
                        o.insert("html".into(), json!(h));
                    }
                    Value::Object(o)
                }
                Err(e) => json!({ "error": e }),
            };
            assert_eq!(want, c["out"], "render {i}");
        }
        for c in cases(&f, "idempotencyKey") {
            let i = &c["in"];
            assert_eq!(json!(idempotency_key(i[0].as_str().unwrap(), i[1].as_str().unwrap(), i[2].as_str().unwrap(), i[3].as_str().unwrap())), c["out"]);
        }
        for c in cases(&f, "unsubscribeToken") {
            let i = &c["in"];
            let got = unsubscribe_token(i[0].as_str().unwrap(), i[1].as_str().unwrap(), i[2].as_str().unwrap());
            assert_eq!(got.map(Value::String).unwrap_or_else(|e| json!({ "error": e })), c["out"], "unsubscribeToken {i}");
        }
        for c in cases(&f, "unsubscribeHeaders") {
            let got = unsubscribe_headers(c["in"].as_str().unwrap());
            let want = got.map(|h| Value::Object(h.into_iter().map(|(k, v)| (k, json!(v))).collect())).unwrap_or_else(|e| json!({ "error": e }));
            assert_eq!(want, c["out"], "unsubscribeHeaders {}", c["in"]);
        }
    }
}
