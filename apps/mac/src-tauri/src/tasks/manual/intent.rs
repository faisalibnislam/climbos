//! intent_check_now's planner (manual-run.ts intentPlanner): per company the website, job board and tech, registers
//! and filings, public web sources and news (the intent watch's detectors on these companies), certificate and
//! hosting, mentions (paid web search); after every chunk website visits, the rescore and the AI explanation where
//! new evidence turned up.
//!
//! The intent watch (intel/intent_watch.rs) has no per-company entry point, so the detectors it has ported are run
//! here from their public readers (filings.rs, financials.rs, registers.rs) with the watch's rules (applies, the state
//! merge, signals then the check row in one transaction); the free public sources that need only the domain and name
//! (DNS, crt.sh, government awards, Hacker News) come from enrich_sources. The rest (news, feeds, wayback, github,
//! team_page, compliance) run through [`super::set_intent_detect`] once they are in Rust; until then they're left for
//! the weekly watch.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::rules::{age_days, is_fresh, outcome, part_def, Calls, MENTION_SEARCHES_PER_COMPANY};
use super::{polite_map, s, Plan, Run, Target};
use crate::db::DbError;
use crate::tasks::db::Tx;
use crate::tasks::intel::filings::{detect_director_changes, detect_npi_expansion, detect_sec_signals, valid_sec_user_agent};
use crate::tasks::intel::financials::{financial_signals, read_ch_financials, read_sec_financials, save_financials, stored_financials, ReportedFigure, CH_INFO, SEC_INFO};
use crate::tasks::intel::intent_watch::{applies, load_national_registers, load_sec_user_agent, Target as IntentTarget, DETECTORS};
use crate::tasks::intel::mentions::{company_mention_queries, company_mention_signals, Batch};
use crate::tasks::intel::registers::{abr_read, brreg_read, prh_read, recherche_read, register_changes, register_info, register_name, ChangeOpts, RegisterReading, NATIONAL_REGISTERS};
use crate::tasks::intel::search::Kind as SearchKind;
use crate::tasks::intel::signals::{insert_signals, load_intel_flags, load_intent_context, mark_checked, platform_secret, setting_on, IntentContext, SignalDraft};
use crate::tasks::intel::watch_http::SourceClient;
use crate::tasks::intel::cut;

/// Which part of the run each intent detector's result belongs to.
pub fn detector_part(d: &str) -> &'static str {
    match d {
        "sec" | "companies_house" | "npi" | "financials" | "registers" => "registers",
        "news" => "news",
        _ => "web_sources",
    }
}

/// Detectors whose new state replaces the last one whole (intent_watch.rs replace_state).
fn replace_state(d: &str) -> bool {
    matches!(d, "dns" | "feeds" | "wayback" | "crtsh" | "gov_contracts" | "github" | "hackernews" | "team_page" | "compliance" | "registers")
}

#[derive(Debug, Clone)]
struct State {
    name: String,
    website: Option<String>,
    signals_checked_at: Option<String>,
    infra_at: Option<String>,
    social_at: Option<String>,
    checks: HashMap<String, Option<String>>,
}

async fn load_state(q: &Tx, ws: &str, ids: &[String]) -> Result<HashMap<String, State>, DbError> {
    let rows = q
        .query(
            "select c.id::text as id, c.name, c.website, c.signals_checked_at::text as signals_checked_at,
         (select i.checked_at::text from public.company_infra i where i.company_id = c.id and i.workspace_id = c.workspace_id) as infra_at,
         (select k.checked_at::text from public.company_intent_checks k where k.company_id = c.id and k.detector = 'social') as social_at
       from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
            &[json!(ws), json!(ids)],
        )
        .await?;
    let checks = q.query("select company_id::text as company_id, detector, checked_at::text as checked_at from public.company_intent_checks where workspace_id = $1 and company_id = any($2::uuid[])", &[json!(ws), json!(ids)]).await?;
    let mut out: HashMap<String, State> = HashMap::new();
    for r in rows {
        out.insert(
            s(&r, "id").unwrap_or_default(),
            State { name: s(&r, "name").unwrap_or_default(), website: s(&r, "website").filter(|w| !w.is_empty()), signals_checked_at: s(&r, "signals_checked_at"), infra_at: s(&r, "infra_at"), social_at: s(&r, "social_at"), checks: HashMap::new() },
        );
    }
    for k in checks {
        if let Some(st) = s(&k, "company_id").and_then(|id| out.get_mut(&id)) {
            st.checks.insert(s(&k, "detector").unwrap_or_default(), s(&k, "checked_at"));
        }
    }
    Ok(out)
}

fn ids_of(targets: &[Target]) -> Vec<String> {
    targets.iter().filter_map(|t| t.company_id.clone()).collect()
}

pub async fn plan(q: &Tx, ws: &str, targets: &[Target], force: bool, now: f64, setup: &super::PaidSetup) -> Result<Plan, DbError> {
    let state = load_state(q, ws, &ids_of(targets)).await?;
    let mut calls = Calls::default();
    let mut fresh = 0usize;
    let mut preview: Vec<String> = Vec::new();
    for t in targets {
        let Some(st) = t.company_id.as_ref().and_then(|id| state.get(id)) else { continue };
        let news_at = st.checks.get("news").cloned().flatten();
        if setup.search && !is_fresh("news", news_at.as_deref(), now, force) {
            calls.add("web_search", 1);
        }
        if setup.search && !is_fresh("mentions", st.social_at.as_deref(), now, force) {
            calls.add("web_search", MENTION_SEARCHES_PER_COMPANY);
        }
        for (part, at) in [("site_watch", st.signals_checked_at.clone()), ("news", news_at), ("infra", st.infra_at.clone())] {
            if is_fresh(part, at.as_deref(), now, force) {
                fresh += 1;
                if targets.len() == 1 {
                    preview.push(outcome(part, "fresh", None, age_days(at.as_deref(), now))["text"].as_str().unwrap_or("").to_string());
                }
            }
        }
    }
    if targets.len() == 1 && preview.len() < 8 {
        preview.push("Then rescore; the AI explanation is rewritten only if something new turns up".into());
    }
    Ok(Plan { calls, to_run: targets.len(), fresh, preview })
}

#[derive(Default)]
struct Res {
    outcomes: Vec<Value>,
    paid: Calls,
    signals: i64,
}

#[derive(Default, Clone)]
struct Tally {
    checked: usize,
    signals: usize,
    errors: Vec<String>,
}

/// The ported detectors, set up for one chunk (intent_watch.rs's Run).
struct Detectors {
    ua: Option<String>,
    ch_key: Option<String>,
    financials_on: bool,
    registers_off: HashSet<&'static str>,
    abr_guid: Option<String>,
    sources_on: HashSet<&'static str>,
    sec: SourceClient,
    ch: SourceClient,
    registers: HashMap<&'static str, SourceClient>,
}

const DOMAIN_SOURCES: [&str; 4] = ["dns", "crtsh", "gov_contracts", "hackernews"];

impl Detectors {
    async fn load(run: &Run<'_>) -> Result<Detectors, DbError> {
        let ctx = run.ctx;
        let q = ctx.db.as_service().await?;
        let ua = load_sec_user_agent(&q, &ctx.env).await?.filter(|u| valid_sec_user_agent(u));
        let ch_key = platform_secret(&q, "companies_house", &ctx.env).await?.or_else(|| ctx.env.get("COMPANIES_HOUSE_API_KEY"));
        let financials_on = load_intel_flags(&q).await?.contains("financials");
        let (registers_off, abr_guid) = load_national_registers(&q, &ctx.env).await?;
        let mut sources_on = HashSet::new();
        for id in DOMAIN_SOURCES {
            let key = crate::tasks::enrich::task::SOURCE_SETTING.iter().find(|x| x.0 == id).map(|x| x.1).unwrap_or("");
            if setting_on(&q, key).await? {
                sources_on.insert(id);
            }
        }
        let sleep = run.deps.sleep.clone();
        let now: crate::tasks::intel::watch_http::Now = run.deps.cfg.now.clone();
        let client = |info| SourceClient::new(info, ctx.http.clone(), sleep.clone(), now.clone());
        Ok(Detectors {
            ua,
            ch_key,
            financials_on,
            registers_off,
            abr_guid,
            sources_on,
            sec: client(SEC_INFO),
            ch: client(CH_INFO),
            registers: NATIONAL_REGISTERS.iter().map(|r| (*r, client(register_info(r)))).collect(),
        })
    }

    fn handles(&self, d: &str) -> bool {
        match d {
            "sec" => self.ua.is_some(),
            "companies_house" => self.ch_key.is_some(),
            "npi" | "registers" => true,
            "financials" => (self.ua.is_some() || self.ch_key.is_some()) && self.financials_on,
            x => DOMAIN_SOURCES.contains(&x) && self.sources_on.contains(x),
        }
    }

    /// (signals, new state, financial figures) for one company.
    async fn detect(&self, run: &Run<'_>, d: &str, t: &IntentTarget) -> Result<(Vec<SignalDraft>, Option<Value>, Option<Vec<ReportedFigure>>), String> {
        let http = run.ctx.http.as_ref();
        let now = run.deps.now();
        let at = crate::tasks::js::iso(now);
        let reg_id = |k: &str| t.facts["registry_ids"]["value"][k].as_str().map(str::to_string).filter(|x| !x.is_empty());
        match d {
            "sec" => {
                let (signals, cik) = detect_sec_signals(http, &t.company(), self.ua.as_deref().unwrap_or(""), now, || async {}).await?;
                Ok((signals, Some(cik.map(|c| json!({ "cik": c })).unwrap_or(json!({}))), None))
            }
            "companies_house" => Ok((detect_director_changes(http, &reg_id("companies_house").unwrap_or_default(), self.ch_key.as_deref().unwrap_or(""), now).await?, None, None)),
            "npi" => Ok((detect_npi_expansion(http, &t.company(), &t.known_cities, now).await?, None, None)),
            "financials" => {
                let cik = t.company().cik.filter(|c| !c.is_empty());
                let mut figures = Vec::new();
                let mut state: Map<String, Value> = t.state.as_object().cloned().unwrap_or_default();
                state.insert("at".into(), json!(at));
                if let (Some(cik), Some(ua)) = (&cik, &self.ua) {
                    figures.extend(read_sec_financials(&self.sec, cik, ua, now).await.map_err(|e| e.message)?);
                    state.insert("cik".into(), json!(cik));
                }
                if let (Some(ch), Some(key)) = (reg_id("companies_house"), &self.ch_key) {
                    let r = read_ch_financials(&self.ch, &ch, key, t.state["ch_transaction"].as_str()).await.map_err(|e| e.message)?;
                    figures.extend(r.figures);
                    if let Some(l) = &r.latest {
                        state.insert("ch_transaction".into(), json!(l.transaction_id));
                    }
                    if !r.unchanged {
                        state.insert("ch_format".into(), json!(r.format));
                    }
                }
                Ok((vec![], Some(Value::Object(state)), Some(figures)))
            }
            "registers" => {
                let (reg, id) = t.register().unwrap_or(("abr", String::new()));
                if self.registers_off.contains(reg) || (reg == "abr" && self.abr_guid.is_none()) {
                    return Ok((vec![], Some(t.state.clone()), None));
                }
                let client = &self.registers[reg];
                let reading = match reg {
                    "brreg" => brreg_read(client, &id).await,
                    "recherche_entreprises" => recherche_read(client, &id).await,
                    "prh" => prh_read(client, &id).await,
                    _ => abr_read(client, &id, self.abr_guid.as_deref().unwrap_or("")).await,
                }
                .map_err(|e| e.message)?;
                let Some(reading) = reading else {
                    let mut st = t.state.as_object().cloned().unwrap_or_default();
                    st.insert("at".into(), json!(at));
                    return Ok((vec![], Some(Value::Object(st)), None));
                };
                let truthy = !matches!(t.state["reading"], Value::Null | Value::Bool(false));
                let prev = (t.state["register"].as_str() == Some(reg) && t.state["id"].as_str() == Some(id.as_str()) && truthy).then(|| RegisterReading::from_json(&t.state["reading"]));
                let signals = register_changes(prev.as_ref(), &reading, &ChangeOpts { source: reg, register: register_name(reg), register_id: &id, at: &at, brreg_roles: reg == "brreg" });
                Ok((signals, Some(json!({ "register": reg, "id": id, "reading": reading.to_json(), "at": at })), None))
            }
            _ => {
                // The free public sources that need only the domain and the name (intent-watch.ts `source`).
                if let Some(until) = t.state["retry_after"].as_str().and_then(crate::tasks::intel::date_parse) {
                    if until > now {
                        return Ok((vec![], Some(t.state.clone()), None));
                    }
                }
                let raw = t.domain.clone().or_else(|| t.website.clone()).unwrap_or_default();
                let no_scheme = raw.trim_start_matches("https://").trim_start_matches("http://");
                let domain = no_scheme.strip_prefix("www.").unwrap_or(no_scheme).split('/').next().unwrap_or("").to_string();
                let company = json!({ "name": t.name, "legalName": t.facts["legal_name"]["value"], "country": t.country.clone().map(Value::String).unwrap_or_else(|| t.facts["country"]["value"].clone()) });
                let site = crate::tasks::enrich_sources::SiteInfo { domain, company: Some(company), ..Default::default() };
                let mut enabled = Map::new();
                for id in crate::tasks::enrich_sources::company::SOURCE_IDS {
                    enabled.insert(id.into(), json!(id == d));
                }
                let prev = if t.state["failures"].is_number() && !t.state["retry_after"].is_null() {
                    let mut st = t.state.as_object().cloned().unwrap_or_default();
                    st.remove("failures");
                    st.remove("retry_after");
                    Value::Object(st)
                } else {
                    t.state.clone()
                };
                let sctx = crate::tasks::enrich_sources::SourceCtx { http: run.ctx.http.clone(), db: Some(run.ctx.db.clone()), now: run.deps.cfg.now.clone() };
                let out = crate::tasks::enrich_sources::run_company_sources(&sctx, &site, &Value::Object(enabled), &json!({ d: prev })).await;
                if let Some(e) = out["log"].as_array().and_then(|l| l.iter().find(|x| x["error"].is_string())) {
                    return Err(e["error"].as_str().unwrap_or("Failed").to_string());
                }
                let signals = out["signals"].as_array().map(|a| a.iter().map(SignalDraft::from_json).collect()).unwrap_or_default();
                Ok((signals, Some(out["states"][d].clone()).filter(|v| !v.is_null()), None))
            }
        }
    }
}

/// One company's check saved as the intent watch saves it: figures, signals, then the check row. The signals added.
async fn save_check(run: &Run<'_>, d: &str, t: &IntentTarget, intent: &IntentContext, signals: Vec<SignalDraft>, state: Option<Value>, figures: Option<Vec<ReportedFigure>>) -> Result<usize, DbError> {
    let mut q = run.ctx.db.as_service().await?;
    let mut signals = signals;
    if let Some(figures) = &figures {
        if !figures.is_empty() {
            save_financials(&q, &t.workspace_id, &t.company_id, figures).await?;
        }
        signals.extend(financial_signals(&stored_financials(&q, &t.workspace_id, &t.company_id).await?, run.deps.now()));
    }
    let added = insert_signals(&q, &t.workspace_id, Some(&t.company_id), None, &signals, &intent.off).await?.len();
    let st = if replace_state(d) {
        state.unwrap_or_else(|| t.state.clone())
    } else {
        let mut m: Map<String, Value> = t.state.as_object().cloned().unwrap_or_default();
        if let Some(Value::Object(add)) = state {
            m.extend(add);
        }
        Value::Object(m)
    };
    mark_checked(&q, &t.workspace_id, &t.company_id, d, &st, None).await?;
    q.commit().await?;
    Ok(added)
}

async fn signal_counts(run: &Run<'_>, ids: &[String]) -> HashMap<String, i64> {
    run.ctx
        .db
        .service_rows("select company_id::text as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1", &[json!(run.ws), json!(ids)])
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| (s(r, "id").unwrap_or_default(), r["n"].as_i64().unwrap_or(0)))
        .collect()
}

pub async fn run_chunk(run: &Run<'_>, targets: &[Target]) -> Vec<Value> {
    let ws = run.ws.clone();
    let ids = ids_of(targets);
    let now = run.deps.now();
    let db = run.ctx.db.clone();
    let (state, intent) = match db.as_service().await {
        Ok(q) => (load_state(&q, &ws, &ids).await.unwrap_or_default(), load_intent_context(&q, &ws).await.ok()),
        Err(_) => (HashMap::new(), None),
    };
    let Some(intent) = intent else {
        return targets.iter().map(|t| super::item(t, vec![outcome("rescore", "failed", Some("Couldn't read the workspace's settings"), None)], &Calls::default(), Some(0))).collect();
    };
    let results: Mutex<HashMap<String, Res>> = Mutex::new(ids.iter().map(|id| (id.clone(), Res::default())).collect());
    let add = |id: &str, o: Value, signals: i64| {
        if let Some(r) = results.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
            r.outcomes.push(o);
            r.signals += signals;
        }
    };
    let before = signal_counts(run, &ids).await;
    let detail = |text: String| [text, run.slow_text()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");

    // 1. Website, job board and tech changes (the weekly site watch, one company at a time).
    let key_of = |t: &Target| t.domain.clone().unwrap_or_else(|| t.r#ref.clone()).to_lowercase();
    let ctx = run.ctx;
    polite_map(targets, key_of, run.deps.concurrency, run.deps.gap_ms.unwrap_or(2_000), run.deps.sleep.clone(), || ctx.stopping(), |i: usize| {
        let t = &targets[i];
        let (state, add, detail, ws) = (&state, &add, &detail, &ws);
        async move {
            let Some(id) = t.company_id.clone() else { return };
            let Some(st) = state.get(&id) else { return };
            let Some(website) = st.website.clone() else {
                return add(&id, outcome("site_watch", "not_applicable", Some("Website, hiring and tech: no website on file"), None), 0);
            };
            if is_fresh("site_watch", st.signals_checked_at.as_deref(), now, run.force) {
                return add(&id, outcome("site_watch", "fresh", None, age_days(st.signals_checked_at.as_deref(), now)), 0);
            }
            let Some(watch) = run.deps.watch_one.clone() else {
                return add(&id, outcome("site_watch", "not_set_up", None, None), 0);
            };
            run.progress.report("Checking buying intent", Some(&detail(format!("{}: website, hiring and tech", t.label))), None);
            match run.timed("site_watch", watch(ctx.clone(), ws.clone(), id.clone(), website, t.domain.clone())).await {
                Ok(n) => add(
                    &id,
                    outcome("site_watch", if n > 0 { "updated" } else { "unchanged" }, (n > 0).then(|| format!("Website, hiring and tech: {n} new {}", if n == 1 { "signal" } else { "signals" })).as_deref(), None),
                    n as i64,
                ),
                Err(e) => add(&id, outcome("site_watch", "failed", Some(&format!("Website, hiring and tech failed: {}", cut(&e, 200))), None), 0),
            }
        }
    })
    .await;

    // 2. Registers, filings, public web sources and news: the intent watch's detectors on these companies.
    let mut tally: HashMap<String, HashMap<&'static str, Tally>> = HashMap::new();
    let mut fresh_age: HashMap<String, HashMap<&'static str, i64>> = HashMap::new();
    let detectors = Detectors::load(run).await.ok();
    let t_reg = run.deps.now();
    for d in DETECTORS {
        if ctx.stopping() {
            break;
        }
        let part = detector_part(d);
        let ours = detectors.as_ref().is_some_and(|x| x.handles(d));
        let hook = run.deps.detect.clone();
        if !ours && hook.is_none() {
            continue;
        }
        let rows = db.service_rows("select * from public.intent_check_targets($1, $2, $3::uuid[])", &[json!(d), json!(ws), json!(ids)]).await.unwrap_or_default();
        for row in rows {
            let t = IntentTarget::from_row(&row);
            let last = s(&row, "last_checked");
            if is_fresh(part, last.as_deref(), now, run.force) {
                let m = fresh_age.entry(t.company_id.clone()).or_default();
                let a = age_days(last.as_deref(), now).unwrap_or(0);
                m.insert(part, m.get(part).copied().unwrap_or(i64::MAX).min(a));
                continue;
            }
            run.progress.report("Checking buying intent", Some(&detail(format!("{}: {}", t.name, part_def(part).label.to_lowercase()))), None);
            if !applies(d, &t) {
                if let Ok(mut q) = db.as_service().await {
                    let _ = mark_checked(&q, &t.workspace_id, &t.company_id, d, &t.state, None).await;
                    let _ = q.commit().await;
                }
                continue;
            }
            let found = if ours {
                Some(detectors.as_ref().map(|x| x.detect(run, d, &t)).expect("set up").await)
            } else {
                match hook.as_ref() {
                    Some(h) => h(ctx.clone(), d.to_string(), row.clone()).await.map(|r| r.map(|(sig, st)| (sig, st, None))),
                    None => None,
                }
            };
            let Some(found) = found else { continue };
            let x = tally.entry(t.company_id.clone()).or_default().entry(part).or_default();
            x.checked += 1;
            match found {
                Ok((signals, st, figures)) => match save_check(run, d, &t, &intent, signals, st, figures).await {
                    Ok(n) => x.signals += n,
                    Err(e) => x.errors.push(cut(&e.message, 120)),
                },
                Err(message) => {
                    x.errors.push(cut(&message, 120));
                    if let Ok(mut q) = db.as_service().await {
                        let _ = mark_checked(&q, &t.workspace_id, &t.company_id, d, &t.state, Some(&message)).await;
                        let _ = q.commit().await;
                    }
                }
            }
        }
    }
    run.add_slow("registers", run.deps.now() - t_reg);
    for t in targets {
        let Some(id) = t.company_id.clone() else { continue };
        for part in ["registers", "web_sources", "news"] {
            let x = tally.get(&id).and_then(|m| m.get(part)).cloned();
            let age = fresh_age.get(&id).and_then(|m| m.get(part)).copied();
            if let Some(x) = x.filter(|x| x.checked > 0) {
                let all_failed = !x.errors.is_empty() && x.errors.len() >= x.checked;
                let text = if all_failed {
                    Some(format!("{} failed: {}", part_def(part).label, x.errors[0]))
                } else if x.signals > 0 {
                    Some(format!("{}: {} new {}", part_def(part).done, x.signals, if x.signals == 1 { "signal" } else { "signals" }))
                } else {
                    None
                };
                add(&id, outcome(part, if all_failed { "failed" } else if x.signals > 0 { "updated" } else { "unchanged" }, text.as_deref(), None), x.signals as i64);
            } else if let Some(a) = age {
                add(&id, outcome(part, "fresh", None, Some(a)), 0);
            }
        }
    }

    // 3. Certificate and hosting.
    for t in targets {
        let Some(id) = t.company_id.clone() else { continue };
        let Some(st) = state.get(&id) else { continue };
        let Some(website) = st.website.clone() else { continue };
        if is_fresh("infra", st.infra_at.as_deref(), now, run.force) {
            add(&id, outcome("infra", "fresh", None, age_days(st.infra_at.as_deref(), now)), 0);
            continue;
        }
        run.progress.report("Checking buying intent", Some(&format!("{}: certificate and hosting", t.label)), None);
        let r = run
            .timed("infra", async {
                let http = ctx.http.as_ref();
                let home = crate::tasks::intel::infra::read_home(http, &website).await.map_err(|e| e.message().to_string())?;
                let Some(home) = home else { return Ok::<i64, String>(-1) };
                let reading = crate::tasks::intel::infra::read_infra(http, &home, &run.deps.infra).await;
                let mut q = db.as_service().await.map_err(|e| e.message)?;
                let target = crate::tasks::intel::infra::InfraTarget { workspace_id: &ws, company_id: &id, domain: t.domain.as_deref(), website: &website };
                let drafts = crate::tasks::intel::infra::record_infra(&q, &target, reading).await.map_err(|e| e.message)?;
                let n = insert_signals(&q, &ws, Some(&id), None, &drafts, &intent.off).await.map_err(|e| e.message)?.len() as i64;
                q.commit().await.map_err(|e| e.message)?;
                Ok(n)
            })
            .await;
        match r {
            Ok(n) if n < 0 => add(&id, outcome("infra", "failed", Some("Certificate and hosting: the website didn't answer"), None), 0),
            Ok(n) => add(&id, outcome("infra", if n > 0 { "updated" } else { "unchanged" }, None, None), n),
            Err(e) => add(&id, outcome("infra", "failed", Some(&format!("Certificate and hosting failed: {}", cut(&e, 200))), None), 0),
        }
    }

    // 4. Mentions on Reddit and LinkedIn (web search, paid): only with the tick.
    let searches = Arc::new(AtomicI64::new(0));
    let mention = (run.paid && run.setup.search).then(|| run.metered_search(SearchKind::Web, "mentions", searches.clone()));
    for t in targets {
        let Some(id) = t.company_id.clone() else { continue };
        let Some(st) = state.get(&id) else { continue };
        if is_fresh("mentions", st.social_at.as_deref(), now, run.force) {
            add(&id, outcome("mentions", "fresh", None, age_days(st.social_at.as_deref(), now)), 0);
            continue;
        }
        if !run.setup.search {
            continue;
        }
        let Some(m) = mention.as_ref().filter(|_| run.paid) else {
            add(&id, outcome("mentions", "paid_off", None, None), 0);
            continue;
        };
        if crate::tasks::intel::len16(crate::tasks::intel::trim(&st.name)) < 3 {
            continue;
        }
        let before_n = searches.load(Ordering::SeqCst);
        let mut batches: Vec<Batch> = Vec::new();
        let mut failed: Option<String> = None;
        run.timed("mentions", async {
            for cq in company_mention_queries(&st.name, now) {
                if run.remaining("web_search") < 1 {
                    break;
                }
                let kind = if cq.kind == "news" { SearchKind::News } else { SearchKind::Web };
                match m.raw(kind, &cq.query).await {
                    Ok(results) => batches.push(Batch { use_: cq.use_.into(), query: cq.query.clone(), results }),
                    Err(e) => failed = Some(e),
                }
            }
        })
        .await;
        let used = searches.load(Ordering::SeqCst) - before_n;
        if used > 0 {
            if let Some(r) = results.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
                r.paid.add("web_search", used);
            }
        }
        if batches.is_empty() {
            add(&id, match &failed {
                Some(f) => outcome("mentions", "failed", Some(&format!("Mentions failed: {}", cut(f, 200))), None),
                None => outcome("mentions", "capped", None, None),
            }, 0);
            continue;
        }
        let signals = company_mention_signals(&st.name, &batches, now, &intent.terms);
        let saved = async {
            let mut q = db.as_service().await?;
            let added = insert_signals(&q, &ws, Some(&id), None, &signals, &intent.off).await?.len() as i64;
            mark_checked(&q, &ws, &id, "social", &json!({ "at": crate::tasks::js::iso(now), "searches": batches.len() }), failed.as_deref()).await?;
            q.commit().await?;
            Ok::<i64, DbError>(added)
        };
        let n = saved.await.unwrap_or(0);
        add(&id, outcome("mentions", if n > 0 { "updated" } else { "unchanged" }, (n > 0).then(|| format!("Mentions: {n} new")).as_deref(), None), n);
    }

    // New evidence per company: signals added during this chunk (website visits are added at the end).
    let after = signal_counts(run, &ids).await;
    let _ = db.service_rows("update public.companies set intent_checked_at = now() where workspace_id = $1 and id = any($2::uuid[])", &[json!(ws), json!(ids)]).await;
    let mut results = results.into_inner().unwrap_or_else(|e| e.into_inner());
    targets
        .iter()
        .map(|t| {
            let id = t.company_id.clone().unwrap_or_default();
            let r = results.remove(&id).unwrap_or_default();
            let fresh = (after.get(&id).copied().unwrap_or(0) - before.get(&id).copied().unwrap_or(0)).max(0);
            super::item(t, r.outcomes, &r.paid, Some(fresh))
        })
        .collect()
}

/// Website visits again from what's stored: their signals, for the given companies.
async fn refresh_visits(run: &Run<'_>, ids: &[String]) -> Result<HashMap<String, i64>, String> {
    const SITE_COLUMNS: &str = "id, workspace_id, name, site_key, domains, consent_mode, strict, page_rules, add_contacts, form_contacts_daily_max, form_contacts_day::text as form_contacts_day, form_contacts_added, form_contacts_held, banner_text, policy_url, pulled_upto, relay_synced_at, updated_at, removed_at";
    let mut q = run.ctx.db.as_service().await.map_err(|e| e.message)?;
    let sites = q.query(&format!("select {SITE_COLUMNS} from public.workspace_sites where workspace_id = $1 and removed_at is null"), &[json!(run.ws)]).await.map_err(|e| e.message)?;
    let count = "select company_id::text as id, count(*)::int as n from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) group by 1";
    let before: HashMap<String, i64> = q.query(count, &[json!(run.ws), json!(ids)]).await.map_err(|e| e.message)?.iter().map(|r| (s(r, "id").unwrap_or_default(), r["n"].as_i64().unwrap_or(0))).collect();
    for site in &sites {
        crate::tasks::site_events::refresh_site_signals(&q, site, &HashMap::new()).await.map_err(|e| e.0)?;
    }
    let after = q.query(count, &[json!(run.ws), json!(ids)]).await.map_err(|e| e.message)?;
    q.commit().await.map_err(|e| e.message)?;
    Ok(after.iter().map(|r| {
        let id = s(r, "id").unwrap_or_default();
        let n = (r["n"].as_i64().unwrap_or(0) - before.get(&id).copied().unwrap_or(0)).max(0);
        (id, n)
    }).collect())
}

/// After every chunk: website visits, the rescore and the AI explanations. A note for the run's message, or None.
pub async fn finish(run: &Run<'_>, items: &mut [Value]) -> Option<String> {
    let ws = run.ws.clone();
    let id_of = |i: &Value| s(i, "ref").unwrap_or_default().trim_start_matches("company:").to_string();
    let ids: Vec<String> = items.iter().map(id_of).collect();
    // 5. Website visits: the stored visits turned into signals again (no network).
    if let Ok(n) = run.timed("site_visits", refresh_visits(run, &ids)).await {
        for (id, added) in n {
            if let Some(it) = items.iter_mut().find(|i| id_of(i) == id) {
                it["newSignals"] = json!(it["newSignals"].as_i64().unwrap_or(0) + added);
                let o = outcome("site_visits", if added > 0 { "updated" } else { "unchanged" }, (added > 0).then(|| format!("Website visits: {added} new {}", if added == 1 { "signal" } else { "signals" })).as_deref(), None);
                push(it, o);
            }
        }
    }
    // 6. Rescore and refresh the opportunities.
    run.progress.report("Rescoring", Some(&format!("{} companies", super::rules::num(ids.len() as f64))), Some(92.0));
    let now = run.deps.now();
    let scored = run
        .timed("rescore", async {
            let scored = crate::tasks::intel::engine::refresh_scores(run.ctx, &ws, Some(&ids), false, now).await?;
            crate::tasks::intel::engine::generate_opportunities(run.ctx, &ws, &scored, now).await?;
            Ok::<(), crate::tasks::TaskError>(())
        })
        .await;
    if let Err(e) = scored {
        for it in items.iter_mut() {
            push(it, outcome("rescore", "failed", Some(&format!("Rescore failed: {}", cut(&e.0, 200))), None));
        }
        return None;
    }
    for it in items.iter_mut() {
        push(it, outcome("rescore", "unchanged", Some("Rescored"), None));
    }
    // 7. The AI explanation, rewritten only for companies with new evidence, within the weekly cap.
    let with_new: Vec<String> = items.iter().filter(|i| i["newSignals"].as_i64().unwrap_or(0) > 0).map(id_of).collect();
    for it in items.iter_mut() {
        if it["newSignals"].as_i64().unwrap_or(0) <= 0 {
            push(it, outcome("explain", "unchanged", Some("No new evidence, so the explanation stays as it was"), None));
        }
    }
    if with_new.is_empty() {
        return None;
    }
    run.progress.report("Explaining what's new", Some(&format!("{} {} new evidence", with_new.len(), if with_new.len() == 1 { "company has" } else { "companies have" })), Some(96.0));
    let _ = run
        .ctx
        .db
        .service_rows("update public.opportunities set explained_at = null where workspace_id = $1 and company_id = any($2::uuid[]) and status in ('new', 'saved', 'reviewed')", &[json!(ws), json!(with_new)])
        .await;
    let r = run.timed("explain", crate::tasks::intel::engine::explain_top(run.ctx, &ws, Some(&with_new))).await.unwrap_or_else(|_| crate::tasks::intel::engine::Explained { failed: 1, ..Default::default() });
    for id in &with_new {
        let Some(it) = items.iter_mut().find(|i| &id_of(i) == id) else { continue };
        let o = if r.cap_reached {
            outcome("explain", "capped", Some("Weekly AI limit reached: the explanation will be rewritten next week"), None)
        } else if r.ai_off {
            outcome("explain", "not_set_up", Some("AI explanations are off for this workspace"), None)
        } else if r.explained > 0 {
            outcome("explain", "updated", Some("Explanation rewritten with the new evidence"), None)
        } else if r.failed > 0 {
            outcome("explain", "failed", Some("The AI explanation failed; the daily pass tries again"), None)
        } else {
            outcome("explain", "unchanged", Some("No open opportunity to explain"), None)
        };
        push(it, o);
    }
    r.cap_reached.then(|| "The weekly AI limit for opportunity explanations is reached, so they'll be rewritten next week.".to_string())
}

fn push(it: &mut Value, o: Value) {
    if let Some(a) = it["outcomes"].as_array_mut() {
        a.push(o);
    }
}
