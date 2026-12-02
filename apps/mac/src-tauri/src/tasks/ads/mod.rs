//! The ads tasks (apps/worker/src/tasks/ads.ts). Nothing here decides whether to spend: the ads migration only lets a
//! campaign be approved or live with a matching owner approval, and these tasks check that again before every
//! platform call.
//!
//! - `ads_launch` (every 5 minutes, and queued when an owner approves or someone asks to resume) claims each campaign
//!   in the database (ads_claim_launch) before any platform call, creates it on Meta or Google paused, records the
//!   platform ids at once, then enables it and records it live. A campaign with platform ids already recorded is
//!   never created again: a complete, unchanged one is switched on, anything else is paused and held for an owner.
//! - `ads_sync` (hourly) records each account's daily spend, daily insights into daily_facts (only whole,
//!   one-currency totals), lifetime spend per campaign, and pushes lowered or newly approved budgets.
//! - `ads_guard` (every 10 minutes, and queued by the pause button) pauses campaigns whose spend could pass their
//!   approved cap or the workspace's monthly cap, ended ones and ones people asked to pause.
//!
//! Dry run: without platform credentials (a connection with sealed tokens, CONNECTIONS_KEY, and for Google
//! GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) nothing reaches a platform; ads_launch
//! records the exact calls it would have made (ad_campaign_drafts.last_dry_run) and leaves the campaign approved.

pub mod clients;
pub mod rules;

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::db::{num, text};
use super::http::Http;
use super::{js, TaskCtx, TaskError, TaskFuture, TaskResult};
use clients::{AdsFail, Google, Meta, MetaSettings, Plan, Recorder};

/// A claim older than this belongs to a run that died (runs on the ads queue never overlap).
pub const STALE_LAUNCH_CLAIM_MINUTES: i64 = 30;
/// Spend synced longer ago than this is too old to trust (ads_sync runs hourly).
pub const SPEND_STALE_HOURS: f64 = 3.0;

// ---------------------------------------------------------------- settings and credentials

/// ads.ts `AdsEnv`, from the worker's environment.
#[derive(Debug, Clone, Default)]
pub struct AdsEnv {
    pub connections_key: Option<String>,
    pub google_developer_token: Option<String>,
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
    pub meta_app_secret: Option<String>,
}

impl AdsEnv {
    pub fn read(env: &super::Env) -> Self {
        AdsEnv {
            connections_key: env.get("CONNECTIONS_KEY"),
            google_developer_token: env.get("GOOGLE_ADS_DEVELOPER_TOKEN"),
            google_client_id: env.get("GOOGLE_CLIENT_ID"),
            google_client_secret: env.get("GOOGLE_CLIENT_SECRET"),
            meta_app_secret: env.get("META_APP_SECRET"),
        }
    }
}

/// One ad account (the campaign query's `account`).
#[derive(Debug, Clone)]
pub struct Account {
    pub id: String,
    pub workspace_id: String,
    pub platform: String,
    pub external_account_id: String,
    pub currency: String,
    pub settings: Value,
    pub connection_id: Option<String>,
}

impl Account {
    fn from(v: &Value) -> Self {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        Account {
            id: s("id"),
            workspace_id: s("workspace_id"),
            platform: s("platform"),
            external_account_id: s("external_account_id"),
            currency: s("currency"),
            settings: v.get("settings").cloned().unwrap_or(json!({})),
            connection_id: v.get("connection_id").and_then(Value::as_str).map(String::from),
        }
    }
    fn setting(&self, k: &str) -> Option<String> {
        self.settings.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from)
    }
    fn label(&self) -> &'static str {
        if self.platform == "meta" {
            "Meta"
        } else {
            "Google Ads"
        }
    }
}

/// Everything a task needs to talk to one ad account.
pub enum Platform {
    Meta(Meta),
    Google(Google, String),
}

impl Platform {
    /// ads.ts `platformFor`.
    pub fn for_account(account: &Account, access_token: &str, http: Arc<dyn Http>, developer_token: &str, proof: Option<String>) -> Result<Self, AdsFail> {
        if account.platform == "meta" {
            return Ok(Platform::Meta(Meta::new(http, access_token, &account.external_account_id, proof)?));
        }
        let login = account.setting("login_customer_id");
        Ok(Platform::Google(Google::new(http, &account.external_account_id, login.as_deref(), developer_token, access_token)?, account.currency.clone()))
    }

    pub async fn launch_paused(&self, plan: &Plan, account: &Account) -> Result<(String, Value), AdsFail> {
        match self {
            Platform::Meta(m) => {
                let Some(page_id) = account.setting("page_id") else {
                    return Err(AdsFail::api("Add the Facebook Page id to this ad account first.", false));
                };
                let settings = MetaSettings { page_id, pixel_id: account.setting("pixel_id"), instagram_user_id: account.setting("instagram_user_id") };
                let ids = m.launch_paused(plan, &settings).await?;
                Ok((rules::js_string(ids.get("campaignId")), ids))
            }
            Platform::Google(g, _) => {
                let ids = g.launch_paused(plan).await?;
                Ok((rules::js_string(ids.get("campaignId")), ids))
            }
        }
    }

    pub async fn enable(&self, ids: &Value) -> Result<(), AdsFail> {
        match self {
            Platform::Meta(m) => m.enable(&json!({ "campaignId": ids.get("campaignId"), "adSetId": ids.get("adSetId"), "adIds": ids.get("adIds").cloned().unwrap_or(json!([])) })).await,
            Platform::Google(g, _) => {
                if rules::truthy(ids.get("campaign")) {
                    g.set_campaign_status(&rules::js_string(ids.get("campaign")), "ENABLED").await?;
                }
                Ok(())
            }
        }
    }

    pub async fn pause(&self, platform_campaign_id: &str, ids: &Value) -> Result<(), AdsFail> {
        match self {
            Platform::Meta(m) => m.set_status(platform_campaign_id, "PAUSED").await,
            Platform::Google(g, _) => g.set_campaign_status(&rules::js_string(ids.get("campaign")), "PAUSED").await,
        }
    }

    pub async fn set_budget(&self, ids: &Value, minor: f64) -> Result<(), AdsFail> {
        match self {
            Platform::Meta(m) => m.set_ad_set_daily_budget(&rules::js_string(ids.get("adSetId")), minor).await,
            Platform::Google(g, cur) => g.set_budget(&rules::js_string(ids.get("budget")), minor, cur).await,
        }
    }

    pub async fn insights(&self, since: &str, until: &str, campaign_ids: &[String], currency: &str) -> Result<Vec<rules::CampaignDay>, AdsFail> {
        match self {
            Platform::Meta(m) => m.insights(since, until, campaign_ids, currency).await,
            Platform::Google(g, _) => g.insights(since, until, campaign_ids, currency).await,
        }
    }
}

/// The live platform for an account, or why this is a dry run (`Err(reason)`). Never logs or returns tokens.
pub enum Resolved {
    Live(Platform),
    Dry(String),
}

/// What ads.ts's `resolvePlatform` reads from the database, kept apart so tests can swap the platform.
pub type PlatformFn = Arc<dyn Fn(Account) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Resolved, AdsFail>> + Send>> + Send + Sync>;

/// ads.ts `resolvePlatform`.
pub async fn resolve_platform(ctx: &TaskCtx, account: &Account, env: &AdsEnv) -> Result<Resolved, AdsFail> {
    let dry = |s: &str| Ok(Resolved::Dry(s.to_string()));
    let Some(connection) = &account.connection_id else { return dry("No connected ad account (only details typed in).") };
    let Some(key) = &env.connections_key else { return dry("CONNECTIONS_KEY isn't set on the worker.") };
    if account.platform == "google" && env.google_developer_token.is_none() {
        return dry("GOOGLE_ADS_DEVELOPER_TOKEN isn't set.");
    }
    let row = ctx
        .db
        .service_row("select secret_ciphertext, status from public.connections where id = $1 and workspace_id = $2", &[json!(connection), json!(account.workspace_id)])
        .await?;
    let sealed = row.as_ref().and_then(|r| text(r, "secret_ciphertext"));
    let Some(sealed) = sealed.filter(|s| !s.is_empty() && row.as_ref().and_then(|r| text(r, "status")).as_deref() != Some("revoked")) else {
        return dry("The ad connection has no tokens.");
    };
    let Some(key) = crate::api::secrets::parse_key(key) else {
        // unseal() throws "CONNECTIONS_KEY must be 32 bytes", caught as a dry run.
        return dry("The ad connection's tokens couldn't be opened.");
    };
    let tokens: Value = match crate::api::secrets::open(&sealed, &key, None).ok().and_then(|t| serde_json::from_str(&t).ok()) {
        Some(t) => t,
        None => return dry("The ad connection's tokens couldn't be opened."),
    };
    let mut access = tokens.get("access_token").and_then(Value::as_str).map(String::from);
    if account.platform == "google" {
        let refresh = tokens.get("refresh_token").and_then(Value::as_str).filter(|s| !s.is_empty());
        let (Some(refresh), Some(id), Some(secret)) = (refresh, &env.google_client_id, &env.google_client_secret) else {
            return dry("Google sign-in for ads isn't fully set up.");
        };
        access = Some(clients::refresh_google_access_token(&*ctx.http, id, secret, refresh).await?);
    }
    let Some(access) = access.filter(|a| !a.is_empty()) else { return dry("The ad connection has no access token.") };
    if account.platform == "meta" {
        if let Some(exp) = tokens.get("expires_at").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if parse_ms(exp).is_some_and(|t| t <= now_ms()) {
                return dry("The Meta sign-in has expired. Connect Meta again.");
            }
        }
        let proof = env.meta_app_secret.as_ref().map(|s| hex::encode(super::crypto::hmac_sha256(s.as_bytes(), access.as_bytes())));
        return Ok(Resolved::Live(Platform::for_account(account, &access, ctx.http.clone(), "", proof)?));
    }
    Ok(Resolved::Live(Platform::for_account(account, &access, ctx.http.clone(), env.google_developer_token.as_deref().unwrap_or(""), None)?))
}

fn now_ms() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64
}

/// `Date.parse` of an ISO time.
fn parse_ms(s: &str) -> Option<f64> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis() as f64)
}

/// What the three tasks share: the context, how to reach a platform, and the clock.
#[derive(Clone)]
pub struct Deps {
    pub env: AdsEnv,
    pub now_ms: Option<f64>,
    /// Tests replace the platform; by default it comes from the account's connection.
    pub platform: Option<PlatformFn>,
}

impl Deps {
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        Deps { env: AdsEnv::read(&ctx.env), now_ms: None, platform: None }
    }
    fn now(&self) -> f64 {
        self.now_ms.unwrap_or_else(now_ms)
    }
    async fn platform(&self, ctx: &TaskCtx, account: &Account) -> Result<Resolved, AdsFail> {
        match &self.platform {
            Some(f) => f(account.clone()).await,
            None => resolve_platform(ctx, account, &self.env).await,
        }
    }
}

// ---------------------------------------------------------------- rows

/// ads.ts `CAMPAIGN_SELECT`, with the times as milliseconds for reading here.
const CAMPAIGN_SELECT: &str = "
  select d.*, public.ad_campaign_hash(d) as plan_hash, json_build_object('id', a.id, 'workspace_id', a.workspace_id, 'platform', a.platform,
    'external_account_id', a.external_account_id, 'currency', a.currency, 'settings', a.settings,
    'connection_id', a.connection_id) as account,
    floor(extract(epoch from d.start_at) * 1000)::float8 as start_ms, floor(extract(epoch from d.end_at) * 1000)::float8 as end_ms,
    floor(extract(epoch from d.launched_at) * 1000)::float8 as launched_ms
  from public.ad_campaign_drafts d join public.ad_accounts a on a.id = d.ad_account_id";

#[derive(Debug, Clone)]
pub struct Campaign {
    pub row: Value,
    pub id: String,
    pub workspace_id: String,
    pub ad_account_id: String,
    pub status: String,
    pub currency: String,
    pub account: Account,
    pub platform_campaign_id: Option<String>,
    pub platform_ids: Value,
    pub plan_hash: String,
}

impl Campaign {
    fn from(row: Value) -> Self {
        let s = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        Campaign {
            id: s("id"),
            workspace_id: s("workspace_id"),
            ad_account_id: s("ad_account_id"),
            status: s("status"),
            currency: s("currency"),
            account: Account::from(row.get("account").unwrap_or(&Value::Null)),
            platform_campaign_id: row.get("platform_campaign_id").and_then(Value::as_str).map(String::from),
            platform_ids: row.get("platform_ids").filter(|v| !v.is_null()).cloned().unwrap_or(json!({})),
            plan_hash: s("plan_hash"),
            row,
        }
    }
    fn n(&self, k: &str) -> f64 {
        num(&self.row, k)
    }
    fn set(&self, k: &str) -> bool {
        self.row.get(k).is_some_and(|v| !v.is_null())
    }
    /// ads.ts `toPlan`.
    pub fn plan(&self) -> Plan {
        let r = &self.row;
        Plan {
            name: text(r, "name").unwrap_or_default(),
            objective: text(r, "objective").unwrap_or_default(),
            audience: r.get("audience").cloned().unwrap_or(json!({})),
            creatives: r.get("creatives").and_then(Value::as_array).cloned().unwrap_or_default(),
            landing_url: text(r, "landing_url").unwrap_or_default(),
            url_tags: text(r, "url_tags"),
            daily_budget_minor: self.n("daily_budget_minor"),
            lifetime_cap_minor: self.n("lifetime_cap_minor"),
            currency: self.currency.clone(),
            start_ms: self.n("start_ms"),
            end_ms: self.n("end_ms"),
        }
    }
    fn meta(&self) -> Value {
        json!({ "campaign_id": self.id, "workspace_id": self.workspace_id, "platform": self.account.platform })
    }
}

/// `{...a, ...b}` for log fields.
fn with(base: &Value, extra: Value) -> Value {
    let mut m: Map<String, Value> = base.as_object().cloned().unwrap_or_default();
    if let Value::Object(e) = extra {
        m.extend(e);
    }
    Value::Object(m)
}

/// An error for storing on the campaign (people see it): tokens taken out first.
fn error_text(message: &str) -> String {
    js::slice(&rules::redact_string(message), 900)
}

fn has_any(ids: Option<&Value>) -> bool {
    ids.and_then(Value::as_object).is_some_and(|o| {
        o.values().any(|v| match v {
            Value::Array(a) => !a.is_empty(),
            Value::Null => false,
            Value::String(s) => !s.is_empty(),
            _ => true,
        })
    })
}

async fn approval_matches(ctx: &TaskCtx, id: &str) -> Result<bool, AdsFail> {
    let r = ctx.db.service_row("select public.ad_approval_matches(d) as ok from public.ad_campaign_drafts d where d.id = $1", &[json!(id)]).await?;
    Ok(r.and_then(|r| r.get("ok").and_then(Value::as_bool)) == Some(true))
}

fn read_campaign_payload(payload: &Value) -> Option<String> {
    payload.get("campaign_id").and_then(Value::as_str).filter(|s| uuid::Uuid::parse_str(s).is_ok() && s.len() == 36).map(String::from)
}

fn to_task_error(e: AdsFail) -> TaskError {
    TaskError(e.message)
}

// ---------------------------------------------------------------- ads_launch

pub fn ads_launch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run_launch(&ctx, &deps, &payload).await
    })
}

pub async fn run_launch(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    let only = read_campaign_payload(payload);
    recover_stale_claims(ctx, deps).await.map_err(to_task_error)?;
    let due = ctx
        .db
        .service_rows(
            &format!(
                "{CAMPAIGN_SELECT}
           where ((d.status = 'approved' and d.pause_requested_at is null) or (d.status = 'paused' and d.resume_requested_at is not null))
             and d.launch_token is null and d.launch_hold is null
             and ($1::uuid is null or d.id = $1::uuid)
           order by d.updated_at limit 20"
            ),
            &[only.map(Value::String).unwrap_or(Value::Null)],
        )
        .await?;
    for row in due {
        if ctx.stopping() {
            break;
        }
        let c = Campaign::from(row);
        if let Err(e) = launch_one(ctx, deps, &c).await {
            ctx.log.warn("ads launch failed", Some(with(&c.meta(), json!({ "error": rules::redact_string(&e.message) }))));
            if e.api && e.retryable {
                return Err(TaskError(e.message));
            }
        }
    }
    Ok(())
}

/// Claims left by a run that died: pause whatever it recorded and hold the campaign for a person. Never relaunched.
async fn recover_stale_claims(ctx: &TaskCtx, deps: &Deps) -> Result<(), AdsFail> {
    let stale = ctx
        .db
        .service_rows(
            &format!(
                "{CAMPAIGN_SELECT}
         where d.launch_token is not null and d.launch_claimed_at < now() - make_interval(mins => $1)
         order by d.launch_claimed_at limit 20"
            ),
            &[json!(STALE_LAUNCH_CLAIM_MINUTES)],
        )
        .await?;
    for row in stale {
        let c = Campaign::from(row);
        let label = c.account.label();
        let mut paused = String::new();
        if let Some(pid) = &c.platform_campaign_id {
            let r = async {
                match deps.platform(ctx, &c.account).await? {
                    Resolved::Dry(why) => Err(AdsFail::other(why)),
                    Resolved::Live(p) => p.pause(pid, &c.platform_ids).await,
                }
            }
            .await;
            match r {
                Ok(()) => paused = format!(" It paused campaign {pid} on {label}."),
                Err(e) => {
                    ctx.log.error("couldn't pause a half-launched campaign", Some(with(&c.meta(), json!({ "error": rules::redact_string(&e.message) }))));
                    paused = format!(" It couldn't pause campaign {pid} on {label}: pause it there by hand.");
                }
            }
        }
        let reason = format!(
            "climbOS stopped part-way through launching this campaign.{paused} Check the {label} ad account for a copy it may have made, then clear the hold to launch it again."
        );
        ctx.db.service_rows("select public.ads_hold_launch($1, $2, $3)", &[json!(c.id), c.row.get("launch_token").cloned().unwrap_or(Value::Null), json!(reason)]).await?;
        ctx.log.warn("stale launch claim; campaign held for a person to check", Some(c.meta()));
    }
    Ok(())
}

async fn launch_one(ctx: &TaskCtx, deps: &Deps, c: &Campaign) -> Result<(), AdsFail> {
    let resume = c.status == "paused";
    let now = deps.now();
    let meta = c.meta();
    // Re-check the approval, and that this month's spend is known, before anything reaches the platform.
    if !approval_matches(ctx, &c.id).await? {
        ctx.log.warn("approval no longer matches; not launching", Some(meta));
        return Ok(());
    }
    let spend = workspace_spend(ctx, &c.workspace_id, now, Some(&c.currency)).await?;
    if let Some(why) = spend.unknown {
        ctx.log.warn("ad spend unknown; not launching", Some(with(&meta, json!({ "why": why }))));
        ctx.db
            .service_rows("select public.ads_record_sync($1, null, null, $2)", &[json!(c.id), json!(format!("Waiting to launch until this month's ad spend can be checked. {why}"))])
            .await?;
        return Ok(());
    }
    let platform = match deps.platform(ctx, &c.account).await? {
        Resolved::Live(p) => p,
        Resolved::Dry(why) => {
            if !resume && rules::truthy(c.row.get("last_dry_run")) {
                return Ok(());
            }
            let rec = Arc::new(Recorder::default());
            let fake = Platform::for_account(&c.account, "dry-run", rec.clone(), "dry-run", None)?;
            let mut note = format!("Dry run: {why} Nothing was sent.");
            let r = async {
                if resume {
                    fake.enable(&c.platform_ids).await
                } else {
                    let (_, ids) = fake.launch_paused(&c.plan(), &c.account).await?;
                    fake.enable(&ids).await
                }
            }
            .await;
            if let Err(e) = r {
                note = format!("Dry run stopped: {}", error_text(&e.message));
            }
            let calls = rec.calls();
            ctx.db.service_rows("select public.ads_record_dry_run($1, $2, $3)", &[json!(c.id), Value::String(Value::Array(calls.clone()).to_string()), json!(note)]).await?;
            ctx.log.info("ads launch dry run", Some(with(&meta, json!({ "calls": calls.len() }))));
            return Ok(());
        }
    };

    // Only one run launches a campaign: claim it before any platform call.
    let token = uuid::Uuid::new_v4().to_string();
    let claimed = ctx.db.service_row("select public.ads_claim_launch($1, $2) as ok", &[json!(c.id), json!(token)]).await?;
    if claimed.and_then(|r| r.get("ok").and_then(Value::as_bool)) != Some(true) {
        ctx.log.info("campaign is claimed by another run, on hold, or no longer waiting; skipping", Some(meta));
        return Ok(());
    }
    let label = c.account.label();
    let release = |error: Option<String>| {
        let (id, token) = (c.id.clone(), token.clone());
        async move { ctx.db.service_rows("select public.ads_release_launch($1, $2, $3)", &[json!(id), json!(token), error.map(Value::String).unwrap_or(Value::Null)]).await }
    };
    let hold = |reason: String| {
        let (id, token) = (c.id.clone(), token.clone());
        async move { ctx.db.service_rows("select public.ads_hold_launch($1, $2, $3)", &[json!(id), json!(token), json!(reason)]).await }
    };
    let record_ids = |pid: Option<String>, ids: Value| {
        let id = c.id.clone();
        async move { ctx.db.service_rows("select public.ads_record_ids($1, $2, $3)", &[json!(id), pid.map(Value::String).unwrap_or(Value::Null), Value::String(ids.to_string())]).await }
    };

    let mut ids = c.platform_ids.clone();
    let mut pid = c.platform_campaign_id.clone();
    match &pid {
        None => {
            let made = platform.launch_paused(&c.plan(), &c.account).await;
            let (made_pid, made_ids) = match made {
                Ok(m) => m,
                Err(e) => {
                    if has_any(e.partial.as_ref()) {
                        // Something exists on the platform now: record it, pause it, and let a person decide.
                        let partial = e.partial.clone().unwrap_or(json!({}));
                        let found = partial
                            .get("campaignId")
                            .and_then(Value::as_str)
                            .map(String::from)
                            .or_else(|| partial.get("campaign").and_then(Value::as_str).and_then(|s| s.rsplit('/').next()).map(String::from));
                        record_ids(found.clone(), json!({ "partial": partial, "plan_hash": c.plan_hash })).await?;
                        let mut paused = String::new();
                        if let Some(p) = &found {
                            match platform.pause(p, &partial).await {
                                Ok(()) => paused = format!(" It paused campaign {p} on {label}."),
                                Err(pe) => {
                                    ctx.log.error("couldn't pause a half-made campaign", Some(with(&meta, json!({ "error": rules::redact_string(&pe.message) }))));
                                    paused = format!(" It couldn't pause campaign {p} on {label}: pause it there by hand.");
                                }
                            }
                        }
                        hold(format!(
                            "climbOS couldn't finish creating this campaign on {label} ({}).{paused} Delete the unfinished copy there, then clear the hold to launch it again.",
                            error_text(&e.message)
                        ))
                        .await?;
                        ctx.log.warn("launch failed part-way; campaign held", Some(with(&meta, json!({ "error": rules::redact_string(&e.message) }))));
                        return Ok(());
                    }
                    release(Some(error_text(&e.message))).await?;
                    return Err(e);
                }
            };
            let mut m = made_ids.as_object().cloned().unwrap_or_default();
            m.insert("partial".into(), Value::Null);
            m.insert("plan_hash".into(), json!(c.plan_hash));
            ids = Value::Object(m);
            pid = Some(made_pid.clone());
            // Recorded before anything is switched on, so a crash can always find it.
            record_ids(Some(made_pid), ids.clone()).await?;
        }
        Some(existing) if !resume => {
            // Made by an earlier run. Reuse it only when it was made in full for exactly this plan.
            if rules::truthy(ids.get("partial")) || ids.get("plan_hash") != Some(&json!(c.plan_hash)) {
                let paused = match platform.pause(existing, &ids).await {
                    Ok(()) => format!(" It paused campaign {existing} there."),
                    Err(e) => {
                        ctx.log.error("couldn't pause an earlier copy", Some(with(&meta, json!({ "error": rules::redact_string(&e.message) }))));
                        format!(" It couldn't pause campaign {existing} there: pause it by hand.")
                    }
                };
                hold(format!(
                    "climbOS had already started this campaign on {label} but it wasn't finished or the campaign changed since.{paused} Check the ad account and delete the old copy, then clear the hold to launch it again."
                ))
                .await?;
                ctx.log.warn("earlier platform copy can't be reused; campaign held", Some(with(&meta, json!({ "platform_campaign_id": existing }))));
                return Ok(());
            }
        }
        Some(_) => {}
    }
    let pid = pid.unwrap_or_default();

    // Check again right before switching on (the owner may have changed something meanwhile).
    let still = ctx.db.service_row("select public.ads_launch_still_ok($1, $2) as ok", &[json!(c.id), json!(token)]).await?;
    if still.and_then(|r| r.get("ok").and_then(Value::as_bool)) != Some(true) {
        release(None).await?;
        ctx.log.warn("approval changed during launch; left paused on the platform", Some(meta));
        return Ok(());
    }
    if let Err(e) = platform.enable(&ids).await {
        // Part of it may be on: switch it back off, and try again on a later run (it is reused, not made again).
        if let Err(pe) = platform.pause(&pid, &ids).await {
            ctx.log.error("couldn't pause after a failed enable", Some(with(&meta, json!({ "error": rules::redact_string(&pe.message) }))));
            hold(format!("climbOS couldn't switch this campaign on ({}) and then couldn't pause it on {label}. Pause campaign {pid} there by hand.", error_text(&e.message))).await?;
            return Err(e);
        }
        release(Some(error_text(&e.message))).await?;
        return Err(e);
    }
    let recorded = ctx
        .db
        .service_rows("select public.ads_record_launch($1, $2, $3, $4)", &[json!(c.id), json!(pid), Value::String(ids.to_string()), rules::jnum(c.n("daily_budget_minor"))])
        .await;
    match recorded {
        Ok(_) => {
            ctx.log.info(if resume { "ads campaign resumed" } else { "ads campaign live" }, Some(with(&meta, json!({ "platform_campaign_id": pid }))));
            Ok(())
        }
        Err(e) => {
            // The database refused (approval, cap or end date): switch it straight back off.
            ctx.log.error("database refused live; pausing on the platform", Some(with(&meta, json!({ "error": e.message }))));
            let paused = platform.pause(&pid, &ids).await;
            release(Some(error_text(&e.message))).await?;
            paused?;
            Err(AdsFail::other(e.message))
        }
    }
}

// ---------------------------------------------------------------- this month's spend

/// This month's spend per currency (minor units) over every account, and why it can't be trusted (None when every
/// account synced).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WorkspaceSpend {
    pub by_currency: Vec<(String, f64)>,
    pub unknown: Option<String>,
}

impl WorkspaceSpend {
    pub fn get(&self, cur: &str) -> Option<f64> {
        self.by_currency.iter().find(|(c, _)| c == cur).map(|(_, v)| *v)
    }
}

/// ads.ts `workspaceSpend`.
pub async fn workspace_spend(ctx: &TaskCtx, ws: &str, now: f64, cap_currency: Option<&str>) -> Result<WorkspaceSpend, AdsFail> {
    let now_iso = js::iso(now);
    let accounts = ctx
        .db
        .service_rows(
            "select a.name, a.currency, floor(extract(epoch from a.spend_synced_at) * 1000)::float8 as synced_ms, a.spend_sync_error,
               floor(extract(epoch from min(coalesce(d.launched_at, d.updated_at))) * 1000)::float8 as since_ms
             from public.ad_accounts a join public.ad_campaign_drafts d on d.ad_account_id = a.id
             where a.workspace_id = $1 and d.platform_campaign_id is not null
               and (d.status in ('live', 'paused') or d.ended_at > $2::timestamptz - interval '3 days')
             group by a.id, a.name, a.currency, a.spend_synced_at, a.spend_sync_error",
            &[json!(ws), json!(now_iso)],
        )
        .await?;
    let mut problems: Vec<String> = Vec::new();
    let stale = now - SPEND_STALE_HOURS * 3_600_000.0;
    for a in &accounts {
        let name = text(a, "name").unwrap_or_default();
        let synced = a.get("synced_ms").and_then(Value::as_f64);
        let since = a.get("since_ms").and_then(Value::as_f64);
        if let Some(err) = text(a, "spend_sync_error").filter(|e| !e.is_empty()) {
            problems.push(format!("{name}: {err}"));
        } else if synced.is_none() && since.is_some_and(|s| s < now - 2.0 * 3_600_000.0) {
            problems.push(format!("{name} hasn't synced its spend yet."));
        } else if synced.is_some_and(|s| s < stale) {
            problems.push(format!("{name} last synced its spend over 3 hours ago."));
        }
    }
    let rows = ctx
        .db
        .service_rows(
            "select currency, coalesce(sum(spend_minor), 0) as total from public.ad_account_daily_spend
             where workspace_id = $1 and date >= date_trunc('month', $2::timestamptz)::date
             group by currency",
            &[json!(ws), json!(now_iso)],
        )
        .await?;
    let by_currency: Vec<(String, f64)> = rows.iter().map(|r| (text(r, "currency").unwrap_or_default(), num(r, "total"))).collect();
    if let Some(cap) = cap_currency {
        for (cur, minor) in &by_currency {
            if cur != cap && *minor > 0.0 {
                problems.push(format!("Spend in {cur} can't be added to a monthly cap in {cap}."));
            }
        }
    }
    let unknown = if problems.is_empty() { None } else { Some(js::slice(&problems.join(" "), 900)) };
    Ok(WorkspaceSpend { by_currency, unknown })
}

// ---------------------------------------------------------------- ads_sync

pub fn ads_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run_sync(&ctx, &deps, &payload).await
    })
}

struct Bucket {
    ws: String,
    source: String,
    currency: String,
    days: Vec<rules::CampaignDay>,
    incomplete: Option<&'static str>,
}

pub async fn run_sync(ctx: &TaskCtx, deps: &Deps, _payload: &Value) -> TaskResult {
    let now = deps.now();
    let rows = ctx
        .db
        .service_rows(
            &format!(
                "{CAMPAIGN_SELECT}
           where d.platform_campaign_id is not null
             and (d.status in ('live', 'paused') or d.ended_at > now() - interval '3 days')
           order by d.ad_account_id"
            ),
            &[],
        )
        .await?;
    // Accounts in first-seen order (a Map in the TypeScript).
    let mut by_account: Vec<(String, Vec<Campaign>)> = Vec::new();
    for row in rows {
        let c = Campaign::from(row);
        match by_account.iter_mut().find(|(k, _)| *k == c.ad_account_id) {
            Some((_, list)) => list.push(c),
            None => by_account.push((c.ad_account_id.clone(), vec![c])),
        }
    }
    // Facts are written per workspace and platform; a bucket only when every account in it synced in one currency.
    let mut facts: Vec<(String, Bucket)> = Vec::new();
    for (_, list) in &by_account {
        if ctx.stopping() {
            break;
        }
        let account = list[0].account.clone();
        let meta = json!({ "workspace_id": account.workspace_id, "ad_account_id": account.id, "platform": account.platform });
        let key = format!("{}:{}", account.workspace_id, account.platform);
        let bi = match facts.iter().position(|(k, _)| *k == key) {
            Some(i) => i,
            None => {
                facts.push((key, Bucket { ws: account.workspace_id.clone(), source: format!("{}_ads", account.platform), currency: account.currency.clone(), days: vec![], incomplete: None }));
                facts.len() - 1
            }
        };
        match sync_account(ctx, deps, &account, list, now, &mut facts[bi].1, &meta).await {
            Ok(()) => {}
            Err(e) => {
                ctx.log.warn("ads sync failed", Some(with(&meta, json!({ "error": rules::redact_string(&e.message) }))));
                facts[bi].1.incomplete.get_or_insert("an account failed to sync");
                let msg = format!("Sync failed: {}", error_text(&e.message));
                let _ = ctx.db.service_rows("update public.ad_accounts set spend_sync_error = left($2, 1000) where id = $1", &[json!(account.id), json!(msg)]).await;
                let mut tx = ctx.db.as_service().await?;
                for c in list {
                    tx.query("select public.ads_record_sync($1, null, null, $2)", &[json!(c.id), json!(msg)]).await?;
                }
                tx.commit().await?;
            }
        }
    }
    for (_, b) in facts {
        if let Some(why) = b.incomplete {
            ctx.log.warn("ads facts not written: the total would be incomplete", Some(json!({ "workspace_id": b.ws, "source": b.source, "why": why })));
            continue;
        }
        let rows = rules::campaign_days_to_facts(&b.days, &b.currency);
        if rows.is_empty() {
            continue;
        }
        ctx.db
            .service_rows(
                "insert into public.daily_facts (workspace_id, date, metric, dimension, value, source)
           select $1, (f ->> 'date')::date, f ->> 'metric', f ->> 'dimension', (f ->> 'value')::numeric, $2
           from jsonb_array_elements($3::jsonb) f
           on conflict (workspace_id, metric, date, dimension, source) do update set value = excluded.value, updated_at = now()",
                &[json!(b.ws), json!(b.source), Value::String(Value::Array(rows.clone()).to_string())],
            )
            .await?;
        ctx.log.info("ads facts synced", Some(json!({ "workspace_id": b.ws, "source": b.source, "facts": rows.len() })));
    }
    Ok(())
}

async fn sync_account(ctx: &TaskCtx, deps: &Deps, account: &Account, list: &[Campaign], now: f64, bucket: &mut Bucket, meta: &Value) -> Result<(), AdsFail> {
    let platform = match deps.platform(ctx, account).await? {
        Resolved::Live(p) => p,
        Resolved::Dry(why) => {
            bucket.incomplete.get_or_insert("an account couldn't be read");
            ctx.db
                .service_rows("update public.ad_accounts set spend_sync_error = left($2, 1000) where id = $1", &[json!(account.id), json!(format!("Couldn't read spend: {why}"))])
                .await?;
            return Ok(());
        }
    };
    let ymd = |ms: f64| js::iso(ms)[..10].to_string();
    let until = ymd(now);
    let since = ymd(now - 6.0 * 86_400_000.0);
    // Recent days for every campaign in the account (real total ad spend)...
    let recent = platform.insights(&since, &until, &[], &account.currency).await?;
    // ...and lifetime for the campaigns climbOS manages (for the caps).
    let earliest = list.iter().fold(now, |m, c| m.min(c.row.get("launched_ms").and_then(Value::as_f64).unwrap_or_else(|| c.n("start_ms"))));
    let ids: Vec<String> = list.iter().map(|c| c.platform_campaign_id.clone().unwrap_or_default()).collect();
    let lifetime = platform.insights(&ymd(earliest), &until, &ids, &account.currency).await?;
    let spent = rules::spend_by_campaign(&lifetime);

    // The account's own daily spend, in its currency; days with no rows spent nothing.
    let mut per_day: Vec<(String, f64)> = Vec::new();
    let day0 = parse_ms(&format!("{since}T00:00:00Z")).unwrap_or(now);
    let day1 = parse_ms(&format!("{until}T00:00:00Z")).unwrap_or(now);
    let mut t = day0;
    while t <= day1 {
        per_day.push((ymd(t), 0.0));
        t += 86_400_000.0;
    }
    for d in &recent {
        let add = rules::js_round(d.spend_minor).max(0.0);
        match per_day.iter_mut().find(|(k, _)| *k == d.date) {
            Some((_, v)) => *v += add,
            None => per_day.push((d.date.clone(), add)),
        }
    }
    let days: Vec<Value> = per_day.iter().map(|(d, m)| json!({ "date": d, "minor": rules::jnum(*m) })).collect();
    let mut tx = ctx.db.as_service().await?;
    tx.query(
        "insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor, synced_at)
             select $1, $2, (f ->> 'date')::date, $3, (f ->> 'minor')::bigint, now() from jsonb_array_elements($4::jsonb) f
             on conflict (ad_account_id, date) do update set spend_minor = excluded.spend_minor, currency = excluded.currency, synced_at = now()",
        &[json!(account.id), json!(account.workspace_id), json!(account.currency), Value::String(Value::Array(days).to_string())],
    )
    .await?;
    tx.query("update public.ad_accounts set spend_synced_at = now(), spend_sync_error = null where id = $1", &[json!(account.id)]).await?;
    tx.commit().await?;

    if bucket.currency == account.currency {
        bucket.days.extend(recent);
    } else {
        bucket.incomplete.get_or_insert("accounts bill in different currencies");
        ctx.log.warn("ad accounts on one platform bill in different currencies; not writing a combined total", Some(meta.clone()));
    }

    for c in list {
        let mut pushed: Option<f64> = None;
        // Push a lowered or newly approved budget.
        if c.status == "live" && c.n("platform_budget_minor") != c.n("daily_budget_minor") {
            platform.set_budget(&c.platform_ids, c.n("daily_budget_minor")).await?;
            pushed = Some(c.n("daily_budget_minor"));
        }
        let s = spent.get(c.platform_campaign_id.as_deref().unwrap_or("")).and_then(Value::as_f64).unwrap_or_else(|| c.n("spent_minor"));
        ctx.db
            .service_rows("select public.ads_record_sync($1, $2, $3, null)", &[json!(c.id), rules::jnum(s), pushed.map(rules::jnum).unwrap_or(Value::Null)])
            .await?;
    }
    Ok(())
}

// ---------------------------------------------------------------- ads_guard

pub fn ads_guard(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run_guard(&ctx, &deps, &payload).await
    })
}

pub async fn run_guard(ctx: &TaskCtx, deps: &Deps, _payload: &Value) -> TaskResult {
    let now = deps.now();
    let campaigns: Vec<Campaign> = ctx
        .db
        .service_rows(&format!("{CAMPAIGN_SELECT} where d.status = 'live' or (d.status = 'approved' and d.pause_requested_at is not null)"), &[])
        .await?
        .into_iter()
        .map(Campaign::from)
        .collect();
    let mut workspaces: Vec<String> = Vec::new();
    for c in &campaigns {
        if !workspaces.contains(&c.workspace_id) {
            workspaces.push(c.workspace_id.clone());
        }
    }
    let caps = ctx
        .db
        .service_rows("select workspace_id, monthly_cap_minor, currency from public.ad_spend_caps where workspace_id = any($1::uuid[])", &[json!(workspaces)])
        .await?;
    let cap_of = |ws: &str| caps.iter().find(|c| c.get("workspace_id").and_then(Value::as_str) == Some(ws)).map(|c| (num(c, "monthly_cap_minor"), text(c, "currency").unwrap_or_default()));
    let mut spend: HashMap<String, WorkspaceSpend> = HashMap::new();
    for w in &workspaces {
        let cur = cap_of(w).map(|c| c.1);
        spend.insert(w.clone(), workspace_spend(ctx, w, now, cur.as_deref()).await.map_err(to_task_error)?);
    }

    let mut actions: Vec<(Campaign, rules::GuardAction)> = Vec::new();
    for ws in &workspaces {
        let list: Vec<&Campaign> = campaigns.iter().filter(|c| c.workspace_id == *ws).collect();
        let cap = cap_of(ws);
        let known = spend.get(ws);
        let month_spent = match &cap {
            Some((_, cur)) => known.and_then(|k| k.get(cur)).unwrap_or(0.0),
            None => 0.0,
        };
        let unknown = known.and_then(|k| k.unknown.clone());
        // Unknown spend: new launches wait (ads_launch checks too) and people are told once.
        ctx.db.service_rows("select public.ads_record_spend_status($1, $2)", &[json!(ws), unknown.clone().map(Value::String).unwrap_or(Value::Null)]).await?;
        if let Some(why) = &unknown {
            ctx.log.warn("ad spend unknown", Some(json!({ "workspace_id": ws, "why": why })));
        }
        for c in list.iter().filter(|c| c.set("pause_requested_at")) {
            actions.push(((*c).clone(), rules::GuardAction { id: c.id.clone(), reason: "campaign_cap", message: "Paused on request.".into() }));
        }
        let guarded: Vec<rules::GuardCampaign> = list
            .iter()
            .filter(|c| c.status == "live" && !c.set("pause_requested_at"))
            .map(|c| rules::GuardCampaign {
                id: c.id.clone(),
                platform: c.account.platform.clone(),
                lifetime_cap_minor: c.n("lifetime_cap_minor"),
                daily_budget_minor: c.n("daily_budget_minor"),
                spent_minor: c.n("spent_minor"),
                currency: c.currency.clone(),
                end_at: c.row.get("end_ms").and_then(Value::as_f64),
            })
            .collect();
        for a in rules::plan_guard(&guarded, cap.as_ref().map(|(m, c)| (*m, c.as_str())), month_spent, now) {
            if let Some(c) = list.iter().find(|c| c.id == a.id) {
                actions.push(((*c).clone(), a));
            }
        }
    }

    for (c, a) in actions {
        let meta = json!({ "campaign_id": c.id, "workspace_id": c.workspace_id, "reason": a.reason });
        let ended = a.reason == "ended";
        let Some(pid) = &c.platform_campaign_id else {
            ctx.db.service_rows("select public.ads_record_pause($1, $2, $3, true)", &[json!(c.id), json!(a.message), json!(ended)]).await?;
            continue;
        };
        let r: Result<bool, AdsFail> = async {
            match deps.platform(ctx, &c.account).await? {
                Resolved::Dry(why) => {
                    ctx.db.service_rows("select public.ads_record_pause($1, $2, false, false)", &[json!(c.id), json!(format!("{} {why}", a.message))]).await?;
                    ctx.log.error("can't pause a live campaign: no credentials", Some(with(&meta, json!({ "why": why }))));
                    Ok(false)
                }
                Resolved::Live(p) => {
                    p.pause(pid, &c.platform_ids).await?;
                    ctx.db.service_rows("select public.ads_record_pause($1, $2, $3, true)", &[json!(c.id), json!(a.message), json!(ended)]).await?;
                    Ok(true)
                }
            }
        }
        .await;
        match r {
            Ok(true) => ctx.log.info("ads campaign paused", Some(meta)),
            Ok(false) => {}
            Err(e) => {
                ctx.log.error("ads pause failed", Some(with(&meta, json!({ "error": rules::redact_string(&e.message) }))));
                ctx.db
                    .service_rows("select public.ads_record_pause($1, $2, false, false)", &[json!(c.id), json!(format!("{} Pausing failed: {}", a.message, error_text(&e.message)))])
                    .await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
