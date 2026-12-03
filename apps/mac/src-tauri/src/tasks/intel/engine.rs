//! The engine's database work and its job kinds (apps/worker/src/tasks/intel.ts, intent-daily.ts and rescore.ts).
//! Per workspace, in this order, each in small pages and each piece in its own service transaction:
//!
//!   1. map_topics: signals not looked at yet get an intent topic (keyword rules; e5 on this Mac where the rules
//!      only found a broad category and the "topics" model switch is on) and their relevance to the team's offers.
//!   2. refresh_scores: companies with new evidence (or new details, or a day older for decay) get their four
//!      scores and explanations, written with apply_company_scores().
//!   3. generate_opportunities: candidate problems by rules (and local Qwen when the "problems" switch is on),
//!      matched to offers, with a decision-maker; one row per company and problem. Status, assignee and notes are
//!      the team's and never touched.
//!   4. explain_top (daily only): a cloud AI run explains the top unexplained open opportunities, within the
//!      workspace's weekly cap (opportunity_runs_left).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, OnceLock, RwLock};

use serde_json::{json, Value};

use super::explain::{explain_opportunity, ExplainInput, Watched};
use super::fit::{buyer_fit_for_opportunities, competitor_name, profile_match_text, profile_targets, read_lookalike, score_stored_company, signal_relevance, truthy, Facts, Targets, TargetsInput, PAIN_OFFER_ID};
use super::opps::{build_candidates, candidate_score, check_problems, gap_of, keep_cited, parse_details, problem_key, problems_prompt, problems_schema, rule_details, Candidate, Company, LocalProblem, OppEvidence, PROBLEMS_SYSTEM};
use super::scores::{clean_score_weights, score_company, Evidence, Settings};
use super::topics::{match_topic_rules, nearest_topic, pick_decision_maker, signal_query, topic_passage, ContactLite, Offer, Topic};
use super::words::{clean_bands, clean_profiles, clean_weights, default_strength, is_signal_kind, learn_weights, profile_for, signal_freshness, term_matches};
use super::{cut, jn, jn_opt, strings, text_of};
use crate::api::BoxFuture;
use crate::tasks::db::{num, Tx};
use crate::tasks::request::{run_request, ReqError};
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

/// Each specific topic's id and e5 vector.
type TopicVectors = Vec<(String, Vec<f64>)>;
/// A company's score history: (day, intent, signal).
type History = Vec<(String, Option<f64>, Option<f64>)>;

const MAP_PAGE: i64 = 400;
const MAP_PAGES: usize = 5;
const SCORE_PAGE: usize = 200;
const MAX_SCORED: i64 = 2000;
const RESCORE_PAGE: i64 = 1000;

fn db_err(e: crate::db::DbError) -> TaskError {
    TaskError(e.message)
}

// ---------------------------------------------------------------- this Mac's models

/// This Mac's local models for the engine (the window's LocalModelsService embedForTopics and suggestProblems):
/// None when the step's switch is off, the models are paused or the model isn't installed.
pub trait LocalIntel: Send + Sync {
    /// e5 vectors (texts carry e5's "query: " / "passage: " prefixes).
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>>;
    /// Qwen's candidate problems for a company: (company, evidence (id, text, day), offers).
    fn problems(&self, company: String, evidence: Vec<(String, String, String)>, offers: Vec<String>) -> BoxFuture<Option<Vec<LocalProblem>>>;
}

static LOCAL: RwLock<Option<Arc<dyn LocalIntel>>> = RwLock::new(None);

/// Tests set their own; None goes back to this Mac's models.
pub fn set_local_intel(port: Option<Arc<dyn LocalIntel>>) {
    *LOCAL.write().unwrap_or_else(|e| e.into_inner()) = port;
}

fn local_intel() -> Option<Arc<dyn LocalIntel>> {
    if let Some(p) = LOCAL.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(p);
    }
    static APP: OnceLock<Arc<dyn LocalIntel>> = OnceLock::new();
    crate::native_models::manager()?;
    Some(APP.get_or_init(|| Arc::new(AppModels)).clone())
}

/// The models manager's service: its switches, pause and installed files (native-models).
struct AppModels;

impl AppModels {
    async fn ready(switch: &str) -> Option<Arc<crate::models::manager::service::Service>> {
        let svc = crate::native_models::manager()?.d.service.clone();
        if !svc.switches().await.get(switch).copied().unwrap_or(false) || svc.paused_because().is_some() {
            return None;
        }
        Some(svc)
    }
}

impl LocalIntel for AppModels {
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
        Box::pin(async move {
            if texts.is_empty() {
                return None;
            }
            let svc = Self::ready("topics").await?;
            let m = svc.entry("e5-small").filter(|m| svc.installed(m))?;
            let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(&m, f));
            let params = json!({ "onnx": file("model.onnx")?, "tokenizer": file("tokenizer.json")?, "texts": texts });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.embed", &params, &|_| {})).await.ok()?.ok()?;
            serde_json::from_value(out.get("vectors")?.clone()).ok()
        })
    }

    fn problems(&self, company: String, evidence: Vec<(String, String, String)>, offers: Vec<String>) -> BoxFuture<Option<Vec<LocalProblem>>> {
        Box::pin(async move {
            let svc = Self::ready("problems").await?;
            let tier = svc.tier();
            let m = svc.for_tier_entries(&tier).into_iter().find(|m| m.kind == "llm" && svc.installed(m))?;
            if evidence.is_empty() {
                return None;
            }
            let gguf = m.files.iter().find(|f| f.path == "model.gguf").map(|f| svc.path(&m, f))?;
            let params = json!({ "gguf": gguf, "prompt": problems_prompt(&company, &evidence, &offers), "schema": problems_schema(), "system": PROBLEMS_SYSTEM, "maxTokens": 400 });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.generate_json", &params, &|_| {})).await.ok()?.ok()?;
            check_problems(out.get("json")?, &evidence, &offers)
        })
    }
}

// ---------------------------------------------------------------- the cloud explanation's runner

/// How explain_top reaches the AI runner: the workspace's ports, this Mac's local AI and the team's cloud budget.
/// Makes a workspace's ports for an actor.
pub type MakePorts = Arc<dyn Fn(&str, &str) -> Arc<dyn crate::api::ai::run::Ports> + Send + Sync>;

pub struct AiDeps {
    pub ports: MakePorts,
    pub local: Option<Arc<dyn crate::api::ai::local::LocalAi>>,
    pub budget: crate::api::ai::CloudBudgetRef,
}

static AI: RwLock<Option<Arc<AiDeps>>> = RwLock::new(None);

/// Tests set their own; None goes back to the app's.
pub fn set_ai_deps(d: Option<Arc<AiDeps>>) {
    *AI.write().unwrap_or_else(|e| e.into_inner()) = d;
}

pub fn ai_deps() -> Option<Arc<AiDeps>> {
    if let Some(d) = AI.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(d);
    }
    let ctx = crate::api::ctx()?;
    let (make_model, budget) = crate::api::ai::endpoints::deps(&ctx);
    let ports = Arc::new(move |ws: &str, actor: &str| Arc::new(crate::api::ai::ports::WorkspacePorts::new(ctx.clone(), ws, actor, make_model.clone())) as Arc<dyn crate::api::ai::run::Ports>);
    Some(Arc::new(AiDeps { ports, local: crate::api::ai::local::local_ai(), budget }))
}

// ---------------------------------------------------------------- loading

/// The worker's SQL fragments, read from the TypeScript so the two never differ.
fn ts_sql(ts: &'static str, head: &str) -> &'static str {
    let start = ts.find(head).unwrap_or_else(|| panic!("{head} not found")) + head.len();
    let end = start + ts[start..].find('`').unwrap();
    &ts[start..end]
}

pub fn company_profile_sql() -> &'static str {
    ts_sql(include_str!("../../../../../worker/src/business-profile.ts"), "export const COMPANY_PROFILE_SQL = `")
}

pub fn lookalike_sql() -> &'static str {
    ts_sql(include_str!("../../../../../worker/src/tasks/rescore.ts"), "export const LOOKALIKE_SQL = `")
}

pub async fn load_topics(q: &Tx, ws: &str) -> Result<Vec<Topic>, crate::db::DbError> {
    let rows = q.query("select id, parent_id, kind, slug, name, keywords, workspace_id from public.intent_topics where (workspace_id is null or workspace_id = $1) and archived_at is null", &[json!(ws)]).await?;
    Ok(rows.iter().map(Topic::from_json).collect())
}

async fn load_offer_rows(q: &Tx, ws: &str) -> Result<Vec<Offer>, crate::db::DbError> {
    let rows = q
        .query("select id, name, problems, industries, signals, buyer_titles from public.workspace_offers where workspace_id = $1 and archived_at is null order by position, created_at", &[json!(ws)])
        .await?;
    Ok(rows.iter().map(Offer::from_json).collect())
}

/// The workspace's targets from its business profile (apps/worker/src/business-profile.ts loadTargets).
pub async fn load_targets(q: &Tx, ws: &str) -> Result<Targets, crate::db::DbError> {
    let row = q
        .row(
            "select b.profile, b.offerings, b.customers, b.locations,
         l.target_categories, l.target_locations, l.target_tech, l.min_people, l.max_people, l.lookalike_on,
         s.keywords,
         (select array_agg(c.domain order by c.created_at) from (select domain, created_at from public.seo_competitors where workspace_id = $1 order by created_at limit 10) c) as competitors
       from (select 1) one
       left join public.business_profiles b on b.workspace_id = $1
       left join public.lead_settings l on l.workspace_id = $1
       left join public.intent_settings s on s.workspace_id = $1",
            &[json!(ws)],
        )
        .await?
        .unwrap_or(Value::Null);
    let offers = load_offer_rows(q, ws).await?;
    let opt = |k: &str| row[k].as_str().map(str::to_string);
    Ok(profile_targets(&TargetsInput {
        profile: if row["profile"].is_null() { json!({}) } else { row["profile"].clone() },
        offers,
        legacy: Some((opt("offerings"), opt("customers"), row["locations"].as_array().map(|_| strings(&row["locations"])))),
        lead: Some(json!({
            "target_categories": row["target_categories"], "target_locations": row["target_locations"], "target_tech": row["target_tech"],
            "min_people": row["min_people"], "max_people": row["max_people"], "lookalike_on": row["lookalike_on"],
        })),
        intent_keywords: strings(&row["keywords"]),
        seo_competitors: strings(&row["competitors"]).iter().map(|d| competitor_name(d)).collect(),
    }))
}

/// The score settings, keywords, the first profile's offerings and the AI switch (intel.ts loadSettings).
async fn load_settings(q: &Tx, ws: &str) -> Result<(Settings, bool), crate::db::DbError> {
    let r = q
        .row(
            "select s.weights, s.learned, s.score_weights, s.decay_profiles, s.bands, s.keywords, s.opportunity_ai, b.offerings
       from (select 1) one
       left join public.intent_settings s on s.workspace_id = $1
       left join public.business_profiles b on b.workspace_id = $1",
            &[json!(ws)],
        )
        .await?
        .unwrap_or(Value::Null);
    let settings = Settings {
        weights: clean_score_weights(&r["score_weights"]),
        profiles: clean_profiles(&r["decay_profiles"]),
        bands: clean_bands(&r["bands"]),
        manual: clean_weights(&r["weights"]),
        learned: clean_weights(&r["learned"]["weights"]),
    };
    Ok((settings, r["opportunity_ai"].as_bool().unwrap_or(true)))
}

// ---------------------------------------------------------------- 1. topics and relevance

pub async fn map_topics(ctx: &TaskCtx, ws: &str) -> Result<(u64, u64), TaskError> {
    let (topics, targets) = {
        let mut q = ctx.db.as_service().await.map_err(db_err)?;
        let t = load_topics(&q, ws).await.map_err(db_err)?;
        let g = load_targets(&q, ws).await.map_err(db_err)?;
        q.commit().await.map_err(db_err)?;
        (t, g)
    };
    let by_id: HashMap<String, &Topic> = topics.iter().map(|t| (t.id.clone(), t)).collect();
    let specific: Vec<&Topic> = topics.iter().filter(|t| t.kind != "category").collect();
    let local = local_intel();
    // None: not worked out yet; Some(None): unavailable.
    let mut topic_vectors: Option<Option<TopicVectors>> = None;
    let (mut mapped, mut by_e5) = (0u64, 0u64);
    for _ in 0..MAP_PAGES {
        let rows = ctx
            .db
            .service_rows(
                "select s.id, s.kind, s.title, s.reason, c.profile_excluded as excluded
           from public.company_signals s left join public.companies c on c.id = s.company_id
           where s.workspace_id = $1 and s.relevance is null order by s.detected_at limit $2",
                &[json!(ws), json!(MAP_PAGE)],
            )
            .await
            .map_err(db_err)?;
        if rows.is_empty() {
            break;
        }
        let mut out: Vec<(&Value, String, Option<super::topics::TopicMatch>)> = rows
            .iter()
            .map(|s| {
                let text = [text_of(&s["title"]), text_of(&s["reason"])].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(". ");
                let m = match_topic_rules(&text, &topics, s["kind"].as_str().unwrap_or(""));
                (s, text, m)
            })
            .collect();
        let weak: Vec<usize> = (0..out.len()).filter(|i| out[*i].2.as_ref().is_none_or(|m| m.by == "kind" || by_id.get(&m.topic_id).is_some_and(|t| t.kind == "category"))).collect();
        if let (false, Some(local), false) = (weak.is_empty(), &local, specific.is_empty()) {
            if topic_vectors.is_none() {
                let v = local.embed(specific.iter().map(|t| topic_passage(t)).collect()).await;
                topic_vectors = Some(v.filter(|v| v.len() == specific.len()).map(|v| specific.iter().zip(v).map(|(t, v)| (t.id.clone(), v)).collect()));
            }
            if let Some(Some(tv)) = &topic_vectors {
                let vecs = local.embed(weak.iter().map(|i| signal_query(&out[*i].1)).collect()).await;
                if let Some(vecs) = vecs.filter(|v| v.len() == weak.len()) {
                    for (k, i) in weak.iter().enumerate() {
                        if let Some(near) = nearest_topic(&vecs[k], tv) {
                            out[*i].2 = Some(near);
                            by_e5 += 1;
                        }
                    }
                }
            }
        }
        let updates: Vec<Value> = out
            .iter()
            .map(|(s, text, m)| {
                let topic_id = m.as_ref().map(|m| m.topic_id.clone());
                let excluded = truthy(&s["excluded"]);
                let mut relevance = if excluded { 0.0 } else { signal_relevance(&targets, s["kind"].as_str().unwrap_or(""), text, topic_id.as_deref(), &by_id).0 };
                if !excluded && targets.offers.is_empty() && relevance < 1.0 && targets.terms.iter().any(|t| term_matches(t, text)) {
                    relevance = 1.0;
                }
                json!({ "id": s["id"], "topic_id": topic_id, "relevance": jn(relevance), "by": m.as_ref().map(|m| m.by) })
            })
            .collect();
        ctx.db
            .service_rows(
                "update public.company_signals s set topic_id = u.topic_id, relevance = u.relevance,
           detail = case when u.by is null then s.detail else s.detail || jsonb_build_object('topic_by', u.by) end
         from jsonb_to_recordset($2::jsonb) as u(id uuid, topic_id uuid, relevance real, by text)
         where s.id = u.id and s.workspace_id = $1",
                &[json!(ws), json!(Value::Array(updates.clone()).to_string())],
            )
            .await
            .map_err(db_err)?;
        mapped += updates.len() as u64;
        if (rows.len() as i64) < MAP_PAGE {
            break;
        }
    }
    Ok((mapped, by_e5))
}

// ---------------------------------------------------------------- 2. scores

/// Scores the companies given (or those due) and returns the ids scored.
pub async fn refresh_scores(ctx: &TaskCtx, ws: &str, company_ids: Option<&[String]>, daily: bool, now: f64) -> Result<Vec<String>, TaskError> {
    let (settings, targets) = {
        let mut q = ctx.db.as_service().await.map_err(db_err)?;
        let (s, _) = load_settings(&q, ws).await.map_err(db_err)?;
        let t = load_targets(&q, ws).await.map_err(db_err)?;
        q.commit().await.map_err(db_err)?;
        (s, t)
    };
    let has_offers = !targets.offers.is_empty() || !targets.terms.is_empty();
    let ids: Vec<String> = match company_ids {
        Some(ids) => ids.to_vec(),
        None => ctx
            .db
            .service_rows("select company_id from public.intel_due_companies($1, $2, $3)", &[json!(ws), json!(MAX_SCORED), json!(daily)])
            .await
            .map_err(db_err)?
            .iter()
            .filter_map(|r| text_of(&r["company_id"]))
            .collect(),
    };
    let mut scored = Vec::new();
    for chunk in ids.chunks(SCORE_PAGE) {
        let mut q = ctx.db.as_service().await.map_err(db_err)?;
        let companies = q
            .query(
                &format!(
                    "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, {},
             coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
             {}
           from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
                    company_profile_sql(),
                    lookalike_sql()
                ),
                &[json!(ws), json!(chunk)],
            )
            .await
            .map_err(db_err)?;
        let signals = q
            .query(
                "select id, company_id, kind, title, reason, strength, confidence, relevance, verification, status, event_at::text, detected_at::text, source_url, topic_id,
             case when kind = 'tender' then detail ->> 'deadline' end as fresh_until
           from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) and status = 'active'",
                &[json!(ws), json!(chunk)],
            )
            .await
            .map_err(db_err)?;
        let history = q
            .query(
                "select company_id, day::text, intent, signal from public.company_score_history where workspace_id = $1 and company_id = any($2::uuid[]) and day > current_date - 60",
                &[json!(ws), json!(chunk)],
            )
            .await
            .map_err(db_err)?;
        let mut by_signal: HashMap<String, Vec<Evidence>> = HashMap::new();
        for s in &signals {
            by_signal.entry(text_of(&s["company_id"]).unwrap_or_default()).or_default().push(Evidence::from_json(s));
        }
        let mut by_history: HashMap<String, History> = HashMap::new();
        for h in &history {
            by_history.entry(text_of(&h["company_id"]).unwrap_or_default()).or_default().push((text_of(&h["day"]).unwrap_or_default(), h["intent"].as_f64(), h["signal"].as_f64()));
        }
        let mut rows = Vec::new();
        for c in &companies {
            let id = text_of(&c["id"]).unwrap_or_default();
            let fit = score_stored_company(c, read_lookalike(&c["lookalike_row"]), &targets.score);
            let mut s = score_company(Some(&fit), by_signal.get(&id).map(Vec::as_slice).unwrap_or(&[]), by_history.get(&id).map(Vec::as_slice).unwrap_or(&[]), has_offers, &settings, now);
            if let Some(ex) = &fit.excluded {
                s.intent = s.intent.map(|_| 0.0);
                s.opportunity = Some(0.0);
                s.band = None;
                s.explanation["opportunity"]["score"] = json!(0);
                s.explanation["opportunity"]["calculation"] = json!(format!("{} (your business profile), so it isn't suggested.", ex.text));
            }
            rows.push(json!({
                "company_id": id, "fit": jn_opt(s.fit), "intent": jn_opt(s.intent), "signal": jn_opt(s.signal), "timing": jn_opt(s.timing), "opportunity": jn_opt(s.opportunity),
                "band": s.band, "trend": s.trend, "confidence": jn_opt(s.confidence), "topic_ids": s.topic_ids, "explanation": s.explanation, "evidence_at": s.evidence_at,
            }));
        }
        if !rows.is_empty() {
            q.query("select public.apply_company_scores($1, $2::jsonb)", &[json!(ws), json!(Value::Array(rows.clone()).to_string())]).await.map_err(db_err)?;
        }
        q.commit().await.map_err(db_err)?;
        scored.extend(rows.iter().filter_map(|r| r["company_id"].as_str().map(str::to_string)));
    }
    Ok(scored)
}

// ---------------------------------------------------------------- 3. opportunities

fn strength_of(kind: &str, s: Option<f64>) -> f64 {
    s.unwrap_or_else(|| if is_signal_kind(kind) { default_strength(kind).unwrap_or(0.5) } else { 0.5 })
}

/// A uuid as the worker's isUuid checks it.
fn is_uuid(s: &str) -> bool {
    crate::tasks::request::is_uuid(&json!(s))
}

const UNTOUCHED: &str = "o.status = 'new' and o.assignee is null and coalesce(o.notes, '') = ''
         and not exists (select 1 from public.opportunity_tasks t where t.opportunity_id = o.id)";

/// Candidates for the companies given (only those with an opportunity score): (created, updated, local).
pub async fn generate_opportunities(ctx: &TaskCtx, ws: &str, company_ids: &[String], now: f64) -> Result<(u64, u64, u64), TaskError> {
    let (mut created, mut updated, mut local_n) = (0u64, 0u64, 0u64);
    if company_ids.is_empty() {
        return Ok((0, 0, 0));
    }
    let (topics, targets, settings) = {
        let mut q = ctx.db.as_service().await.map_err(db_err)?;
        let t = load_topics(&q, ws).await.map_err(db_err)?;
        let g = load_targets(&q, ws).await.map_err(db_err)?;
        let (s, _) = load_settings(&q, ws).await.map_err(db_err)?;
        q.commit().await.map_err(db_err)?;
        (t, g, s)
    };
    let offers = &targets.offers;
    let by_id: HashMap<String, &Topic> = topics.iter().map(|t| (t.id.clone(), t)).collect();
    ctx.db
        .service_rows(
            &format!("delete from public.opportunities o using public.companies c where c.id = o.company_id and o.workspace_id = $1 and o.company_id = any($2::uuid[]) and c.profile_excluded is not null and {UNTOUCHED}"),
            &[json!(ws), json!(company_ids)],
        )
        .await
        .map_err(db_err)?;
    let local = local_intel();
    for chunk in company_ids.chunks(SCORE_PAGE) {
        let (companies, signals, contacts) = {
            let mut q = ctx.db.as_service().await.map_err(db_err)?;
            let companies = q
                .query(
                    "select c.id, c.name, c.category, c.city, c.country, c.address,
             case when (c.facts -> 'employees' ->> 'count') ~ '^[0-9]{1,9}([.][0-9]+)?$' then (c.facts -> 'employees' ->> 'count')::numeric::integer end as employees,
             c.enrichment -> 'industries' as industries, c.profile, cs.opportunity
           from public.companies c join public.company_scores cs on cs.company_id = c.id
           where c.workspace_id = $1 and c.id = any($2::uuid[]) and cs.opportunity is not null and c.profile_excluded is null",
                    &[json!(ws), json!(chunk)],
                )
                .await
                .map_err(db_err)?;
            let signals = q
                .query(
                    "select id, company_id, kind, title, reason, verification, confidence, strength, coalesce(event_at, detected_at)::text as at, source_url, topic_id,
             case when kind = 'tender' then detail ->> 'deadline' end as fresh_until,
             case when kind = 'tool_change' and detail ->> 'change' = 'gap' then jsonb_build_object('offer_ids', detail -> 'offer_ids', 'problem', detail ->> 'problem', 'label', detail ->> 'problem_label') end as gap
           from public.company_signals
           where workspace_id = $1 and company_id = any($2::uuid[]) and status = 'active' and coalesce(event_at, detected_at) > now() - interval '180 days'",
                    &[json!(ws), json!(chunk)],
                )
                .await
                .map_err(db_err)?;
            let contacts = q
                .query("select id, company_id, full_name, role, seniority, email, email_status from public.contacts where workspace_id = $1 and company_id = any($2::uuid[])", &[json!(ws), json!(chunk)])
                .await
                .map_err(db_err)?;
            q.commit().await.map_err(db_err)?;
            (companies, signals, contacts)
        };
        let facts = |c: &Value| Facts { city: text_of(&c["city"]), country: text_of(&c["country"]), address: text_of(&c["address"]), employees: c["employees"].clone(), ..Default::default() };
        let outside: Vec<String> = companies.iter().filter(|c| !buyer_fit_for_opportunities(&targets, &facts(c)).0).filter_map(|c| text_of(&c["id"])).collect();
        if !outside.is_empty() {
            ctx.db
                .service_rows(&format!("delete from public.opportunities o where o.workspace_id = $1 and o.company_id = any($2::uuid[]) and {UNTOUCHED}"), &[json!(ws), json!(outside)])
                .await
                .map_err(db_err)?;
        }
        for c in &companies {
            let cid = text_of(&c["id"]).unwrap_or_default();
            if outside.contains(&cid) {
                continue;
            }
            let mut evidence: Vec<OppEvidence> = signals
                .iter()
                .filter(|s| text_of(&s["company_id"]).as_deref() == Some(cid.as_str()))
                .map(|s| {
                    let reason = s["reason"].as_str().map(super::trim).unwrap_or("");
                    let text = super::trim(if reason.is_empty() { s["title"].as_str().unwrap_or("") } else { reason }).to_string();
                    let at = text_of(&s["at"]).unwrap_or_default();
                    let kind = s["kind"].as_str().unwrap_or("").to_string();
                    let fresh_until = text_of(&s["fresh_until"]);
                    OppEvidence {
                        id: text_of(&s["id"]).unwrap_or_default(),
                        weight: strength_of(&kind, s["strength"].as_f64()) * signal_freshness(Some(&at), now, &profile_for(&kind, &settings.profiles), fresh_until.as_deref()),
                        kind,
                        text,
                        verification: s["verification"].as_str().unwrap_or("").into(),
                        confidence: s["confidence"].as_f64(),
                        at,
                        url: text_of(&s["source_url"]),
                        topic_id: text_of(&s["topic_id"]),
                        gap: gap_of(&s["gap"]),
                    }
                })
                .collect();
            evidence.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal));
            if evidence.is_empty() {
                continue;
            }
            let people: Vec<ContactLite> = contacts.iter().filter(|p| text_of(&p["company_id"]).as_deref() == Some(cid.as_str())).map(ContactLite::from_json).collect();
            let mut industry_parts: Vec<String> = Vec::new();
            industry_parts.extend(text_of(&c["category"]));
            if let Some(a) = c["industries"].as_array() {
                industry_parts.extend(a.iter().map(|x| x["name"].as_str().unwrap_or("").to_string()));
            }
            industry_parts.push(profile_match_text(&c["profile"]));
            let company = Company { name: text_of(&c["name"]).unwrap_or_default(), category: text_of(&c["category"]), city: text_of(&c["city"]), industry_text: industry_parts.into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ") };
            let mut candidates: Vec<Candidate> = build_candidates(&company, &evidence, offers, &by_id, &people, now);
            if let Some(local) = &local {
                let ev: Vec<(String, String, String)> = evidence.iter().take(10).map(|e| (e.id.clone(), e.text.clone(), cut(&e.at, 10))).collect();
                let got = local.problems(company.name.clone(), ev, offers.iter().map(|o| o.name.clone()).collect()).await;
                for p in got.unwrap_or_default() {
                    let offer = offers.iter().find(|o| Some(&o.name) == p.offer.as_ref());
                    let key = problem_key(offer.map(|o| o.id.as_str()), &p.problem);
                    if candidates.iter().any(|x| x.problem_key == key) {
                        continue;
                    }
                    let used: Vec<&OppEvidence> = evidence.iter().filter(|e| p.evidence_ids.contains(&e.id)).collect();
                    if used.is_empty() {
                        continue;
                    }
                    let dm = pick_decision_maker(&people, offer);
                    let mut details = rule_details(&company, offer, &p.problem, &used, dm.as_ref(), &by_id, "Potential opportunity");
                    details["problem"]["label"] = json!("AI-inferred problem");
                    let mut topic_ids: Vec<String> = Vec::new();
                    for e in &used {
                        if let Some(t) = e.topic_id.as_ref().filter(|t| !t.is_empty()) {
                            if !topic_ids.contains(t) {
                                topic_ids.push(t.clone());
                            }
                        }
                    }
                    candidates.push(Candidate {
                        offer_id: offer.map(|o| o.id.clone()),
                        problem: p.problem.clone(),
                        problem_key: key,
                        evidence_ids: used.iter().map(|e| e.id.clone()).collect(),
                        topic_ids,
                        contact: dm,
                        match_: 0.6,
                        confidence: 0.5,
                        details,
                        generated_by: "local",
                    });
                    local_n += 1;
                }
            }
            if candidates.is_empty() {
                continue;
            }
            let opportunity = c["opportunity"].as_f64().or_else(|| c["opportunity"].as_str().and_then(|s| s.parse().ok()));
            let rows: Vec<Value> = candidates
                .iter()
                .map(|k| {
                    json!({
                        "company_id": cid,
                        "offer_id": k.offer_id.as_deref().filter(|o| *o != PAIN_OFFER_ID && is_uuid(o)),
                        "contact_id": k.contact.as_ref().map(|d| d.contact_id.clone()),
                        "problem": cut(&k.problem, 300),
                        "problem_key": k.problem_key,
                        "details": k.details,
                        "evidence_ids": k.evidence_ids.iter().take(30).cloned().collect::<Vec<_>>(),
                        "topic_ids": k.topic_ids,
                        "score": jn_opt(candidate_score(opportunity, k.match_)),
                        "confidence": jn(k.confidence),
                        "generated_by": k.generated_by,
                    })
                })
                .collect();
            let r = ctx
                .db
                .service_rows(
                    "insert into public.opportunities (workspace_id, company_id, offer_id, contact_id, problem, problem_key, details, evidence_ids, topic_ids, score, confidence, generated_by)
           select $1, x.company_id, x.offer_id, x.contact_id, x.problem, x.problem_key, x.details, x.evidence_ids, coalesce(x.topic_ids, '{}'), x.score, x.confidence, x.generated_by
           from jsonb_to_recordset($2::jsonb) as x(company_id uuid, offer_id uuid, contact_id uuid, problem text, problem_key text, details jsonb, evidence_ids uuid[], topic_ids uuid[], score integer, confidence real, generated_by text)
           on conflict (workspace_id, company_id, problem_key) do update set
             offer_id = excluded.offer_id,
             contact_id = coalesce(excluded.contact_id, opportunities.contact_id),
             topic_ids = excluded.topic_ids,
             score = excluded.score,
             confidence = excluded.confidence,
             details = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.generated_by <> 'ai' then excluded.details else opportunities.details end,
             generated_by = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.generated_by <> 'ai' then excluded.generated_by else opportunities.generated_by end,
             explained_at = case when opportunities.evidence_ids is distinct from excluded.evidence_ids then null else opportunities.explained_at end,
             evidence_ids = excluded.evidence_ids,
             last_updated_at = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.score is distinct from excluded.score then now() else opportunities.last_updated_at end
           returning (xmax = 0) as inserted",
                    &[json!(ws), json!(Value::Array(rows).to_string())],
                )
                .await
                .map_err(db_err)?;
            for x in r {
                if x["inserted"].as_bool() == Some(true) {
                    created += 1;
                } else {
                    updated += 1;
                }
            }
        }
    }
    Ok((created, updated, local_n))
}

// ---------------------------------------------------------------- 4. cloud explanations

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Explained {
    pub explained: u64,
    pub failed: u64,
    pub cap_reached: bool,
    pub ai_off: bool,
}

pub async fn explain_top(ctx: &TaskCtx, ws: &str, company_ids: Option<&[String]>) -> Result<Explained, TaskError> {
    let mut tally = Explained::default();
    let setup = ctx
        .db
        .service_row(
            "select s.opportunity_ai as ai, public.opportunity_runs_left($1) as left,
           (select m.user_id from public.workspace_members m where m.workspace_id = $1 and m.role in ('owner', 'editor') order by (m.role = 'owner') desc, m.created_at limit 1) as actor
         from (select 1) one left join public.intent_settings s on s.workspace_id = $1",
            &[json!(ws)],
        )
        .await
        .map_err(db_err)?
        .unwrap_or(Value::Null);
    let actor = text_of(&setup["actor"]);
    let Some(actor) = actor.filter(|_| setup["ai"] != json!(false)) else {
        return Ok(Explained { ai_off: true, ..tally });
    };
    let left = num(&setup, "left");
    if left == 0.0 {
        return Ok(Explained { cap_reached: true, ..tally });
    }
    let top = ctx
        .db
        .service_rows(
            "select o.id, o.company_id, c.name, c.category, c.city, o.problem, o.details, o.evidence_ids, w.name as offer_name, w.problems as offer_problems, p.full_name as dm_name, p.role as dm_role
         from public.opportunities o
         join public.companies c on c.id = o.company_id
         left join public.workspace_offers w on w.id = o.offer_id
         left join public.contacts p on p.id = o.contact_id
         where o.workspace_id = $1 and o.explained_at is null and o.status in ('new', 'saved', 'reviewed')
           and ($3::uuid[] is null or o.company_id = any($3::uuid[]))
         order by o.score desc nulls last, o.first_detected_at
         limit $2",
            &[json!(ws), json!(left.min(25.0) as i64), company_ids.map(|c| json!(c)).unwrap_or(Value::Null)],
        )
        .await
        .map_err(db_err)?;
    let deps = ai_deps();
    let out = Arc::new(AtomicBool::new(false));
    let ports = deps.as_ref().map(|d| Arc::new(Watched { inner: (d.ports)(ws, &actor), out: out.clone() }));
    for o in &top {
        if ctx.stopping() {
            break;
        }
        let ids = strings(&o["evidence_ids"]);
        let evidence = ctx
            .db
            .service_rows(
                "select id::text, kind, left(coalesce(nullif(reason, '') || ': ', '') || title, 300) as text, to_char(coalesce(event_at, detected_at), 'YYYY-MM-DD') as date, verification, source_url as url
           from public.company_signals where workspace_id = $1 and id = any($2::uuid[]) and status = 'active'",
                &[json!(ws), json!(ids)],
            )
            .await
            .map_err(db_err)?;
        if evidence.is_empty() {
            continue;
        }
        let (Some(deps), Some(ports)) = (&deps, &ports) else {
            tally.failed += 1;
            continue;
        };
        let input = Arc::new(ExplainInput {
            company: json!({ "name": o["name"], "category": o["category"], "city": o["city"] }),
            problem: o["problem"].as_str().unwrap_or("").into(),
            offer: if o["offer_name"].as_str().is_some_and(|n| !n.is_empty()) { json!({ "name": o["offer_name"], "problems": if o["offer_problems"].is_null() { json!([]) } else { o["offer_problems"].clone() } }) } else { Value::Null },
            decision_maker: if o["dm_name"].as_str().is_some_and(|n| !n.is_empty()) { json!({ "name": o["dm_name"], "role": o["dm_role"] }) } else { Value::Null },
            evidence: evidence.clone(),
        });
        let inp = input.clone();
        let call: crate::api::ai::run::Call = Arc::new(move |model| {
            let inp = inp.clone();
            Box::pin(async move { explain_opportunity(&inp, model).await })
        });
        let id = text_of(&o["id"]).unwrap_or_default();
        let messages = crate::api::ai::run::Messages {
            off: "AI isn't set up for this workspace.".into(),
            unavailable: "AI isn't available right now.".into(),
            not_saved: "The AI run couldn't be recorded.".into(),
            no_cloud: None,
            credits: 1,
        };
        let opts = crate::api::ai::run::RunOpts { feature: "opportunity_explain".into(), target: Some(id.clone()), tier: crate::api::ai::models::Tier::Analysis, call, messages, workspace_id: Some(ws.into()) };
        let result = crate::api::ai::run::run_ai_with(ports.as_ref(), deps.local.clone(), deps.budget.clone(), opts).await;
        let (ai, run_id) = match result {
            crate::api::ai::run::RunResult::Ok { output, run_id } => (output, run_id),
            crate::api::ai::run::RunResult::Err(_) => {
                tally.failed += 1;
                if out.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                continue;
            }
        };
        let rules = parse_details(&o["details"]);
        let known: HashSet<String> = evidence.iter().filter_map(|e| text_of(&e["id"])).collect();
        let mut sections = vec![ai["problem"].clone()];
        sections.extend(ai["evidence"].as_array().cloned().unwrap_or_default());
        sections.extend([ai["solution"].clone(), ai["why"].clone(), ai["approach"].clone(), ai["next_action"].clone()]);
        if keep_cited(&sections, &known).0.is_empty() {
            continue;
        }
        let mut details = rules.clone().unwrap_or_else(|| json!({}));
        let rule = |k: &str| rules.as_ref().map(|r| r[k].clone()).filter(|v| !v.is_null()).unwrap_or(Value::Null);
        details["problem"] = ai["problem"].clone();
        details["evidence"] = if ai["evidence"].as_array().is_some_and(|a| !a.is_empty()) { ai["evidence"].clone() } else { rules.as_ref().map(|r| r["evidence"].clone()).unwrap_or(json!([])) };
        details["solution"] = ai["solution"].clone();
        details["why"] = ai["why"].clone();
        details["approach"] = if ai["approach"].is_null() { rule("approach") } else { ai["approach"].clone() };
        details["next_action"] = if ai["next_action"].is_null() { rule("next_action") } else { ai["next_action"].clone() };
        details["dropped"] = ai["dropped"].clone();
        ctx.db
            .service_rows(
                "update public.opportunities set details = $3::jsonb, generated_by = 'ai', explained_at = now(), ai_run_id = $4, last_updated_at = now() where id = $1 and workspace_id = $2",
                &[json!(id), json!(ws), json!(details.to_string()), json!(run_id)],
            )
            .await
            .map_err(db_err)?;
        tally.explained += 1;
    }
    if !top.is_empty() {
        ctx.log.info("opportunity explanations done", Some(tally_json(ws, &tally, None)));
    }
    Ok(tally)
}

fn tally_json(ws: &str, t: &Explained, extra: Option<Value>) -> Value {
    let mut v = json!({ "workspace_id": ws });
    if let Some(Value::Object(e)) = extra {
        v.as_object_mut().unwrap().extend(e);
    }
    v["explained"] = json!(t.explained);
    v["failed"] = json!(t.failed);
    if t.cap_reached {
        v["capReached"] = json!(true);
    }
    if t.ai_off {
        v["aiOff"] = json!(true);
    }
    v
}

// ---------------------------------------------------------------- entry points

#[derive(Debug, Default, Clone)]
pub struct Refreshed {
    pub mapped: u64,
    pub by_e5: u64,
    pub scored: u64,
    pub created: u64,
    pub updated: u64,
    pub local: u64,
    pub explained: Explained,
}

impl Refreshed {
    pub fn to_json(&self, ws: &str) -> Value {
        tally_json(
            ws,
            &self.explained,
            Some(json!({ "mapped": self.mapped, "byE5": self.by_e5, "scored": self.scored, "created": self.created, "updated": self.updated, "local": self.local })),
        )
    }
}

/// One workspace's pass: topics, scores (due companies, or those given), opportunities and (daily) explanations.
pub async fn refresh_workspace(ctx: &TaskCtx, ws: &str, company_ids: Option<&[String]>, daily: bool, explain: bool) -> Result<Refreshed, TaskError> {
    let now = super::now_ms();
    let (mapped, by_e5) = map_topics(ctx, ws).await?;
    let scored = refresh_scores(ctx, ws, company_ids, daily, now).await?;
    let (created, updated, local) = generate_opportunities(ctx, ws, &scored, now).await?;
    let explained = if explain { explain_top(ctx, ws, None).await? } else { Explained::default() };
    Ok(Refreshed { mapped, by_e5, scored: scored.len() as u64, created, updated, local, explained })
}

use crate::tasks::js;

/// intel_refresh (hourly): new evidence only, no AI.
pub fn intel_refresh(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let workspaces = ctx
            .db
            .service_rows("select w.workspace_id from public.intent_workspaces() w union select distinct o.workspace_id from public.workspace_offers o join public.workspaces x on x.id = o.workspace_id and x.suspended_at is null", &[])
            .await?;
        for w in workspaces {
            if ctx.stopping() {
                break;
            }
            let ws = text_of(&w["workspace_id"]).unwrap_or_default();
            match refresh_workspace(&ctx, &ws, None, false, false).await {
                Ok(r) => {
                    if r.mapped > 0 || r.scored > 0 {
                        ctx.log.info("intel refresh", Some(r.to_json(&ws)));
                    }
                }
                Err(e) => ctx.log.warn("intel refresh failed", Some(json!({ "workspace_id": ws, "error": cut(&e.0, 200) }))),
            }
        }
        Ok(())
    })
}

/// Learns weights for one workspace from its closed deals and stores them (or why not yet): whether it learned.
async fn learn_for_workspace(q: &Tx, ws: &str, now: f64) -> Result<bool, crate::db::DbError> {
    let deals = q
        .query(
            "select d.company_id, d.stage = 'won' as won, coalesce(d.closed_at, d.updated_at)::text as closed_at
       from public.deals d where d.workspace_id = $1 and d.company_id is not null and d.stage in ('won', 'lost')
       order by coalesce(d.closed_at, d.updated_at) desc limit 2000",
            &[json!(ws)],
        )
        .await?;
    let mut ids: Vec<String> = Vec::new();
    for d in &deals {
        if let Some(c) = text_of(&d["company_id"]) {
            if !ids.contains(&c) {
                ids.push(c);
            }
        }
    }
    let signals = if ids.is_empty() {
        vec![]
    } else {
        q.query("select company_id, kind, coalesce(event_at, detected_at)::text as at from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[])", &[json!(ws), json!(ids)]).await?
    };
    let deals: Vec<(String, bool, String)> = deals.iter().map(|d| (text_of(&d["company_id"]).unwrap_or_default(), d["won"].as_bool().unwrap_or(false), text_of(&d["closed_at"]).unwrap_or_default())).collect();
    let signals: Vec<(String, String, String)> = signals.iter().map(|s| (text_of(&s["company_id"]).unwrap_or_default(), text_of(&s["kind"]).unwrap_or_default(), text_of(&s["at"]).unwrap_or_default())).collect();
    let outcome = learn_weights(&deals, &signals, now);
    let stored = match &outcome {
        Ok(l) => l.clone(),
        Err((reason, n)) => json!({ "weights": {}, "deals": n, "reason": reason, "at": js::iso(now) }),
    };
    q.query("insert into public.intent_settings (workspace_id, learned) values ($1, $2::jsonb) on conflict (workspace_id) do update set learned = excluded.learned", &[json!(ws), json!(stored.to_string())])
        .await?;
    Ok(outcome.is_ok())
}

/// intent_daily: the SQL intent pass and learned weights per workspace, then the engine's daily step (decay and the
/// capped AI explanations) and the weekly digest.
pub fn intent_daily(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let workspaces = ctx.db.service_rows("select workspace_id from public.intent_workspaces()", &[]).await?;
        let (mut scored, mut learned, mut failed) = (0f64, 0u64, 0u64);
        for w in &workspaces {
            if ctx.stopping() {
                break;
            }
            let ws = text_of(&w["workspace_id"]).unwrap_or_default();
            let pass: Result<(f64, bool), crate::db::DbError> = async {
                let mut q = ctx.db.as_service().await?;
                let n = q.row("select public.intent_daily($1) as n", &[json!(ws)]).await?.map(|r| num(&r, "n")).unwrap_or(0.0);
                let ok = learn_for_workspace(&q, &ws, super::now_ms()).await?;
                if ok {
                    // The new weights apply at once.
                    q.query("select public.intent_recompute($1, null, null)", &[json!(ws)]).await?;
                }
                q.commit().await?;
                Ok((n, ok))
            }
            .await;
            match pass {
                Ok((n, ok)) => {
                    scored += n;
                    if ok {
                        learned += 1;
                    }
                }
                Err(e) => {
                    failed += 1;
                    ctx.log.warn("intent daily failed", Some(json!({ "workspace_id": ws, "error": cut(&e.message, 200) })));
                    continue;
                }
            }
            if ctx.stopping() {
                break;
            }
            // Opportunities (scores, candidates and the capped AI explanations) supersede intent_match's "Likely need".
            match refresh_workspace(&ctx, &ws, None, true, true).await {
                Ok(r) => ctx.log.info("intel daily", Some(r.to_json(&ws))),
                Err(e) => ctx.log.warn("intent opportunities failed", Some(json!({ "workspace_id": ws, "error": cut(&e.0, 200) }))),
            }
            if ctx.stopping() {
                break;
            }
            if let Err(e) = ctx.db.service_rows("select public.intent_weekly_digest($1)", &[json!(ws)]).await {
                ctx.log.warn("intent digest failed", Some(json!({ "workspace_id": ws, "error": cut(&e.message, 200) })));
            }
        }
        ctx.log.info("intent daily done", Some(json!({ "workspaces": workspaces.len(), "scored": jn(scored), "learned": learned, "failed": failed })));
        Ok(())
    })
}

/// rescore_companies (a job request): fit scores from what is stored, as the person who asked, a page at a time
/// with apply_fit_scores(); then the engine for those companies (or those with new evidence).
pub fn rescore_companies(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "rescore_companies", &payload, |request, progress| async move {
            let ws = request.workspace_id.clone();
            let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This job has no owner.")) };
            let raw = request.payload.get("company_ids").cloned().unwrap_or(Value::Null);
            let ids: Option<Vec<String>> = raw.as_array().map(|a| {
                let mut out: Vec<String> = Vec::new();
                for x in a.iter().filter(|x| crate::tasks::request::is_uuid(x)) {
                    let s = x.as_str().unwrap_or("").to_string();
                    if !out.contains(&s) {
                        out.push(s);
                    }
                }
                out
            });
            if ids.as_ref().is_some_and(Vec::is_empty) {
                return Err(ReqError::permanent("Pick at least one company."));
            }
            let profile = {
                let mut q = c.db.as_user(&user).await?;
                let t = load_targets(&q, &ws).await?;
                q.commit().await?;
                t.score
            };
            progress.report("Re-scoring companies", Some("against your scoring targets"), None);
            let (mut after, mut companies, mut updated): (Option<String>, u64, f64) = (None, 0, 0.0);
            loop {
                let mut q = c.db.as_user(&user).await?;
                let rows = q
                    .query(
                        &format!(
                            "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, {}, c.profile,
               coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status))
                         from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
               {}
             from public.companies c
             where c.workspace_id = $1 and ($2::uuid[] is null or c.id = any($2::uuid[])) and ($3::uuid is null or c.id > $3::uuid)
             order by c.id
             limit $4",
                            company_profile_sql(),
                            lookalike_sql()
                        ),
                        &[json!(ws), ids.as_ref().map(|i| json!(i)).unwrap_or(Value::Null), json!(after), json!(RESCORE_PAGE)],
                    )
                    .await?;
                if rows.is_empty() {
                    q.commit().await?;
                    break;
                }
                let scores: Vec<Value> = rows
                    .iter()
                    .map(|r| {
                        let s = score_stored_company(r, read_lookalike(&r["lookalike_row"]), &profile);
                        json!({ "id": r["id"], "score": jn(s.score), "reasons": s.reasons.iter().map(|x| x.to_json()).collect::<Vec<_>>(), "excluded": s.excluded.map(|e| e.text) })
                    })
                    .collect();
                let n = q.row("select public.apply_fit_scores($1, $2::jsonb) as n", &[json!(ws), json!(Value::Array(scores).to_string())]).await?.map(|r| num(&r, "n")).unwrap_or(0.0);
                q.commit().await?;
                let page = rows.len();
                companies += page as u64;
                updated += n;
                let detail = format!("{}{} scored", super::thousands(companies as f64), ids.as_ref().map(|i| format!(" of {}", super::thousands(i.len() as f64))).unwrap_or_default());
                let percent = ids.as_ref().filter(|i| !i.is_empty()).map(|i| companies as f64 / i.len() as f64 * 100.0);
                progress.report("Re-scoring companies", Some(&detail), percent);
                let last = text_of(&rows[page - 1]["id"]);
                if (page as i64) < RESCORE_PAGE || last.is_none() {
                    break;
                }
                after = last;
            }
            progress.report("Updating intelligence", Some("topics, the four scores and opportunities"), None);
            let intel = refresh_workspace(&c, &ws, ids.as_deref(), false, false).await.map_err(|e| ReqError::retry(e.0))?;
            c.log.info("rescore done", Some(json!({ "companies": companies, "updated": jn(updated), "intel_scored": intel.scored, "opportunities": intel.created })));
            Ok(json!({ "companies": companies, "updated": jn(updated), "scored": intel.scored, "opportunities_created": intel.created }))
        })
        .await
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::super::super::http::fake::FakeHttp;
    use super::super::super::request::testing::{queue, state};
    use super::super::super::testkit::{workspace, Kit};
    use super::*;
    use crate::api::ai::models::{Provider, Tier};
    use crate::api::ai::provider::{FakeModel, Model};
    use crate::api::ai::run::{Choice, FinishRun, Ports, StartRun};

    /// Ports with the workspace's own (fake) key: every run starts, the model is the test's.
    struct FakePorts {
        model: FakeModel,
        runs: Mutex<Vec<String>>,
    }

    impl Ports for FakePorts {
        fn chain(&self) -> BoxFuture<Vec<Choice>> {
            Box::pin(async { vec![Choice { own: true, provider: Provider::Anthropic }] })
        }
        fn api_key(&self, _: &Choice) -> BoxFuture<Result<Option<String>, String>> {
            Box::pin(async { Ok(Some("test-key".into())) })
        }
        fn start(&self, run: StartRun) -> BoxFuture<Result<String, String>> {
            self.runs.lock().unwrap().push(run.feature.clone());
            Box::pin(async { Ok("6f1c2a4e-0000-4000-8000-00000000a1a1".into()) })
        }
        fn finish(&self, _: FinishRun) -> BoxFuture<Option<f64>> {
            Box::pin(async { Some(0.0) })
        }
        fn create_model(&self, _: Provider, _: &str, _: Tier) -> Arc<dyn Model> {
            Arc::new(self.model.clone())
        }
        fn record(&self, _: Value) -> BoxFuture<()> {
            Box::pin(async {})
        }
    }

    /// e5 that places every signal on one topic, and Qwen that names one problem citing the late payments.
    struct FakeLocal {
        topic_passage: String,
    }

    impl LocalIntel for FakeLocal {
        fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
            let target = self.topic_passage.clone();
            Box::pin(async move { Some(texts.iter().map(|t| if t == &target || t.starts_with("query:") { vec![1.0, 0.0] } else { vec![0.0, 1.0] }).collect()) })
        }
        fn problems(&self, _company: String, evidence: Vec<(String, String, String)>, offers: Vec<String>) -> BoxFuture<Option<Vec<LocalProblem>>> {
            Box::pin(async move { Some(vec![LocalProblem { problem: "Suppliers are chasing payments".into(), offer: offers.first().cloned(), evidence_ids: evidence.iter().filter(|e| e.1.contains("Late payments")).map(|e| e.0.clone()).collect() }]) })
        }
    }

    #[test]
    fn maps_scores_finds_opportunities_and_explains_them() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "intel").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(user)]).await;
            kit.owner("insert into public.workspace_offers (workspace_id, name, problems, signals, buyer_titles) values ($1::uuid, 'Credit control', '{late payments}', '{financials,funding}', '{Finance Director}')", &[json!(ws)]).await;
            let co = kit.owner("insert into public.companies (workspace_id, name, category, city, country, website) values ($1::uuid, 'Acme Freight', 'Logistics', 'Leeds', 'UK', 'https://acme.test') returning id::text", &[json!(ws)]).await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            kit.owner("insert into public.contacts (workspace_id, company_id, full_name, role, email) values ($1::uuid, $2::uuid, 'Ann Lee', 'Finance Director', 'ann@acme.test')", &[json!(ws), json!(co)]).await;
            let s1 = kit
                .owner(
                    "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, confidence, source) values ($1::uuid, $2::uuid, 'financials', 'Accounts filed', 'Late payments to suppliers doubled', 0.8, 0.9, 'companies_house') returning id::text",
                    &[json!(ws), json!(co)],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            kit.owner("insert into public.company_signals (workspace_id, company_id, kind, title, strength) values ($1::uuid, $2::uuid, 'funding', 'Raised a Series A', 0.9)", &[json!(ws), json!(co)]).await;
            // A signal only a model can place: e5 puts it on "Late invoices" (the workspace's own problem topic).
            kit.owner("insert into public.intent_topics (workspace_id, kind, slug, name, keywords) values ($1::uuid, 'problem', 'late-invoices', 'Late invoices', '{unpaid invoices}')", &[json!(ws)]).await;
            kit.owner("insert into public.company_signals (workspace_id, company_id, kind, title) values ($1::uuid, $2::uuid, 'news', 'Quarterly update published')", &[json!(ws), json!(co)]).await;
            set_local_intel(Some(Arc::new(FakeLocal { topic_passage: "passage: Late invoices. unpaid invoices".into() })));

            let (ctx, log) = kit.ctx("intel_refresh", FakeHttp::status(500), &[]);
            intel_refresh(ctx.clone(), json!({})).await.unwrap();
            let sig = kit.owner("select s.kind, s.relevance, t.slug, s.detail ->> 'topic_by' as by from public.company_signals s left join public.intent_topics t on t.id = s.topic_id where s.workspace_id = $1::uuid order by s.kind", &[json!(ws)]).await;
            assert!(sig.iter().all(|s| s["relevance"].is_number()), "every signal looked at: {sig:?}");
            let news = sig.iter().find(|s| s["kind"] == "news").unwrap();
            assert_eq!((news["slug"].as_str(), news["by"].as_str()), (Some("late-invoices"), Some("e5")), "{news}");
            let fin = sig.iter().find(|s| s["kind"] == "financials").unwrap();
            assert_eq!(fin["relevance"], json!(1.0), "it names a problem the offer solves");
            let score = kit.owner("select fit, intent, signal, opportunity, explanation -> 'opportunity' ->> 'calculation' as calc from public.company_scores where company_id = $1::uuid", &[json!(co)]).await;
            assert_eq!(score.len(), 1);
            assert!(score[0]["opportunity"].as_f64().unwrap() > 0.0, "{score:?}");
            let opps = kit.owner("select problem, generated_by, details -> 'decision_maker' ->> 'name' as dm, evidence_ids::text[] as ev, explained_at from public.opportunities where workspace_id = $1::uuid order by generated_by, problem", &[json!(ws)]).await;
            assert_eq!(opps.len(), 2, "{opps:?}");
            assert_eq!((opps[0]["problem"].as_str(), opps[0]["generated_by"].as_str(), opps[0]["dm"].as_str()), (Some("Suppliers are chasing payments"), Some("local"), Some("Ann Lee")));
            assert_eq!((opps[1]["problem"].as_str(), opps[1]["generated_by"].as_str()), (Some("late payments"), Some("rules")));
            let line = log.lock().unwrap().iter().find(|l| l.starts_with("info intel_refresh: intel refresh ")).cloned().unwrap();
            assert!(line.contains(r#""byE5":3"#) && line.contains(r#""created":2"#) && line.contains(r#""mapped":3"#), "{line}");
            // Nothing new: nothing mapped or scored, no line.
            let before = log.lock().unwrap().len();
            intel_refresh(ctx.clone(), json!({})).await.unwrap();
            assert_eq!(log.lock().unwrap().len(), before);
            set_local_intel(None);

            // The daily pass explains the top opportunities with the cloud model, citing only the evidence it was given.
            let answer = json!({
                "problem": { "text": "Acme Freight pays its suppliers late.", "evidence_ids": [s1] },
                "supporting": [{ "text": "Late payments to suppliers doubled.", "evidence_ids": [s1] }, { "text": "Something made up entirely.", "evidence_ids": ["nope"] }],
                "solution": { "text": "Credit control would bring payments back on time.", "evidence_ids": [s1] },
                "why": null,
                "approach": { "text": "Open with the late payments their accounts show.", "evidence_ids": [s1] },
                "next_action": { "text": "Email Ann Lee about payment terms.", "evidence_ids": [s1] },
            });
            let model = FakeModel::new(Provider::Anthropic, "fake", vec![FakeModel::object(answer.clone()), FakeModel::object(answer)]);
            let ports = Arc::new(FakePorts { model: model.clone(), runs: Mutex::new(vec![]) });
            let p = ports.clone();
            set_ai_deps(Some(Arc::new(AiDeps { ports: Arc::new(move |_, _| p.clone() as Arc<dyn Ports>), local: None, budget: None })));
            let (ctx, log) = kit.ctx("intent_daily", FakeHttp::status(500), &[]);
            intent_daily(ctx, json!({})).await.unwrap();
            set_ai_deps(None);
            let lines = log.lock().unwrap().clone();
            assert!(lines.iter().any(|l| l.starts_with("info intent_daily: intel daily ") && l.contains(r#""explained":2"#)), "{lines:?}");
            assert!(lines.last().unwrap().starts_with("info intent_daily: intent daily done "), "{lines:?}");
            assert_eq!(ports.runs.lock().unwrap().as_slice(), ["opportunity_explain", "opportunity_explain"]);
            let ex = kit
                .owner("select generated_by, ai_run_id::text, details -> 'problem' ->> 'label' as label, jsonb_array_length(details -> 'evidence') as n, details -> 'why' as why, details ->> 'dropped' as dropped from public.opportunities where workspace_id = $1::uuid", &[json!(ws)])
                .await;
            for e in &ex {
                assert_eq!((e["generated_by"].as_str(), e["label"].as_str(), e["n"].as_i64(), e["dropped"].as_str()), (Some("ai"), Some("AI-inferred problem"), Some(1), Some("1")), "{e}");
            }
            let learned = kit.owner("select learned ->> 'reason' as reason from public.intent_settings where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(learned[0]["reason"], json!("Needs 20 won or lost deals; there are 0."));
            // The prompt fenced the evidence and the model was asked for the explanation's schema.
            let schema = model.seen.lock().unwrap()[0].schema.clone().unwrap();
            assert_eq!(schema["required"].as_array().unwrap().len(), 6);

            // A person's re-score: fit scores as the person, then the engine for that company.
            let (ctx, log) = kit.ctx("rescore_companies", FakeHttp::status(500), &[]);
            let (id, payload) = queue(&kit, &ws, &user, "rescore_companies", json!({ "company_ids": [co, "not-a-uuid"] })).await;
            rescore_companies(ctx.clone(), payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!(s["status"], json!("done"), "{s}");
            assert_eq!((s["result"]["companies"].as_i64(), s["result"]["scored"].as_i64()), (Some(1), Some(1)), "{s}");
            let fit = kit.owner("select fit_score as score, score_reasons from public.companies where id = $1::uuid", &[json!(co)]).await;
            assert!(fit[0]["score"].as_i64().unwrap() > 0, "{fit:?}");
            assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info rescore_companies: rescore done ")));
            let (id, payload) = queue(&kit, &ws, &user, "rescore_companies", json!({ "company_ids": ["nope"] })).await;
            rescore_companies(ctx, payload).await.unwrap();
            assert_eq!(state(&kit, &id).await["error"], json!("Pick at least one company."));
        });
    }
}
