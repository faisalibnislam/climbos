//! What one person's outreach email says and which mailbox sends it: ports of packages/outreach/src/{settings,content,
//! checks,tracking,rotation}.ts and packages/leads/src/outreach.ts `composeEmails`, the parts the sending engine uses.
//! Pure functions on the campaign's JSON as the database stores it; fixtures/outreach-send.json holds the
//! TypeScript's answers for the same inputs.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::js;
use crate::tasks::crypto::{b64url, hmac_sha256};

// ---------------------------------------------------------------- settings (settings.ts)

#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub days: Vec<i64>,
    pub start_minute: i64,
    pub end_minute: i64,
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SubStep {
    pub subject: Option<String>,
    pub body: String,
    pub delay_days: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Subsequence {
    pub label: String,
    pub steps: Vec<SubStep>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub window: Window,
    pub recipient_time: bool,
    pub daily_limit: Option<f64>,
    pub provider_matching: bool,
    pub text_only: bool,
    pub track_opens: bool,
    pub track_clicks: bool,
    pub allow_risky: bool,
    /// Send to catch-all addresses (the server accepts every address). Not set: as risky ones, as before G18.
    pub allow_catch_all: bool,
    pub subsequences: Vec<Subsequence>,
}

/// JavaScript truthiness of a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `v ?? fallback` for a boolean setting (null and missing take the fallback; anything else counts by truthiness).
fn flag(v: &Value, fallback: bool) -> bool {
    if v.is_null() {
        fallback
    } else {
        truthy(v)
    }
}

fn int_or(v: &Value, fallback: i64) -> i64 {
    v.as_f64().map(|x| x as i64).unwrap_or(fallback)
}

/// `resolveSettings`: defaults are weekdays 9:00 to 17:00 in the recipient's time zone when known, open tracking off.
/// `is_zone` says whether a zone name is known (time.rs).
pub fn resolve_settings(s: &Value, fallback_tz: Option<&str>, is_zone: impl Fn(&str) -> bool) -> Settings {
    let sched = &s["schedule"];
    let days: Vec<i64> = sched["days"].as_array().filter(|a| !a.is_empty()).map(|a| a.iter().map(|d| d.as_f64().unwrap_or(0.0) as i64).collect()).unwrap_or_else(|| vec![1, 2, 3, 4, 5]);
    let tz = sched["time_zone"].as_str().filter(|z| !z.is_empty() && is_zone(z)).map(String::from).or_else(|| fallback_tz.map(String::from));
    // Tracking needs HTML, so text-only wins when both are asked for.
    let text_only = if s["text_only"].is_null() { !(truthy(&s["track_opens"]) || truthy(&s["track_clicks"])) } else { truthy(&s["text_only"]) };
    let subsequences = s["subsequences"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|x| Subsequence {
                    label: x["label"].as_str().unwrap_or("").to_string(),
                    steps: x["steps"]
                        .as_array()
                        .map(|st| st.iter().map(|y| SubStep { subject: y["subject"].as_str().map(String::from), body: y["body"].as_str().unwrap_or("").to_string(), delay_days: y["delay_days"].as_f64().unwrap_or(0.0) }).collect())
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    Settings {
        window: Window { days, start_minute: int_or(&sched["start_minute"], 540), end_minute: int_or(&sched["end_minute"], 1020), time_zone: tz },
        recipient_time: flag(&sched["recipient_time"], true),
        daily_limit: s["daily_limit"].as_f64(),
        provider_matching: flag(&s["provider_matching"], true),
        text_only,
        track_opens: !text_only && flag(&s["track_opens"], false),
        track_clicks: flag(&s["track_clicks"], false),
        allow_risky: flag(&s["allow_risky"], false),
        allow_catch_all: flag(&s["allow_catch_all"], flag(&s["allow_risky"], false)),
        subsequences,
    }
}

// ---------------------------------------------------------------- spintax and versions (content.ts)

/// Picks one option of every {a|b|c} group, the same way every time for the same seed. Groups inside `{{ }}` are
/// left alone; nested groups resolve inside out.
pub fn spin(text: &str, seed: &str) -> String {
    let mut out = text.to_string();
    for i in 0..200 {
        // The first `{x|y}` with no brace inside, not preceded by `{` nor followed by `}`.
        let b = out.as_bytes();
        let mut found = None;
        for (start, &c) in b.iter().enumerate() {
            if c != b'{' || (start > 0 && b[start - 1] == b'{') {
                continue;
            }
            let Some(rel) = b[start + 1..].iter().position(|&x| x == b'{' || x == b'}') else { continue };
            let end = start + 1 + rel;
            if b[end] != b'}' || b.get(end + 1) == Some(&b'}') {
                continue;
            }
            let inner = &out[start + 1..end];
            if inner.contains('|') {
                found = Some((start, end, inner.to_string()));
                break;
            }
        }
        let Some((start, end, inner)) = found else { break };
        let options: Vec<&str> = inner.split('|').collect();
        let pick = options[(js::fnv1a32(&format!("{seed}:{i}:{inner}")) as usize) % options.len()].to_string();
        out = format!("{}{}{}", &out[..start], pick, &out[end + 1..]);
    }
    out
}

/// One version of a step: its key, share, subject and body.
#[derive(Debug, Clone)]
pub struct Version {
    pub key: String,
    pub weight: f64,
    pub subject: Option<String>,
    pub body: String,
}

/// `variantsOf`: the versions of a step with their shares (unset weights share what's left; none set: an even split).
pub fn variants_of(step: &Value) -> Vec<Version> {
    let mut all: Vec<(String, Option<f64>, Option<String>, String)> = vec![("A".into(), step["weight"].as_f64(), step["subject"].as_str().map(String::from), step["body"].as_str().unwrap_or("").to_string())];
    for v in step["variants"].as_array().into_iter().flatten() {
        all.push((v["key"].as_str().unwrap_or("").to_string(), v["weight"].as_f64(), v["subject"].as_str().map(String::from), v["body"].as_str().unwrap_or("").to_string()));
    }
    let n = all.len() as f64;
    let set: Vec<f64> = all.iter().filter_map(|v| v.1).collect();
    if set.is_empty() {
        return all.into_iter().map(|(key, _, subject, body)| Version { key, weight: 100.0 / n, subject, body }).collect();
    }
    let given: f64 = set.iter().fold(0.0, |s, w| s + w);
    let unset = all.len() - set.len();
    let rest = if unset > 0 { (100.0 - given).max(0.0) / unset as f64 } else { 0.0 };
    all.into_iter().map(|(key, w, subject, body)| Version { key, weight: w.unwrap_or(rest), subject, body }).collect()
}

/// `pickVariant`: the winner once one is picked, else a stable weighted pick from the seed.
pub fn pick_variant(step: &Value, seed: &str, state: &Value) -> String {
    let vs = variants_of(step);
    if vs.len() == 1 {
        return "A".into();
    }
    if let Some(w) = state["winner"].as_str().filter(|w| !w.is_empty()) {
        if vs.iter().any(|v| v.key == w) {
            return w.to_string();
        }
    }
    let total = vs.iter().fold(0.0, |s, v| s + v.weight);
    if total <= 0.0 {
        return "A".into();
    }
    let mut x = ((js::fnv1a32(seed) % 10_000) as f64 / 10_000.0) * total;
    for v in &vs {
        if x < v.weight {
            return v.key.clone();
        }
        x -= v.weight;
    }
    vs[vs.len() - 1].key.clone()
}

// ---------------------------------------------------------------- rendering (leads/outreach.ts, content.ts)

const VARIABLES: [&str; 8] = ["first_name", "last_name", "full_name", "company", "title", "website", "city", "first_line"];

fn token_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r"\{{\{{[{s}]*([A-Za-z_][A-Za-z0-9_]*)[{s}]*(?:\|[{s}]*([^{{}}]*?)[{s}]*)?\}}\}}", s = js::SPACE)).unwrap())
}

/// `renderTemplate`: fills {{ variables }}; a missing value takes the fallback after "|" or is reported (in order).
pub fn render_template(text: &str, vars: &Value, missing: &mut Vec<String>) -> String {
    token_re()
        .replace_all(text, |c: &regex::Captures| {
            let name = &c[1];
            if !VARIABLES.contains(&name) {
                return c[0].to_string();
            }
            // Values are text; anything else counts as missing.
            let value = vars[name].as_str().map(js::trim).unwrap_or("");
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

/// `replySubject`.
fn reply_subject(first: &str) -> String {
    let s = js::trim(first);
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("re:") && s[3..].chars().next().is_some_and(js::is_space) {
        s.to_string()
    } else {
        format!("Re: {s}")
    }
}

/// A subject without its "Re:" / "Fwd:" prefixes, for telling whether two subjects thread together.
fn base_subject(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| Regex::new(&format!(r"(?i)^[{s}]*((re|fwd?|aw|sv)[{s}]*:[{s}]*)+", s = js::SPACE)).unwrap());
    let stripped = r.replace(s, "");
    js::trim(&js::collapse_spaces(&stripped)).to_lowercase()
}

/// A step after variants and spintax: what `composeEmails` gets.
#[derive(Debug, Clone)]
pub struct PlainStep {
    pub subject: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Rendered {
    Email { subject: String, body: String, threaded: bool },
    Missing(Vec<String>),
}

pub struct Footer<'a> {
    pub sender_name: &'a str,
    pub postal_address: &'a str,
}

/// `composeEmails`, for one step: its subject, body (with the footer, the first email's notice and the unsubscribe
/// line) and whether it threads with the first email; or the variables that are missing anywhere in the sequence.
pub fn compose_step(steps: &[PlainStep], vars: &Value, footer: &Footer<'_>, unsubscribe_url: Option<&str>, step: usize) -> Rendered {
    let mut missing = Vec::new();
    let subject = js::trim(&js::collapse_spaces(&render_template(steps.first().and_then(|s| s.subject.as_deref()).unwrap_or(""), vars, &mut missing))).to_string();
    let sign = format!("{}\n{}", js::trim(footer.sender_name), js::trim(footer.postal_address));
    let opt_out = unsubscribe_url.filter(|u| !u.is_empty()).map(|u| format!("\n\nNot interested? Unsubscribe here and you won't hear from us again: {u}")).unwrap_or_default();
    let told = vars["notice"].as_str().map(js::trim).filter(|n| !n.is_empty()).map(|n| format!("\n\n{}", crate::tasks::notification_emails::js_slice(n, 600))).unwrap_or_default();
    let bodies: Vec<String> = steps.iter().enumerate().map(|(i, s)| format!("{}\n\n--\n{sign}{}{opt_out}", js::trim(&render_template(&s.body, vars, &mut missing)), if i == 0 { told.as_str() } else { "" })).collect();
    let subjects: Vec<String> = steps
        .iter()
        .enumerate()
        .map(|(i, s)| {
            if i == 0 {
                return subject.clone();
            }
            let own = js::trim(&js::collapse_spaces(&render_template(s.subject.as_deref().unwrap_or(""), vars, &mut missing))).to_string();
            if own.is_empty() {
                reply_subject(&subject)
            } else {
                own
            }
        })
        .collect();
    if !missing.is_empty() {
        return Rendered::Missing(missing);
    }
    let threaded = step == 0 || subjects.get(step).is_none_or(|s| base_subject(s) == base_subject(&subject));
    Rendered::Email { subject: subjects.get(step).cloned().unwrap_or(subject), body: bodies.get(step).cloned().unwrap_or_default(), threaded }
}

/// `renderEmail`: the exact email for one person and step. Their own first email (outreach_items.message) when they
/// have one, else the chosen version with spintax resolved; then variables, the signature and the footer.
pub struct RenderInput<'a> {
    pub steps: &'a [Value],
    pub message: &'a Value,
    pub step: usize,
    pub variant: &'a str,
    pub vars: &'a Value,
    pub footer: Footer<'a>,
    pub signature: Option<&'a str>,
    pub seed: &'a str,
    pub unsubscribe_url: Option<&'a str>,
}

pub fn render_email(r: &RenderInput<'_>) -> Rendered {
    let own = |k: &str| r.message[k].as_str().filter(|s| !js::trim(s).is_empty());
    let resolved: Vec<PlainStep> = r
        .steps
        .iter()
        .enumerate()
        .map(|(i, s)| {
            if i == 0 {
                if let (Some(subject), Some(body)) = (own("subject"), own("body")) {
                    return PlainStep { subject: Some(subject.to_string()), body: body.to_string() };
                }
            }
            // A task step (G24) isn't sent: its instructions don't need the person's details.
            if s["type"].as_str() == Some("task") {
                return PlainStep { subject: None, body: String::new() };
            }
            let key = if i == r.step { r.variant } else { "A" };
            let v = if key == "A" { None } else { s["variants"].as_array().and_then(|a| a.iter().find(|x| x["key"].as_str() == Some(key))) };
            let step_subject = s["subject"].as_str();
            let subject = match v {
                Some(v) => v["subject"].as_str().filter(|x| !js::trim(x).is_empty()).or(step_subject),
                None => step_subject,
            };
            let body = match v {
                Some(v) => v["body"].as_str().unwrap_or(""),
                None => s["body"].as_str().unwrap_or(""),
            };
            let seed = format!("{}:{i}", r.seed);
            PlainStep { subject: subject.map(|x| if x.is_empty() { String::new() } else { spin(x, &format!("{seed}:s")) }), body: spin(body, &format!("{seed}:b")) }
        })
        .collect();
    let signature = r.signature.map(js::trim).filter(|s| !s.is_empty());
    let steps: Vec<PlainStep> = match signature {
        Some(sig) => resolved.into_iter().map(|s| PlainStep { body: format!("{}\n\n{sig}", js::trim(&s.body)), subject: s.subject }).collect(),
        None => resolved,
    };
    compose_step(&steps, r.vars, &r.footer, r.unsubscribe_url, r.step)
}

// ---------------------------------------------------------------- what blocks a send (checks.ts)

/// The first check that blocks a send (`blocks(preSendChecks(...))[0].code`), or None. The warnings don't matter here.
pub fn first_block(subject: &str, body: &str, postal_address: &str, unsubscribe_url: Option<&str>) -> Option<&'static str> {
    if js::trim(subject).is_empty() {
        return Some("empty_subject");
    }
    if js::trim(body).is_empty() {
        return Some("empty_body");
    }
    if unfilled_tag(&format!("{subject}\n{body}")) {
        return Some("unfilled_tag");
    }
    let address = js::trim(postal_address);
    if !address.is_empty() && !body.contains(address) {
        return Some("no_address");
    }
    if let Some(u) = unsubscribe_url.filter(|u| !u.is_empty()) {
        if !body.contains(u) {
            return Some("no_unsubscribe");
        }
    }
    None
}

/// checks.ts UNFILLED: `{{ tag }}` (with or without a fallback), a lone `{tag}`, or `[first name]`/`[company]`/`[name]`.
fn unfilled_tag(text: &str) -> bool {
    static DOUBLE: OnceLock<Regex> = OnceLock::new();
    static SINGLE: OnceLock<Regex> = OnceLock::new();
    let double = DOUBLE.get_or_init(|| Regex::new(&format!(r"(?i)\{{\{{[{s}]*[A-Za-z0-9_.]+[{s}]*(\|[^{{}}]*)?\}}\}}|\[(first ?name|company|name)\]", s = js::SPACE)).unwrap());
    if double.is_match(text) {
        return true;
    }
    let single = SINGLE.get_or_init(|| Regex::new(&format!(r"^\{{[{s}]*[A-Za-z0-9_]+[{s}]*\}}", s = js::SPACE)).unwrap());
    let b = text.as_bytes();
    for (i, &c) in b.iter().enumerate() {
        if c != b'{' || (i > 0 && b[i - 1] == b'{') {
            continue;
        }
        if let Some(m) = single.find(&text[i..]) {
            if b.get(i + m.end()) != Some(&b'}') {
                return true;
            }
        }
    }
    false
}

// ---------------------------------------------------------------- tracking (tracking.ts)

fn tracking_sign(secret: &str, payload: &str) -> String {
    b64url(&hmac_sha256(format!("{secret}:outreach-tracking").as_bytes(), payload.as_bytes()))[..22].to_string()
}

/// `trackingToken`: a signed token for one email ("o") or one link in it ("c").
pub fn tracking_token(secret: &str, message_id: &str, kind: &str, url: Option<&str>) -> String {
    let body = if kind == "c" { json!([message_id, kind, url.unwrap_or("")]) } else { json!([message_id, kind]) };
    let body = b64url(body.to_string().as_bytes());
    let mac = tracking_sign(secret, &body);
    format!("{body}.{mac}")
}

/// `tagSiteLink`: the link with climbos_cid added when it goes to one of `domains` (or a subdomain); else unchanged.
pub fn tag_site_link(link: &str, domains: &[String], click_id: &str) -> String {
    let Ok(mut u) = url::Url::parse(link) else { return link.to_string() };
    let host = u.host_str().unwrap_or("").to_lowercase();
    if !domains.iter().any(|d| host == *d || host.ends_with(&format!(".{d}"))) {
        return link.to_string();
    }
    // URLSearchParams.set: the first pair with the name gets the value, the others go; added at the end when absent.
    let mut pairs: Vec<(String, String)> = u.query_pairs().into_owned().collect();
    match pairs.iter().position(|(k, _)| k == "climbos_cid") {
        Some(i) => {
            pairs[i].1 = click_id.to_string();
            let mut seen = false;
            pairs.retain(|(k, _)| {
                if k != "climbos_cid" {
                    return true;
                }
                let keep = !seen;
                seen = true;
                keep
            });
        }
        None => pairs.push(("climbos_cid".into(), click_id.into())),
    }
    u.query_pairs_mut().clear().extend_pairs(pairs);
    u.to_string()
}

/// `rewriteLinks`: every http(s) link in the body through the tracking host, except the ones `keep` says to leave
/// (the unsubscribe link). Links to the team's own websites first get the click id (`click_id`).
pub fn rewrite_links(body: &str, secret: &str, message_id: &str, base: &str, keep: impl Fn(&str) -> bool, site_domains: &[String], click_id: &str) -> String {
    static LINK: OnceLock<Regex> = OnceLock::new();
    let link = LINK.get_or_init(|| Regex::new(&format!(r#"(?i)https?://[^{s}<>"')\]]+"#, s = js::SPACE)).unwrap());
    let base = base.trim_end_matches('/');
    let mut out = String::with_capacity(body.len());
    let mut last = 0;
    let mut at = 0;
    while let Some(m) = link.find_at(body, at) {
        // `\b` before the scheme: the character before can't be a word character.
        if body[..m.start()].chars().next_back().is_some_and(js::is_word) {
            at = m.start() + 1;
            continue;
        }
        let url = m.as_str();
        out.push_str(&body[last..m.start()]);
        if keep(url) {
            out.push_str(url);
        } else {
            let tagged = if site_domains.is_empty() { url.to_string() } else { tag_site_link(url, site_domains, click_id) };
            out.push_str(&format!("{base}/t/c/{}", tracking_token(secret, message_id, "c", Some(&tagged))));
        }
        last = m.end();
        at = m.end();
    }
    out.push_str(&body[last..]);
    out
}

/// `openPixel`: the 1x1 open pixel for an HTML email.
pub fn open_pixel(secret: &str, message_id: &str, base: &str) -> String {
    format!(r#"<img src="{}/t/o/{}" width="1" height="1" alt="" style="display:none">"#, base.trim_end_matches('/'), tracking_token(secret, message_id, "o", None))
}

/// `textToHtml`: plain text as simple HTML (for when open tracking needs an HTML part).
pub fn text_to_html(text: &str) -> String {
    static PARA: OnceLock<Regex> = OnceLock::new();
    static LINK: OnceLock<Regex> = OnceLock::new();
    let para = PARA.get_or_init(|| Regex::new(r"\n{2,}").unwrap());
    let link = LINK.get_or_init(|| Regex::new(&format!(r"(https?://[^{s}<]+)", s = js::SPACE)).unwrap());
    let esc = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let ps: String = para.split(&esc).map(|p| format!("<p>{}</p>", link.replace_all(&p.replace('\n', "<br>"), "<a href=\"$1\">$1</a>"))).collect();
    format!("<div>{ps}</div>")
}

// ---------------------------------------------------------------- rotation and caps (rotation.ts, warmup.ts)

/// `hostFromMx`: what a recipient's domain is hosted on.
pub fn host_from_mx(mx: &[String]) -> Option<&'static str> {
    if mx.is_empty() {
        return None;
    }
    let all: Vec<String> = mx.iter().map(|m| m.to_lowercase().trim_end_matches('.').to_string()).collect();
    let ends = |m: &str, suffix: &str| m == suffix || m.ends_with(&format!(".{suffix}"));
    if all.iter().any(|m| ends(m, "google.com") || ends(m, "googlemail.com") || m.ends_with("aspmx.l.google.com")) {
        return Some("google");
    }
    if all.iter().any(|m| m.ends_with(".mail.protection.outlook.com") || m.ends_with(".outlook.com") || m.ends_with(".hotmail.com")) {
        return Some("microsoft");
    }
    Some("other")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Lead {
    pub id: String,
    pub domain: String,
    /// "google", "microsoft", "other", or None (unknown).
    pub host: Option<String>,
    pub order: usize,
}

/// `pickLead`: same host first with provider matching (Gmail to Google-hosted, Outlook to Microsoft-hosted), then
/// unknown hosts, then the rest; never the last send's domain when another lead is there. Ties keep the order.
pub fn pick_lead<'a>(cands: &'a [Lead], provider: &str, last_domain: Option<&str>, provider_matching: bool) -> Option<&'a Lead> {
    let want = if provider == "gmail" { "google" } else { "microsoft" };
    let rank = |c: &Lead| {
        let mut r = 0.0;
        if provider_matching {
            r += match c.host.as_deref() {
                Some(h) if h == want => 0.0,
                None | Some("other") => 1.0,
                _ => 2.0,
            };
        }
        if last_domain.is_some_and(|d| !d.is_empty() && c.domain == d) {
            r += 0.5;
        }
        r
    };
    let mut v: Vec<&Lead> = cands.iter().collect();
    v.sort_by(|a, b| rank(a).partial_cmp(&rank(b)).unwrap_or(std::cmp::Ordering::Equal).then(a.order.cmp(&b.order)));
    v.into_iter().next()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub id: String,
    pub last_sent_at: Option<f64>,
    pub remaining_today: f64,
    pub approved_at: f64,
}

/// `pickCampaign`: the least recently served campaign with room today (ties: approved first).
pub fn pick_campaign(turns: &[Turn]) -> Option<&Turn> {
    let mut v: Vec<&Turn> = turns.iter().filter(|t| t.remaining_today > 0.0).collect();
    v.sort_by(|a, b| {
        let x = a.last_sent_at.unwrap_or(f64::NEG_INFINITY);
        let y = b.last_sent_at.unwrap_or(f64::NEG_INFINITY);
        x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal).then(a.approved_at.partial_cmp(&b.approved_at).unwrap_or(std::cmp::Ordering::Equal))
    });
    v.into_iter().next()
}

/// `mailboxCap`: cold emails a mailbox may send today ("watch" 70%, "throttled" 50%, "blocked" none).
pub fn mailbox_cap(daily_limit: f64, platform_max: f64, band: &str, warmup_ceiling: Option<f64>) -> f64 {
    let mut cap = daily_limit.min(platform_max);
    if let Some(w) = warmup_ceiling {
        cap = cap.min(w);
    }
    match band {
        "watch" => cap = (cap * 0.7).floor(),
        "throttled" => cap = (cap * 0.5).floor(),
        "blocked" => cap = 0.0,
        _ => {}
    }
    cap.max(0.0)
}

/// `providerBudget`: everything climbOS may send from one mailbox in a day (10% of Gmail's 2,000, Outlook's 10,000).
pub fn provider_budget(provider: &str) -> f64 {
    if provider == "gmail" {
        200.0
    } else {
        1000.0
    }
}

pub const WARMUP_DAYS: i64 = 21;
pub const WARMUP_DAYS_SLOW: i64 = 35;

/// engine.ts `warmupGate`: while a mailbox warms up (and warm-up is on), campaigns may send only
/// `min(limit, 5 + 2 × day)` a day; None when no ceiling applies.
pub fn warmup_gate(enabled: bool, started_at_ms: Option<i64>, slow: bool, now_ms: i64, daily_limit: f64) -> Option<f64> {
    let started = started_at_ms.filter(|_| enabled)?;
    let of = if slow { WARMUP_DAYS_SLOW } else { WARMUP_DAYS };
    let day = ((now_ms - started) as f64 / 86_400_000.0).floor().max(0.0) as i64;
    if day >= of {
        return None;
    }
    // warmupCeiling(day, 0, limit): no confirmed replies counted here, so 5 a day at most.
    Some(daily_limit.min(5.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zone_known(z: &str) -> bool {
        !z.starts_with("Not/")
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-send.json")).unwrap();
        for c in f["spin"].as_array().unwrap() {
            assert_eq!(json!(spin(c["in"][0].as_str().unwrap(), c["in"][1].as_str().unwrap())), c["out"], "spin {}", c["in"]);
        }
        for c in f["pickVariant"].as_array().unwrap() {
            assert_eq!(json!(pick_variant(&c["in"]["step"], c["in"]["seed"].as_str().unwrap(), &c["in"]["state"])), c["out"], "pickVariant {}", c["in"]);
        }
        for c in f["renderEmail"].as_array().unwrap() {
            let i = &c["in"];
            let r = render_email(&RenderInput {
                steps: i["steps"].as_array().unwrap(),
                message: &i["message"],
                step: i["step"].as_u64().unwrap() as usize,
                variant: i["variant"].as_str().unwrap(),
                vars: &i["vars"],
                footer: Footer { sender_name: i["footer"]["senderName"].as_str().unwrap(), postal_address: i["footer"]["postalAddress"].as_str().unwrap() },
                signature: i["signature"].as_str(),
                seed: i["seed"].as_str().unwrap(),
                unsubscribe_url: i["unsubscribeUrl"].as_str(),
            });
            let got = match r {
                Rendered::Email { subject, body, threaded } => json!({ "subject": subject, "body": body, "threaded": threaded }),
                Rendered::Missing(m) => json!({ "missing": m }),
            };
            assert_eq!(got, c["out"], "renderEmail {}", c["in"]);
        }
        for c in f["firstBlock"].as_array().unwrap() {
            let i = &c["in"];
            let got = first_block(i["subject"].as_str().unwrap(), i["body"].as_str().unwrap(), i["postalAddress"].as_str().unwrap(), i["unsubscribeUrl"].as_str());
            assert_eq!(json!(got), c["out"], "firstBlock {}", c["in"]);
        }
        for c in f["resolveSettings"].as_array().unwrap() {
            let s = resolve_settings(&c["in"]["settings"], c["in"]["fallback"].as_str(), zone_known);
            let got = json!({
                "window": { "days": s.window.days, "startMinute": s.window.start_minute, "endMinute": s.window.end_minute, "timeZone": s.window.time_zone, "recipientTime": s.recipient_time },
                "dailyLimit": s.daily_limit.map(|x| if x.fract() == 0.0 { json!(x as i64) } else { json!(x) }), "providerMatching": s.provider_matching, "textOnly": s.text_only, "trackOpens": s.track_opens, "trackClicks": s.track_clicks, "allowRisky": s.allow_risky,
                "subsequences": s.subsequences.iter().map(|x| json!({ "label": x.label, "steps": x.steps.len() })).collect::<Vec<_>>(),
            });
            assert_eq!(got, c["out"], "resolveSettings {}", c["in"]);
        }
        for c in f["rewriteLinks"].as_array().unwrap() {
            let i = &c["in"];
            let keep = i["keep"].as_str().unwrap_or("").to_string();
            let domains: Vec<String> = i["siteDomains"].as_array().unwrap().iter().map(|d| d.as_str().unwrap().to_string()).collect();
            let got = rewrite_links(i["body"].as_str().unwrap(), i["secret"].as_str().unwrap(), i["messageId"].as_str().unwrap(), i["base"].as_str().unwrap(), |u| u == keep, &domains, c["out"]["clickId"].as_str().unwrap());
            assert_eq!(json!(got), c["out"]["body"], "rewriteLinks {}", c["in"]);
        }
        for c in f["openPixel"].as_array().unwrap() {
            assert_eq!(json!(open_pixel(c["in"][0].as_str().unwrap(), c["in"][1].as_str().unwrap(), c["in"][2].as_str().unwrap())), c["out"]);
        }
        for c in f["textToHtml"].as_array().unwrap() {
            assert_eq!(json!(text_to_html(c["in"].as_str().unwrap())), c["out"], "textToHtml {}", c["in"]);
        }
        for c in f["hostFromMx"].as_array().unwrap() {
            let mx: Vec<String> = c["in"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            assert_eq!(json!(host_from_mx(&mx)), c["out"], "hostFromMx {}", c["in"]);
        }
        for c in f["pickLead"].as_array().unwrap() {
            let i = &c["in"];
            let cands: Vec<Lead> = i["cands"].as_array().unwrap().iter().map(|x| Lead { id: x["id"].as_str().unwrap().into(), domain: x["domain"].as_str().unwrap().into(), host: x["host"].as_str().map(String::from), order: x["order"].as_u64().unwrap() as usize }).collect();
            let got = pick_lead(&cands, i["provider"].as_str().unwrap(), i["lastDomain"].as_str(), i["providerMatching"].as_bool().unwrap()).map(|l| l.id.clone());
            assert_eq!(json!(got), c["out"], "pickLead {}", c["in"]);
        }
        for c in f["pickCampaign"].as_array().unwrap() {
            let turns: Vec<Turn> = c["in"].as_array().unwrap().iter().map(|x| Turn { id: x["id"].as_str().unwrap().into(), last_sent_at: x["lastSentAt"].as_f64(), remaining_today: x["remainingToday"].as_f64().unwrap_or(f64::INFINITY), approved_at: x["approvedAt"].as_f64().unwrap() }).collect();
            assert_eq!(json!(pick_campaign(&turns).map(|t| t.id.clone())), c["out"], "pickCampaign {}", c["in"]);
        }
        for c in f["mailboxCap"].as_array().unwrap() {
            let i = &c["in"];
            let got = mailbox_cap(i["dailyLimit"].as_f64().unwrap(), i["platformMax"].as_f64().unwrap(), i["band"].as_str().unwrap_or("healthy"), i["warmupCeiling"].as_f64());
            assert_eq!(got, c["out"].as_f64().unwrap(), "mailboxCap {}", c["in"]);
        }
        for c in f["warmupGate"].as_array().unwrap() {
            let i = &c["in"];
            let got = warmup_gate(i["enabled"].as_bool().unwrap(), i["startedAt"].as_i64(), i["slow"].as_bool().unwrap(), i["now"].as_i64().unwrap(), i["dailyLimit"].as_f64().unwrap());
            assert_eq!(got, c["out"].as_f64(), "warmupGate {}", c["in"]);
        }
        for c in f["trackingToken"].as_array().unwrap() {
            let i = &c["in"];
            assert_eq!(json!(tracking_token(i[0].as_str().unwrap(), i[1].as_str().unwrap(), i[2].as_str().unwrap(), i[3].as_str())), c["out"]);
        }
    }
}
