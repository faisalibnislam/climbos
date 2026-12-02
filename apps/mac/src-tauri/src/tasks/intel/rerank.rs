//! profile_rerank (apps/worker/src/tasks/business-profile-rerank.ts with packages/leads/src/business-profile/
//! rerank.ts): after the business profile changes, everything climbOS suggests is ranked again in the background
//! (save_business_profile() queues it; one waits at a time). Debounced until the profile has been quiet for a few
//! seconds; only the stages the change affects run (hashes stored after the last run); waits while this Mac's
//! background work is paused (Admin › Devices). Progress: a percent across the stages, what is happening and what
//! is slow.
//!
//! The stage hashes are worked out from the Rust targets, so they differ from the ones the TypeScript stored: the
//! first Rust run after the switch re-ranks every stage once, then only what changes.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use serde_json::{json, Value};

use super::engine::{company_profile_sql, generate_opportunities, load_targets, load_topics, lookalike_sql, refresh_scores};
use super::fit::{read_lookalike, score_stored_company, signal_relevance, Targets};
use super::words::term_matches;
use super::{date_parse, jn, now_ms, text_of, thousands};
use crate::tasks::db::num;
use crate::tasks::request::{run_request, Progress, ReqError};
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

pub const STAGES: [&str; 4] = ["fit", "relevance", "scores", "opportunities"];

pub fn stage_label(stage: &str) -> &'static str {
    match stage {
        "fit" => "Re-scoring fit against who buys",
        "relevance" => "Re-reading signals against what you sell and your triggers",
        "scores" => "Updating intent and opportunity scores",
        _ => "Matching opportunities to your offers and pains",
    }
}

/// How long the profile must be quiet before the job starts.
pub const QUIET_MS: f64 = 8_000.0;
/// The longest the job waits for quiet before it runs anyway.
pub const MAX_WAIT_MS: f64 = 60_000.0;
const PAGE: i64 = 500;
const PAUSE_POLL_MS: u64 = 5_000;
const MAX_PAUSE_MS: f64 = 6.0 * 60.0 * 60_000.0;

/// targets.ts hashOf: FNV-1a over the text's UTF-16 units.
pub fn hash_of(s: &str) -> String {
    let mut h: u32 = 0x811c9dc5;
    for c in s.encode_utf16() {
        h ^= c as u32;
        h = h.wrapping_mul(0x01000193);
    }
    format!("{h:08x}")
}

/// What each stage depends on, hashed: fit (who buys, exclusions), relevance (what is sold, pains, keywords,
/// triggers, competitors, exclusions), opportunities (what they read) and terms.
pub fn target_hashes(t: &Targets) -> Value {
    let s = &t.score;
    let fit = format!("{:?}", (&s.categories, &s.locations, &s.tech, s.min_people, s.max_people, s.lookalike, &s.size_bands, &s.tech_lacks, &s.exclusions));
    let relevance = format!("{:?}", (&t.offers, &t.pains, &t.keywords, &t.triggers, &t.competitors, &s.exclusions));
    let opportunities = format!("{:?}", (&t.offers, &t.pains, &t.triggers, &t.buyer_titles, &s.exclusions, &s.categories, t.require_buyer_fit, t.require_buyer_fit.then_some((&t.places, &t.sizes))));
    let terms = format!("{:?}", t.terms.iter().map(|x| &x.words).collect::<Vec<_>>());
    json!({ "fit": hash_of(&fit), "relevance": hash_of(&relevance), "opportunities": hash_of(&opportunities), "terms": hash_of(&terms) })
}

/// The stages to run (rerank.ts rerankPlan): everything on a first run (no stored hashes).
pub fn rerank_plan(hashes: &Value, stored: &Value) -> Vec<&'static str> {
    if !stored.is_object() {
        return STAGES.to_vec();
    }
    let differs = |k: &str| stored.get(k) != hashes.get(k);
    let (fit, relevance) = (differs("fit"), differs("relevance"));
    let opportunities = differs("opportunities") || fit || relevance;
    let mut out = vec![];
    if fit {
        out.push("fit");
    }
    if relevance {
        out.push("relevance");
    }
    if fit || relevance {
        out.push("scores");
    }
    if opportunities {
        out.push("opportunities");
    }
    out
}

/// The overall percent across the planned stages, from the current stage's own share done.
pub fn rerank_percent(plan: &[&str], stage: &str, share: f64) -> f64 {
    let Some(i) = plan.iter().position(|s| *s == stage) else { return 0.0 };
    super::round((i as f64 + share.clamp(0.0, 1.0)) / plan.len() as f64 * 100.0)
}

// ---------------------------------------------------------------- this Mac's pause

/// Whether this Mac's background work is paused (Admin › Devices): tests set their own.
pub type Paused = Arc<dyn Fn() -> crate::api::BoxFuture<bool> + Send + Sync>;

static PAUSED: RwLock<Option<Paused>> = RwLock::new(None);

pub fn set_paused(f: Option<Paused>) {
    *PAUSED.write().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The team's or this Mac's own pause (compute/controls.ts controlsFor), false when it can't be read.
async fn paused(ctx: &TaskCtx) -> bool {
    let hook = PAUSED.read().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(f) = hook {
        return f().await;
    }
    let Some(device) = crate::runtime::get().and_then(|r| r.team()).map(|t| t.device_id) else { return false };
    ctx.db
        .service_row("select coalesce(bool_or(paused), false) as p from climbos_team.device_controls where device_id in ('*', $1)", &[json!(device)])
        .await
        .ok()
        .flatten()
        .and_then(|r| r["p"].as_bool())
        .unwrap_or(false)
}

/// Waits while this Mac's background work is paused, saying so (gives up after six hours).
async fn wait_pause(ctx: &TaskCtx, progress: &Progress) -> Result<(), ReqError> {
    let since = now_ms();
    while !ctx.stopping() && paused(ctx).await {
        if now_ms() - since > MAX_PAUSE_MS {
            return Err(ReqError::retry("Background work on this Mac stayed paused, so re-ranking stopped. It runs again after your next profile change."));
        }
        progress.report("Paused on this Mac", Some("Background work is paused in Admin › Devices; re-ranking continues when it's resumed"), None);
        tokio::time::sleep(Duration::from_millis(PAUSE_POLL_MS)).await;
    }
    Ok(())
}

// ---------------------------------------------------------------- the stages

#[derive(Debug, Clone)]
struct Stat {
    stage: &'static str,
    rows: u64,
    changed: u64,
    ms: f64,
}

impl Stat {
    fn to_json(&self) -> Value {
        json!({ "stage": self.stage, "rows": self.rows, "changed": self.changed, "ms": jn(self.ms) })
    }
}

struct Reporter<'a> {
    progress: &'a Progress,
    plan: Vec<&'static str>,
    stats: Vec<Stat>,
}

impl Reporter<'_> {
    fn report(&self, stage: &str, share: f64, detail: &str) {
        let slow = self.stats.iter().fold(None::<&Stat>, |best, s| if best.is_none_or(|b| s.ms > b.ms) { Some(s) } else { best });
        let detail = match slow {
            Some(s) if s.ms > 2_000.0 => format!("{detail} · slowest so far: {} ({}, {:.1} s)", stage_label(s.stage).to_lowercase(), thousands(s.rows as f64), s.ms / 1000.0),
            _ => detail.to_string(),
        };
        self.progress.report(stage_label(stage), Some(&detail), Some(rerank_percent(&self.plan, stage, share)));
    }
}

/// Fit scores (who buys, exclusions) for every company, a page at a time; only changed scores are written.
async fn rescore_fit(ctx: &TaskCtx, ws: &str, targets: &Targets, size: i64, r: &Reporter<'_>) -> Result<(u64, u64), ReqError> {
    let total = ctx.db.service_row("select count(*)::int as n from public.companies where workspace_id = $1", &[json!(ws)]).await?.map(|x| num(&x, "n")).unwrap_or(0.0);
    let sql = format!(
        "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, c.fit_score, c.profile_excluded, {},
       coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
       {}
     from public.companies c where c.workspace_id = $1 and ($2::uuid is null or c.id > $2::uuid) order by c.id limit $3",
        company_profile_sql(),
        lookalike_sql()
    );
    let (mut after, mut rows, mut changed): (Option<String>, u64, u64) = (None, 0, 0);
    loop {
        if ctx.stopping() {
            break;
        }
        wait_pause(ctx, r.progress).await?;
        let mut q = ctx.db.as_service().await?;
        let list = q.query(&sql, &[json!(ws), json!(after), json!(size)]).await?;
        if list.is_empty() {
            q.commit().await?;
            break;
        }
        let scores: Vec<Value> = list
            .iter()
            .filter_map(|c| {
                let s = score_stored_company(c, read_lookalike(&c["lookalike_row"]), &targets.score);
                let excluded = s.excluded.as_ref().map(|e| e.text.clone());
                let same = c["fit_score"].as_f64() == Some(s.score) && c["profile_excluded"].as_str() == excluded.as_deref();
                (!same).then(|| json!({ "id": c["id"], "score": jn(s.score), "reasons": s.reasons.iter().map(|x| x.to_json()).collect::<Vec<_>>(), "excluded": excluded }))
            })
            .collect();
        let n = if scores.is_empty() { 0.0 } else { q.row("select public.apply_fit_scores($1, $2::jsonb) as n", &[json!(ws), json!(Value::Array(scores).to_string())]).await?.map(|x| num(&x, "n")).unwrap_or(0.0) };
        q.commit().await?;
        rows += list.len() as u64;
        changed += n as u64;
        r.report("fit", if total > 0.0 { rows as f64 / total } else { 1.0 }, &format!("{} of {} companies · {} changed", thousands(rows as f64), thousands(total), thousands(changed as f64)));
        let last = list.last().and_then(|c| text_of(&c["id"]));
        if (list.len() as i64) < size || last.is_none() {
            break;
        }
        after = last;
    }
    Ok((rows, changed))
}

/// Each signal's relevance again (offers, pains, keywords, competitors, triggers, exclusions), with its stored topic.
async fn reread_relevance(ctx: &TaskCtx, ws: &str, targets: &Targets, size: i64, r: &Reporter<'_>) -> Result<(u64, u64), ReqError> {
    let (topics, total) = {
        let mut q = ctx.db.as_service().await?;
        let topics = load_topics(&q, ws).await?;
        let total = q.row("select count(*)::int as n from public.company_signals where workspace_id = $1 and relevance is not null", &[json!(ws)]).await?.map(|x| num(&x, "n")).unwrap_or(0.0);
        q.commit().await?;
        (topics, total)
    };
    let by_id: HashMap<String, &super::topics::Topic> = topics.iter().map(|t| (t.id.clone(), t)).collect();
    let (mut after, mut rows, mut changed): (Option<String>, u64, u64) = (None, 0, 0);
    loop {
        if ctx.stopping() {
            break;
        }
        wait_pause(ctx, r.progress).await?;
        let mut q = ctx.db.as_service().await?;
        // Signals not mapped yet (relevance null) are left to the hourly mapping, which reads the profile too.
        let list = q
            .query(
                "select s.id, s.kind, s.title, s.reason, s.topic_id, s.relevance, c.profile_excluded as excluded
         from public.company_signals s left join public.companies c on c.id = s.company_id
         where s.workspace_id = $1 and s.relevance is not null and ($2::uuid is null or s.id > $2::uuid) order by s.id limit $3",
                &[json!(ws), json!(after), json!(size)],
            )
            .await?;
        if list.is_empty() {
            q.commit().await?;
            break;
        }
        let updates: Vec<Value> = list
            .iter()
            .filter_map(|s| {
                let text = [s["title"].as_str(), s["reason"].as_str()].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(". ");
                let excluded = s["excluded"].as_str().is_some_and(|x| !x.is_empty());
                let topic = text_of(&s["topic_id"]);
                let mut relevance = if excluded { 0.0 } else { signal_relevance(targets, s["kind"].as_str().unwrap_or(""), &text, topic.as_deref(), &by_id).0 };
                if !excluded && targets.offers.is_empty() && relevance < 1.0 && targets.terms.iter().any(|t| term_matches(t, &text)) {
                    relevance = 1.0;
                }
                let was = s["relevance"].as_f64().unwrap_or(0.0);
                ((relevance - was).abs() > 0.0005).then(|| json!({ "id": s["id"], "relevance": jn(relevance) }))
            })
            .collect();
        if !updates.is_empty() {
            q.query(
                "update public.company_signals s set relevance = u.relevance from jsonb_to_recordset($2::jsonb) as u(id uuid, relevance real) where s.id = u.id and s.workspace_id = $1",
                &[json!(ws), json!(Value::Array(updates.clone()).to_string())],
            )
            .await?;
        }
        q.commit().await?;
        rows += list.len() as u64;
        changed += updates.len() as u64;
        r.report("relevance", if total > 0.0 { rows as f64 / total } else { 1.0 }, &format!("{} of {} signals · {} changed", thousands(rows as f64), thousands(total), thousands(changed as f64)));
        let last = list.last().and_then(|s| text_of(&s["id"]));
        if (list.len() as i64) < size || last.is_none() {
            break;
        }
        after = last;
    }
    Ok((rows, changed))
}

fn task_err(e: TaskError) -> ReqError {
    ReqError::retry(e.0)
}

/// The whole re-rank for one request.
async fn rerank(ctx: &TaskCtx, ws: &str, progress: &Progress, size: i64) -> Result<Value, ReqError> {
    // 1. Debounce: wait for a quiet profile (at most MAX_WAIT_MS).
    let start = now_ms();
    loop {
        let changed = ctx.db.service_row("select profile_changed_at::text as at from public.business_profiles where workspace_id = $1", &[json!(ws)]).await?.and_then(|r| r["at"].as_str().and_then(date_parse));
        let quiet_for = changed.map_or(f64::INFINITY, |c| now_ms() - c);
        if quiet_for >= QUIET_MS || now_ms() - start >= MAX_WAIT_MS || ctx.stopping() {
            break;
        }
        progress.report("Waiting for your edits to settle", Some("Starts a few seconds after your last change"), Some(0.0));
        tokio::time::sleep(Duration::from_millis((1_000f64).min(QUIET_MS - quiet_for + 50.0).max(0.0) as u64)).await;
    }

    let (targets, stored) = {
        let mut q = ctx.db.as_service().await?;
        let t = load_targets(&q, ws).await?;
        let stored = q.row("select rerank_hashes as h from public.business_profiles where workspace_id = $1", &[json!(ws)]).await?.map(|r| r["h"].clone()).unwrap_or(Value::Null);
        q.commit().await?;
        (t, stored)
    };
    let hashes = target_hashes(&targets);
    let plan = rerank_plan(&hashes, &stored);
    if plan.is_empty() {
        progress.report("Nothing to re-rank", Some("This change doesn't affect suggestions"), Some(100.0));
        return Ok(json!({ "stages": [], "note": "unchanged" }));
    }
    let mut r = Reporter { progress, plan: plan.clone(), stats: vec![] };
    let mut company_ids: Option<Vec<String>> = None;
    for stage in plan {
        if ctx.stopping() {
            break;
        }
        wait_pause(ctx, progress).await?;
        let t0 = now_ms();
        let (rows, changed) = match stage {
            "fit" => rescore_fit(ctx, ws, &targets, size, &r).await?,
            "relevance" => reread_relevance(ctx, ws, &targets, size, &r).await?,
            _ => {
                if company_ids.is_none() {
                    let ids = ctx
                        .db
                        .service_rows(
                            "select c.id from public.companies c where c.workspace_id = $1
                   and (exists (select 1 from public.company_scores s where s.company_id = c.id)
                     or exists (select 1 from public.company_signals g where g.company_id = c.id and g.workspace_id = c.workspace_id and g.status = 'active'))
                 order by c.id",
                            &[json!(ws)],
                        )
                        .await?;
                    company_ids = Some(ids.iter().filter_map(|x| text_of(&x["id"])).collect());
                }
                let ids = company_ids.as_deref().unwrap_or_default();
                let (mut done, mut changed) = (0usize, 0u64);
                for chunk in ids.chunks(2_000) {
                    if ctx.stopping() {
                        break;
                    }
                    wait_pause(ctx, progress).await?;
                    if stage == "scores" {
                        changed += refresh_scores(ctx, ws, Some(chunk), false, now_ms()).await.map_err(task_err)?.len() as u64;
                    } else {
                        let (created, updated, _) = generate_opportunities(ctx, ws, chunk, now_ms()).await.map_err(task_err)?;
                        changed += created + updated;
                    }
                    done += chunk.len();
                    r.report(stage, done as f64 / ids.len().max(1) as f64, &format!("{} of {} companies", thousands(done as f64), thousands(ids.len() as f64)));
                }
                (ids.len() as u64, changed)
            }
        };
        r.stats.push(Stat { stage, rows, changed, ms: now_ms() - t0 });
    }
    if !ctx.stopping() {
        ctx.db.service_rows("update public.business_profiles set rerank_hashes = $2::jsonb where workspace_id = $1", &[json!(ws), json!(hashes.to_string())]).await?;
    }
    let done = r.stats.iter().map(|s| format!("{}: {} changed", stage_label(s.stage), thousands(s.changed as f64))).collect::<Vec<_>>().join(" · ");
    progress.report("Done", Some(&done), Some(100.0));
    let stages: Vec<Value> = r.stats.iter().map(Stat::to_json).collect();
    ctx.log.info("profile re-rank done", Some(json!({ "workspace_id": ws, "stages": stages })));
    Ok(json!({ "stages": stages }))
}

/// profile_rerank (a job request queued by save_business_profile()).
pub fn profile_rerank(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "profile_rerank", &payload, |request, progress| async move { rerank(&c, &request.workspace_id, &progress, PAGE).await }).await
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::super::super::http::fake::FakeHttp;
    use super::super::super::request::testing::{queue, state};
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn plans_only_what_changed_and_percents_across_stages() {
        let h = json!({ "fit": "a", "relevance": "b", "opportunities": "c", "terms": "d" });
        assert_eq!(rerank_plan(&h, &Value::Null), STAGES.to_vec());
        assert!(rerank_plan(&h, &h).is_empty());
        assert_eq!(rerank_plan(&h, &json!({ "fit": "x", "relevance": "b", "opportunities": "c" })), vec!["fit", "scores", "opportunities"]);
        assert_eq!(rerank_plan(&h, &json!({ "fit": "a", "relevance": "b", "opportunities": "x" })), vec!["opportunities"]);
        assert_eq!(rerank_percent(&["fit", "scores"], "scores", 0.5), 75.0);
        assert_eq!(rerank_percent(&["fit"], "relevance", 0.5), 0.0);
        assert_eq!(hash_of(""), "811c9dc5");
    }

    /// Parity with the TypeScript (fixtures/profiles.json).
    #[test]
    fn plan_percent_and_hash_match_the_typescript() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/profiles.json")).unwrap();
        for c in f["hashOf"].as_array().unwrap() {
            // hashOf hashes JSON.stringify(v): a string with its quotes.
            assert_eq!(json!(hash_of(&c["in"].to_string())), c["out"], "hashOf {}", c["in"]);
        }
        for c in f["rerankPlan"].as_array().unwrap() {
            assert_eq!(json!(rerank_plan(&c["in"]["hashes"], &c["in"]["stored"])), c["out"], "rerankPlan {}", c["in"]);
        }
        for c in f["rerankPercent"].as_array().unwrap() {
            let i = &c["in"];
            let plan: Vec<&str> = i["plan"].as_array().unwrap().iter().map(|x| x.as_str().unwrap()).collect();
            assert_eq!(jn(rerank_percent(&plan, i["stage"].as_str().unwrap(), i["share"].as_f64().unwrap())), c["out"], "rerankPercent {i}");
        }
    }

    #[test]
    fn reranks_fit_and_relevance_then_only_what_changes() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "rerank").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(user)]).await;
            let profile = json!({ "pains": ["late payments"], "icp": { "industries": ["Logistics"] } });
            kit.owner("insert into public.business_profiles (workspace_id, profile, profile_changed_at) values ($1::uuid, $2::jsonb, now() - interval '1 minute')", &[json!(ws), json!(profile.to_string())]).await;
            let co = kit.owner("insert into public.companies (workspace_id, name, category, country) values ($1::uuid, 'Acme Freight', 'Logistics', 'UK') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let sig = kit
                .owner("insert into public.company_signals (workspace_id, company_id, kind, title, reason, relevance) values ($1::uuid, $2::uuid, 'financials', 'Accounts filed', 'Late payments to suppliers doubled', 0) returning id::text", &[json!(ws), json!(co)])
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let polls = Arc::new(AtomicUsize::new(0));
            let p = polls.clone();
            set_paused(Some(Arc::new(move || {
                p.fetch_add(1, Ordering::SeqCst);
                Box::pin(async { false })
            })));

            let (id, payload) = queue(&kit, &ws, &user, "profile_rerank", json!({})).await;
            let (ctx, log) = kit.ctx("profile_rerank", FakeHttp::status(500), &[]);
            profile_rerank(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!(s["status"], "done", "{s}");
            let stages: Vec<&str> = s["result"]["stages"].as_array().unwrap().iter().map(|x| x["stage"].as_str().unwrap()).collect();
            assert_eq!(stages, STAGES.to_vec(), "a first run re-ranks everything: {s}");
            let fit = &s["result"]["stages"][0];
            assert_eq!((fit["rows"].clone(), fit["changed"].clone()), (json!(1), json!(1)), "{s}");
            let c = kit.owner("select fit_score from public.companies where id = $1::uuid", &[json!(co)]).await;
            assert!(c[0]["fit_score"].as_f64().unwrap() > 0.0, "{c:?}");
            let r = kit.owner("select relevance from public.company_signals where id = $1::uuid", &[json!(sig)]).await;
            assert_eq!(r[0]["relevance"], json!(1.0), "the signal names a pain the team solves");
            let h = kit.owner("select rerank_hashes as h from public.business_profiles where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert!(h[0]["h"]["fit"].is_string() && h[0]["h"]["terms"].is_string(), "{h:?}");
            assert!(polls.load(Ordering::SeqCst) > 0, "the pause was checked");
            assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info profile_rerank: profile re-rank done ")));

            // Nothing changed: nothing to re-rank.
            let (id, payload) = queue(&kit, &ws, &user, "profile_rerank", json!({})).await;
            profile_rerank(ctx.clone(), payload).await.unwrap();
            assert_eq!(state(&kit, &id).await["result"], json!({ "stages": [], "note": "unchanged" }));

            // A new pain only: relevance, scores and opportunities, not fit.
            let profile = json!({ "pains": ["late payments", "cash flow"], "icp": { "industries": ["Logistics"] } });
            kit.owner("update public.business_profiles set profile = $2::jsonb where workspace_id = $1::uuid", &[json!(ws), json!(profile.to_string())]).await;
            let (id, payload) = queue(&kit, &ws, &user, "profile_rerank", json!({})).await;
            profile_rerank(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            let stages: Vec<&str> = s["result"]["stages"].as_array().unwrap().iter().map(|x| x["stage"].as_str().unwrap()).collect();
            assert_eq!(stages, vec!["relevance", "scores", "opportunities"], "{s}");
            set_paused(None);
        });
    }
}
