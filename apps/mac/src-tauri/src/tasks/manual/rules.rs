//! The pure part of manual runs (packages/leads/src/manual-run.ts): which parts a run has, when a part is still
//! fresh, the paid calls it would need, the estimate against each provider's remaining budget, the call allowance (a
//! run never makes more paid calls than it estimated), and the sentences people read.

use serde_json::{json, Map, Value};

use crate::tasks::intel::date_parse;

pub type Kind = &'static str; // "enrich" | "intent"

/// Paid providers, by who bills for them: (id, label, unit).
pub const PAID_PROVIDERS: [(&str, &str, &str); 5] = [
    ("hunter", "Hunter", "credits"),
    ("tomba", "Tomba", "credits"),
    ("snov", "Snov.io", "credits"),
    ("pdl", "People Data Labs", "credits"),
    ("web_search", "Web search (Serper or DataForSEO)", "searches"),
];

/// The email finders in waterfall order.
pub const EMAIL_FINDERS: [&str; 4] = ["hunter", "tomba", "snov", "pdl"];

pub fn provider_label(p: &str) -> &'static str {
    PAID_PROVIDERS.iter().find(|x| x.0 == p).map(|x| x.1).unwrap_or("")
}

pub fn provider_unit(p: &str) -> &'static str {
    PAID_PROVIDERS.iter().find(|x| x.0 == p).map(|x| x.2).unwrap_or("credits")
}

/// One part of a run: (key, kind, label, done, max age in days, paid providers, free).
pub struct PartDef {
    pub key: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub done: &'static str,
    pub max_age_days: f64,
    pub paid: &'static [&'static str],
    pub free: bool,
}

const fn part(key: &'static str, kind: &'static str, label: &'static str, done: &'static str, max_age_days: f64, paid: &'static [&'static str], free: bool) -> PartDef {
    PartDef { key, kind, label, done, max_age_days, paid, free }
}

pub const PARTS: [PartDef; 16] = [
    part("website", "enrich", "Read the website", "Website read", 7.0, &["web_search"], true),
    part("verify", "enrich", "Verify emails", "Email verified", 30.0, &[], true),
    part("email_find", "enrich", "Look up missing emails", "Email looked up", 30.0, &EMAIL_FINDERS, false),
    part("firmographics", "enrich", "Company profile", "Company profile checked", 90.0, &["pdl"], false),
    part("directory_keys", "enrich", "Match other Directory records", "Other records matched", 0.0, &[], true),
    part("linkedin", "enrich", "Find the LinkedIn profile", "LinkedIn searched", 30.0, &["web_search"], false),
    part("site_watch", "intent", "Website, hiring and tech changes", "Website and job board read", 3.0, &[], true),
    part("registers", "intent", "Registers and filings", "Registers read", 6.0, &[], true),
    part("web_sources", "intent", "DNS, feeds, archive and code", "Public web sources read", 6.0, &[], true),
    part("news", "intent", "News", "News read", 1.0, &["web_search"], true),
    part("infra", "intent", "Certificate and hosting", "Certificate and hosting checked", 14.0, &[], true),
    part("tenders", "intent", "Tenders", "Tenders matched", 0.0, &[], true),
    part("mentions", "intent", "Reddit and LinkedIn mentions", "Mentions searched", 7.0, &["web_search"], false),
    part("site_visits", "intent", "Website visits", "Website visits counted", 0.0, &[], true),
    part("rescore", "intent", "Rescore", "Rescored", 0.0, &[], true),
    part("explain", "intent", "Opportunity explanation (AI)", "Explanation written", 0.0, &[], true),
];

pub fn part_def(key: &str) -> &'static PartDef {
    PARTS.iter().find(|p| p.key == key).unwrap_or(&PARTS[0])
}

pub const WEB_SEARCHES_PER_COMPANY: i64 = 8;
pub const PAID_NEW_PEOPLE_PER_COMPANY: i64 = 3;
pub const MENTION_SEARCHES_PER_COMPANY: i64 = 4;
pub const MANUAL_RUN_MAX: usize = 5000;
pub const MANUAL_RUN_FOREGROUND_MAX: usize = 10;

const DAY: f64 = 86_400_000.0;

/// Whole days since `at` (0 today); None when never.
pub fn age_days(at: Option<&str>, now: f64) -> Option<i64> {
    let t = date_parse(at.filter(|a| !a.is_empty())?)?;
    Some(((now - t) / DAY).floor().max(0.0) as i64)
}

/// Fresh when done within the part's window, unless forced. A part with no window always runs.
pub fn is_fresh(key: &str, at: Option<&str>, now: f64, force: bool) -> bool {
    let max = part_def(key).max_age_days;
    if force || max <= 0.0 {
        return false;
    }
    match at.filter(|a| !a.is_empty()).and_then(date_parse) {
        Some(t) => now - t < max * DAY,
        None => false,
    }
}

pub fn ago_text(days: Option<i64>) -> String {
    match days {
        None => "never".into(),
        Some(0) => "today".into(),
        Some(1) => "yesterday".into(),
        Some(d) => format!("{d} days ago"),
    }
}

pub fn fresh_text(key: &str, days: Option<i64>) -> String {
    format!("{} {}, skipped", part_def(key).done, ago_text(days))
}

pub fn provider_list(providers: &[&str]) -> String {
    let names: Vec<&str> = providers.iter().map(|p| provider_label(p)).collect();
    if names.len() <= 1 {
        names.first().copied().unwrap_or("").to_string()
    } else {
        format!("{} and {}", names[..names.len() - 1].join(", "), names[names.len() - 1])
    }
}

pub fn paid_off_text(key: &str) -> String {
    let def = part_def(key);
    format!("{} ({}) is paid, not included", def.label, provider_list(def.paid))
}

// ---------------------------------------------------------------- waiting for the budget

/// Why a paid run should wait before its next records (docs/ux-audit-1.5.md section 4, idea 10): a provider it still
/// means to call (`wanted`, its estimate not used up yet) has nothing left this month, because the team spent it
/// elsewhere after the run started. None: carry on. The run resumes by itself where it stopped once there is budget
/// again (an Owner or Admin raises the cap, or a new month); it never spends past what its estimate allowed.
pub fn budget_wait_reason(budgets: &[ProviderBudget], wanted: &[String]) -> Option<String> {
    let out: Vec<&ProviderBudget> = wanted
        .iter()
        .filter_map(|p| budgets.iter().find(|b| &b.provider == p))
        .filter(|b| b.remaining.is_some_and(|r| r < b.per_call.max(1.0)))
        .collect();
    let first = out.first()?;
    if first.source == "workspace" {
        return Some("This workspace's web searches for this month are used up. An Owner or Admin can raise the cap in Admin › Data sources.".into());
    }
    let names: Vec<&str> = out.iter().filter(|b| b.source != "workspace").map(|b| provider_label(&b.provider)).collect();
    let list = if names.len() <= 1 { names.first().copied().unwrap_or("").to_string() } else { format!("{} and {}", names[..names.len() - 1].join(", "), names[names.len() - 1]) };
    let whose = if first.source == "team" { "The team's" } else { "This Mac's" };
    Some(format!("{whose} {list} budget for this month is used up. An Owner or Admin can raise it in Admin › Data sources."))
}

// ---------------------------------------------------------------- paid calls

/// Paid calls by provider, in the order first added (JavaScript object order).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Calls(pub Vec<(String, i64)>);

impl Calls {
    pub fn get(&self, p: &str) -> i64 {
        self.0.iter().find(|(k, _)| k == p).map(|(_, n)| *n).unwrap_or(0)
    }

    /// `addCalls(into, { [p]: n })`: only n > 0 counts.
    pub fn add(&mut self, p: &str, n: i64) {
        if n <= 0 {
            return;
        }
        match self.0.iter_mut().find(|(k, _)| k == p) {
            Some(x) => x.1 += n,
            None => self.0.push((p.to_string(), n)),
        }
    }

    pub fn add_all(&mut self, other: &Calls) {
        for (p, n) in &other.0 {
            self.add(p, *n);
        }
    }

    pub fn to_json(&self) -> Value {
        Value::Object(self.0.iter().map(|(k, n)| (k.clone(), json!(n))).collect())
    }

    pub fn from_json(v: &Value) -> Calls {
        let mut c = Calls::default();
        if let Some(o) = v.as_object() {
            for (k, n) in o {
                c.add(k, n.as_f64().unwrap_or(0.0) as i64);
            }
        }
        c
    }
}

/// What a provider has left this month and where that number comes from.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderBudget {
    pub provider: String,
    pub remaining: Option<f64>,
    pub cap: Option<f64>,
    /// team, local or workspace.
    pub source: &'static str,
    pub per_call: f64,
}

fn round2(n: f64) -> f64 {
    (n * 100.0).round() / 100.0
}

/// `n.toLocaleString("en-GB", { maximumFractionDigits: 2 })`.
pub fn num(n: f64) -> String {
    let neg = n < 0.0;
    let r = round2(n.abs());
    let int = r.trunc() as u64;
    let digits = int.to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    let frac = ((r - r.trunc()) * 100.0).round() as u64;
    if frac > 0 {
        let f = format!("{frac:02}");
        out.push('.');
        out.push_str(f.trim_end_matches('0'));
    }
    if neg && (int > 0 || frac > 0) {
        format!("-{out}")
    } else {
        out
    }
}

fn jnum(n: f64) -> Value {
    crate::tasks::intel::jn(n)
}

fn order(p: &str) -> usize {
    ["hunter", "tomba", "snov", "pdl", "web_search"].iter().position(|x| *x == p).unwrap_or(usize::MAX)
}

/// estimateRows: (rows as JSON, providers not set up).
pub fn estimate_rows(calls: &Calls, budgets: &[ProviderBudget]) -> (Vec<Value>, Vec<String>) {
    let mut rows: Vec<(usize, Value)> = Vec::new();
    let mut not_set_up = Vec::new();
    for (provider, n) in &calls.0 {
        if *n <= 0 {
            continue;
        }
        let Some(b) = budgets.iter().find(|b| &b.provider == provider) else {
            not_set_up.push(provider.clone());
            continue;
        };
        let amount = round2(*n as f64 * b.per_call);
        rows.push((
            order(provider),
            json!({
                "provider": provider, "label": provider_label(provider), "unit": provider_unit(provider), "calls": n, "amount": jnum(amount),
                "remaining": b.remaining.map(jnum), "cap": b.cap.map(jnum), "source": b.source,
                "fits": b.remaining.is_none_or(|r| amount <= r),
            }),
        ));
    }
    rows.sort_by_key(|r| r.0);
    (rows.into_iter().map(|r| r.1).collect(), not_set_up)
}

/// The refusal when any provider would go over what's left, naming each one.
pub fn refusal_text(rows: &[Value]) -> Option<String> {
    let over: Vec<String> = rows
        .iter()
        .filter(|r| r["fits"] == json!(false))
        .map(|r| format!("up to {} {} {} with {} left this month", num(r["amount"].as_f64().unwrap_or(0.0)), r["label"].as_str().unwrap_or(""), r["unit"].as_str().unwrap_or(""), num(r["remaining"].as_f64().unwrap_or(0.0))))
        .collect();
    (!over.is_empty()).then(|| format!("This would need {}. Untick \"Include paid lookups\", choose fewer, or ask an Owner or Admin to raise the cap in Admin › Data sources.", over.join(", and ")))
}

/// buildEstimate -> Estimate JSON.
pub fn build_estimate(targets: usize, to_run: usize, fresh: usize, calls: &Calls, budgets: &[ProviderBudget]) -> Value {
    let (rows, not_set_up) = estimate_rows(calls, budgets);
    let refusal = refusal_text(&rows);
    json!({ "targets": targets, "toRun": to_run, "fresh": fresh, "rows": rows, "notSetUp": not_set_up, "fits": refusal.is_none(), "refusal": refusal })
}

/// The most paid calls a run may make, by provider: what it estimated.
#[derive(Debug, Clone, Default)]
pub struct CallAllowance {
    left: Vec<(String, i64)>,
    spent: Calls,
}

impl CallAllowance {
    pub fn new(limits: &Calls) -> CallAllowance {
        CallAllowance { left: limits.0.iter().filter(|(_, n)| *n > 0).cloned().collect(), spent: Calls::default() }
    }

    pub fn take(&mut self, provider: &str, n: i64) -> bool {
        let left = self.remaining(provider);
        if left < n {
            return false;
        }
        match self.left.iter_mut().find(|(k, _)| k == provider) {
            Some(x) => x.1 = left - n,
            None => self.left.push((provider.into(), left - n)),
        }
        self.spent.add(provider, n);
        true
    }

    /// Gives back a call that didn't happen.
    pub fn give_back(&mut self, provider: &str, n: i64) {
        let s = self.spent.get(provider);
        let back = n.min(s);
        if let Some(x) = self.spent.0.iter_mut().find(|(k, _)| k == provider) {
            x.1 = s - back;
        }
        let left = self.remaining(provider) + back;
        match self.left.iter_mut().find(|(k, _)| k == provider) {
            Some(x) => x.1 = left,
            None => self.left.push((provider.into(), left)),
        }
    }

    pub fn remaining(&self, provider: &str) -> i64 {
        self.left.iter().find(|(k, _)| k == provider).map(|(_, n)| *n).unwrap_or(0)
    }

    pub fn used(&self) -> Calls {
        Calls(self.spent.0.iter().filter(|(_, n)| *n > 0).cloned().collect())
    }
}

// ---------------------------------------------------------------- results

/// One part's outcome: `{ part, status, text }`.
pub fn outcome(key: &str, status: &str, text: Option<&str>, days: Option<i64>) -> Value {
    let def = part_def(key);
    let t = match text {
        Some(t) => t.to_string(),
        None => match status {
            "fresh" => fresh_text(key, days),
            "paid_off" => paid_off_text(key),
            "capped" => format!("{}: the paid estimate is used up, skipped", def.label),
            "not_set_up" => format!("{}: not set up, skipped", def.label),
            "unchanged" => format!("{}, nothing new", def.done),
            "not_applicable" => format!("{}: doesn't apply", def.label),
            "failed" => format!("{} failed", def.label),
            _ => def.done.to_string(),
        },
    };
    json!({ "part": key, "status": status, "text": t })
}

/// totalsOf: run totals from the targets' results (`{ ref, label, outcomes, paid, newSignals? }`).
pub fn totals_of(items: &[Value]) -> Value {
    let (mut updated, mut unchanged, mut all_fresh, mut failed, mut fresh_parts, mut paid_off_parts, mut new_signals) = (0, 0, 0, 0, 0, 0, 0i64);
    let mut paid = Calls::default();
    for i in items {
        let st: Vec<&str> = i["outcomes"].as_array().map(|o| o.iter().filter_map(|x| x["status"].as_str()).collect()).unwrap_or_default();
        if st.contains(&"updated") {
            updated += 1;
        } else if st.contains(&"failed") {
            failed += 1;
        } else if !st.is_empty() && st.iter().all(|s| matches!(*s, "fresh" | "paid_off" | "not_applicable" | "not_set_up" | "capped")) {
            all_fresh += 1;
        } else {
            unchanged += 1;
        }
        fresh_parts += st.iter().filter(|s| **s == "fresh").count();
        paid_off_parts += st.iter().filter(|s| **s == "paid_off").count();
        paid.add_all(&Calls::from_json(&i["paid"]));
        new_signals += i["newSignals"].as_i64().unwrap_or(0);
    }
    json!({ "targets": items.len(), "updated": updated, "unchanged": unchanged, "allFresh": all_fresh, "failed": failed, "freshParts": fresh_parts, "paidOffParts": paid_off_parts, "paid": paid.to_json(), "newSignals": new_signals })
}

fn count_en(n: i64) -> String {
    num(n as f64)
}

fn plural(n: i64, one: &str, many: &str) -> String {
    format!("{} {}", count_en(n), if n == 1 { one } else { many })
}

fn paid_unit(p: &str, one: bool) -> &'static str {
    match (p, one) {
        ("hunter", true) => "Hunter credit",
        ("hunter", false) => "Hunter credits",
        ("tomba", true) => "Tomba credit",
        ("tomba", false) => "Tomba credits",
        ("snov", true) => "Snov.io credit",
        ("snov", false) => "Snov.io credits",
        ("pdl", true) => "People Data Labs credit",
        ("pdl", false) => "People Data Labs credits",
        (_, true) => "web search",
        _ => "web searches",
    }
}

/// paidLine: "Paid: 1 web search: LinkedIn saved." (counts and units, never money).
pub fn paid_line(paid: &Calls, bought: &[String]) -> String {
    let spent: Vec<String> = paid.0.iter().filter(|(_, n)| *n > 0).map(|(p, n)| format!("{} {}", count_en(*n), paid_unit(p, *n == 1))).collect();
    if spent.is_empty() {
        return String::new();
    }
    let what = if bought.len() <= 1 {
        bought.first().cloned().unwrap_or_default()
    } else {
        let mut counts: Vec<(String, i64)> = Vec::new();
        for b in bought {
            match counts.iter_mut().find(|c| &c.0 == b) {
                Some(c) => c.1 += 1,
                None => counts.push((b.clone(), 1)),
            }
        }
        counts.iter().map(|(b, n)| format!("{b} ({})", count_en(*n))).collect::<Vec<_>>().join(", ")
    };
    format!("Paid: {}{}.", spent.join(", "), if what.is_empty() { String::new() } else { format!(": {what}") })
}

/// runSentence: "Enrichment done: 12 updated, 30 already fresh. Paid: 8 Hunter credits."
pub fn run_sentence(kind: &str, t: &Value, cancelled: bool, done: Option<usize>, paid_line_text: Option<&str>) -> String {
    let n = |k: &str| t[k].as_i64().unwrap_or(0);
    let mut bits = vec![];
    for (k, words) in [("updated", "updated"), ("unchanged", "with nothing new"), ("allFresh", "already fresh"), ("failed", "failed")] {
        if n(k) > 0 {
            bits.push(format!("{} {words}", count_en(n(k))));
        }
    }
    let what = if kind == "enrich" { "Enrichment" } else { "Intent check" };
    let mut s = if cancelled { format!("{what} cancelled after {}: ", plural(done.map(|d| d as i64).unwrap_or(n("targets")), "record", "records")) } else { format!("{what} done: ") };
    s += &if bits.is_empty() { "nothing to do.".to_string() } else { format!("{}.", bits.join(", ")) };
    if kind == "intent" && n("newSignals") > 0 {
        s += &format!(" {}.", plural(n("newSignals"), "new signal", "new signals"));
    }
    if let Some(pl) = paid_line_text {
        return if pl.is_empty() { s } else { format!("{s} {pl}") };
    }
    let paid = Calls::from_json(&t["paid"]);
    let parts: Vec<String> = paid
        .0
        .iter()
        .filter(|(_, n)| *n > 0)
        .map(|(p, n)| {
            let unit = provider_unit(p);
            format!("{} {} {}", num(*n as f64), provider_label(p), if *n == 1 { unit.strip_suffix('s').unwrap_or(unit) } else { unit })
        })
        .collect();
    if !parts.is_empty() {
        s += &format!(" Paid: {}.", parts.join(", "));
    }
    s
}

/// The worker's estimateSentence (manual-run.ts).
pub fn estimate_sentence(kind: &str, e: &Value) -> String {
    let what = if kind == "enrich" { "enrich" } else { "check" };
    let n = |k: &str| e[k].as_i64().unwrap_or(0);
    if n("toRun") == 0 {
        return format!("Everything is fresh: nothing to {what}. Tick \"Force everything\" to run it anyway.");
    }
    let fresh = n("fresh");
    format!("{} of {} to {what}{}.", count_en(n("toRun")), count_en(n("targets")), if fresh > 0 { format!(", {} {}", count_en(fresh), if fresh == 1 { "part" } else { "parts" }) + " still fresh" } else { String::new() })
}

// ---------------------------------------------------------------- the payload

/// Targets of a manual run.
#[derive(Debug, Clone, PartialEq)]
pub enum Targets {
    Companies(Vec<String>),
    Contacts(Vec<String>),
    Filter(Value),
    List(String),
    Opportunities(Value),
}

impl Targets {
    /// The workspace page a run on these targets started from (for notifications).
    pub fn page(&self) -> &'static str {
        match self {
            Targets::Contacts(_) => "leads/contacts",
            Targets::List(_) => "leads/lists",
            Targets::Opportunities(_) => "leads/opportunities",
            Targets::Companies(_) | Targets::Filter(_) => "leads/companies",
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Targets::Companies(v) => json!({ "company_ids": v }),
            Targets::Contacts(v) => json!({ "contact_ids": v }),
            Targets::Filter(f) => json!({ "filter": f }),
            Targets::List(l) => json!({ "list_id": l }),
            Targets::Opportunities(f) => json!({ "opportunity_filter": f }),
        }
    }
}

fn is_uuid(s: &str) -> bool {
    crate::tasks::request::is_uuid(&json!(s))
}

/// Ids from a payload, unique and valid, at most `max`.
pub fn uuids(raw: &Value, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in raw.as_array().into_iter().flatten() {
        if let Some(s) = v.as_str().filter(|s| is_uuid(s)) {
            if !out.iter().any(|x| x == s) {
                out.push(s.to_string());
            }
        }
    }
    out.truncate(max);
    out
}

/// What readManualPayload reads: targets, (include_paid, force) and dry_run.
#[derive(Debug, Clone, PartialEq)]
pub struct ManualPayload {
    pub targets: Targets,
    pub include_paid: bool,
    pub force: bool,
    pub dry_run: bool,
}

impl ManualPayload {
    pub fn to_json(&self) -> Value {
        json!({ "targets": self.targets.to_json(), "options": { "include_paid": self.include_paid, "force": self.force }, "dryRun": self.dry_run })
    }
}

pub fn read_manual_payload(p: &Value) -> Option<ManualPayload> {
    let include_paid = p["include_paid"] == json!(true);
    let force = p["force"] == json!(true);
    let dry_run = p["dry_run"] == json!(true);
    let with = |targets| Some(ManualPayload { targets, include_paid, force, dry_run });
    let companies = uuids(&p["company_ids"], MANUAL_RUN_MAX);
    if !companies.is_empty() {
        return with(Targets::Companies(companies));
    }
    let contacts = uuids(&p["contact_ids"], MANUAL_RUN_MAX);
    if !contacts.is_empty() {
        return with(Targets::Contacts(contacts));
    }
    if let Some(l) = p["list_id"].as_str().filter(|l| is_uuid(l)) {
        return with(Targets::List(l.to_string()));
    }
    if p["filter"].is_object() {
        return with(Targets::Filter(p["filter"].clone()));
    }
    if p["opportunity_filter"].is_object() {
        return with(Targets::Opportunities(p["opportunity_filter"].clone()));
    }
    None
}

/// Values of a JSON object as a map (helper for outcomes' "paid").
pub fn obj(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}
