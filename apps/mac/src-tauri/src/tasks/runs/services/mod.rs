//! RunServices for the app (apps/worker/src/playbook-services.ts and its parts): everything a playbook run does to a
//! workspace, through the same database functions and statements the window used. Writes run as the person who
//! started the run (`as_user`), so row-level security and every function's own checks apply; reads of the run's own
//! workspace use the service role with a workspace filter.
//!
//! Calls go by their TypeScript path ("leads.search"); each area's module answers its own:
//! - leads.rs: leads, pipeline, outreach, partners (lead search: OpenStreetMap and Overture with the 7-day cache; enrichment: enrichOneCompany);
//! - journeys.rs: journeys;
//! - pages.rs: pages, commerce;
//! - site.rs: site, searchConsole;
//! - content.rs: content, insights, ads, experiments;
//! - drafts, copy and site.titles go to the run's AI writers (ai.rs); `sender` is here.

pub mod content;
pub mod journeys;
pub mod leads;
pub mod pages;
pub mod site;

use std::sync::Arc;

use serde_json::{json, Value};

use super::ai::RunAi;
use super::types::{OnProgress, Services};
use crate::api::BoxFuture;
use crate::tasks::db::{Db, Tx};
use crate::tasks::http::Http;
use crate::tasks::{Env, TaskLog};

/// RunIdentity: whose run it is.
#[derive(Debug, Clone, PartialEq)]
pub struct RunIdentity {
    pub workspace_id: String,
    pub user_id: String,
    pub run_id: String,
    pub request_id: Option<String>,
}

/// What the database services need.
pub struct DbDeps {
    pub db: Db,
    pub http: Arc<dyn Http>,
    pub env: Arc<Env>,
    pub log: TaskLog,
    pub run: RunIdentity,
    pub ai: Arc<dyn RunAi>,
    /// The app's public address, for referral links and landing pages (APP_URL, else https://climbos.app).
    pub app_url: String,
    /// The job's context (lead search and enrichment run as the lead_search and enrich_company jobs do).
    pub task: crate::tasks::TaskCtx,
    /// Enrichment's settings (EnrichDeps).
    pub enrich: crate::tasks::enrich::EnrichCfg,
    /// The lead finder's sources (None: from the environment, as lead_search builds them).
    pub find: Option<crate::tasks::enrich_sources::lead_search::FindDeps>,
    /// Enrichment politeness between requests to one domain (tests set zero).
    pub enrich_gap_ms: u64,
}

#[derive(Clone)]
pub struct DbServices(pub Arc<DbDeps>);

impl std::ops::Deref for DbServices {
    type Target = DbDeps;
    fn deref(&self) -> &DbDeps {
        &self.0
    }
}

pub fn unknown(area: &str, verb: &str) -> String {
    format!("climbOS can't do {area}.{verb} yet.")
}

impl DbServices {
    pub fn ws(&self) -> &str {
        &self.run.workspace_id
    }

    /// `asService((q) => q.query(sql, params))`.
    pub async fn service_rows(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, String> {
        self.db.service_rows(sql, params).await.map_err(|e| e.message)
    }

    /// A transaction as the run's starter (`asUser`): commit it when the work is done.
    pub async fn user_tx(&self) -> Result<Tx, String> {
        self.db.as_user(&self.run.user_id).await.map_err(|e| e.message)
    }

    /// One statement as the run's starter, in its own transaction.
    pub async fn user_rows(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, String> {
        let mut tx = self.user_tx().await?;
        let rows = tx.query(sql, params).await.map_err(|e| e.message)?;
        tx.commit().await.map_err(|e| e.message)?;
        Ok(rows)
    }

    /// playbookServices' sender(): the business as outreach signs it.
    async fn sender(&self) -> Result<Value, String> {
        let rows = self
            .service_rows(
                "select s.sender_name as business, b.offerings, b.customers, b.website_url as website
             from public.outreach_sender($1) s left join public.business_profiles b on b.workspace_id = $1",
                &[json!(self.ws())],
            )
            .await?;
        let r = rows.into_iter().next().unwrap_or(Value::Null);
        let business = r.get("business").filter(|v| !v.is_null()).cloned().unwrap_or(json!("our team"));
        Ok(json!({ "business": business, "offerings": r.get("offerings").cloned().unwrap_or(Value::Null), "customers": r.get("customers").cloned().unwrap_or(Value::Null), "website": r.get("website").cloned().unwrap_or(Value::Null) }))
    }

    async fn dispatch(self, method: String, args: Vec<Value>, progress: Option<OnProgress>) -> Result<Value, String> {
        let (area, verb) = method.split_once('.').unwrap_or((method.as_str(), ""));
        let first = || args.first().cloned().unwrap_or(Value::Null);
        match (area, verb) {
            ("sender", "") => self.sender().await,
            ("drafts", "draft") => Ok(self.ai.write("draft", first()).await),
            ("drafts", "journeyEmail") => Ok(self.ai.write("journeyEmail", first()).await),
            ("copy", "write") => Ok(self.ai.write("copy", first()).await),
            ("site", "writeTitles") => Ok(self.ai.write("titles", first()).await),
            ("leads" | "pipeline" | "outreach" | "partners", _) => leads::call(&self, area, verb, args, progress).await,
            ("journeys", _) => journeys::call(&self, area, verb, args, progress).await,
            ("pages" | "commerce", _) => pages::call(&self, area, verb, args, progress).await,
            ("site" | "searchConsole", _) => site::call(&self, area, verb, args, progress).await,
            ("content" | "insights" | "ads" | "experiments", _) => content::call(&self, area, verb, args, progress).await,
            _ => Err(unknown(area, verb)),
        }
    }
}

impl Services for DbServices {
    fn call(&self, method: &str, args: Vec<Value>, progress: Option<OnProgress>) -> BoxFuture<Result<Value, String>> {
        Box::pin(self.clone().dispatch(method.to_string(), args, progress))
    }
}

/// Test help for each area's database tests: services on a temporary cluster as `user` in `ws` for run `run_id`, with
/// the writers `ai` (FakeAi below answers from a closure) and lead search through `find` (None: the environment's sources).
#[cfg(test)]
pub mod testing {
    use std::sync::Arc;

    use serde_json::Value;

    use super::{DbDeps, DbServices, RunIdentity};
    use crate::api::BoxFuture;
    use crate::tasks::runs::ai::RunAi;

    /// Answers a writer's call: (kind, input) -> outcome.
    pub type Answer = Box<dyn Fn(&str, &Value) -> Value + Send + Sync>;

    pub struct FakeAi(pub Answer);

    /// Enrichment with nothing reaching a mail server, the team ledger or a paid provider.
    pub fn enrich_cfg() -> crate::tasks::enrich::EnrichCfg {
        use crate::tasks::enrich::verify::Mx;
        crate::tasks::enrich::EnrichCfg {
            paid_cost_credits: 1.0,
            relay: Arc::new(crate::api::budget::RelayBudget::new(Arc::new(|| None), Arc::new(String::new))),
            resolver: Arc::new(|_d: String| Box::pin(async { Mx::NoDomain })),
            hooks: Default::default(),
            known_website_online: false,
            bc_poll_ms: 0,
            reacher_backoff_ms: [0; 4],
            poll_ms: 0,
            now: crate::tasks::enrich::real_now(),
        }
    }

    impl RunAi for FakeAi {
        fn write(&self, kind: &str, input: Value) -> BoxFuture<Value> {
            let v = (self.0)(kind, &input);
            Box::pin(async move { v })
        }
    }

    pub fn services(ctx: &crate::tasks::TaskCtx, ws: &str, user: &str, run_id: &str, ai: Arc<dyn RunAi>, find: Option<crate::tasks::enrich_sources::lead_search::FindDeps>) -> DbServices {
        DbServices(Arc::new(DbDeps {
            db: ctx.db.clone(),
            http: ctx.http.clone(),
            env: ctx.env.clone(),
            log: ctx.log.clone(),
            run: RunIdentity { workspace_id: ws.into(), user_id: user.into(), run_id: run_id.into(), request_id: None },
            ai,
            app_url: "https://climbos.app".into(),
            task: ctx.clone(),
            enrich: enrich_cfg(),
            find,
            enrich_gap_ms: 0,
        }))
    }
}
