//! A company's website tools over time (packages/leads/src/tools.ts canonicalTool, diffTools, toolSignals,
//! versionSignals, stackTech) and its technology gaps (packages/leads/src/intel/gaps.ts). Pure.
//!
//! climbOS's own rule names come from tech-rules.ts at build time, so a rule added there is known here too.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::signals::SignalDraft;
use super::topics::Offer;
use super::{date_parse, jn, jn_opt};
use crate::js_re;

/// Which rule set (and which webappanalyzer commit) detected the tools; a change makes the next check a baseline for
/// starts. tools.ts writes it from packages/leads/data/webappanalyzer/technologies.json's commit (a test checks).
pub const RULESET_VERSION: &str = "2026-12-01:7dba7bf3e8b4";

/// How sure a version reading must be before its status is news.
pub const VERSION_SURE: f64 = 0.6;
pub const REPLACE_WINDOW_DAYS: f64 = 45.0;
/// A tool is "stopped" only after this many checks in a row without it.
pub const STOP_AFTER_MISSES: f64 = 2.0;

const TOOL_GROUPS: [&str; 15] = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting", "cms", "payments", "cdn", "security", "consent", "support", "other"];

/// Groups whose changes are signals; "other" is history only.
pub fn is_signal_group(g: &str) -> bool {
    g != "other" && TOOL_GROUPS.contains(&g)
}

pub fn tool_group_label(g: &str) -> &'static str {
    match g {
        "crm" => "CRM",
        "ecommerce" => "e-commerce",
        "booking" => "booking",
        "analytics" => "analytics",
        "ads" => "ads",
        "email" => "email marketing",
        "chat" => "live chat",
        "hosting" => "hosting",
        "cms" => "website platform",
        "payments" => "payments",
        "cdn" => "CDN",
        "security" => "security",
        "consent" => "cookie consent",
        "support" => "helpdesk",
        "other" => "technology",
        _ => "undefined",
    }
}

/// A signal group in climbOS's own category words (companies.tech).
pub fn group_category(g: &str) -> &'static str {
    match g {
        "crm" => "CRM",
        "ecommerce" => "Ecommerce",
        "booking" => "Scheduling",
        "analytics" => "Analytics",
        "ads" => "Advertising",
        "email" => "Email marketing",
        "chat" => "Live chat",
        "hosting" => "Hosting",
        "cms" => "CMS",
        "payments" => "Payments",
        "cdn" => "CDN",
        "security" => "Security",
        "consent" => "Cookie consent",
        "support" => "Helpdesk",
        _ => "Other",
    }
}

/// The four ad tags that mean paid advertising.
const ADVERTISING_TAGS: [&str; 4] = ["Google Ads", "Meta Pixel", "LinkedIn Insight Tag", "TikTok Pixel"];

fn alias(lower: &str) -> Option<&'static str> {
    Some(match lower {
        "google ads" | "google ads conversion tracking" => "Google Ads",
        "google adsense" => "Google AdSense",
        "meta pixel" | "facebook pixel" => "Meta Pixel",
        "linkedin insight tag" | "linkedin ads" => "LinkedIn Insight Tag",
        "tiktok pixel" => "TikTok Pixel",
        "framer sites" => "Framer",
        "crisp live chat" => "Crisp",
        "google font api" => "Google Fonts",
        "matomo analytics" => "Matomo",
        "clearbit reveal" => "Clearbit",
        "hubspot cms hub" => "HubSpot CMS",
        "nuxt.js" => "Nuxt",
        "microsoft asp.net" => "ASP.NET",
        "azure" => "Microsoft Azure",
        "yotpo reviews" => "Yotpo",
        "apache http server" => "Apache",
        "front chat" => "Front",
        _ => return None,
    })
}

fn squash_name(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// climbOS's own rule names (tech-rules.ts TECH_RULES), squashed → name.
fn own_names() -> &'static HashMap<String, &'static str> {
    static N: OnceLock<HashMap<String, &'static str>> = OnceLock::new();
    N.get_or_init(|| {
        let ts = include_str!("../../../../../../packages/leads/src/tech-rules.ts");
        let start = ts.find("export const TECH_RULES").expect("TECH_RULES");
        let end = start + ts[start..].find("\n];").expect("end of TECH_RULES");
        let mut out = HashMap::new();
        for c in js_re!(r#"\bname: "([^"]*)""#).captures_iter(&ts[start..end]) {
            let name = c.get(1).unwrap().as_str();
            out.entry(squash_name(name)).or_insert(name);
        }
        out
    })
}

/// One name per product: ad tags and webappanalyzer's spellings under climbOS's own names.
pub fn canonical_tool(name: &str) -> String {
    if let Some(a) = alias(&name.to_lowercase()) {
        return a.into();
    }
    own_names().get(&squash_name(name)).map(|n| n.to_string()).unwrap_or_else(|| name.to_string())
}

/// A tool the home page shows (tools.ts DetectedTool).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct DetectedTool {
    pub name: String,
    pub group: String,
    /// "climbos" or "webappanalyzer".
    pub source: String,
    pub groups: Option<Vec<String>>,
    pub category: Option<String>,
    pub vendor: Option<String>,
    pub evidence: Option<String>,
    pub confidence: Option<f64>,
    pub version: Option<String>,
    pub version_evidence: Option<String>,
    pub version_confidence: Option<f64>,
    pub version_status: Option<String>,
    pub version_why: Option<String>,
}

fn s_of(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().map(str::to_string)
}

impl DetectedTool {
    pub fn from_json(v: &Value) -> DetectedTool {
        DetectedTool {
            name: s_of(v, "name").unwrap_or_default(),
            group: s_of(v, "group").unwrap_or_default(),
            source: s_of(v, "source").unwrap_or_default(),
            groups: v["groups"].as_array().map(|_| super::strings(&v["groups"])),
            category: s_of(v, "category"),
            vendor: s_of(v, "vendor"),
            evidence: s_of(v, "evidence"),
            confidence: v["confidence"].as_f64(),
            version: s_of(v, "version"),
            version_evidence: s_of(v, "versionEvidence"),
            version_confidence: v["versionConfidence"].as_f64(),
            version_status: s_of(v, "versionStatus"),
            version_why: s_of(v, "versionWhy"),
        }
    }
}

/// A tool as stored per company (public.company_tools).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct StoredTool {
    pub name: String,
    pub grp: String,
    pub first_seen: String,
    pub last_seen: String,
    pub missing: f64,
    pub removed_at: Option<String>,
    pub category: Option<String>,
    pub vendor: Option<String>,
    pub evidence: Option<String>,
    pub evidence_url: Option<String>,
    pub confidence: Option<f64>,
    pub detected_by: Option<String>,
    pub grps: Option<Vec<String>>,
    pub version: Option<String>,
    pub version_status: Option<String>,
    pub version_evidence: Option<String>,
    pub version_confidence: Option<f64>,
}

impl StoredTool {
    pub fn from_json(v: &Value) -> StoredTool {
        StoredTool {
            name: s_of(v, "name").unwrap_or_default(),
            grp: s_of(v, "grp").unwrap_or_default(),
            first_seen: s_of(v, "first_seen").unwrap_or_default(),
            last_seen: s_of(v, "last_seen").unwrap_or_default(),
            missing: super::words::num_or_text(&v["missing"]).unwrap_or(0.0),
            removed_at: s_of(v, "removed_at"),
            category: s_of(v, "category"),
            vendor: s_of(v, "vendor"),
            evidence: s_of(v, "evidence"),
            evidence_url: s_of(v, "evidence_url"),
            confidence: super::words::num_or_text(&v["confidence"]),
            detected_by: s_of(v, "detected_by"),
            grps: v["grps"].as_array().map(|_| super::strings(&v["grps"])),
            version: s_of(v, "version"),
            version_status: s_of(v, "version_status"),
            version_evidence: s_of(v, "version_evidence"),
            version_confidence: super::words::num_or_text(&v["version_confidence"]),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name, "grp": self.grp, "first_seen": self.first_seen, "last_seen": self.last_seen, "missing": jn(self.missing),
            "removed_at": self.removed_at, "category": self.category, "vendor": self.vendor, "evidence": self.evidence,
            "evidence_url": self.evidence_url, "confidence": jn_opt(self.confidence), "detected_by": self.detected_by, "grps": self.grps,
            "version": self.version, "version_status": self.version_status, "version_evidence": self.version_evidence,
            "version_confidence": jn_opt(self.version_confidence),
        })
    }
}

/// A tool that took another one's place in its group.
#[derive(Debug, Clone, PartialEq)]
pub struct Replacement {
    pub from: StoredTool,
    pub to_name: String,
    pub to_group: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ToolChange {
    pub started: Vec<DetectedTool>,
    pub stopped: Vec<StoredTool>,
    pub replaced: Vec<Replacement>,
    pub rows: Vec<StoredTool>,
    pub renamed: Vec<String>,
}

/// What changed between the stored tools and what the site shows now. The first check is a baseline (nothing
/// started); a tool missing for STOP_AFTER_MISSES checks in a row has stopped; one that comes back has started again.
/// `known`: tools DNS records or GitHub already showed (lower-case name → first seen).
pub fn diff_tools(stored: &[StoredTool], now: &[DetectedTool], at: &str, first_check: bool, url: Option<&str>, known: &HashMap<String, String>) -> ToolChange {
    let mut renamed = Vec::new();
    let mut order: Vec<String> = Vec::new();
    let mut by_name: HashMap<String, StoredTool> = HashMap::new();
    for t in stored {
        let c = canonical_tool(&t.name);
        let t = if c != t.name {
            renamed.push(t.name.clone());
            StoredTool { name: c, ..t.clone() }
        } else {
            t.clone()
        };
        let key = t.name.to_lowercase();
        let take = match by_name.get(&key) {
            None => {
                order.push(key.clone());
                true
            }
            Some(prev) => (prev.removed_at.is_some() && t.removed_at.is_none()) || (prev.removed_at == t.removed_at && super::cmp16(&t.first_seen, &prev.first_seen).is_lt()),
        };
        if take {
            by_name.insert(key, t);
        }
    }
    let stored: Vec<StoredTool> = order.iter().map(|k| by_name[k].clone()).collect();
    let seen: HashSet<String> = now.iter().map(|t| t.name.to_lowercase()).collect();
    let started: Vec<DetectedTool> = if first_check {
        vec![]
    } else {
        now.iter()
            .filter(|t| {
                let k = t.name.to_lowercase();
                by_name.get(&k).is_none_or(|s| s.removed_at.is_some()) && !known.contains_key(&k)
            })
            .cloned()
            .collect()
    };
    let mut stopped = Vec::new();
    let mut rows = Vec::new();
    for t in now {
        let k = t.name.to_lowercase();
        let s = by_name.get(&k);
        let first_seen = match s {
            Some(s) if s.removed_at.is_none() => s.first_seen.clone(),
            Some(_) => at.to_string(),
            None => known.get(&k).filter(|f| !f.is_empty()).cloned().unwrap_or_else(|| at.to_string()),
        };
        let has_version = t.version.as_deref().is_some_and(|v| !v.is_empty());
        rows.push(StoredTool {
            name: t.name.clone(),
            grp: t.group.clone(),
            first_seen,
            last_seen: at.into(),
            missing: 0.0,
            removed_at: None,
            category: t.category.clone().or_else(|| s.and_then(|s| s.category.clone())),
            vendor: t.vendor.clone().or_else(|| s.and_then(|s| s.vendor.clone())),
            evidence: t.evidence.clone().or_else(|| s.and_then(|s| s.evidence.clone())),
            evidence_url: url.map(str::to_string).or_else(|| s.and_then(|s| s.evidence_url.clone())),
            confidence: t.confidence.or_else(|| s.and_then(|s| s.confidence)),
            detected_by: Some(if t.source == "webappanalyzer" { "webappanalyzer" } else { "website" }.into()),
            grps: Some(t.groups.clone().filter(|g| !g.is_empty()).unwrap_or_else(|| vec![t.group.clone()])),
            version: t.version.clone(),
            version_status: if has_version { t.version_status.clone() } else { None },
            version_evidence: if has_version { t.version_evidence.clone() } else { None },
            version_confidence: if has_version { t.version_confidence } else { None },
        });
    }
    for s in &stored {
        if seen.contains(&s.name.to_lowercase()) {
            continue;
        }
        if s.removed_at.is_some() {
            rows.push(s.clone());
            continue;
        }
        let missing = s.missing + 1.0;
        let gone = missing >= STOP_AFTER_MISSES;
        if gone {
            stopped.push(s.clone());
        }
        rows.push(StoredTool { missing, removed_at: gone.then(|| at.to_string()), ..s.clone() });
    }
    let at_ms = date_parse(at);
    let within = |iso: Option<&str>| match (iso.filter(|i| !i.is_empty()).and_then(date_parse), at_ms) {
        (Some(t), Some(a)) => a - t <= REPLACE_WINDOW_DAYS * 86_400_000.0,
        _ => false,
    };
    let mut replaced = Vec::new();
    let mut used: HashSet<String> = HashSet::new();
    for s in &stopped {
        if !is_signal_group(&s.grp) {
            continue;
        }
        let sl = s.name.to_lowercase();
        let to = rows.iter().find(|r| r.grp == s.grp && r.removed_at.is_none() && r.missing == 0.0 && r.name.to_lowercase() != sl && within(Some(&r.first_seen)) && !used.contains(&r.name.to_lowercase()));
        if let Some(to) = to {
            used.insert(to.name.to_lowercase());
            replaced.push(Replacement { from: s.clone(), to_name: to.name.clone(), to_group: to.grp.clone() });
        }
    }
    for t in &started {
        let tl = t.name.to_lowercase();
        if !is_signal_group(&t.group) || used.contains(&tl) {
            continue;
        }
        let from = stored.iter().find(|s| s.grp == t.group && s.removed_at.is_some() && within(s.removed_at.as_deref()) && s.name.to_lowercase() != tl);
        if let Some(from) = from {
            used.insert(tl);
            replaced.push(Replacement { from: from.clone(), to_name: t.name.clone(), to_group: t.group.clone() });
        }
    }
    ToolChange { started, stopped, replaced, rows, renamed }
}

fn strength_of(g: &str) -> Option<f64> {
    match g {
        "hosting" => Some(0.35),
        "analytics" => Some(0.5),
        "cdn" => Some(0.3),
        "security" => Some(0.4),
        "consent" => Some(0.35),
        _ => None,
    }
}

fn http_url(url: Option<&str>) -> Option<String> {
    url.filter(|u| js_re!(r"^https?://").is_match(u)).map(str::to_string)
}

#[allow(clippy::too_many_arguments)]
fn tool_signal(kind: &str, title: String, reason: String, detail: Value, strength: f64, at: &str, source: &str, url: &Option<String>, key: String) -> SignalDraft {
    let mut s = SignalDraft::new(kind, title, detail);
    s.reason = Some(reason);
    s.strength = Some(strength);
    s.event_at = Some(at.into());
    s.source = Some(source.into());
    s.source_url = url.clone();
    s.dedupe_key = Some(key);
    s
}

fn source_of(t: &DetectedTool) -> &'static str {
    if t.source == "webappanalyzer" {
        "webappanalyzer"
    } else {
        "website"
    }
}

/// Signals for tools that started, stopped or replaced another: an ad tag appearing means the company started
/// advertising.
pub fn tool_signals(change: &ToolChange, at: &str, url: Option<&str>) -> Vec<SignalDraft> {
    let day = super::cut(at, 10);
    let url = http_url(url);
    let mut out = Vec::new();
    let replaced_from: HashSet<String> = change.replaced.iter().map(|r| r.from.name.to_lowercase()).collect();
    let replaced_to: HashSet<String> = change.replaced.iter().map(|r| r.to_name.to_lowercase()).collect();
    for r in &change.replaced {
        let label = tool_group_label(&r.to_group);
        out.push(tool_signal(
            "tool_change",
            format!("Replaced {} with {} ({label})", r.from.name, r.to_name),
            format!("Switched {label}: {} to {}", r.from.name, r.to_name),
            json!({ "tool": r.to_name, "previous_tool": r.from.name, "group": r.to_group, "change": "replaced", "previous_first_seen": r.from.first_seen, "previous_last_seen": r.from.last_seen }),
            0.5f64.max(0.85f64.min(strength_of(&r.to_group).unwrap_or(0.65) + 0.15)),
            at,
            "website",
            &url,
            format!("tool:replace:{}:{}", r.from.name.to_lowercase(), r.to_name.to_lowercase()),
        ));
    }
    for t in &change.started {
        if !is_signal_group(&t.group) || replaced_to.contains(&t.name.to_lowercase()) {
            continue;
        }
        if ADVERTISING_TAGS.contains(&t.name.as_str()) {
            out.push(tool_signal(
                "advertising",
                format!("Started advertising: {} added to their site", t.name),
                format!("Started advertising ({})", t.name),
                json!({ "tool": t.name, "group": t.group, "change": "started", "detected_by": t.source }),
                0.7,
                at,
                source_of(t),
                &url,
                format!("ads:{}:{day}", t.name.to_lowercase()),
            ));
            continue;
        }
        let label = tool_group_label(&t.group);
        out.push(tool_signal(
            "tool_change",
            format!("Started using {} ({label})", t.name),
            format!("Started using {} ({label})", t.name),
            json!({ "tool": t.name, "group": t.group, "change": "started", "detected_by": t.source, "category": t.category, "vendor": t.vendor, "evidence": t.evidence, "confidence": jn_opt(t.confidence) }),
            strength_of(&t.group).unwrap_or(0.65),
            at,
            source_of(t),
            &url,
            format!("tool:start:{}:{day}", t.name.to_lowercase()),
        ));
    }
    for t in &change.stopped {
        if !is_signal_group(&t.grp) || replaced_from.contains(&t.name.to_lowercase()) {
            continue;
        }
        let label = tool_group_label(&t.grp);
        out.push(tool_signal(
            "tool_change",
            format!("Stopped using {} ({label})", t.name),
            format!("Stopped using {} ({label})", t.name),
            json!({ "tool": t.name, "group": t.grp, "change": "stopped", "last_seen": t.last_seen }),
            0.55f64.min(strength_of(&t.grp).unwrap_or(0.55)),
            at,
            "website",
            &url,
            format!("tool:stop:{}:{day}", t.name.to_lowercase()),
        ));
    }
    out
}

fn rank(status: &str) -> Option<u8> {
    match status {
        "current" => Some(0),
        "outdated" => Some(1),
        "eol" => Some(2),
        _ => None,
    }
}

/// A version that became outdated or past its end of life since the last check (the first reading is a baseline).
pub fn version_signals(stored: &[StoredTool], rows: &[StoredTool], at: &str, url: Option<&str>) -> Vec<SignalDraft> {
    let mut before: HashMap<String, &StoredTool> = HashMap::new();
    for t in stored {
        before.insert(canonical_tool(&t.name).to_lowercase(), t);
    }
    let url = http_url(url);
    let mut out = Vec::new();
    for r in rows {
        let (Some(version), Some(status)) = (r.version.as_deref().filter(|v| !v.is_empty()), r.version_status.as_deref().filter(|v| !v.is_empty())) else { continue };
        if r.removed_at.is_some() || status == "current" || r.version_confidence.unwrap_or(0.0) < VERSION_SURE {
            continue;
        }
        let Some(prev) = before.get(&r.name.to_lowercase()) else { continue };
        let Some(prev_status) = prev.version_status.as_deref().filter(|v| !v.is_empty()) else { continue };
        // `rank[a] <= rank[b]` is false in JavaScript when either is unknown.
        if let (Some(a), Some(b)) = (rank(status), rank(prev_status)) {
            if a <= b {
                continue;
            }
        }
        let eol = status == "eol";
        out.push(tool_signal(
            "tool_change",
            format!("{} {version} is {}", r.name, if eol { "past its end of life" } else { "now outdated" }),
            format!("{} {version} {}", r.name, if eol { "reached its end of life" } else { "became outdated" }),
            json!({
                "tool": r.name, "group": r.grp, "change": if eol { "version_eol" } else { "version_outdated" }, "version": version,
                "previous_version": prev.version, "previous_status": prev_status, "evidence": r.version_evidence, "confidence": jn_opt(r.version_confidence),
            }),
            if eol { 0.5 } else { 0.4 },
            at,
            "website",
            &url,
            format!("tool:version:{}:{version}:{status}", r.name.to_lowercase()),
        ));
    }
    out
}

/// companies.tech from the detected tools alone (`stackTech([], tools)`): each tool once, with its version.
pub fn stack_tech(tools: &[DetectedTool]) -> Vec<Value> {
    let mut version: HashMap<String, &DetectedTool> = HashMap::new();
    for t in tools.iter().filter(|t| t.version.as_deref().is_some_and(|v| !v.is_empty())) {
        version.insert(t.name.to_lowercase(), t);
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for t in tools {
        let k = t.name.to_lowercase();
        if !seen.insert(k.clone()) {
            continue;
        }
        let category = match (&t.group[..], t.category.as_deref().filter(|c| !c.is_empty())) {
            ("other", Some(c)) => c.to_string(),
            (g, _) => group_category(g).to_string(),
        };
        let mut e = json!({ "name": t.name, "category": category });
        if let Some(v) = version.get(&k) {
            e["version"] = json!(v.version);
            if let Some(s) = v.version_status.as_deref().filter(|s| !s.is_empty()) {
                e["versionStatus"] = json!(s);
            }
            if let Some(c) = v.version_confidence {
                e["versionConfidence"] = jn(c);
            }
        }
        out.push(e);
    }
    out
}

// ---------------------------------------------------------------- technology gaps (intel/gaps.ts)

pub const TECH_GAPS: [&str; 11] = ["analytics", "crm", "marketing_automation", "live_chat", "consent", "booking", "helpdesk", "advertising", "ecommerce", "payments", "cdn"];

/// The tool group whose absence each gap means (public.tech_gap_group()).
pub fn tech_gap_group(gap: &str) -> &'static str {
    match gap {
        "analytics" => "analytics",
        "crm" => "crm",
        "marketing_automation" => "email",
        "live_chat" => "chat",
        "consent" => "consent",
        "booking" => "booking",
        "helpdesk" => "support",
        "advertising" => "ads",
        "ecommerce" => "ecommerce",
        "payments" => "payments",
        _ => "cdn",
    }
}

fn gap_label(gap: &str) -> &'static str {
    match gap {
        "analytics" => "No analytics",
        "crm" => "No CRM",
        "marketing_automation" => "No email marketing or automation",
        "live_chat" => "No live chat",
        "consent" => "No cookie consent tool",
        "booking" => "No online booking",
        "helpdesk" => "No helpdesk",
        "advertising" => "No ad tags",
        "ecommerce" => "No online shop",
        "payments" => "No online payments",
        _ => "No CDN",
    }
}

fn gap_thing(gap: &str) -> &'static str {
    match gap {
        "analytics" => "analytics tag",
        "crm" => "CRM form or tracking code",
        "marketing_automation" => "email marketing or marketing automation tool",
        "live_chat" => "live chat widget",
        "consent" => "cookie consent tool",
        "booking" => "online booking tool",
        "helpdesk" => "helpdesk widget",
        "advertising" => "advertising tag",
        "ecommerce" => "online shop platform",
        "payments" => "online payment provider",
        _ => "CDN",
    }
}

fn gap_offer_words(gap: &str) -> &'static [&'static str] {
    match gap {
        "analytics" => &["analytics", "tracking", "measurement", "ga4", "conversion tracking", "web analytics", "reporting dashboard"],
        "crm" => &["crm", "customer relationship", "sales pipeline", "lead management", "salesforce", "hubspot setup"],
        "marketing_automation" => &["email marketing", "marketing automation", "newsletter", "email campaigns", "lifecycle marketing", "lead nurturing"],
        "live_chat" => &["live chat", "chatbot", "chat widget", "conversational marketing"],
        "consent" => &["cookie consent", "cookie banner", "consent management", "gdpr", "privacy compliance", "cookie compliance"],
        "booking" => &["online booking", "booking system", "appointment booking", "scheduling", "reservations"],
        "helpdesk" => &["helpdesk", "help desk", "ticketing", "customer service software", "support desk"],
        "advertising" => &["advertising", "ppc", "paid ads", "google ads", "paid social", "paid search", "ad management"],
        "ecommerce" => &["ecommerce", "e-commerce", "online shop", "online store", "shopify", "woocommerce"],
        "payments" => &["online payments", "payment processing", "checkout", "card payments", "payment gateway"],
        "cdn" => &["cdn", "site speed", "page speed", "website performance", "core web vitals"],
        _ => &["website rebuild", "website redesign", "rebuild", "redesign", "website maintenance", "maintenance", "web development", "website support", "wordpress", "security updates", "upgrade", "migration", "replatform"],
    }
}

/// The offers a gap is relevant to: their name, problems or signal words use one of the gap's words.
pub fn offers_for_gap<'a>(gap: &str, offers: &'a [Offer]) -> Vec<&'a Offer> {
    let words: Vec<regex::Regex> = gap_offer_words(gap).iter().map(|w| regex::Regex::new(&format!("(?:^|[^a-z0-9]){}(?:$|[^a-z0-9])", regex::escape(&w.to_lowercase()))).unwrap()).collect();
    offers
        .iter()
        .filter(|o| {
            let text = std::iter::once(&o.name).chain(&o.problems).chain(&o.signals).cloned().collect::<Vec<_>>().join(" \n ").to_lowercase();
            words.iter().any(|re| re.is_match(&text))
        })
        .collect()
}

/// A tool with an outdated or end-of-life version (confidence 0.6 or more).
#[derive(Debug, Clone, PartialEq)]
pub struct Outdated {
    pub name: String,
    pub version: String,
    pub status: String,
    pub why: Option<String>,
    pub evidence: Option<String>,
    pub confidence: Option<f64>,
}

/// Gap signals for one company: a missing category or an outdated version, each only when one of the offers is for
/// it. Nothing for a site that wasn't read.
pub fn tech_gap_signals(read_at: Option<&str>, pages: Option<f64>, url: Option<&str>, groups: &[String], outdated: &[Outdated], offers: &[Offer]) -> Vec<SignalDraft> {
    let Some(read_at) = read_at.filter(|r| !r.is_empty()) else { return vec![] };
    if offers.is_empty() {
        return vec![];
    }
    let mut out = Vec::new();
    let read = super::cut(read_at, 10);
    let url = http_url(url);
    let pages_text = match pages {
        None => "the pages it read".to_string(),
        Some(n) => format!("{} page{}", jn(n), if n == 1.0 { "" } else { "s" }),
    };
    let gap_signal = |title: String, reason: String, detail: Value, strength: f64, key: String| {
        let mut s = SignalDraft::new("tool_change", title, detail);
        s.reason = Some(reason);
        s.strength = Some(strength);
        s.event_at = Some(read_at.into());
        s.source = Some("website".into());
        s.source_url = url.clone();
        s.dedupe_key = Some(key);
        s
    };
    for gap in TECH_GAPS {
        let group = tech_gap_group(gap);
        if groups.iter().any(|g| g == group) {
            continue;
        }
        let matched = offers_for_gap(gap, offers);
        if matched.is_empty() {
            continue;
        }
        let label = gap_label(gap);
        out.push(gap_signal(
            format!("{label} on their website"),
            format!("climbOS read the site on {read} and found no {} on {pages_text}", gap_thing(gap)),
            json!({ "change": "gap", "gap": gap, "group": group, "offer_ids": matched.iter().map(|o| &o.id).collect::<Vec<_>>(), "problem": format!("{label} on their website"), "problem_label": "Observed signal", "read_at": read_at, "pages": jn_opt(pages) }),
            0.4,
            format!("tech:gap:{gap}"),
        ));
    }
    let matched = offers_for_gap("outdated", offers);
    if !matched.is_empty() {
        for t in outdated {
            let eol = t.status == "eol";
            let state = if eol { "past its end of life" } else { "outdated" };
            let ev = t.evidence.as_deref().filter(|e| !e.is_empty()).map(|e| format!(" ({})", super::cut(e, 120))).unwrap_or_default();
            out.push(gap_signal(
                format!("{} {} is {state}", t.name, t.version),
                format!("climbOS read the site on {read} and found {} {}{ev}, which is {state}", t.name, t.version),
                json!({
                    "change": "gap", "gap": "outdated", "group": null, "offer_ids": matched.iter().map(|o| &o.id).collect::<Vec<_>>(),
                    "problem": format!("{} {} {}: the site may need maintenance or a rebuild", t.name, t.version, if eol { "is past its end of life" } else { "is out of date" }),
                    "problem_label": "AI-inferred problem", "read_at": read_at, "pages": jn_opt(pages), "tool": t.name, "version": t.version, "version_status": t.status,
                    "evidence": t.why.clone().or_else(|| t.evidence.clone()), "confidence": jn_opt(t.confidence),
                }),
                if eol { 0.5 } else { 0.4 },
                format!("tech:gap:outdated:{}:{}", t.name.to_lowercase(), t.version),
            ));
        }
    }
    out
}

/// Gap keys a company no longer has (it uses the group now).
pub fn closed_gaps(groups: &[String]) -> Vec<&'static str> {
    TECH_GAPS.into_iter().filter(|g| groups.iter().any(|x| x == tech_gap_group(g))).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn ruleset_version_follows_the_data_file() {
        let data: serde_json::Value = serde_json::from_str(include_str!("../../../../../../packages/leads/data/webappanalyzer/technologies.json")).unwrap();
        let commit = data["commit"].as_str().unwrap_or_default();
        assert_eq!(super::RULESET_VERSION, format!("2026-12-01:{}", &commit[..commit.len().min(12)]));
    }
}
