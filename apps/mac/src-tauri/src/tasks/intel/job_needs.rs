//! The job posts' needs for the weekly watch (apps/worker/src/profiles.ts jobPosts, ruleJobNeeds, prepareJobNeeds,
//! writeJobNeeds, queueProfile, with packages/leads/src/profile needs.ts and aggregate.ts), and politeMap
//! (packages/leads/src/polite.ts).
//!
//! A careers board's roles become posts; each post's needs (the tools it names, initiatives, team, level, place,
//! remote, pay) come from the rules, with this Mac's models where their switches are on (`models::app_needs_models`).
//! A post whose job_needs fact is fresh (read within 7 days) is reused. The needs are stored as public facts and the
//! company's hiring-need signals are added from them.

mod models;
mod polite;
mod rules;

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

pub use models::{app_needs_models, classify_departments, extract_job_needs, find_quote, labelled_titles, qwen_initiatives, NeedsModels, NeedsProvider, NeedsSteps, TITLE_THRESHOLD};
pub use polite::{polite_map, PoliteOptions, PoliteResult};
pub use rules::{dedupe_posts, initiatives, need_signals, post_key, rule_needs, Initiative, JobNeeds, JobPostInput, NeedTool, Quoted, UniquePost};

use super::boards::{record_fact_quietly, FactInput};
use super::signals::{insert_signals, SignalDraft};
use super::watch::Job;
use super::watch_task::WatchTarget;
use super::{cut, date_parse};
use crate::db::DbError;
use crate::tasks::db::{Db, Tx};

pub const PROFILE_MAX_AGE_DAYS: f64 = 30.0;
pub const NEEDS_MAX_AGE_DAYS: f64 = 7.0;
/// Companies one background profile run takes.
pub const PROFILE_BATCH: i64 = 100;
/// The profile version a fresh profile carries (profile.ts PROFILE_VERSION).
pub const PROFILE_VERSION: &str = "profile:v1";
const DAY_MS: f64 = 86_400_000.0;

/// The company whose posts are read (profiles.ts NeedsTarget).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NeedsTarget {
    pub workspace_id: String,
    pub company_id: String,
    pub website: Option<String>,
    pub domain: Option<String>,
    pub name: Option<String>,
}

impl NeedsTarget {
    /// The watch's company (it has no name: the employer's own products then aren't left out).
    pub fn of(t: &WatchTarget) -> NeedsTarget {
        NeedsTarget { workspace_id: t.workspace_id.clone(), company_id: t.company_id.clone(), website: Some(t.website.clone()), domain: t.domain.clone(), name: None }
    }

    /// The subject a company's public facts are filed under: its domain, else its website.
    fn subject(&self) -> Option<&str> {
        self.domain.as_deref().or(self.website.as_deref())
    }
}

/// The fact key for a post (fact keys are at most 200 characters).
fn fact_key(key: &str) -> String {
    cut(key, 200)
}

/// jobPosts: a careers board's roles as posts, each with its own page when the feed gives one, else the board's.
pub fn job_posts(jobs: &[Job], provider: &str, board_url: &str) -> Vec<JobPostInput> {
    jobs.iter()
        .map(|j| JobPostInput {
            title: j.title.clone(),
            department: j.department.clone(),
            location: j.location.clone(),
            text: j.text.clone(),
            url: j.url.clone().unwrap_or_else(|| board_url.to_string()),
            source: provider.to_string(),
            ..Default::default()
        })
        .collect()
}

/// ruleJobNeeds: rules only, no reads (for callers already inside a transaction).
pub fn rule_job_needs(posts: &[JobPostInput], employer: Option<&str>) -> Vec<JobNeeds> {
    dedupe_posts(posts).iter().map(|p| rule_needs(p, employer)).collect()
}

/// What prepareJobNeeds read.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PreparedNeeds {
    pub needs: Vec<JobNeeds>,
    pub reused: usize,
    pub read: usize,
}

/// prepareJobNeeds: each post's needs. A post whose job_needs fact is fresh (the same post, read within 7 days) is
/// reused without reading it again; the rest go through the rules and the models `provider` gives (None: the rules
/// only). Run outside a transaction (models take seconds); stops reading with Qwen when `stopping` says so. Err when
/// a model failed (the caller then keeps the rules, as the TypeScript's `.catch(() => null)`).
pub async fn prepare_job_needs(db: &Db, t: &NeedsTarget, posts: &[JobPostInput], provider: Option<&dyn NeedsProvider>, stopping: &(dyn Fn() -> bool + Sync), now_ms: f64) -> Result<PreparedNeeds, String> {
    let unique = dedupe_posts(posts);
    if unique.is_empty() {
        return Ok(PreparedNeeds::default());
    }
    let mut known: HashMap<String, JobNeeds> = HashMap::new();
    if let Some(subject) = t.subject() {
        let facts = db
            .service_rows("select fact_key, value, (extract(epoch from observed_at) * 1000)::float8 as at from public.facts_for($1, array['job_needs'])", &[json!(subject)])
            .await
            .unwrap_or_default();
        for f in facts {
            let fresh = f["at"].as_f64().or_else(|| f["at"].as_str().and_then(|s| s.parse().ok())).filter(|at| at.is_finite()).is_some_and(|at| now_ms - at < NEEDS_MAX_AGE_DAYS * DAY_MS);
            if let (true, Some(key), Some(value)) = (fresh, f["fact_key"].as_str(), JobNeeds::from_json(&f["value"])) {
                known.insert(key.to_string(), value);
            }
        }
    }
    let mut fresh: Vec<JobNeeds> = Vec::new();
    let mut todo: Vec<JobPostInput> = Vec::new();
    for p in &unique {
        match known.get(&fact_key(&p.key)) {
            Some(k) => {
                let mut n = k.clone();
                for s in &p.sources {
                    if !n.sources.contains(s) {
                        n.sources.push(s.clone());
                    }
                }
                fresh.push(n);
            }
            // The deduplicated post (its text and pay merged) is read again.
            None => todo.push(p.post.clone()),
        }
    }
    let mut read: Vec<JobNeeds> = Vec::new();
    if !todo.is_empty() {
        let m = match provider {
            Some(p) => p.needs().await,
            None => None,
        };
        let models = m.as_ref().map(|(m, s)| (m.as_ref(), *s));
        // extractJobNeeds deduplicates again: as in the TypeScript, a post read again lists its first source only.
        read = extract_job_needs(&todo, models, stopping, t.name.as_deref()).await?;
    }
    let (reused, n_read) = (fresh.len(), read.len());
    fresh.extend(read);
    Ok(PreparedNeeds { needs: fresh, reused, read: n_read })
}

/// writeJobNeeds: stores each post's needs as a public fact and adds the company's hiring-need signals (each once).
/// Returns the signals added.
pub async fn write_job_needs(q: &Tx, t: &NeedsTarget, needs: &[JobNeeds], off: &HashSet<String>, at: Option<&str>) -> Result<Vec<SignalDraft>, DbError> {
    if needs.is_empty() {
        return Ok(vec![]);
    }
    let at = at.map(str::to_string).unwrap_or_else(crate::tasks::js::now_iso);
    if let Some(subject) = t.subject() {
        for n in needs {
            let value = n.to_json();
            let key = fact_key(&n.key);
            let source = n.sources.first().map(String::as_str).unwrap_or("job_post");
            record_fact_quietly(q, FactInput { subject, kind: "job_needs", key: &key, value: &value, source, evidence_url: Some(&n.url), observed_at: &at, confidence: 0.7, verification: "inferred" }).await?;
        }
    }
    insert_signals(q, &t.workspace_id, Some(&t.company_id), None, &need_signals(needs, &at, 5), off).await
}

/// profile.ts profileFresh: the current version, read within `max_age_days`.
pub fn profile_fresh(p: &Value, now_ms: f64, max_age_days: f64) -> bool {
    let (Some(at), Some(version)) = (p["at"].as_str().filter(|a| !a.is_empty()), p["version"].as_str()) else { return false };
    version == PROFILE_VERSION && date_parse(at).is_some_and(|at| now_ms - at < max_age_days * DAY_MS)
}

/// queueProfile: queues a profile run for a company unless its profile is fresh or it is already waiting. Background
/// runs are batched: the company joins the workspace's waiting background run (up to PROFILE_BATCH companies).
/// Returns the request id, or None when nothing was queued.
pub async fn queue_profile(q: &Tx, ws: &str, company_id: &str, force: bool, now_ms: f64) -> Result<Option<String>, DbError> {
    let Some(c) = q.row("select profile, website from public.companies where id = $1 and workspace_id = $2", &[json!(company_id), json!(ws)]).await? else { return Ok(None) };
    if c["website"].as_str().is_none_or(str::is_empty) {
        return Ok(None);
    }
    if !force && profile_fresh(&c["profile"], now_ms, PROFILE_MAX_AGE_DAYS) {
        return Ok(None);
    }
    let waiting = q
        .query(
            "select 1 from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status in ('queued', 'running')
       and (payload ->> 'company_id' = $2 or coalesce(payload -> 'company_ids', '[]'::jsonb) ? $2) limit 1",
            &[json!(ws), json!(company_id)],
        )
        .await?;
    if !waiting.is_empty() {
        return Ok(None);
    }
    let joined = q
        .row(
            "update public.job_requests set payload = jsonb_set(payload, '{company_ids}', payload -> 'company_ids' || to_jsonb($2::text)), updated_at = now()
     where id = (select id from public.job_requests where workspace_id = $1 and kind = 'company_profile' and status = 'queued' and requested_by is null
                   and jsonb_typeof(payload -> 'company_ids') = 'array' and jsonb_array_length(payload -> 'company_ids') < $3
                 order by created_at desc limit 1 for update skip locked)
     returning id",
            &[json!(ws), json!(company_id), json!(PROFILE_BATCH)],
        )
        .await?;
    if let Some(id) = joined.as_ref().and_then(|r| super::text_of(&r["id"])) {
        return Ok(Some(id));
    }
    let r = q
        .row(
            "insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1, 'company_profile', $2::jsonb, null) returning id",
            &[json!(ws), json!(json!({ "company_ids": [company_id], "trigger": "background" }).to_string())],
        )
        .await?;
    let id = r.as_ref().and_then(|r| super::text_of(&r["id"])).unwrap_or_default();
    q.query("select public.dispatch_job_request($1)", &[json!(id)]).await?;
    Ok(Some(id))
}

#[cfg(test)]
mod tests;
