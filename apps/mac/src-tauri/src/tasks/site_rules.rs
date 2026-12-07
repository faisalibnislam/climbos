//! Website intent's rules, a port of packages/leads/src/site/{events,pages,signals}.ts and @climbos/leads
//! `companyDomainFromEmail`: relay events checked field by field and folded into per-visitor, day and page aggregates,
//! the page kinds, and the engagement signals an identified visitor's days mean. Parity: fixtures/site.json.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::js;

// ---------------------------------------------------------------- pages.ts

pub const PAGE_KINDS: &[&str] = &["pricing", "demo", "contact", "product", "case_study", "docs", "integrations", "security", "comparison", "careers", "webinar", "other"];

fn default_patterns() -> &'static [(&'static str, Regex)] {
    static P: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    P.get_or_init(|| {
        [
            ("demo", r"^(demo|demos|book-a-demo|book-demo|request-a-demo|request-demo|get-a-demo|schedule-a-demo|free-trial|trial)$"),
            ("contact", r"^(contact|contact-us|contact-sales|talk-to-sales|sales|quote|get-a-quote|request-a-quote|enquiry|enquiries|enquire|inquiry)$"),
            ("pricing", r"^(pricing|plans|prices|price|plans-and-pricing|cost|costs)$"),
            ("comparison", r"^(compare|comparison|comparisons|vs|alternative|alternatives)$|-vs-|-alternatives?$"),
            ("integrations", r"^(integrations?|apps|marketplace|connectors?|plugins?|partners)$"),
            ("security", r"^(security|trust|trust-center|compliance|gdpr|soc-?2|iso-?27001)$"),
            ("case_study", r"^(case-stud(y|ies)|customers|customer-stories|success-stories|testimonials|reviews)$"),
            ("webinar", r"^(webinars?|events?|workshops?|live)$"),
            ("docs", r"^(docs|documentation|help|help-center|support|guides?|api|developers?|knowledge-base|kb|faq)$"),
            ("careers", r"^(careers|jobs|join-us|work-with-us|vacancies|hiring)$"),
            ("product", r"^(products?|features?|solutions?|platform|services?|how-it-works|tour)$"),
        ]
        .into_iter()
        .map(|(k, p)| (k, Regex::new(p).expect("page pattern")))
        .collect()
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct PageRule {
    pub prefix: String,
    pub kind: String,
}

/// `String(x ?? "")` for the values a stored rule can hold.
fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// A team's rules from the database: valid ones only, at most 50.
pub fn clean_page_rules(raw: &Value) -> Vec<PageRule> {
    static PREFIX: OnceLock<Regex> = OnceLock::new();
    let re = PREFIX.get_or_init(|| Regex::new(r"^/[A-Za-z0-9._~/%-]{0,199}$").unwrap());
    let mut out = Vec::new();
    let Some(list) = raw.as_array() else { return out };
    for r in list {
        let Some(o) = r.as_object() else { continue };
        let prefix = js_string(o.get("prefix")).trim().to_string();
        let kind = o.get("kind").and_then(Value::as_str).unwrap_or("");
        if re.is_match(&prefix) && PAGE_KINDS.contains(&kind) {
            out.push(PageRule { prefix, kind: kind.into() });
        }
        if out.len() >= 50 {
            break;
        }
    }
    out
}

/// A path as climbOS keeps it: no query or fragment, no trailing slash (but "/"), at most 300 characters.
pub fn normalise_path(path: &str) -> String {
    let mut p = path.split(['?', '#']).next().unwrap_or("/").to_string();
    if !p.starts_with('/') {
        p = format!("/{p}");
    }
    static SLASHES: OnceLock<Regex> = OnceLock::new();
    p = SLASHES.get_or_init(|| Regex::new(r"/{2,}").unwrap()).replace_all(&p, "/").into_owned();
    if p.encode_utf16().count() > 1 {
        p = p.trim_end_matches('/').to_string();
    }
    let p = js::slice(&p, 300);
    if p.is_empty() {
        "/".into()
    } else {
        p
    }
}

/// The kind of page a path is: the longest matching team prefix, else the first default pattern a segment matches.
pub fn page_kind_of(path: &str, rules: &[PageRule]) -> String {
    let p = normalise_path(path).to_lowercase();
    let mut best: Option<(String, String)> = None;
    for r in rules {
        let lower = r.prefix.to_lowercase();
        let trimmed = lower.trim_end_matches('/');
        let prefix = if trimmed.is_empty() { "/".to_string() } else { trimmed.to_string() };
        let hit = prefix == "/" || p == prefix || p.starts_with(&format!("{prefix}/"));
        if hit && best.as_ref().is_none_or(|(bp, _)| prefix.encode_utf16().count() > bp.encode_utf16().count()) {
            best = Some((prefix, r.kind.clone()));
        }
    }
    if let Some((_, kind)) = best {
        return kind;
    }
    let segments: Vec<&str> = p.split('/').filter(|s| !s.is_empty()).collect();
    for (kind, pattern) in default_patterns() {
        if segments.iter().any(|s| pattern.is_match(s)) {
            return (*kind).into();
        }
    }
    "other".into()
}

// ---------------------------------------------------------------- events.ts

#[derive(Debug, Clone, PartialEq)]
pub struct RelayEvent {
    pub id: f64,
    pub at: f64,
    pub country: Option<String>,
    pub a: Option<String>,
    pub t: String,
    pub p: String,
    pub r: Option<String>,
    pub cid: Option<String>,
    pub em: Option<String>,
    pub l: Option<String>,
    pub ms: Option<f64>,
}

impl RelayEvent {
    /// As the TypeScript object (for the parity fixture).
    pub fn to_json(&self) -> Value {
        let mut o = Map::new();
        o.insert("id".into(), json!(self.id as i64));
        o.insert("at".into(), num(self.at));
        o.insert("t".into(), json!(self.t));
        o.insert("p".into(), json!(self.p));
        for (k, v) in [("a", &self.a), ("country", &self.country), ("r", &self.r), ("cid", &self.cid), ("em", &self.em), ("l", &self.l)] {
            if let Some(v) = v {
                o.insert(k.into(), json!(v));
            }
        }
        if let Some(ms) = self.ms {
            o.insert("ms".into(), num(ms));
        }
        Value::Object(o)
    }
}

/// A JavaScript number as JSON writes it (whole numbers without a fraction).
fn num(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

fn re(cell: &'static OnceLock<Regex>, p: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(p).unwrap())
}

/// A relay event checked field by field, or None. Unknown fields are dropped.
pub fn parse_relay_event(raw: &Value) -> Option<RelayEvent> {
    static VISITOR: OnceLock<Regex> = OnceLock::new();
    static CLICK_ID: OnceLock<Regex> = OnceLock::new();
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static COUNTRY: OnceLock<Regex> = OnceLock::new();
    static REFERRER: OnceLock<Regex> = OnceLock::new();
    let r = raw.as_object()?;
    let id = js::number(r.get("id"));
    let at = js::number(r.get("at"));
    if !js::is_safe_integer(id) || id <= 0.0 || !at.is_finite() || at <= 0.0 {
        return None;
    }
    let t = r.get("t").and_then(Value::as_str).filter(|t| matches!(*t, "pv" | "lv" | "fm" | "ct"))?;
    let p = r.get("p").and_then(Value::as_str).filter(|p| p.starts_with('/'))?;
    let a = r.get("a").and_then(Value::as_str).filter(|a| re(&VISITOR, r"^[a-z0-9]{16,32}$").is_match(a)).map(String::from);
    if a.is_none() && t != "pv" {
        return None;
    }
    let mut out = RelayEvent { id, at, country: None, a, t: t.into(), p: normalise_path(p), r: None, cid: None, em: None, l: None, ms: None };
    out.country = r.get("country").and_then(Value::as_str).filter(|c| re(&COUNTRY, r"^[A-Z]{2}$").is_match(c)).map(String::from);
    out.r = r.get("r").and_then(Value::as_str).filter(|c| re(&REFERRER, r"^[a-z0-9.-]{1,253}$").is_match(c)).map(String::from);
    if out.a.is_some() {
        out.cid = r.get("cid").and_then(Value::as_str).filter(|c| re(&CLICK_ID, r"^[a-f0-9]{24}$").is_match(c)).map(String::from);
    }
    if out.a.is_some() && t == "fm" {
        if let Some(em) = r.get("em").and_then(Value::as_str) {
            let em = em.trim().to_lowercase();
            if em.encode_utf16().count() <= 254 && re(&EMAIL, r#"^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,63}$"#).is_match(&em) {
                out.em = Some(em);
            }
        }
    }
    if let Some(l) = r.get("l").and_then(Value::as_str).filter(|l| !l.trim().is_empty()) {
        out.l = Some(js::slice(l.trim(), 80));
    }
    if t == "lv" {
        let ms = js::number(r.get("ms"));
        if !ms.is_finite() || ms < 0.0 {
            return None;
        }
        // Math.round rounds halves up.
        out.ms = Some((ms + 0.5).floor().min(30.0 * 60_000.0));
    }
    Some(out)
}

#[derive(Debug, Clone)]
pub struct ViewAggregate {
    pub visitor: String,
    pub day: String,
    pub path: String,
    pub page_kind: String,
    pub views: i64,
    pub seconds: i64,
    pub first_at: String,
    pub last_at: String,
}

#[derive(Debug, Clone)]
pub struct VisitorSeen {
    pub visitor: String,
    pub times: Vec<f64>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Folded {
    pub views: Vec<ViewAggregate>,
    /// relay_id, visitor, kind, path, page_kind, label, at (as the TypeScript's ActionRow).
    pub actions: Vec<Value>,
    /// visitor, by, email?, clickId?, at.
    pub identifications: Vec<Value>,
    pub visitors: Vec<VisitorSeen>,
    pub anonymous: Vec<Value>,
    pub upto: f64,
}

impl Folded {
    pub fn views_json(&self) -> Value {
        Value::Array(
            self.views
                .iter()
                .map(|v| json!({ "visitor": v.visitor, "day": v.day, "path": v.path, "page_kind": v.page_kind, "views": v.views, "seconds": v.seconds, "first_at": v.first_at, "last_at": v.last_at }))
                .collect(),
        )
    }
    pub fn to_json(&self) -> Value {
        json!({
            "views": self.views_json(),
            "actions": self.actions,
            "identifications": self.identifications,
            "visitors": self.visitors.iter().map(|v| json!({ "visitor": v.visitor, "times": v.times.iter().map(|t| num(*t)).collect::<Vec<_>>(), "country": v.country })).collect::<Vec<_>>(),
            "anonymous": self.anonymous,
            "upto": num(self.upto),
        })
    }
}

fn day_of(ms: f64) -> String {
    js::iso(ms)[..10].to_string()
}

/// Folds a batch of events (any order) into aggregates. Time on page goes to the page's views of that day.
pub fn fold_events(events: &[RelayEvent], rules: &[PageRule]) -> Folded {
    let mut sorted: Vec<&RelayEvent> = events.iter().collect();
    sorted.sort_by(|x, y| (x.at - y.at).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal).then((x.id - y.id).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)));
    let mut f = Folded::default();
    let mut views_at: HashMap<String, usize> = HashMap::new();
    let mut anon_at: HashMap<String, usize> = HashMap::new();
    let mut visitors_at: HashMap<String, usize> = HashMap::new();
    for e in sorted {
        f.upto = f.upto.max(e.id);
        let day = day_of(e.at);
        let kind = page_kind_of(&e.p, rules);
        let Some(a) = &e.a else {
            let k = format!("{day}|{kind}");
            let i = *anon_at.entry(k).or_insert_with(|| {
                f.anonymous.push(json!({ "day": day, "page_kind": kind, "views": 0 }));
                f.anonymous.len() - 1
            });
            let row = &mut f.anonymous[i];
            row["views"] = json!(row["views"].as_i64().unwrap_or(0) + 1);
            continue;
        };
        let vi = *visitors_at.entry(a.clone()).or_insert_with(|| {
            f.visitors.push(VisitorSeen { visitor: a.clone(), times: vec![], country: None });
            f.visitors.len() - 1
        });
        f.visitors[vi].times.push(e.at);
        if e.country.is_some() {
            f.visitors[vi].country = e.country.clone();
        }
        if e.t == "pv" || e.t == "lv" {
            let k = format!("{a}|{day}|{}", e.p);
            let i = *views_at.entry(k).or_insert_with(|| {
                f.views.push(ViewAggregate { visitor: a.clone(), day: day.clone(), path: e.p.clone(), page_kind: kind.clone(), views: 0, seconds: 0, first_at: js::iso(e.at), last_at: js::iso(e.at) });
                f.views.len() - 1
            });
            let row = &mut f.views[i];
            if e.t == "pv" {
                row.views += 1;
            } else {
                row.seconds += (e.ms.unwrap_or(0.0) / 1000.0 + 0.5).floor() as i64;
            }
            row.last_at = js::iso(e.at);
        }
        if e.t == "fm" || e.t == "ct" {
            if e.t == "fm" && e.em.is_none() {
                continue;
            }
            f.actions.push(json!({ "relay_id": num(e.id), "visitor": a, "kind": if e.t == "fm" { "form" } else { "cta" }, "path": e.p, "page_kind": kind, "label": e.l, "at": js::iso(e.at) }));
        }
        if let (true, Some(em)) = (e.t == "fm", &e.em) {
            f.identifications.push(json!({ "visitor": a, "by": "form", "email": em, "at": js::iso(e.at) }));
        }
        if let Some(cid) = &e.cid {
            f.identifications.push(json!({ "visitor": a, "by": "click", "clickId": cid, "at": js::iso(e.at) }));
        }
    }
    f
}

/// Sessions in a visitor's new event times: a gap of 30 minutes or more (or none before) starts one.
pub fn count_sessions(times: &[f64], last_seen: Option<f64>) -> i64 {
    let mut sorted = times.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut n = 0;
    let mut prev = last_seen;
    for t in sorted {
        if prev.is_none_or(|p| t - p >= 30.0 * 60_000.0) {
            n += 1;
        }
        prev = Some(t);
    }
    n
}

// ---------------------------------------------------------------- signals.ts

/// (signal, default band, label) in SITE_SIGNALS' order.
const SIGNALS: &[(&str, &str, &str)] = &[
    ("demo_request", "very_high", "Asked for a demo"),
    ("contact_request", "very_high", "Asked for a quote or contact"),
    ("form_submit", "high", "Filled in a form"),
    ("pricing_visit", "high", "Looked at your pricing"),
    ("comparison_visit", "high", "Read a comparison page"),
    ("integration_visit", "high", "Looked at integrations"),
    ("demo_page_visit", "high", "Opened your demo page"),
    ("repeat_visits", "high", "Came back to evaluate"),
    ("return_visit", "medium", "Returned after a month or more away"),
    ("case_study_visit", "medium", "Read case studies"),
    ("docs_visit", "medium", "Read your docs"),
    ("webinar_visit", "medium", "Looked at webinars or events"),
    ("security_visit", "medium", "Looked at security"),
    ("contact_page_visit", "medium", "Opened your contact page"),
    ("cta_click", "medium", "Clicked a call to action"),
    ("product_visit", "low", "Looked at product pages"),
    ("content_visit", "low", "Read your content"),
    ("single_visit", "very_low", "One visit to your website"),
];

const BANDS: &[&str] = &["very_high", "high", "medium", "low", "very_low", "off"];

fn band_strength(band: &str) -> f64 {
    match band {
        "very_high" => 1.0,
        "high" => 0.8,
        "medium" => 0.6,
        "low" => 0.4,
        _ => 0.2,
    }
}

pub type SiteBands = HashMap<String, String>;

/// A workspace's bands: known signals and bands only.
pub fn clean_site_bands(raw: &Value) -> SiteBands {
    let mut out = SiteBands::new();
    if let Some(o) = raw.as_object() {
        for (k, v) in o {
            if let Some(b) = v.as_str().filter(|b| BANDS.contains(b)) {
                if SIGNALS.iter().any(|(s, _, _)| s == k) {
                    out.insert(k.clone(), b.to_string());
                }
            }
        }
    }
    out
}

fn band_of(signal: &str, bands: &SiteBands) -> String {
    bands.get(signal).cloned().unwrap_or_else(|| SIGNALS.iter().find(|(s, _, _)| *s == signal).map(|(_, b, _)| b.to_string()).unwrap_or_default())
}

fn view_signal(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "pricing" => "pricing_visit",
        "comparison" => "comparison_visit",
        "integrations" => "integration_visit",
        "demo" => "demo_page_visit",
        "contact" => "contact_page_visit",
        "case_study" => "case_study_visit",
        "docs" => "docs_visit",
        "webinar" => "webinar_visit",
        "security" => "security_visit",
        _ => return None,
    })
}

/// One visitor's page views on one day and page (site_page_views); `last_at` as toISOString writes it.
#[derive(Debug, Clone)]
pub struct DayView {
    pub day: String,
    pub path: String,
    pub page_kind: String,
    pub views: i64,
    pub seconds: i64,
    pub last_at: String,
}

/// One form submit or tagged click (site_actions).
#[derive(Debug, Clone)]
pub struct Action {
    pub kind: String,
    pub path: String,
    pub page_kind: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Derived {
    pub day: String,
    pub signal: String,
    pub band: String,
    pub strength: f64,
    pub title: String,
    pub path: String,
    pub at: String,
    pub views: i64,
    pub seconds: i64,
    pub pages: Vec<(String, i64)>,
}

impl Derived {
    pub fn to_json(&self) -> Value {
        json!({
            "day": self.day, "signal": self.signal, "band": self.band, "strength": num(self.strength), "title": self.title, "path": self.path,
            "at": self.at, "views": self.views, "seconds": self.seconds,
            "pages": self.pages.iter().map(|(p, v)| json!({ "path": p, "views": v })).collect::<Vec<_>>(),
        })
    }
}

fn day_number(day: &str) -> i64 {
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp() / 86_400).unwrap_or(0)
}

fn top_path(list: &[&DayView]) -> String {
    let mut l = list.to_vec();
    l.sort_by(|a, b| b.views.cmp(&a.views).then_with(|| js::locale_compare(&a.path, &b.path)));
    l.first().map(|v| v.path.clone()).unwrap_or_else(|| "/".into())
}

/// The signals in one visitor's history, for the days asked (all days when `only` is None). At most one signal per day
/// and kind; turned-off signals are left out.
pub fn site_signals_for_visitor(views: &[DayView], actions: &[Action], bands: &SiteBands, only: Option<&HashSet<String>>) -> Vec<Derived> {
    let mut by_day: HashMap<&str, Vec<&DayView>> = HashMap::new();
    for v in views {
        if v.views <= 0 && v.seconds <= 0 {
            continue;
        }
        by_day.entry(&v.day).or_default().push(v);
    }
    let mut actions_by_day: HashMap<String, Vec<&Action>> = HashMap::new();
    for a in actions {
        actions_by_day.entry(js::slice(&a.occurred_at, 10)).or_default().push(a);
    }
    let visit_days: Vec<String> = by_day.keys().map(|d| d.to_string()).chain(actions_by_day.keys().cloned()).collect::<BTreeSet<_>>().into_iter().collect();
    let visit_numbers: Vec<i64> = visit_days.iter().map(|d| day_number(d)).collect();
    let mut out = Vec::new();
    let empty: Vec<&DayView> = vec![];
    let no_actions: Vec<&Action> = vec![];
    for (i, day) in visit_days.iter().enumerate() {
        if only.is_some_and(|o| !o.contains(day)) {
            continue;
        }
        let day_views = by_day.get(day.as_str()).unwrap_or(&empty);
        let day_actions = actions_by_day.get(day).unwrap_or(&no_actions);
        let mut found: Vec<Derived> = Vec::new();
        let total_views: i64 = day_views.iter().map(|v| v.views).sum();
        let total_seconds: i64 = day_views.iter().map(|v| v.seconds).sum();
        let last_at = day_views.iter().map(|v| v.last_at.clone()).chain(day_actions.iter().map(|a| a.occurred_at.clone())).max().unwrap_or_else(|| format!("{day}T00:00:00.000Z"));
        let add = |found: &mut Vec<Derived>, signal: &str, path: &str, at: &str, pages: &[&DayView]| {
            if found.iter().any(|d| d.signal == signal) {
                return;
            }
            let mut sorted = pages.to_vec();
            sorted.sort_by(|a, b| b.views.cmp(&a.views).then_with(|| js::locale_compare(&a.path, &b.path)));
            found.push(Derived {
                day: day.clone(),
                signal: signal.into(),
                band: "medium".into(),
                strength: 0.0,
                title: SIGNALS.iter().find(|(s, _, _)| *s == signal).map(|(_, _, l)| l.to_string()).unwrap_or_default(),
                path: path.into(),
                at: at.into(),
                views: pages.iter().map(|v| v.views).sum(),
                seconds: pages.iter().map(|v| v.seconds).sum(),
                pages: sorted.iter().take(5).map(|v| (v.path.clone(), v.views)).collect(),
            });
        };
        // Forms and tagged clicks.
        let mut acts = day_actions.clone();
        acts.sort_by(|x, y| js::locale_compare(&x.occurred_at, &y.occurred_at));
        for a in acts {
            let signal = if a.kind == "cta" {
                "cta_click"
            } else {
                match a.page_kind.as_str() {
                    "demo" => "demo_request",
                    "contact" => "contact_request",
                    _ => "form_submit",
                }
            };
            let pages: Vec<&DayView> = day_views.iter().filter(|v| v.path == a.path).copied().collect();
            add(&mut found, signal, &a.path, &a.occurred_at, &pages);
        }
        // Page kinds that mean evaluation or research (in the order the kinds first appear that day).
        let mut by_kind: Vec<(String, Vec<&DayView>)> = Vec::new();
        for v in day_views {
            match by_kind.iter_mut().find(|(k, _)| *k == v.page_kind) {
                Some((_, l)) => l.push(v),
                None => by_kind.push((v.page_kind.clone(), vec![v])),
            }
        }
        for (kind, list) in &by_kind {
            let Some(signal) = view_signal(kind) else { continue };
            let has = |s: &str| found.iter().any(|d| d.signal == s);
            if (kind == "demo" && has("demo_request")) || (kind == "contact" && has("contact_request")) {
                continue;
            }
            let mut l = list.clone();
            l.sort_by(|a, b| b.views.cmp(&a.views).then_with(|| js::locale_compare(&b.last_at, &a.last_at)));
            let at = list.iter().map(|v| v.last_at.clone()).max().unwrap_or_default();
            add(&mut found, signal, &l[0].path, &at, list);
        }
        // Coming back: three or more visit days within two weeks, or the first visit after 30 days away.
        let n = visit_numbers[i];
        let recent = visit_numbers.iter().filter(|d| **d <= n && **d > n - 14).count();
        if recent >= 3 {
            add(&mut found, "repeat_visits", &top_path(day_views), &last_at, day_views);
        }
        if i > 0 && n - visit_numbers[i - 1] >= 30 {
            add(&mut found, "return_visit", &top_path(day_views), &last_at, day_views);
        }
        if found.is_empty() {
            let general: Vec<&DayView> = day_views.iter().filter(|v| v.page_kind == "product" || v.page_kind == "other").copied().collect();
            if !general.is_empty() {
                let signal = if visit_days.len() == 1 && total_views == 1 {
                    "single_visit"
                } else if general.iter().any(|v| v.page_kind == "product") {
                    "product_visit"
                } else {
                    "content_visit"
                };
                add(&mut found, signal, &top_path(&general), &last_at, &general);
            }
        }
        for mut s in found {
            let band = band_of(&s.signal, bands);
            if band == "off" {
                continue;
            }
            s.strength = band_strength(&band);
            s.band = band;
            if s.views == 0 {
                s.views = total_views;
            }
            if s.seconds == 0 {
                s.seconds = total_seconds;
            }
            out.push(s);
        }
    }
    out
}

/// Every website signal key of one visitor starts with this.
pub fn site_signal_prefix(site_id: &str, visitor: &str) -> String {
    format!("site:{}:{visitor}:", js::slice(site_id, 8))
}

/// The dedupe key of a website signal: one per site, visitor, day and signal.
pub fn site_signal_key(site_id: &str, visitor: &str, day: &str, signal: &str) -> String {
    format!("{}{day}:{signal}", site_signal_prefix(site_id, visitor))
}

// ---------------------------------------------------------------- website-fallback.ts companyDomainFromEmail

/// The domains in a `new Set([...])` / `new Set<string>([...])` list of a TypeScript file.
fn ts_set(src: &str, name: &str) -> HashSet<String> {
    let start = src.find(name).and_then(|i| src[i..].find("([").map(|j| i + j + 2)).unwrap_or(0);
    let end = start + src[start..].find("])").unwrap_or(0);
    Regex::new(r#""([^"]+)""#).unwrap().captures_iter(&src[start..end]).map(|c| c[1].to_string()).collect()
}

fn free_mail() -> &'static HashSet<String> {
    static S: OnceLock<HashSet<String>> = OnceLock::new();
    S.get_or_init(|| ts_set(include_str!("../../../../../packages/leads/src/website-fallback.ts"), "const FREE_MAIL_DOMAINS"))
}

fn disposable() -> &'static HashSet<String> {
    static S: OnceLock<HashSet<String>> = OnceLock::new();
    S.get_or_init(|| ts_set(include_str!("../../../../../packages/leads/src/disposable-domains.ts"), "export const DISPOSABLE_DOMAINS"))
}

/// The domain of a business address, or None for a free or throwaway mailbox.
pub fn company_domain_from_email(email: &str) -> Option<String> {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static MAILHOST: OnceLock<Regex> = OnceLock::new();
    let m = re(&EMAIL, r"(?i)^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$").captures(email.trim())?;
    let lower = m[1].to_lowercase();
    let domain = lower.strip_prefix("www.").unwrap_or(&lower).to_string();
    if free_mail().contains(&domain) || re(&MAILHOST, r"^(mail|email|webmail)\.").is_match(&domain) || disposable().contains(&domain) {
        return None;
    }
    Some(domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn views_of(v: &Value) -> Vec<DayView> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| DayView {
                day: r["day"].as_str().unwrap().into(),
                path: r["path"].as_str().unwrap().into(),
                page_kind: r["page_kind"].as_str().unwrap().into(),
                views: r["views"].as_i64().unwrap(),
                seconds: r["seconds"].as_i64().unwrap(),
                last_at: r["last_at"].as_str().unwrap().into(),
            })
            .collect()
    }

    fn actions_of(v: &Value) -> Vec<Action> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| Action { kind: r["kind"].as_str().unwrap().into(), path: r["path"].as_str().unwrap().into(), page_kind: r["page_kind"].as_str().unwrap().into(), occurred_at: r["occurred_at"].as_str().unwrap().into() })
            .collect()
    }

    fn rules_json(rules: &[PageRule]) -> Value {
        Value::Array(rules.iter().map(|r| json!({ "prefix": r.prefix, "kind": r.kind })).collect())
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/site.json")).unwrap();
        let cases = |name: &str| f[name].as_array().unwrap_or_else(|| panic!("{name}")).clone();
        for c in cases("normalisePath") {
            assert_eq!(json!(normalise_path(c["in"].as_str().unwrap())), c["out"], "normalisePath {}", c["in"]);
        }
        for c in cases("pageKindOf") {
            let rules = clean_page_rules(&c["in"]["rules"]);
            assert_eq!(json!(page_kind_of(c["in"]["path"].as_str().unwrap(), &rules)), c["out"], "pageKindOf {}", c["in"]);
        }
        for c in cases("cleanPageRules") {
            assert_eq!(rules_json(&clean_page_rules(&c["in"])), c["out"], "cleanPageRules {}", c["in"]);
        }
        for c in cases("parseRelayEvent") {
            assert_eq!(parse_relay_event(&c["in"]).map(|e| e.to_json()).unwrap_or(Value::Null), c["out"], "parseRelayEvent {}", c["in"]);
        }
        for c in cases("foldEvents") {
            let events: Vec<RelayEvent> = c["in"]["events"].as_array().unwrap().iter().filter_map(parse_relay_event).collect();
            let rules = clean_page_rules(&c["in"]["rules"]);
            assert_eq!(fold_events(&events, &rules).to_json(), c["out"], "foldEvents {}", c["in"]);
        }
        for c in cases("countSessions") {
            let times: Vec<f64> = c["in"]["times"].as_array().unwrap().iter().map(|t| t.as_f64().unwrap()).collect();
            assert_eq!(json!(count_sessions(&times, c["in"]["lastSeen"].as_f64())), c["out"], "countSessions {}", c["in"]);
        }
        for c in cases("cleanSiteBands") {
            let got: Map<String, Value> = clean_site_bands(&c["in"]).into_iter().map(|(k, v)| (k, json!(v))).collect();
            assert_eq!(Value::Object(got), c["out"], "cleanSiteBands {}", c["in"]);
        }
        for c in cases("siteSignalsForVisitor") {
            let i = &c["in"];
            let only: Option<HashSet<String>> = i["only"].as_array().map(|a| a.iter().map(|d| d.as_str().unwrap().to_string()).collect());
            let got = site_signals_for_visitor(&views_of(&i["views"]), &actions_of(&i["actions"]), &clean_site_bands(&i["bands"]), only.as_ref());
            assert_eq!(Value::Array(got.iter().map(Derived::to_json).collect()), c["out"], "siteSignalsForVisitor {i}");
        }
        for c in cases("companyDomainFromEmail") {
            assert_eq!(json!(company_domain_from_email(c["in"].as_str().unwrap())), c["out"], "companyDomainFromEmail {}", c["in"]);
        }
        for c in cases("localeCompare") {
            let got = js::locale_compare(c["in"][0].as_str().unwrap(), c["in"][1].as_str().unwrap()) as i8;
            assert_eq!(json!(got), c["out"], "localeCompare {}", c["in"]);
        }
        assert!(free_mail().contains("gmail.com") && disposable().len() > 20);
    }
}

// ---------------------------------------------------------------- companies visiting the site (visitor reveal)

fn isp_mail() -> &'static HashSet<String> {
    static S: OnceLock<HashSet<String>> = OnceLock::new();
    S.get_or_init(|| ts_set(include_str!("../../../../../packages/leads/src/clean/mail-hosts.ts"), "export const ISP_MAIL_DOMAINS"))
}

/// Whether a domain is a mailbox or internet provider's (free webmail, an ISP's mail domain, a throwaway inbox): never
/// a company (the Directory's duplicate rules, packages/leads/src/clean/mail-hosts.ts).
pub fn is_mail_host_domain(domain: &str) -> bool {
    let d = domain.trim().to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d);
    free_mail().contains(d) || isp_mail().contains(d) || disposable().contains(d)
}

/// The company the relay put on a consenting visitor's event (apps/relay/src/reveal.ts, `co`), checked again here.
#[derive(Debug, Clone, PartialEq)]
pub struct VisitCompany {
    pub domain: String,
    pub name: String,
    pub kind: String,
}

/// The event's company, or None: no company, a malformed one, a webmail or internet provider, or the site's own
/// company (its own domains, subdomains included: the team's own visits).
pub fn visit_company(raw: &Value, own_domains: &[String]) -> Option<VisitCompany> {
    static DOMAIN: OnceLock<Regex> = OnceLock::new();
    let co = raw.get("co")?.as_object()?;
    raw.get("a").and_then(Value::as_str)?;
    let domain = co.get("d")?.as_str()?.trim().to_lowercase();
    let domain = domain.strip_prefix("www.").unwrap_or(&domain).to_string();
    if domain.len() > 253 || !re(&DOMAIN, r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$").is_match(&domain) {
        return None;
    }
    let name: String = co.get("n")?.as_str()?.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    if name.is_empty() || is_mail_host_domain(&domain) {
        return None;
    }
    let own = own_domains.iter().map(|d| d.trim().to_lowercase()).any(|d| !d.is_empty() && (domain == d || domain.ends_with(&format!(".{d}")) || d.ends_with(&format!(".{domain}"))));
    if own {
        return None;
    }
    let kind = co.get("k").and_then(Value::as_str).filter(|k| matches!(*k, "business" | "education" | "government" | "banking")).unwrap_or("business");
    Some(VisitCompany { domain, name, kind: kind.into() })
}

/// One company's views and visible seconds on one page and day.
#[derive(Debug, Clone, PartialEq)]
pub struct CompanyPage {
    pub domain: String,
    pub day: String,
    pub path: String,
    pub page_kind: String,
    pub views: i64,
    pub seconds: i64,
}

/// A batch's company visit summary: page views and time on page per company, day and page. Nothing about the visitor.
pub fn fold_company_pages(events: &[(RelayEvent, VisitCompany)], rules: &[PageRule]) -> Vec<CompanyPage> {
    let mut out: Vec<CompanyPage> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (e, c) in events {
        if e.t != "pv" && e.t != "lv" {
            continue;
        }
        let day = day_of(e.at);
        let k = format!("{}|{day}|{}", c.domain, e.p);
        let i = *at.entry(k).or_insert_with(|| {
            out.push(CompanyPage { domain: c.domain.clone(), day: day.clone(), path: e.p.clone(), page_kind: page_kind_of(&e.p, rules), views: 0, seconds: 0 });
            out.len() - 1
        });
        if e.t == "pv" {
            out[i].views += 1;
        } else {
            out[i].seconds += (e.ms.unwrap_or(0.0) / 1000.0 + 0.5).floor() as i64;
        }
    }
    out
}

#[cfg(test)]
mod visit_company_tests {
    use super::*;

    #[test]
    fn keeps_companies_and_drops_providers_and_the_site_itself() {
        let own = vec!["acme.test".to_string()];
        let ev = |d: &str, n: &str, k: &str| json!({ "a": "abcdefghij0123456789", "co": { "d": d, "n": n, "k": k } });
        assert_eq!(visit_company(&ev("Globex.com", "  Globex   Corp ", "business"), &own), Some(VisitCompany { domain: "globex.com".into(), name: "Globex Corp".into(), kind: "business".into() }));
        assert_eq!(visit_company(&ev("ox.ac.uk", "University of Oxford", "education"), &own).unwrap().kind, "education");
        assert_eq!(visit_company(&ev("x.com", "X", "weird"), &own).unwrap().kind, "business");
        // Webmail and internet providers are never a company.
        for d in ["gmail.com", "comcast.net", "btinternet.com", "mailinator.com"] {
            assert_eq!(visit_company(&ev(d, "Provider", "business"), &own), None, "{d}");
        }
        // The team's own visits, malformed answers, no consent id, no company.
        assert_eq!(visit_company(&ev("acme.test", "Acme", "business"), &own), None);
        assert_eq!(visit_company(&ev("eu.acme.test", "Acme EU", "business"), &own), None);
        assert_eq!(visit_company(&ev("not a domain", "X", "business"), &own), None);
        assert_eq!(visit_company(&ev("globex.com", " ", "business"), &own), None);
        assert_eq!(visit_company(&json!({ "co": { "d": "globex.com", "n": "Globex" } }), &own), None);
        assert_eq!(visit_company(&json!({ "a": "abcdefghij0123456789" }), &own), None);
    }

    #[test]
    fn folds_views_and_time_per_company_day_and_page() {
        let c = VisitCompany { domain: "globex.com".into(), name: "Globex".into(), kind: "business".into() };
        let at = 1_765_101_600_000.0; // 2025-12-07T10:00:00Z
        let ev = |id: f64, t: &str, p: &str, ms: Option<f64>| (RelayEvent { id, at: at + id, country: None, a: Some("abcdefghij0123456789".into()), t: t.into(), p: p.into(), r: None, cid: None, em: None, l: None, ms }, c.clone());
        let rows = fold_company_pages(&[ev(1.0, "pv", "/pricing", None), ev(2.0, "pv", "/pricing", None), ev(3.0, "lv", "/pricing", Some(41_600.0)), ev(4.0, "fm", "/demo", None)], &[]);
        assert_eq!(rows, vec![CompanyPage { domain: "globex.com".into(), day: "2025-12-07".into(), path: "/pricing".into(), page_kind: "pricing".into(), views: 2, seconds: 42 }]);
    }
}
