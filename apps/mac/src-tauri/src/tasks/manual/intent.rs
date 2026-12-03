//! intent_check_now's planner (manual-run.ts intentPlanner): per company the website, job board and tech, registers
//! and filings, public web sources and news (the intent watch's detectors on these companies), certificate and
//! hosting, mentions (paid web search); after every chunk website visits, the rescore and the AI explanation where
//! new evidence turned up.
//!
//! Step 2 is the intent watch itself (intel/intent_watch.rs `run_watch`, as manual-run.ts calls makeIntentWatch):
//! every detector on these companies, paced per source, crt.sh's per-company weekly back-off, news through the
//! run's allowance (GDELT without the paid tick), with this run's companies instead of the week's due ones.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::rules::{age_days, is_fresh, outcome, part_def, CallAllowance, Calls, MENTION_SEARCHES_PER_COMPANY};
use super::{polite_map, s, Plan, Run, Target};
use crate::db::DbError;
use crate::tasks::db::Tx;
use crate::tasks::intel::intent_news::NewsAllowance;
use crate::tasks::intel::intent_watch::{run_watch, Checked, Deps as WatchDeps, OnCheckedFn, ReportFn, TargetsFn, Target as IntentTarget, WatchOpts};
use crate::tasks::intel::watch_task::WatchTarget;
use crate::tasks::intel::mentions::{company_mention_queries, company_mention_signals, Batch};
use crate::tasks::intel::search::Kind as SearchKind;
use crate::tasks::intel::signals::{insert_signals, load_intent_context, mark_checked};
use crate::tasks::intel::cut;

/// The manual run's time budget for the intent watch (manual-run.ts timeBudgetMs).
const WATCH_BUDGET_MS: f64 = 6.0 * 3_600_000.0;

/// Which part of the run each intent detector's result belongs to.
pub fn detector_part(d: &str) -> &'static str {
    match d {
        "sec" | "companies_house" | "npi" | "financials" | "registers" => "registers",
        "news" => "news",
        _ => "web_sources",
    }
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

/// The run's allowance as the news search's meter (allowanceMeter): each live search counted.
struct RunAllowance {
    allowance: Arc<Mutex<CallAllowance>>,
    counter: Arc<AtomicI64>,
}

impl NewsAllowance for RunAllowance {
    fn remaining(&self) -> f64 {
        self.allowance.lock().unwrap_or_else(|e| e.into_inner()).remaining("web_search") as f64
    }

    fn take(&self) {
        self.allowance.lock().unwrap_or_else(|e| e.into_inner()).take("web_search", 1);
        self.counter.fetch_add(1, Ordering::SeqCst);
    }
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
    let intent = Arc::new(intent);
    let watch = run.deps.watch_one.clone().unwrap_or_else(|| super::app_watch_one(run.deps));
    polite_map(targets, key_of, run.deps.concurrency, run.deps.gap_ms.unwrap_or(2_000), run.deps.sleep.clone(), || ctx.stopping(), |i: usize| {
        let t = &targets[i];
        let (state, add, detail, ws, watch, intent) = (&state, &add, &detail, &ws, &watch, &intent);
        async move {
            let Some(id) = t.company_id.clone() else { return };
            let Some(st) = state.get(&id) else { return };
            let Some(website) = st.website.clone() else {
                return add(&id, outcome("site_watch", "not_applicable", Some("Website, hiring and tech: no website on file"), None), 0);
            };
            if is_fresh("site_watch", st.signals_checked_at.as_deref(), now, run.force) {
                return add(&id, outcome("site_watch", "fresh", None, age_days(st.signals_checked_at.as_deref(), now)), 0);
            }
            run.progress.report("Checking buying intent", Some(&detail(format!("{}: website, hiring and tech", t.label))), None);
            match run.timed("site_watch", watch(ctx.clone(), WatchTarget { workspace_id: ws.clone(), company_id: id.clone(), website, domain: t.domain.clone(), hiring: None }, intent.clone())).await {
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
    let tally: Mutex<HashMap<String, HashMap<&'static str, Tally>>> = Mutex::new(HashMap::new());
    let fresh_age: Mutex<HashMap<String, HashMap<&'static str, i64>>> = Mutex::new(HashMap::new());
    let news_searches = Arc::new(AtomicI64::new(0));
    let last_searches = AtomicI64::new(0);
    let targets_of: &TargetsFn<'_> = &|d: &'static str| {
        let (db, ws, ids, fresh_age) = (&db, &ws, &ids, &fresh_age);
        Box::pin(async move {
            let part = detector_part(d);
            let rows = db.service_rows("select * from public.intent_check_targets($1, $2, $3::uuid[])", &[json!(d), json!(ws), json!(ids)]).await?;
            let mut due = Vec::new();
            for row in rows {
                let t = IntentTarget::from_row(&row);
                let last = s(&row, "last_checked");
                if !is_fresh(part, last.as_deref(), now, run.force) {
                    due.push(t);
                    continue;
                }
                let mut all = fresh_age.lock().unwrap_or_else(|e| e.into_inner());
                let m = all.entry(t.company_id.clone()).or_default();
                let a = age_days(last.as_deref(), now).unwrap_or(0);
                m.insert(part, m.get(part).copied().unwrap_or(i64::MAX).min(a));
            }
            Ok(due)
        })
    };
    let on_checked: &OnCheckedFn<'_> = &|d: &'static str, t: &IntentTarget, c: &Checked| {
        let part = detector_part(d);
        {
            let mut all = tally.lock().unwrap_or_else(|e| e.into_inner());
            let x = all.entry(t.company_id.clone()).or_default().entry(part).or_default();
            if !c.skipped {
                x.checked += 1;
            }
            x.signals += c.signals;
            if let Some(e) = &c.error {
                x.errors.push(cut(e, 120));
            }
        }
        if d == "news" {
            let n = news_searches.load(Ordering::SeqCst);
            let last = last_searches.swap(n, Ordering::SeqCst);
            if n > last {
                if let Some(r) = results.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&t.company_id) {
                    r.paid.add("web_search", n - last);
                }
            }
        }
    };
    let report: &ReportFn<'_> = &|stage: String, text: Option<String>, _percent: Option<f64>| {
        run.progress.report("Checking buying intent", Some(&detail(text.unwrap_or(stage))), None);
        Box::pin(async {})
    };
    let paid_news = run.paid && run.setup.search;
    let opts = WatchOpts {
        targets: Some(targets_of),
        on_checked: Some(on_checked),
        report,
        paid_search: run.paid,
        news_allowance: paid_news.then(|| Arc::new(RunAllowance { allowance: run.allowance.clone(), counter: news_searches.clone() }) as Arc<dyn NewsAllowance>),
    };
    let watch_deps = WatchDeps { sleep: run.deps.sleep.clone(), now: run.deps.cfg.now.clone(), gaps: run.deps.detector_gaps, time_budget_ms: WATCH_BUDGET_MS, ..WatchDeps::default() };
    if let Err(e) = run.timed("registers", run_watch(ctx, &json!({}), watch_deps, opts)).await {
        ctx.log.warn("intent check: the intent watch failed", Some(json!({ "error": cut(&e.0, 200) })));
    }
    let tally = tally.into_inner().unwrap_or_else(|e| e.into_inner());
    let fresh_age = fresh_age.into_inner().unwrap_or_else(|e| e.into_inner());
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
            } else if part == "news" && !run.paid && run.setup.search {
                add(&id, outcome("news", "not_applicable", Some("News: nothing new from GDELT (paid news search not included)"), None), 0);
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
