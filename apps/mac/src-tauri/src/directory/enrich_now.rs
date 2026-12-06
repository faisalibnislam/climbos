//! "Enrich" on Directory people in Find (enrich-now.ts, docs/intelligence-reference.md "Manual runs"): the job request
//! directory_enrich_now updates the Directory record itself, so the whole team sees it, and never adds anyone to
//! leads. Per person: other records of the same person fill missing fields (phone, title, LinkedIn, company; free,
//! local), the email is checked again (syntax, mail servers, then Reacher; free) unless it was checked within the
//! freshness window, and the LinkedIn profile is looked up by web search only with "Include paid lookups" (an Owner or
//! Admin), within the estimate. Findings are change rows (directory_changes, synced to the team) folded into the
//! merged records here; teammates' Macs fold them in as they arrive. The dialog says exactly what was stored
//! (docs/action-results.md): "LinkedIn saved", "Possible LinkedIn: review" or "No LinkedIn found"; every paid search
//! is kept (linkedin_review.rs) and reused within 30 days instead of paying again; an email no server would confirm
//! is "can't verify", stored with its date, never "not checked".
//!
//!   rpc climbos_directory_enrich_now { ws, person_ids?: number[] | filters + max, include_paid?, force?, dry_run? }
//!     -> { job_request_id }
//!
//! The pure part of packages/leads manual-run.ts this needs (parts, freshness, the estimate, the call allowance and
//! the sentences) is here too.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use climbos_directory::local::merged::person_key_of;

use climbos_directory::local::matching::is_mail_host;

use crate::tasks::enrich::emails::{build_email, infer_email_pattern, InferredPattern};

use super::company_names::{find_names, name_deps_if_set, weak_domains, FindOpts, NameDeps};
use super::enrich::{directory_findings, email_blocks, enrich_deps, name_of, person_emails, to_db_status, verdict_change, verdict_confidence, verdicts_at, EnrichDeps, MxCache};
use super::linkedin_review::{linked_in_states, parse_timestamp_ms, search_reusable, LinkedInSearch, LINKEDIN_SAVE_MIN, LINKEDIN_SEARCH_FIELD};
use super::merged::{ChangeInput, DirectoryModel};
use super::pg::{Pg, Row};
use super::rpc::{can_edit, is_team_admin, js_num, opt_str, register_job, require_member, route, safe_int, uuid_arg};
use super::types::{en_gb, iso_now, Caller, JobCtx, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::Router;

pub const DIRECTORY_ENRICH_NOW_KIND: &str = "directory_enrich_now";

/// Most targets one manual run takes (ticked rows, or "all matching").
pub const MANUAL_RUN_MAX: usize = 5000;
const CHUNK: usize = 200;
const DAY: f64 = 86_400_000.0;
/// worker search.ts DEFAULT_WEB_SEARCH_MONTHLY_CAP.
pub const DEFAULT_WEB_SEARCH_MONTHLY_CAP: i64 = 300;

// ------------------------------------------------------------------------------------------------ manual-run.ts

/// The parts a Directory enrich has: (key, label, done, max age in days, paid providers).
struct Part {
    key: &'static str,
    label: &'static str,
    done: &'static str,
    max_age_days: f64,
}

const PARTS: [Part; 5] = [
    Part { key: "verify", label: "Verify emails", done: "Email verified", max_age_days: 30.0 },
    Part { key: "find_email", label: "Find the email", done: "Email found", max_age_days: 0.0 },
    Part { key: "directory_keys", label: "Match other Directory records", done: "Other records matched", max_age_days: 0.0 },
    Part { key: "linkedin", label: "Find the LinkedIn profile", done: "LinkedIn searched", max_age_days: 30.0 },
    Part { key: "company", label: "Find the company name", done: "Company name found", max_age_days: 30.0 },
];

/// The least confidence a company's email pattern needs before a guess is made from it (gap G1).
const GUESS_MIN: f64 = 0.5;
/// A guess the mail server can't confirm (catch-all) is saved only when the pattern is at least this sure.
const GUESS_SAVE_UNCONFIRMED: f64 = 0.7;
/// Known addresses read per company domain for its pattern.
const PATTERN_SAMPLE: usize = 200;

/// Most company websites one manual run reads for names (the background pass does the rest).
const COMPANY_NAMES_MAX: usize = 25;

fn part(key: &str) -> &'static Part {
    PARTS.iter().find(|p| p.key == key).unwrap_or(&PARTS[0])
}

/// Paid providers (only web search here): label, unit, and the cost line's words.
const WEB_SEARCH_LABEL: &str = "Web search (Serper or DataForSEO)";

/// Whole days since `at` (0 today); None when never.
pub fn age_days(at: Option<&str>, now: f64) -> Option<i64> {
    let t = parse_timestamp_ms(at?)? as f64;
    Some(((now - t) / DAY).floor().max(0.0) as i64)
}

/// Fresh when done within the part's window, unless forced. A part with no window always runs.
pub fn is_fresh(key: &str, at: Option<&str>, now: f64, force: bool) -> bool {
    let max = part(key).max_age_days;
    if force || max <= 0.0 {
        return false;
    }
    match at.and_then(parse_timestamp_ms) {
        Some(t) => now - (t as f64) < max * DAY,
        None => false,
    }
}

fn ago_text(days: Option<i64>) -> String {
    match days {
        None => "never".into(),
        Some(0) => "today".into(),
        Some(1) => "yesterday".into(),
        Some(d) => format!("{d} days ago"),
    }
}

/// One part's outcome: { part, status, text }.
pub fn outcome(key: &str, status: &str, text: Option<&str>, days: Option<i64>) -> Value {
    let def = part(key);
    let t = match text {
        Some(t) => t.to_string(),
        None => match status {
            "fresh" => format!("{} {}, skipped", def.done, ago_text(days)),
            "paid_off" => format!("{} ({}) is paid, not included", def.label, if key == "linkedin" { WEB_SEARCH_LABEL } else { "" }),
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

/// The estimate of a run's paid web searches against what the workspace has left (manual-run.ts buildEstimate).
pub fn build_estimate(targets: usize, to_run: usize, fresh: usize, searches: i64, remaining: Option<i64>) -> Value {
    let mut rows = vec![];
    let mut not_set_up = vec![];
    if searches > 0 {
        match remaining {
            // The web search budget is known only when a key is set up.
            Some(left) => rows.push(json!({
                "provider": "web_search", "label": WEB_SEARCH_LABEL, "unit": "searches", "calls": searches, "amount": searches,
                "remaining": left, "cap": null, "source": "workspace", "fits": searches <= left,
            })),
            None => not_set_up.push(json!("web_search")),
        }
    }
    let over: Vec<String> = rows
        .iter()
        .filter(|r| r["fits"] == json!(false))
        .map(|r| format!("up to {} {} {} with {} left this month", en_gb(r["amount"].as_f64().unwrap_or(0.0)), r["label"].as_str().unwrap_or(""), r["unit"].as_str().unwrap_or(""), en_gb(r["remaining"].as_f64().unwrap_or(0.0))))
        .collect();
    let refusal = (!over.is_empty()).then(|| format!("This would need {}. Untick \"Include paid lookups\", choose fewer, or ask an Owner or Admin to raise the cap in Admin › Data sources.", over.join(", and ")));
    json!({ "targets": targets, "toRun": to_run, "fresh": fresh, "rows": rows, "notSetUp": not_set_up, "fits": refusal.is_none(), "refusal": refusal })
}

/// " · 3 emails to check (1 checked recently)" for the estimate's sentence; empty when no address is involved.
pub fn emails_line(to_check: usize, fresh: usize) -> String {
    if to_check == 0 && fresh == 0 {
        return String::new();
    }
    let n = |k: usize| format!("{} {}", en_gb(k as f64), if k == 1 { "email" } else { "emails" });
    match (to_check, fresh) {
        (0, f) => format!(" · {} checked recently", n(f)),
        (c, 0) => format!(" · {} to check", n(c)),
        (c, f) => format!(" · {} to check ({} checked recently)", n(c), en_gb(f as f64)),
    }
}

/// The verify outcome's words: one address as before ("Email checked: valid"), several with each result.
fn verify_text(results: &[&Value]) -> String {
    let word = |st: &str| match st {
        "unverified" => "can't verify".to_string(),
        "catch_all" => "catch-all".to_string(),
        _ => st.to_string(),
    };
    if let [one] = results {
        let st = one["status"].as_str().unwrap_or("");
        return match st {
            "unverified" => "Email checked: can't verify (the server won't say)".to_string(),
            "catch_all" => "Email checked: catch-all (the server accepts every address, so it can't confirm this one)".to_string(),
            _ => format!("Email checked: {st}"),
        };
    }
    format!(
        "{} emails checked: {}",
        results.len(),
        results.iter().map(|r| format!("{} {}", r["email"].as_str().unwrap_or(""), word(r["status"].as_str().unwrap_or("")))).collect::<Vec<_>>().join(", ")
    )
}

/// The most paid calls a run may make: what it estimated (manual-run.ts CallAllowance).
#[derive(Default)]
pub struct CallAllowance {
    left: BTreeMap<String, i64>,
    spent: BTreeMap<String, i64>,
}

impl CallAllowance {
    pub fn new(limits: &[(String, i64)]) -> CallAllowance {
        CallAllowance { left: limits.iter().filter(|(_, n)| *n > 0).cloned().collect(), spent: BTreeMap::new() }
    }

    pub fn take(&mut self, provider: &str) -> bool {
        let left = self.left.get(provider).copied().unwrap_or(0);
        if left < 1 {
            return false;
        }
        self.left.insert(provider.into(), left - 1);
        *self.spent.entry(provider.into()).or_default() += 1;
        true
    }

    pub fn used(&self) -> Value {
        Value::Object(self.spent.iter().filter(|(_, n)| **n > 0).map(|(k, n)| (k.clone(), json!(n))).collect())
    }
}

/// Run totals (manual-run.ts totalsOf).
pub fn totals_of(items: &[Value]) -> Value {
    let (mut updated, mut unchanged, mut all_fresh, mut failed, mut fresh_parts, mut paid_off_parts) = (0, 0, 0, 0, 0, 0);
    let mut paid: BTreeMap<String, i64> = BTreeMap::new();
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
        if let Some(p) = i["paid"].as_object() {
            for (k, v) in p {
                let n = v.as_i64().unwrap_or(0);
                if n > 0 {
                    *paid.entry(k.clone()).or_default() += n;
                }
            }
        }
    }
    json!({ "targets": items.len(), "updated": updated, "unchanged": unchanged, "allFresh": all_fresh, "failed": failed, "freshParts": fresh_parts, "paidOffParts": paid_off_parts, "paid": paid, "newSignals": 0 })
}

/// The cost line: what was paid and what it bought (counts, never prices). "Paid: 1 web search: LinkedIn saved."
pub fn paid_line(paid: &Value, bought: &[String]) -> String {
    let spent: Vec<String> = paid
        .as_object()
        .map(|o| {
            o.iter()
                .filter_map(|(k, v)| {
                    let n = v.as_i64().filter(|n| *n > 0)?;
                    let unit = if k == "web_search" { if n == 1 { "web search" } else { "web searches" } } else { k.as_str() };
                    Some(format!("{} {unit}", en_gb(n as f64)))
                })
                .collect()
        })
        .unwrap_or_default();
    if spent.is_empty() {
        return String::new();
    }
    let what = if bought.len() <= 1 {
        bought.first().cloned().unwrap_or_default()
    } else {
        let mut counts: Vec<(String, usize)> = vec![];
        for b in bought {
            match counts.iter_mut().find(|c| &c.0 == b) {
                Some(c) => c.1 += 1,
                None => counts.push((b.clone(), 1)),
            }
        }
        counts.iter().map(|(b, n)| format!("{b} ({})", en_gb(*n as f64))).collect::<Vec<_>>().join(", ")
    };
    format!("Paid: {}{}.", spent.join(", "), if what.is_empty() { String::new() } else { format!(": {what}") })
}

/// "Enrichment done: 12 updated, 30 already fresh. Paid: 1 web search: LinkedIn saved."
pub fn run_sentence(t: &Value, cancelled: bool, done: usize, paid_line: &str) -> String {
    let n = |k: &str| t[k].as_i64().unwrap_or(0);
    let mut bits = vec![];
    for (k, words) in [("updated", "updated"), ("unchanged", "with nothing new"), ("allFresh", "already fresh"), ("failed", "failed")] {
        if n(k) > 0 {
            bits.push(format!("{} {words}", en_gb(n(k) as f64)));
        }
    }
    let mut s = if cancelled { format!("Enrichment cancelled after {} {}: ", en_gb(done as f64), if done == 1 { "record" } else { "records" }) } else { "Enrichment done: ".to_string() };
    s += &if bits.is_empty() { "nothing to do.".to_string() } else { format!("{}.", bits.join(", ")) };
    if paid_line.is_empty() { s } else { format!("{s} {paid_line}") }
}

/// "3 Dec" in this Mac's time zone (toLocaleDateString("en-GB", { day: "numeric", month: "short" })).
pub fn day_month(iso: &str) -> String {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
    use chrono::Datelike;
    let Some(t) = parse_timestamp_ms(iso).and_then(chrono::DateTime::from_timestamp_millis) else { return "Invalid Date".into() };
    let d = t.with_timezone(&chrono::Local);
    format!("{} {}", d.day(), MONTHS[d.month0() as usize])
}

// ------------------------------------------------------------------------------------------------ hooks

/// The per-Mac pause manual runs wait on (worker run-gate.ts): why this computer shouldn't work now, in words for the
/// person; None when it may. Admin › Devices' controls set it (compute); none is set until that part is in Rust.
pub type RunGate = Arc<dyn Fn() -> Option<String> + Send + Sync>;
static RUN_GATE: Mutex<Option<RunGate>> = Mutex::new(None);

pub fn set_run_gate(g: Option<RunGate>) {
    *RUN_GATE.lock().unwrap_or_else(|e| e.into_inner()) = g;
}

fn run_gate_paused() -> Option<String> {
    let g = RUN_GATE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    g.and_then(|f| f())
}

/// Everyone a Find search matches, by id (search.rs matching_ids, for "all matching").
pub type MatchingIds = Arc<dyn Fn(&str, &Value, usize) -> Result<Vec<i64>, String> + Send + Sync>;

/// What a run needs besides the model (enrich-now.ts EnrichNowContext).
#[derive(Clone)]
pub struct EnrichNowDeps {
    pub enrich: EnrichDeps,
    pub matching_ids: Option<MatchingIds>,
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
    pub progress_every_ms: u64,
    /// Company names from the company's website (company_names.rs); None skips the step (no deps set: tests).
    pub names: Option<NameDeps>,
}

impl EnrichNowDeps {
    pub fn new(enrich: EnrichDeps) -> EnrichNowDeps {
        EnrichNowDeps { enrich, matching_ids: None, now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64), progress_every_ms: 500, names: name_deps_if_set() }
    }
}

// ------------------------------------------------------------------------------------------------ the RPC

/// Unique person ids (safe integers above 0), at most MANUAL_RUN_MAX.
fn ids_of(raw: Option<&Value>) -> Vec<i64> {
    let mut seen = HashSet::new();
    raw.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| safe_int(Some(v))).filter(|n| *n > 0 && seen.insert(*n)).take(MANUAL_RUN_MAX).collect())
        .unwrap_or_default()
}

/// climbos_directory_enrich_now: queues the run (a job request in the workspace) and returns its id.
pub fn enrich_now_rpc(pg: &Pg, a: &Value, caller: &Caller) -> RpcResult {
    let ws = uuid_arg(a.get("ws")).ok_or_else(|| RpcError::forbidden("Workspace not found."))?;
    require_member(pg, caller, Some(&json!(ws)))?;
    if !can_edit(pg, caller, &ws)? {
        return Err(RpcError::forbidden("You can't enrich Directory records in this workspace."));
    }
    let include_paid = a.get("include_paid") == Some(&json!(true));
    if include_paid && !is_team_admin(pg, caller)? {
        return Err(RpcError::forbidden("Only an Owner or Admin can include paid lookups. Run it with free sources, or ask one of them."));
    }
    let ids = ids_of(a.get("person_ids"));
    let filters = a.get("filters").filter(|f| f.is_object()).cloned();
    if ids.is_empty() && filters.is_none() {
        return Err(RpcError::new(400, "22023", "Pick at least one person."));
    }
    let m = js_num(a.get("max"));
    let max = (if m.is_nan() || m == 0.0 { MANUAL_RUN_MAX as f64 } else { m }).floor().clamp(1.0, MANUAL_RUN_MAX as f64) as i64;
    let mut payload = Map::new();
    if !ids.is_empty() {
        payload.insert("person_ids".into(), json!(ids));
    } else {
        payload.insert("filters".into(), filters.unwrap_or(Value::Null));
        payload.insert("max".into(), json!(max));
    }
    payload.insert("include_paid".into(), json!(include_paid));
    payload.insert("force".into(), json!(a.get("force") == Some(&json!(true))));
    payload.insert("dry_run".into(), json!(a.get("dry_run") == Some(&json!(true))));
    let payload = Value::Object(payload).to_string();
    if climbos_directory::clean::js::len16(&payload) > 60_000 {
        return Err(RpcError::new(400, "22023", "Pick fewer people, or use all matching."));
    }
    let id = pg.value(
        "insert into public.job_requests (workspace_id, kind, payload, requested_by, progress) values ($1, $2, $3::jsonb, $4, $5::jsonb) returning id",
        &[json!(ws), json!(DIRECTORY_ENRICH_NOW_KIND), json!(payload), json!(caller.sub()), json!(json!({ "stage": "Waiting to start", "history": [] }).to_string())],
        "id",
    )?;
    pg.query("select public.dispatch_job_request($1)", std::slice::from_ref(&id))?;
    Ok(json!({ "job_request_id": id }))
}

// ------------------------------------------------------------------------------------------------ the job

/// worker search.ts searchesLeft: the workspace's web searches left this month.
pub fn searches_left(pg: &Pg, ws: &str) -> Result<i64, String> {
    let r = pg
        .query(
            "select coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                        where s.key = 'web_search_monthly_cap' and jsonb_typeof(s.value) = 'number'), $2) as cap,
              (select count(*)::integer from public.web_search_usage u
                where u.workspace_id = $1 and u.created_at >= date_trunc('month', now())) as used",
            &[json!(ws), json!(DEFAULT_WEB_SEARCH_MONTHLY_CAP)],
        )
        .map_err(|e| e.message)?;
    let row = r.first();
    let cap = row.and_then(|r| r.get("cap")).and_then(Value::as_i64).unwrap_or(DEFAULT_WEB_SEARCH_MONTHLY_CAP);
    let used = row.and_then(|r| r.get("used")).and_then(Value::as_i64).unwrap_or(0);
    Ok((cap - used).max(0))
}

fn read_people(model: &DirectoryModel, ids: &[i64]) -> Result<Vec<Row>, String> {
    let c = model.connect()?;
    let mut out = vec![];
    for part in ids.chunks(1000) {
        out.extend(c.rows(
            &format!(
                "select id, email, other_emails, emails, email_status, linkedin_url, full_name, first_name, last_name, company_name, company_domain, phone, title
           from {} where id in ({}) order by id",
                model.store.visible_sql(),
                part.iter().map(i64::to_string).collect::<Vec<_>>().join(", ")
            ),
            &[],
        )?);
    }
    Ok(out)
}

struct NowProgress {
    p: Map<String, Value>,
    last: f64,
}

/// The directory_enrich_now job (enrich-now.ts task). Ok when done, cancelled or failed for good; Err to have the
/// runner try again (or when climbOS closes).
pub fn run_enrich_now(model: &DirectoryModel, deps: &EnrichNowDeps, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    let Some(rid) = uuid_arg(payload.get("request_id")) else { return Ok(()) };
    let pg = &model.pg;
    let Some(job) = pg
        .query(
            "update public.job_requests set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = $2 and status in ('queued', 'running') returning id, workspace_id, payload, requested_by",
            &[json!(rid), json!(DIRECTORY_ENRICH_NOW_KIND)],
        )
        .map_err(|e| e.message)?
        .into_iter()
        .next()
    else {
        return Ok(());
    };
    let ws = opt_str(job.get("workspace_id")).unwrap_or_default();
    let requested_by = opt_str(job.get("requested_by"));
    let now = || (deps.now)();
    let prog = Mutex::new(NowProgress { p: json!({ "stage": "Finding the people", "detail": "", "percent": 0, "history": [] }).as_object().cloned().unwrap_or_default(), last: 0.0 });
    let to = |stage: &str, detail: &str, percent: Option<f64>| {
        let mut g = prog.lock().unwrap_or_else(|e| e.into_inner());
        let prev = g.p.get("stage").and_then(Value::as_str).unwrap_or_default().to_string();
        let mut history: Vec<Value> = g.p.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
        if prev != stage && !history.iter().any(|h| h == prev.as_str()) {
            history.push(json!(prev));
        }
        g.p.insert("history".into(), json!(history));
        g.p.insert("stage".into(), json!(stage));
        g.p.insert("detail".into(), json!(detail));
        if let Some(p) = percent {
            g.p.insert("percent".into(), super::enrich::jnum(p));
        }
    };
    let save = |force: bool| {
        let snap = {
            let mut g = prog.lock().unwrap_or_else(|e| e.into_inner());
            if !force && now() - g.last < deps.progress_every_ms as f64 {
                return;
            }
            g.last = now();
            let mut p = g.p.clone();
            p.insert("at".into(), json!(iso_now()));
            Value::Object(p)
        };
        let _ = pg.query("update public.job_requests set progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", &[json!(rid), json!(snap.to_string())]);
    };
    let finish = |status: &str, result: Value, error: Option<&str>| -> Result<(), String> {
        pg.query(
            "update public.job_requests set status = $2, result = $3::jsonb, error = $4, finished_at = now(), updated_at = now() where id = $1 and status = 'running'",
            &[json!(rid), json!(status), json!(result.to_string()), json!(error)],
        )
        .map(|_| ())
        .map_err(|e| e.message)
    };

    let run = || -> Result<(), String> {
        let p = job.get("payload").cloned().unwrap_or(json!({}));
        let force = p.get("force") == Some(&json!(true));
        let role = match &requested_by {
            Some(who) => pg.value("select public.team_role_of($1) as role", &[json!(who)], "role").map_err(|e| e.message)?,
            None => Value::Null,
        };
        let may_pay = role == "owner" || role == "admin";
        let paid = p.get("include_paid") == Some(&json!(true)) && may_pay;
        let mut ids = ids_of(p.get("person_ids"));
        if ids.is_empty() {
            if let (Some(filters), Some(matching)) = (p.get("filters").filter(|f| !f.is_null()), deps.matching_ids.as_ref()) {
                let m = js_num(p.get("max"));
                let max = (if m.is_nan() || m == 0.0 { MANUAL_RUN_MAX as f64 } else { m }).min(MANUAL_RUN_MAX as f64).max(0.0) as usize;
                ids = matching(&ws, filters, max)?;
            }
        }
        if ids.is_empty() {
            return finish("failed", Value::Null, Some("None of those people are in the Directory any more."));
        }

        // What's known: the people, and when each email was last checked (change rows, any Mac).
        let mut people = read_people(model, &ids)?;
        let keys: Vec<String> = people.iter().filter_map(person_key_of).collect();
        let checked: HashMap<String, String> = pg
            .query(
                "select record_key as k, max(made_at)::text as at from public.directory_changes
              where record_key = any($1::text[]) and kind = 'finding' and field = 'email_status' and source in ('email_check', 'reacher') group by 1",
                &[json!(keys)],
            )
            .map_err(|e| e.message)?
            .into_iter()
            .filter_map(|r| Some((opt_str(r.get("k"))?, opt_str(r.get("at"))?)))
            .collect();
        // Every other address too (owner, 2026-12-03): when each was last checked, and the suppressed or erased ones,
        // which are never checked.
        let verdict_at = verdicts_at(model, &people, None)?;
        let blocks = email_blocks(model, &people)?;
        // An address's last check: its own verdict, and for the best one also the email_status finding.
        let last_check = |key: &str, best: Option<&str>, e: &str| -> Option<String> {
            let own = verdict_at.get(e).cloned();
            let best_at = if best == Some(e) { checked.get(key).cloned() } else { None };
            match (own, best_at) {
                (Some(a), Some(b)) => Some(if parse_timestamp_ms(&a) >= parse_timestamp_ms(&b) { a } else { b }),
                (a, b) => a.or(b),
            }
        };
        // Earlier LinkedIn searches (paid, any Mac) and the decisions on possible matches.
        let li = linked_in_states(pg, &keys)?;
        let svc = deps.enrich.search_now();
        let can_search = svc.as_ref().is_some_and(|s| s.available);
        let t = now();
        let mut searches = 0i64;
        let mut fresh = 0usize;
        let mut to_run = 0usize;
        let (mut emails_to_check, mut emails_fresh, mut emails_blocked) = (0usize, 0usize, 0usize);
        let mut preview: Vec<String> = vec![];
        for x in &people {
            to_run += 1;
            let key = person_key_of(x).unwrap_or_default();
            let at = checked.get(&key).map(String::as_str);
            if opt_str(x.get("email")).is_some() && is_fresh("verify", at, t, force) {
                fresh += 1;
                if people.len() == 1 {
                    preview.push(outcome("verify", "fresh", None, age_days(at, t))["text"].as_str().unwrap_or("").to_string());
                }
            }
            let best = opt_str(x.get("email")).map(|e| e.to_lowercase());
            for e in person_emails(x) {
                if blocks.skips(&e) {
                    emails_blocked += 1;
                } else if is_fresh("verify", last_check(&key, best.as_deref(), &e).as_deref(), t, force) {
                    emails_fresh += 1;
                } else {
                    emails_to_check += 1;
                }
            }
            let (first, _, _) = name_of(x);
            let has_li = opt_str(x.get("linkedin_url")).is_some_and(|l| !l.is_empty());
            let has_co = opt_str(x.get("company_name")).is_some_and(|v| !v.is_empty()) || opt_str(x.get("company_domain")).is_some_and(|v| !v.is_empty());
            if can_search && !has_li && first.is_some_and(|f| !f.is_empty()) && has_co && !search_reusable(li.get(&key).and_then(|s| s.search.as_ref()), t) {
                searches += 1;
            }
        }
        let remaining = if can_search { Some(searches_left(pg, &ws)?) } else { None };
        let mut estimate = build_estimate(people.len(), to_run, fresh, searches, remaining);
        // Every address counts: the mailbox checks this run makes (Reacher, one per address), those checked recently,
        // and those never checked (suppressed or erased).
        estimate["emails"] = json!({ "toCheck": emails_to_check, "fresh": emails_fresh, "skipped": emails_blocked });
        if p.get("dry_run") == Some(&json!(true)) {
            let n = people.len();
            return finish(
                "done",
                json!({ "dry_run": true, "kind": "enrich", "estimate": estimate, "include_paid_allowed": may_pay, "preview": preview,
                    "message": format!("{} Directory {} to update for the whole team{}.", en_gb(n as f64), if n == 1 { "record" } else { "records" }, emails_line(emails_to_check, emails_fresh)) }),
                None,
            );
        }
        if paid && estimate["fits"] != json!(true) {
            return finish("failed", Value::Null, Some(estimate["refusal"].as_str().unwrap_or("This would go over the paid budget.")));
        }
        let limits: Vec<(String, i64)> = if paid { estimate["rows"].as_array().map(|r| r.iter().map(|x| (x["provider"].as_str().unwrap_or("").to_string(), x["calls"].as_i64().unwrap_or(0))).collect()).unwrap_or_default() } else { vec![] };
        let mut allowance = CallAllowance::new(&limits);
        let search = if paid { svc.as_ref().filter(|s| s.available).map(|s| s.search.clone()) } else { None };

        let check = deps.enrich.check();
        let reacher = deps.enrich.reacher_now();
        let mx_cache = MxCache::default();
        let queue = deps.enrich.polite();
        let mut items: Vec<Value> = vec![];
        // What each paid call bought, for the cost line ("Paid: 1 web search: LinkedIn saved.").
        let mut bought: Vec<String> = vec![];
        let mut cancelled = false;
        let mut slow: [(&str, f64); 4] = [("directory", 0.0), ("mail", 0.0), ("search", 0.0), ("saving", 0.0)];
        // The findings were saved while an import held the directory: they show once it ends.
        let mut waited = false;
        let slow_text = |slow: &[(&str, f64); 4]| {
            let total: f64 = slow.iter().map(|s| s.1).sum();
            let worst = slow.iter().fold(("", 0.0), |w, s| if w.0.is_empty() || s.1 > w.1 { *s } else { w });
            if total > 2000.0 && worst.1 / total > 0.5 {
                match worst.0 {
                    "directory" => "matching other records is the slow part",
                    "mail" => "waiting on mail servers is the slow part",
                    "search" => "the web searches are the slow part",
                    _ => "saving findings is the slow part",
                }
            } else {
                ""
            }
        };
        let joined = |a: String, b: &str| if b.is_empty() { a } else { format!("{a} · {b}") };
        let total = people.len();
        // Each company domain's email pattern, worked out once per run from the Directory's known addresses (G1).
        let mut patterns: HashMap<String, Option<InferredPattern>> = HashMap::new();

        let mut i = 0;
        while i < total {
            if ctx.aborted() {
                return Err("Paused while climbOS closes; it carries on at the next launch.".into());
            }
            let state = pg.query("select cancel_requested_at is not null as c, status from public.job_requests where id = $1", &[json!(rid)]).map_err(|e| e.message)?;
            let Some(state) = state.first() else { return Ok(()) };
            if state.get("status").and_then(Value::as_str) != Some("running") {
                return Ok(());
            }
            if state.get("c") == Some(&json!(true)) {
                cancelled = true;
                break;
            }
            while let Some(why) = run_gate_paused() {
                to("Paused", &format!("{why} It carries on when resumed."), None);
                save(true);
                std::thread::sleep(std::time::Duration::from_secs(5));
            }
            let end = (i + CHUNK).min(total);
            to("Matching other records", &joined(format!("{} of {} people", items.len(), total), slow_text(&slow)), Some((items.len() as f64 / total as f64 * 90.0).round()));
            save(false);
            // 1. Other records of the same person fill missing fields (free, local).
            let s0 = now();
            let found = (|| {
                let c = model.connect()?;
                let ids: Vec<String> = people[i..end].iter().filter_map(|x| x.get("id").and_then(Value::as_i64)).map(|n| n.to_string()).collect();
                let r = c.run(&format!("create or replace temp table e_batch as select * from {} where id in ({})", model.store.visible_sql(), ids.join(", "))).and_then(|_| directory_findings(&c, model));
                let _ = c.run("drop table if exists e_batch");
                r
            })();
            slow[0].1 += now() - s0;
            let found = found?;
            let mut changes: Vec<ChangeInput> = vec![];
            let change = |key: &str, id: i64| ChangeInput { record_key: key.to_string(), person_id: Some(id), made_by: requested_by.clone(), workspace_id: Some(ws.clone()), ..Default::default() };
            for person in people[i..end].iter_mut() {
                let id = person.get("id").and_then(Value::as_i64).unwrap_or(0);
                let key = person_key_of(person).unwrap_or_default();
                let mut out: Vec<Value> = vec![];
                let mut used = Map::new();
                let mine: Vec<_> = found.iter().filter(|f| f.id == id).collect();
                for f in &mine {
                    changes.push(ChangeInput {
                        kind: "finding".into(),
                        field: Some(f.field.clone()),
                        value: Some(f.value.clone()),
                        source: "directory".into(),
                        confidence: Some(f.confidence),
                        detail: Some(json!({ "from_id": f.from, "key": f.ix })),
                        ..change(&key, id)
                    });
                    person.insert(f.field.clone(), json!(f.value));
                }
                out.push(if mine.is_empty() {
                    outcome("directory_keys", "unchanged", Some("Other records: nothing to add"), None)
                } else {
                    outcome("directory_keys", "updated", Some(&format!("From other records: {}", mine.iter().map(|f| f.field.replace('_', " ")).collect::<Vec<_>>().join(", "))), None)
                });
                // 2. Every address, checked again unless it was checked within the window (suppressed and erased ones never).
                let email = opt_str(person.get("email"));
                let best = email.as_deref().map(str::to_lowercase);
                let mut status: Option<String> = None;
                let all = person_emails(person);
                let mut results: Vec<Value> = vec![];
                let mut fresh_at: Option<String> = None;
                if all.is_empty() {
                    out.push(outcome("verify", "not_applicable", Some("No email on file"), None));
                }
                for address in &all {
                    if blocks.skips(address) {
                        results.push(json!({ "email": address, "status": null, "skipped": "suppressed" }));
                        continue;
                    }
                    let at = last_check(&key, best.as_deref(), address);
                    if is_fresh("verify", at.as_deref(), now(), force) {
                        results.push(json!({ "email": address, "status": null, "skipped": "fresh" }));
                        if fresh_at.as_deref().is_none_or(|f| at.as_deref().is_some_and(|a| parse_timestamp_ms(a) < parse_timestamp_ms(f))) {
                            fresh_at = at;
                        }
                        continue;
                    }
                    to("Checking emails", &joined(format!("{} of {} people", items.len(), total), slow_text(&slow)), None);
                    save(false);
                    let s0 = now();
                    let ch = check(address, &mx_cache);
                    slow[1].1 += now() - s0;
                    let ch = ch?;
                    let mut st = to_db_status(&ch.status);
                    let mut source = "email_check";
                    let mut verified = false;
                    if let Some(reacher) = reacher.as_ref().filter(|_| ch.status == "valid" || ch.status == "unknown") {
                        let host = ch.mx_hosts.first().cloned().unwrap_or_else(|| address.split('@').nth(1).unwrap_or("").to_string()).to_lowercase();
                        let s0 = now();
                        let r = queue.run(&host, || reacher(address));
                        slow[1].1 += now() - s0;
                        // On an error the free checks stand.
                        if let Ok(v) = r {
                            st = to_db_status(&v.status);
                            source = "reacher";
                            verified = st == "valid";
                        }
                    }
                    let confidence = verdict_confidence(&st, verified);
                    if best.as_deref() == Some(address.as_str()) {
                        changes.push(ChangeInput {
                            kind: "finding".into(),
                            field: Some("email_status".into()),
                            value: Some(st.clone()),
                            source: source.into(),
                            verified,
                            confidence: Some(confidence),
                            // result: what the check said, so "unknown" (catch-all, or the server won't say) is told apart from never checked.
                            detail: Some(json!({ "email": address, "result": if st == "unverified" { "unknown" } else { st.as_str() }, "reason": climbos_directory::clean::js::slice16(&ch.reason, 120), "mx": ch.mx, "disposable": ch.disposable, "role": ch.role })),
                            ..change(&key, id)
                        });
                        status = Some(st.clone());
                    }
                    changes.push(ChangeInput { made_by: requested_by.clone(), workspace_id: Some(ws.clone()), ..verdict_change(&key, Some(id), address, &st, source, verified, confidence) });
                    results.push(json!({ "email": address, "status": st }));
                }
                let checked_now: Vec<&Value> = results.iter().filter(|r| !r["status"].is_null()).collect();
                if checked_now.is_empty() {
                    if fresh_at.is_some() || results.iter().any(|r| r["skipped"] == json!("fresh")) {
                        out.push(outcome("verify", "fresh", None, age_days(fresh_at.as_deref(), now())));
                    } else if !all.is_empty() {
                        out.push(outcome("verify", "not_applicable", Some("Email not checked: on the suppression list"), None));
                    }
                } else {
                    out.push(outcome("verify", "updated", Some(&verify_text(&checked_now)), None));
                }
                // 2b. No email: a guess from the company's email pattern, worked out from the addresses the Directory
                //     already knows at that domain, then checked like any other address (free: no paid finder) (G1).
                if all.is_empty() {
                    let (first, last, _) = name_of(person);
                    let domain = opt_str(person.get("company_domain")).map(|d| d.trim().trim_start_matches("www.").to_lowercase()).filter(|d| d.contains('.') && !is_mail_host(d));
                    match (first.filter(|f| !f.is_empty()), domain) {
                        (Some(first), Some(domain)) => {
                            to("Finding emails", &joined(format!("{} of {} people", items.len(), total), slow_text(&slow)), None);
                            save(false);
                            let s0 = now();
                            let pattern = match patterns.get(&domain) {
                                Some(p) => p.clone(),
                                None => {
                                    let known = model.domain_emails(&domain, PATTERN_SAMPLE)?;
                                    let p = infer_email_pattern(&known, &domain, &[]).filter(|p| p.confidence >= GUESS_MIN);
                                    patterns.insert(domain.clone(), p.clone());
                                    p
                                }
                            };
                            slow[0].1 += now() - s0;
                            let guess = pattern.as_ref().and_then(|p| build_email(&p.pattern, &first, last.as_deref(), &domain));
                            match (pattern, guess) {
                                (Some(p), Some(guess)) if !blocks.skips(&guess) => {
                                    let s0 = now();
                                    let ch = check(&guess, &mx_cache);
                                    slow[1].1 += now() - s0;
                                    let ch = ch?;
                                    let mut st = to_db_status(&ch.status);
                                    let mut source = "email_check";
                                    let mut verified = false;
                                    let mut asked_reacher = false;
                                    if let Some(reacher) = reacher.as_ref().filter(|_| ch.status == "valid" || ch.status == "unknown") {
                                        let host = ch.mx_hosts.first().cloned().unwrap_or_else(|| domain.clone()).to_lowercase();
                                        let s0 = now();
                                        let r = queue.run(&host, || reacher(&guess));
                                        slow[1].1 += now() - s0;
                                        if let Ok(v) = r {
                                            st = to_db_status(&v.status);
                                            source = "reacher";
                                            verified = st == "valid";
                                            asked_reacher = true;
                                        }
                                    }
                                    let shape = format!("{}@{domain}", p.pattern);
                                    let keep = verified || (asked_reacher && st == "catch_all" && p.confidence >= GUESS_SAVE_UNCONFIRMED);
                                    if keep {
                                        let confidence = (p.confidence * if verified { 1.0 } else { 0.7 }).min(0.95);
                                        let detail = json!({ "pattern": p.pattern, "pattern_confidence": p.confidence, "examples": p.examples.iter().take(3).collect::<Vec<_>>(), "from": "directory_pattern" });
                                        changes.push(ChangeInput { kind: "finding".into(), field: Some("email".into()), value: Some(guess.clone()), source: "pattern".into(), verified, confidence: Some(confidence), detail: Some(detail), ..change(&key, id) });
                                        changes.push(ChangeInput {
                                            kind: "finding".into(),
                                            field: Some("email_status".into()),
                                            value: Some(st.clone()),
                                            source: source.into(),
                                            verified,
                                            confidence: Some(verdict_confidence(&st, verified)),
                                            detail: Some(json!({ "email": guess, "result": st, "reason": climbos_directory::clean::js::slice16(&ch.reason, 120), "mx": ch.mx })),
                                            ..change(&key, id)
                                        });
                                        changes.push(ChangeInput { made_by: requested_by.clone(), workspace_id: Some(ws.clone()), ..verdict_change(&key, Some(id), &guess, &st, source, verified, verdict_confidence(&st, verified)) });
                                        person.insert("email".into(), json!(guess));
                                        status = Some(st.clone());
                                        let how = if verified { "the mailbox exists".to_string() } else { "catch-all: the server accepts every address, so it can't confirm this one".to_string() };
                                        out.push(outcome("find_email", "updated", Some(&format!("Email found: {guess} (from the company's pattern, {shape}; {how})")), None));
                                        results.push(json!({ "email": guess, "status": st, "found": true }));
                                    } else {
                                        let why = match st.as_str() {
                                            "invalid" => format!("{guess} doesn't exist"),
                                            _ if reacher.is_none() => format!("possible email {guess} ({shape}) not saved: Reacher isn't set up to confirm it"),
                                            "catch_all" => format!("possible email {guess} not saved: the server accepts every address and the pattern isn't sure enough"),
                                            _ => format!("possible email {guess} ({shape}) not saved: the mail server couldn't confirm it"),
                                        };
                                        out.push(outcome("find_email", "unchanged", Some(&format!("No email found: {why}")), None));
                                    }
                                }
                                (Some(_), Some(guess)) => out.push(outcome("find_email", "unchanged", Some(&format!("No email found: {guess} is on the suppression list")), None)),
                                _ => out.push(outcome("find_email", "unchanged", Some(&format!("No email found: the Directory doesn't know enough addresses at {domain} to tell its pattern")), None)),
                            }
                        }
                        _ => out.push(outcome("find_email", "not_applicable", Some("No email found: no company domain to guess one from"), None)),
                    }
                }
                // 3. LinkedIn by web search: paid, only with the tick and within the estimate. A search made within
                //    the last 30 days (on any Mac) is reused instead: it was kept even when nothing was saved.
                let (first, last, full) = name_of(person);
                let has_li = opt_str(person.get("linkedin_url")).is_some_and(|l| !l.is_empty());
                let company = opt_str(person.get("company_name")).filter(|v| !v.is_empty());
                let domain = opt_str(person.get("company_domain")).filter(|v| !v.is_empty());
                if !has_li && first.as_ref().is_some_and(|f| !f.is_empty()) && (company.is_some() || domain.is_some()) && status.as_deref() != Some("invalid") {
                    let state = li.get(&key);
                    let mut found_li: Option<LinkedInSearch> = None;
                    let mut reused_at: Option<String> = None;
                    if search_reusable(state.and_then(|s| s.search.as_ref()), now()) {
                        found_li = state.and_then(|s| s.search.clone());
                        reused_at = found_li.as_ref().map(|s| s.at.clone());
                    } else if !can_search {
                        out.push(outcome("linkedin", "not_set_up", None, None));
                    } else if search.is_none() {
                        out.push(outcome("linkedin", "paid_off", None, None));
                    } else if !allowance.take("web_search") {
                        out.push(outcome("linkedin", "capped", None, None));
                    } else if let Some(search) = search.as_ref() {
                        used.insert("web_search".into(), json!(1));
                        to("Searching the web for LinkedIn profiles", &joined(format!("{} of {} people", items.len(), total), slow_text(&slow)), None);
                        save(false);
                        let s0 = now();
                        let r = super::enrich::find_linkedin_profile(&full, first.as_deref().unwrap_or(""), last.as_deref(), company.as_deref(), domain.as_deref(), search);
                        slow[2].1 += now() - s0;
                        match r {
                            Ok(m) => {
                                let f = match m {
                                    Some(m) => LinkedInSearch { url: Some(m.url), confidence: m.confidence, at: iso_now(), title: Some(m.title) },
                                    None => LinkedInSearch { url: None, confidence: 0.0, at: iso_now(), title: None },
                                };
                                // The paid answer is kept whatever happens next, so nobody pays for it again.
                                let mut detail = json!({ "paid": true });
                                if let Some(t) = &f.title {
                                    detail["title"] = json!(climbos_directory::clean::js::slice16(t, 200));
                                }
                                changes.push(ChangeInput {
                                    kind: "note".into(),
                                    field: Some(LINKEDIN_SEARCH_FIELD.into()),
                                    value: Some(f.url.clone().unwrap_or_default()),
                                    source: "web_search".into(),
                                    confidence: Some(f.confidence),
                                    detail: Some(detail),
                                    ..change(&key, id)
                                });
                                found_li = Some(f);
                            }
                            Err(e) => out.push(outcome("linkedin", "failed", Some(&format!("LinkedIn search failed: {}", climbos_directory::clean::js::slice16(&e, 160))), None)),
                        }
                    }
                    if let Some(f) = found_li {
                        let reused = reused_at.as_deref().map(|at| format!("LinkedIn search from {} reused, no new charge: ", day_month(at))).unwrap_or_default();
                        let said;
                        match f.url.as_deref() {
                            Some(url) if state.and_then(|s| s.decided.get(url)).map(String::as_str) == Some("rejected") => {
                                said = "No LinkedIn found";
                                out.push(outcome("linkedin", "unchanged", Some(&format!("{reused}No LinkedIn found (the possible match was rejected)")), None));
                            }
                            Some(url) if f.confidence >= LINKEDIN_SAVE_MIN => {
                                said = "LinkedIn saved";
                                changes.push(ChangeInput {
                                    kind: "finding".into(),
                                    field: Some("linkedin_url".into()),
                                    value: Some(url.to_string()),
                                    source: "web_search".into(),
                                    confidence: Some(f.confidence),
                                    ..change(&key, id)
                                });
                                out.push(outcome("linkedin", "updated", Some(&format!("{reused}LinkedIn saved")), None));
                            }
                            Some(_) => {
                                said = "Possible LinkedIn to review";
                                out.push(outcome("linkedin", "updated", Some(&format!("{reused}Possible LinkedIn: review")), None));
                            }
                            None => {
                                said = "No LinkedIn found";
                                out.push(outcome("linkedin", "unchanged", Some(&format!("{reused}No LinkedIn found")), None));
                            }
                        }
                        if reused_at.is_none() {
                            bought.push(said.to_string());
                        }
                    }
                }
                let label = [opt_str(person.get("full_name")), opt_str(person.get("company_name"))].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
                let label = if !label.is_empty() { label } else { email.clone().filter(|e| !e.is_empty()).unwrap_or_else(|| format!("Person {id}")) };
                // Each address's result (owner rule: nothing hidden), the best one first.
                items.push(json!({ "ref": format!("directory:{id}"), "label": label, "outcomes": out, "paid": used, "emails": results }));
            }
            // 4. Change rows (synced to the team), folded into this Mac's merged records.
            if !changes.is_empty() {
                to("Saving findings", &format!("{} {}", changes.len(), if changes.len() == 1 { "finding" } else { "findings" }), None);
                save(false);
                let s0 = now();
                let r = model.add_changes(&changes).and_then(|_| model.apply_pending_now(None)).map(|r| if r.is_none() { waited = true; });
                slow[3].1 += now() - s0;
                r?;
            }
            i = end;
        }
        // 5. Company names (free, local): each company whose name is still its domain gets one look at its home page
        //    (cached per domain), and the name shows on every person at that company and in workspace companies.
        if let (false, Some(names)) = (cancelled, deps.names.as_ref()) {
            let pairs: Vec<(Option<String>, Option<String>)> = people.iter().map(|x| (opt_str(x.get("company_name")), opt_str(x.get("company_domain")))).collect();
            let doms = weak_domains(model, &pairs)?;
            if !doms.is_empty() {
                let take: Vec<String> = doms.iter().take(COMPANY_NAMES_MAX).cloned().collect();
                to("Finding company names", &format!("Reading {} company {}", take.len(), if take.len() == 1 { "website" } else { "websites" }), Some(92.0));
                save(true);
                let found = find_names(model, names, &take, &FindOpts { made_by: requested_by.clone(), workspace_id: Some(ws.clone()), ..Default::default() })?;
                let by: HashMap<String, &super::company_names::DomainResult> = found.iter().map(|r| (r.domain.clone(), r)).collect();
                for (item, x) in items.iter_mut().zip(people.iter()) {
                    let Some(r) = opt_str(x.get("company_domain")).and_then(|d| super::company_names::clean_domain(&d)).and_then(|d| by.get(&d).copied()) else { continue };
                    let o = match r.outcome.as_str() {
                        "found" | "guess" => outcome("company", "updated", Some(&r.sentence()), None),
                        "has_name" | "mail_host" => continue,
                        "fresh" if r.name.is_some() => continue,
                        _ => outcome("company", "unchanged", Some(&r.sentence()), None),
                    };
                    if let Some(list) = item["outcomes"].as_array_mut() {
                        list.push(o);
                    }
                }
            }
        }
        let totals = totals_of(&items);
        let used = allowance.used();
        let cost = paid_line(&used, &bought);
        let mut result = json!({
            "kind": "enrich",
            "directory": true,
            "message": run_sentence(&totals, cancelled, items.len(), &cost),
            "cost": cost,
            // The records this run changed, so every view showing them reloads (docs/action-results.md).
            "touched": { "directory_person_ids": items.iter().filter_map(|x| x["ref"].as_str()?.strip_prefix("directory:")?.parse::<i64>().ok()).collect::<Vec<_>>() },
            "totals": totals,
            "estimate": if paid { estimate["rows"].clone() } else { json!([]) },
            "paid_used": used,
            "include_paid": paid,
            "items": items.iter().take(1000).cloned().collect::<Vec<_>>(),
        });
        if p.get("include_paid") == Some(&json!(true)) && !may_pay {
            result["paid_note"] = json!("Paid lookups weren't included: only an Owner or Admin can include them.");
        }
        if cancelled {
            result["cancelled"] = json!(true);
        }
        if waited {
            result["saved_note"] = json!("Saved. A Directory import is running, so the Directory shows these findings once it finishes.");
        }
        finish("done", result, None)
    };

    match run() {
        Ok(()) => Ok(()),
        Err(e) => {
            let paused = ctx.aborted();
            let fin = !paused && ctx.attempts >= ctx.max_attempts;
            let _ = pg.query(
                "update public.job_requests set status = $2, error = left($3, 1000), finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'",
                &[json!(rid), json!(if fin { "failed" } else { "queued" }), json!(e)],
            );
            if fin { Ok(()) } else { Err(e) }
        }
    }
}

/// The app's deps for a run on this Directory: enrichment's helpers and Find's "all matching".
pub fn app_deps(dir: &Arc<LocalDirectory>) -> EnrichNowDeps {
    let mut d = EnrichNowDeps::new(enrich_deps(dir));
    let dir2 = dir.clone();
    d.matching_ids = Some(Arc::new(move |ws: &str, filters: &Value, max: usize| super::search::matching_ids(&dir2, ws, filters, max).map_err(|e| e.message)));
    d
}

/// climbos_directory_enrich_now and the directory_enrich_now job (not recycled, as index.ts).
pub fn register(r: &mut Router) {
    route(r, "climbos_directory_enrich_now", |dir, a, caller| enrich_now_rpc(&dir.pg, a, caller));
    register_job(DIRECTORY_ENRICH_NOW_KIND, false, |dir, payload, ctx| run_enrich_now(&dir.model, &app_deps(dir), payload, ctx));
}
