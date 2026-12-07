//! The sync center's rules, with no database or network: the Rust side of apps/mac/src/engine/sync/center-core.ts.
//! The one overall state behind the top bar's icon, what each kind of record is called, every error in plain words
//! with what to do, the pause times, the diagnostics report with secrets and personal data removed, and the 15-minute
//! alert rule. The JSON shapes are the TypeScript's (the interface and apps/web/src/lib/sync-center.ts read them).

use std::collections::BTreeMap;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::controller::SyncState;
use crate::db::values::iso_from_unix_ms;

/// The icon's states: green check, spinning arrows, amber count, red, grey slash; plus paused and not in a team.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncOverall {
    Synced,
    Syncing,
    Waiting,
    Failed,
    Offline,
    Paused,
    Local,
}

impl SyncOverall {
    pub fn name(self) -> &'static str {
        match self {
            SyncOverall::Synced => "synced",
            SyncOverall::Syncing => "syncing",
            SyncOverall::Waiting => "waiting",
            SyncOverall::Failed => "failed",
            SyncOverall::Offline => "offline",
            SyncOverall::Paused => "paused",
            SyncOverall::Local => "local",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TypeCount {
    #[serde(rename = "type")]
    pub ty: String,
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub done: f64,
    /// None: the size isn't known yet (the bar moves without a percent).
    pub total: Option<f64>,
    pub unit: String,
    pub started_at: u64,
    pub detail: Option<String>,
    pub slow: Option<String>,
}

/// What each Mac publishes about its own sync in its synced devices row (Owner and Admin see it).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacReport {
    pub state: SyncOverall,
    pub waiting_to_send: i64,
    pub failed: i64,
    pub relay_ok: Option<bool>,
    pub latency_ms: Option<u64>,
    pub last_error: Option<String>,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MacPause {
    pub until: Option<u64>,
    pub by_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MacStatus {
    pub device_id: String,
    pub name: String,
    /// "mac", or "cloud" for the cloud sending device (the headless engine, G6).
    pub kind: String,
    pub this_mac: bool,
    pub is_sender: bool,
    /// Holds the team's sending lease now, as far as this Mac knows: its own lease, the relay's answer when this Mac
    /// asks, else what the device last recorded on its row (only while it has been heard from recently).
    pub sending: bool,
    /// Seen on this network right now.
    pub nearby: bool,
    pub last_contact_at: Option<u64>,
    /// "this_mac", "network" or "cloud".
    pub via: Option<String>,
    pub version: Option<String>,
    pub paused: Option<MacPause>,
    /// Owner and Admin only (absent for others; null for this Mac).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report: Option<Option<Value>>,
    /// Only for the away rule; never sent.
    #[serde(skip)]
    pub added_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseState {
    /// None: until someone resumes it.
    pub until: Option<u64>,
    /// "you": this Mac's person paused it here; "admin": an Owner or Admin paused it from another Mac.
    pub by: String,
    pub by_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Problem {
    pub key: String,
    pub since: u64,
    pub title: String,
    pub message: String,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThisMac {
    pub device_id: Option<String>,
    pub name: String,
    pub version: String,
    pub is_sender: bool,
    pub sending_here: bool,
    pub lease_holder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub total: i64,
    pub by_type: Vec<TypeCount>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receive {
    pub in_progress: u64,
    pub by_type: Vec<TypeCount>,
    pub last_checked_at: Option<u64>,
    pub last_applied_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    pub reachable: Option<bool>,
    pub last_ok: Option<u64>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
    pub host: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Network {
    pub on: bool,
    pub nearby: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LastError {
    pub message: String,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Can {
    pub see_diagnostics: bool,
    pub pause_others: bool,
    pub pause_shared_work: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCenterStatus {
    pub at: u64,
    pub state: SyncOverall,
    pub this_mac: ThisMac,
    pub last_synced_at: Option<u64>,
    pub send: Counts,
    pub receive: Receive,
    pub failed: Counts,
    /// Edits that lost to a teammate's edit of the same field made at the same time, not yet looked at (G44).
    pub conflicts: Counts,
    pub relay: RelayStatus,
    pub network: Network,
    pub macs: Vec<MacStatus>,
    pub transfers: Vec<Transfer>,
    pub paused: Option<PauseState>,
    pub problem: Option<Problem>,
    pub last_error: Option<LastError>,
    /// Cloud backup and shared work (local compute phases): shown once a provider reports them.
    pub backup: Option<Value>,
    pub shared_work: Option<Value>,
    pub can: Can,
}

// ---------------------------------------------------------------- record types

const LABELS: [(&str, &str, &str); 22] = [
    ("public.companies", "company change", "company changes"),
    ("public.contacts", "contact change", "contact changes"),
    ("public.activities", "note", "notes"),
    ("public.deals", "deal change", "deal changes"),
    ("public.opportunities", "opportunity change", "opportunity changes"),
    ("public.tasks", "task", "tasks"),
    ("public.lead_lists", "list change", "list changes"),
    ("public.lead_list_members", "list entry", "list entries"),
    ("public.company_signals", "signal", "signals"),
    ("public.company_scores", "score", "scores"),
    ("public.notifications", "notification", "notifications"),
    ("public.approvals", "approval", "approvals"),
    ("public.outreach_messages", "outreach message", "outreach messages"),
    ("public.outreach_items", "outreach step", "outreach steps"),
    ("public.content_items", "content change", "content changes"),
    ("public.campaigns", "campaign change", "campaign changes"),
    ("public.workspaces", "workspace setting", "workspace settings"),
    ("public.workspace_members", "membership change", "membership changes"),
    ("public.profiles", "profile change", "profile changes"),
    ("public.user_settings", "setting", "settings"),
    ("climbos_team.devices", "Mac setting", "Mac settings"),
    ("auth.users", "account change", "account changes"),
];

/// "public.lead_imports" → "lead import change": what a type of record is called in counts.
pub fn type_label(tbl: &str, n: i64) -> String {
    if let Some((_, one, many)) = LABELS.iter().find(|(t, _, _)| *t == tbl) {
        return if n == 1 { one.to_string() } else { many.to_string() };
    }
    let mut name = tbl.split('.').nth(1).unwrap_or(tbl).replace('_', " ");
    if let Some(stem) = name.strip_suffix("ies") {
        name = format!("{stem}y");
    } else if name.ends_with('s') && !name.ends_with("ss") {
        name.pop();
    }
    format!("{name} {}", if n == 1 { "change" } else { "changes" })
}

pub fn counts_by_type(rows: &[(String, i64)]) -> Vec<TypeCount> {
    let mut out: Vec<TypeCount> = rows.iter().filter(|(_, n)| *n > 0).map(|(t, n)| TypeCount { ty: t.clone(), label: type_label(t, *n), count: *n }).collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.ty.cmp(&b.ty)));
    out
}

/// 12345 → "12,345" (toLocaleString("en-US")).
pub fn grouped(n: i64) -> String {
    let s = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 {
        format!("-{out}")
    } else {
        out
    }
}

/// "12 company changes and 3 notes": the first few types, then "and N other changes".
pub fn counts_sentence(by_type: &[TypeCount], max: usize) -> String {
    let mut parts: Vec<String> = by_type.iter().take(max).map(|t| format!("{} {}", grouped(t.count), t.label)).collect();
    let rest: i64 = by_type.iter().skip(max).map(|t| t.count).sum();
    if rest > 0 {
        parts.push(format!("{} other {}", grouped(rest), if rest == 1 { "change" } else { "changes" }));
    }
    match parts.len() {
        0 => String::new(),
        1 => parts.remove(0),
        n => format!("{} and {}", parts[..n - 1].join(", "), parts[n - 1]),
    }
}

// ---------------------------------------------------------------- the overall state

pub struct StateFacts<'a> {
    pub in_team: bool,
    pub paused: bool,
    pub controller: &'a SyncState,
    pub failed: i64,
    pub waiting: i64,
    pub relay_last_ok: Option<u64>,
    pub relay_error: Option<&'a str>,
    pub relay_status: Option<u16>,
    pub nearby: usize,
    /// A round is moving changes right now.
    pub transferring: bool,
}

/// Whether the relay turned this Mac away (not a network hiccup): it needs the person.
pub fn relay_refused(status: Option<u16>) -> bool {
    matches!(status, Some(401) | Some(403))
}

pub fn overall_state(f: &StateFacts) -> SyncOverall {
    if !f.in_team {
        return SyncOverall::Local;
    }
    if f.paused {
        return SyncOverall::Paused;
    }
    if matches!(f.controller, SyncState::SignedOut | SyncState::UpdateRequired { .. } | SyncState::Attention { .. }) || f.failed > 0 {
        return SyncOverall::Failed;
    }
    if f.relay_error.is_some() && relay_refused(f.relay_status) && f.nearby == 0 {
        return SyncOverall::Failed;
    }
    if f.transferring {
        return SyncOverall::Syncing;
    }
    if f.relay_error.is_some() && f.nearby == 0 {
        return SyncOverall::Offline;
    }
    if f.waiting > 0 {
        return SyncOverall::Waiting;
    }
    // Not reached the cloud (or a teammate) yet since starting: still connecting.
    if f.relay_last_ok.is_none() && f.nearby == 0 {
        return SyncOverall::Syncing;
    }
    SyncOverall::Synced
}

// ---------------------------------------------------------------- errors in plain words

/// A relay or network error, in words, with what to do.
pub fn plain_sync_error(raw: Option<&str>, status: Option<u16>) -> Option<String> {
    let raw = raw?;
    let code = status.map(u32::from).unwrap_or_else(|| Regex::new(r"answered (\d{3})").unwrap().captures(raw).and_then(|c| c[1].parse().ok()).unwrap_or(0));
    let text = match code {
        401 | 403 => "The climbOS cloud didn't accept this Mac. Sign out and sign in again from the account menu.",
        404 => "The climbOS cloud doesn't know your team yet. It's set up with the next change; if this stays, tell your Owner.",
        413 => "A change was too large for the climbOS cloud. Copy diagnostics and send them to your Owner.",
        429 => "The climbOS cloud asked this Mac to slow down. climbOS tries again shortly; nothing is lost.",
        c if c >= 500 => "The climbOS cloud is having trouble. climbOS keeps trying; your work is saved on this Mac.",
        _ if Regex::new(r"(?i)fetch failed|network|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|timed? ?out|aborted|offline|Load failed").unwrap().is_match(raw) => {
            "Can't reach the climbOS cloud. Check this Mac's internet connection; your work is saved here and syncs when it's back."
        }
        _ => "Sync stopped with an unexpected error. climbOS keeps trying; if it lasts, Copy diagnostics and send them to your Owner.",
    };
    Some(text.to_string())
}

/// Why a teammate's change couldn't be saved on this Mac (a database error), in words, with what to do.
pub fn plain_apply_error(raw: &str) -> String {
    let m = |re: &str| Regex::new(re).unwrap().is_match(raw);
    if m(r"(?i)column .* does not exist|relation .* does not exist|undefined column|undefined table") {
        return "This change came from a newer version of climbOS. Update climbOS on this Mac, then Retry.".into();
    }
    if m(r"(?i)foreign key") {
        return "This change refers to something this Mac doesn't have yet. Retry after the next sync.".into();
    }
    if m(r"(?i)duplicate key|unique constraint") {
        return "This change clashes with a record already on this Mac. Retry; if it stays, the record on this Mac is kept.".into();
    }
    if m(r"(?i)check constraint|not-null|null value") {
        return "This change doesn't fit this Mac's rules for that record. Update climbOS, then Retry.".into();
    }
    if m(r"(?i)invalid input|out of range|malformed") {
        return "This change has a value this Mac can't read. Update climbOS, then Retry.".into();
    }
    "This change couldn't be saved on this Mac. Retry; if it stays, Copy diagnostics and send them to your Owner.".into()
}

// ---------------------------------------------------------------- pausing

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseChoice {
    Hour,
    Tomorrow,
    UntilResumed,
}

impl PauseChoice {
    pub fn parse(s: &str) -> Option<PauseChoice> {
        match s {
            "1h" => Some(PauseChoice::Hour),
            "tomorrow" => Some(PauseChoice::Tomorrow),
            "until_resumed" => Some(PauseChoice::UntilResumed),
            _ => None,
        }
    }
}

/// Tomorrow at 8 AM on this Mac's clock, in Unix ms.
#[cfg(unix)]
fn tomorrow_at_8(now: u64) -> u64 {
    let secs = (now / 1000) as libc::time_t;
    // SAFETY: localtime_r fills `tm` from `secs`; mktime reads it back, normalising the day past the month's end.
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&secs, &mut tm);
        tm.tm_mday += 1;
        tm.tm_hour = 8;
        tm.tm_min = 0;
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        (libc::mktime(&mut tm) as u64) * 1000
    }
}

#[cfg(not(unix))]
fn tomorrow_at_8(now: u64) -> u64 {
    (now / 86_400_000 + 1) * 86_400_000 + 8 * 3_600_000
}

/// When a pause ends: in an hour, tomorrow at 8 AM (this Mac's time), or None (until someone resumes it).
pub fn pause_end(choice: PauseChoice, now: u64) -> Option<u64> {
    match choice {
        PauseChoice::Hour => Some(now + 3_600_000),
        PauseChoice::Tomorrow => Some(tomorrow_at_8(now)),
        PauseChoice::UntilResumed => None,
    }
}

/// A pause still holds (an automatic resume time that has passed ends it). `Some(None)` is "until resumed".
pub fn pause_active(p: Option<Option<u64>>, now: u64) -> bool {
    match p {
        Some(None) => true,
        Some(Some(until)) => until > now,
        None => false,
    }
}

// ---------------------------------------------------------------- the 15-minute alert rule

pub const ALERT_AFTER_MS: u64 = 15 * 60_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlertEntry {
    pub since: u64,
    pub notified: Option<u64>,
    pub title: String,
}

pub type AlertLedger = BTreeMap<String, AlertEntry>;

#[derive(Debug, Clone, PartialEq)]
pub struct AlertOut {
    pub key: String,
    /// "problem" or "resolved".
    pub kind: &'static str,
    pub title: String,
    pub body: String,
}

/// One step of the rule: a problem that has lasted 15 minutes is announced once; when it clears, a "resolved" notice
/// follows (only for problems that were announced). Short hiccups only ever show on the icon.
pub fn step_alerts(ledger: &AlertLedger, active: &[Problem], now: u64, after_ms: u64) -> (AlertLedger, Vec<AlertOut>) {
    let mut next = AlertLedger::new();
    let mut send = Vec::new();
    for p in active {
        let mut entry = match ledger.get(&p.key) {
            Some(had) => AlertEntry { title: p.title.clone(), ..had.clone() },
            None => AlertEntry { since: p.since.min(now), notified: None, title: p.title.clone() },
        };
        if entry.notified.is_none() && now.saturating_sub(entry.since) >= after_ms {
            entry.notified = Some(now);
            send.push(AlertOut { key: p.key.clone(), kind: "problem", title: p.title.clone(), body: format!("{} {}", p.message, p.action).trim().to_string() });
        }
        next.insert(p.key.clone(), entry);
    }
    for (key, e) in ledger {
        if next.contains_key(key) || e.notified.is_none() {
            continue;
        }
        let mut t = e.title.chars();
        let lowered = t.next().map(|c| c.to_lowercase().collect::<String>() + t.as_str()).unwrap_or_default();
        send.push(AlertOut { key: key.clone(), kind: "resolved", title: format!("Resolved: {lowered}"), body: "It's working again; nothing more to do.".into() });
    }
    (next, send)
}

// ---------------------------------------------------------------- diagnostics

/// Takes secrets and personal data out of a line of text: emails, tokens and keys, ids, addresses, paths, URLs' paths
/// and queries.
pub fn redact(text: &str) -> String {
    let steps: [(&str, &str); 7] = [
        (r"(?i)[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", "[email]"),
        (r"(?i)\b(bearer|token|key|secret|password|authorization)(\s*[:=]\s*|\s+)\S+", "$1 [redacted]"),
        (r"(?i)(https?://[^/\s?#]+)[^\s]*", "$1"),
        (r"(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", "[id]"),
        (r"\b\d{1,3}(\.\d{1,3}){3}\b", "[address]"),
        (r"/(Users|home)/[^/\s]+", "/$1/[user]"),
        (r"\b[A-Za-z0-9+/_-]{24,}={0,2}", "[redacted]"),
    ];
    let mut out = text.to_string();
    for (re, with) in steps {
        out = Regex::new(re).unwrap().replace_all(&out, with).into_owned();
    }
    out
}

pub struct RecentError {
    pub at: u64,
    pub source: String,
    pub message: String,
}

fn iso(ms: Option<u64>) -> String {
    ms.map(|m| iso_from_unix_ms(m as i64)).unwrap_or_else(|| "never".into())
}

/// A plain report for support: versions, this Mac's id, relay status, counts and recent errors. No records, names,
/// emails or keys.
pub fn diagnostics_report(s: &SyncCenterStatus, errors: &[RecentError], platform: &str) -> String {
    let counts = |xs: &[TypeCount]| if xs.is_empty() { "none".to_string() } else { xs.iter().map(|t| format!("{}={}", t.ty, t.count)).collect::<Vec<_>>().join(", ") };
    let yes = |b: bool| if b { "yes" } else { "no" };
    // Teammates' Macs by number, not by name (Mac names are usually people's names).
    let macs: Vec<String> = s
        .macs
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let mut parts = vec![if m.this_mac { "this Mac".to_string() } else { format!("Mac {}", i + 1) }, format!("version {}", m.version.clone().unwrap_or_else(|| "unknown".into())), format!("last contact {} via {}", iso(m.last_contact_at), m.via.clone().unwrap_or_else(|| "unknown".into()))];
            if m.is_sender {
                parts.push("sends scheduled work".into());
            }
            if let Some(p) = &m.paused {
                parts.push(format!("paused until {}", p.until.map(|u| iso(Some(u))).unwrap_or_else(|| "resumed".into())));
            }
            if let Some(Some(r)) = &m.report {
                if let Ok(r) = serde_json::from_value::<MacReport>(r.clone()) {
                    let relay = match r.relay_ok {
                        None => "unknown".to_string(),
                        Some(true) => "ok".into(),
                        Some(false) => "failing".into(),
                    };
                    parts.push(format!("state {}, {} waiting, {} failed, relay {relay}{}", r.state.name(), r.waiting_to_send, r.failed, r.latency_ms.map(|l| format!(" {l} ms")).unwrap_or_default()));
                }
            }
            format!("  - {}", parts.join("; "))
        })
        .collect();
    let mut lines = vec![
        "climbOS sync diagnostics".to_string(),
        format!("Created: {}", iso(Some(s.at))),
        format!("climbOS version: {}", s.this_mac.version),
        format!("Platform: {}", redact(platform)),
        format!("Mac id: {}", s.this_mac.device_id.clone().unwrap_or_else(|| "not in a team".into())),
        format!("State: {}", s.state.name()),
        format!("Last synced: {}", iso(s.last_synced_at)),
        format!("Paused: {}", s.paused.as_ref().map(|p| format!("until {} (by {})", p.until.map(|u| iso(Some(u))).unwrap_or_else(|| "resumed".into()), p.by)).unwrap_or_else(|| "no".into())),
        format!("Sends scheduled work: {}; holds the sending lease: {}", yes(s.this_mac.is_sender), yes(s.this_mac.sending_here)),
        format!(
            "Relay: {}; reachable {}; latency {}; last ok {}",
            s.relay.host,
            s.relay.reachable.map(yes).unwrap_or("unknown"),
            s.relay.latency_ms.map(|l| format!("{l} ms")).unwrap_or_else(|| "unknown".into()),
            iso(s.relay.last_ok)
        ),
        format!("Local network: {}; Macs nearby {}", if s.network.on { "on" } else { "off" }, s.network.nearby),
        format!("Waiting to send: {} ({})", s.send.total, counts(&s.send.by_type)),
        format!("Receiving now: {} ({})", s.receive.in_progress, counts(&s.receive.by_type)),
        format!("Couldn't be saved here: {} ({})", s.failed.total, counts(&s.failed.by_type)),
        format!(
            "Transfers: {}",
            if s.transfers.is_empty() { "none".to_string() } else { s.transfers.iter().map(|t| format!("{} {}/{} {}", t.kind, num(t.done), t.total.map(num).unwrap_or_else(|| "?".into()), t.unit)).collect::<Vec<_>>().join(", ") }
        ),
        format!("Problem: {}", s.problem.as_ref().map(|p| format!("{} since {}", p.key, iso(Some(p.since)))).unwrap_or_else(|| "none".into())),
        format!("Macs ({}):", s.macs.len()),
    ];
    lines.extend(macs);
    lines.push("Recent errors:".into());
    if errors.is_empty() {
        lines.push("  none".into());
    } else {
        for e in errors.iter().take(20) {
            let m: String = redact(&e.message).chars().take(300).collect();
            lines.push(format!("  - {} {}: {m}", iso(Some(e.at)), e.source));
        }
    }
    lines.join("\n")
}

/// A number as JavaScript prints it (no ".0" on whole numbers).
fn num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_and_sentences() {
        assert_eq!(type_label("public.companies", 1), "company change");
        assert_eq!(type_label("public.lead_imports", 2), "lead import changes");
        assert_eq!(type_label("public.company_policies", 1), "company policy change");
        assert_eq!(type_label("public.address", 1), "address change");
        let by = counts_by_type(&[("public.activities".into(), 3), ("public.companies".into(), 12), ("public.deals".into(), 0)]);
        assert_eq!(counts_sentence(&by, 3), "12 company changes and 3 notes");
        let many = counts_by_type(&[("public.a".into(), 1500), ("public.b".into(), 4), ("public.c".into(), 3), ("public.d".into(), 1)]);
        assert_eq!(counts_sentence(&many, 3), "1,500 a changes, 4 b changes, 3 c changes and 1 other change");
    }

    #[test]
    fn the_overall_state() {
        let synced = SyncState::Synced { at: 1 };
        let f = |paused, failed, waiting, err: Option<&'static str>, status, nearby, last_ok| StateFacts { in_team: true, paused, controller: &synced, failed, waiting, relay_last_ok: last_ok, relay_error: err, relay_status: status, nearby, transferring: false };
        assert_eq!(overall_state(&f(true, 0, 0, None, None, 0, Some(1))), SyncOverall::Paused);
        assert_eq!(overall_state(&f(false, 1, 0, None, None, 0, Some(1))), SyncOverall::Failed);
        assert_eq!(overall_state(&f(false, 0, 0, Some("x"), Some(403), 0, Some(1))), SyncOverall::Failed);
        assert_eq!(overall_state(&f(false, 0, 0, Some("x"), None, 0, Some(1))), SyncOverall::Offline);
        assert_eq!(overall_state(&f(false, 0, 0, Some("x"), None, 1, Some(1))), SyncOverall::Synced);
        assert_eq!(overall_state(&f(false, 0, 2, None, None, 0, Some(1))), SyncOverall::Waiting);
        assert_eq!(overall_state(&f(false, 0, 0, None, None, 0, None)), SyncOverall::Syncing);
    }

    #[test]
    fn errors_in_words() {
        assert!(plain_sync_error(Some("climbOS cloud answered 401"), None).unwrap().starts_with("The climbOS cloud didn't accept"));
        assert!(plain_sync_error(Some("climbOS cloud answered 502"), None).unwrap().contains("having trouble"));
        assert!(plain_sync_error(Some("weird"), None).unwrap().starts_with("Sync stopped"));
        assert!(plain_apply_error("insert or update on table \"x\" violates foreign key constraint").contains("doesn't have yet"));
        assert!(plain_apply_error("column \"z\" of relation \"x\" does not exist").contains("newer version"));
    }

    #[test]
    fn pauses() {
        assert_eq!(pause_end(PauseChoice::Hour, 1000), Some(3_601_000));
        assert_eq!(pause_end(PauseChoice::UntilResumed, 1), None);
        let t = pause_end(PauseChoice::Tomorrow, 1_764_700_000_000).unwrap();
        assert!(t > 1_764_700_000_000 && t < 1_764_700_000_000 + 2 * 86_400_000);
        assert!(pause_active(Some(None), 5));
        assert!(!pause_active(Some(Some(4)), 5));
        assert!(!pause_active(None, 5));
    }

    #[test]
    fn alerts_after_fifteen_minutes_then_resolved() {
        let p = Problem { key: "offline".into(), since: 0, title: "climbOS can't sync from this Mac".into(), message: "m".into(), action: "a".into() };
        let (l1, s1) = step_alerts(&AlertLedger::new(), std::slice::from_ref(&p), 60_000, ALERT_AFTER_MS);
        assert!(s1.is_empty());
        let (l2, s2) = step_alerts(&l1, std::slice::from_ref(&p), ALERT_AFTER_MS, ALERT_AFTER_MS);
        assert_eq!(s2.len(), 1);
        assert_eq!(s2[0].body, "m a");
        let (l3, s3) = step_alerts(&l2, &[], ALERT_AFTER_MS + 1, ALERT_AFTER_MS);
        assert!(l3.is_empty());
        assert_eq!(s3[0].title, "Resolved: climbOS can't sync from this Mac");
    }

    #[test]
    fn redacts_secrets_and_people() {
        let r = redact("token: abc sent to ann@example.com from /Users/ann/x at 10.0.0.2 via https://sync.climbos.app/v1/teams/abc?x=1 id 123e4567-e89b-12d3-a456-426614174000");
        assert!(!r.contains("ann"), "{r}");
        assert!(r.contains("token [redacted]") && r.contains("[email]") && r.contains("[address]") && r.contains("https://sync.climbos.app ") && r.contains("[id]"), "{r}");
    }
}
