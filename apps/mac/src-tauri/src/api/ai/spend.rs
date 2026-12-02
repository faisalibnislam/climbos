//! Cloud AI spending limits through the team's budget ledger in the relay (apps/mac/src/engine/models/cloud-budget.ts
//! and router-start.ts): each cloud AI call holds its estimated cost from up to three buckets, the team's monthly
//! total ("ai_cloud", $10 until changed), the provider's own monthly limit ("ai_<provider>", once set) and the daily
//! limit ("ai_day_<yyyymmdd>", once set). The provider's reported usage settles each hold; a failed call releases
//! them. Own-key runs count too. Without the relay (no team, or offline) nothing is held, so the cloud call is
//! refused and the work stays local. At 80% and 100% of a limit, Owners and Admins are told once a month.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use chrono::{Datelike, Utc};
use serde_json::{json, Value};

use super::cloud::{label, CloudBudget, Hold, LimitError, LimitScope};
use super::models::Provider;
use crate::api::budget::{BucketAnswer, RelayBudget};
use crate::api::BoxFuture;
use crate::db::{QueryRequest, Service};

pub const SETTING_TOTAL: &str = "ai_cloud_monthly_cap_usd";
pub const SETTING_DAILY: &str = "ai_cloud_daily_cap_usd";
pub const DEFAULT_MONTHLY_USD: f64 = 10.0;
const SENT_KEY: &str = "ai_spend_alerts";
const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

fn provider_setting(p: Provider) -> &'static str {
    match p {
        Provider::Openai => "ai_openai_monthly_cap_usd",
        Provider::Google => "ai_google_monthly_cap_usd",
        _ => "ai_anthropic_monthly_cap_usd",
    }
}

/// A limit: dollars and when it was set (ms).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cap {
    pub cap: f64,
    pub set_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Limits {
    pub total: Cap,
    pub daily: Option<Cap>,
    pub providers: Vec<(Provider, Cap)>,
}

pub async fn read_limits(db: &Service) -> Limits {
    let keys = [SETTING_TOTAL, SETTING_DAILY, "ai_anthropic_monthly_cap_usd", "ai_openai_monthly_cap_usd", "ai_google_monthly_cap_usd"];
    let rows = db
        .query(&QueryRequest {
            sql: "select key, (value #>> '{}')::numeric::float8 as n, (extract(epoch from updated_at) * 1000)::float8 as at from public.platform_settings where key = any($1::text[]) and jsonb_typeof(value) = 'number'".into(),
            params: vec![json!(keys)],
            ..Default::default()
        })
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let get = |k: &str| rows.iter().find(|r| r["key"] == k).and_then(|r| r["n"].as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| Cap { cap: n, set_at: r["at"].as_f64().unwrap_or(0.0) as i64 }));
    // A daily or provider limit of 0 means none of its own; a total of 0 stops cloud AI.
    let optional = |k: &str| get(k).filter(|c| c.cap > 0.0);
    let providers = [Provider::Anthropic, Provider::Openai, Provider::Google].into_iter().filter_map(|p| optional(provider_setting(p)).map(|c| (p, c))).collect();
    Limits { total: get(SETTING_TOTAL).unwrap_or(Cap { cap: DEFAULT_MONTHLY_USD, set_at: 0 }), daily: optional(SETTING_DAILY), providers }
}

/// The relay bucket names for one call to `provider` today, with their limits.
pub fn buckets_for(provider: Provider, limits: &Limits, today: chrono::NaiveDate) -> Vec<(String, LimitScope, Cap)> {
    let mut out = vec![("ai_cloud".to_string(), LimitScope::Total, limits.total)];
    if let Some((_, c)) = limits.providers.iter().find(|(p, _)| *p == provider) {
        out.push((format!("ai_{}", provider.name()), LimitScope::Provider, *c));
    }
    if let Some(d) = limits.daily {
        out.push((format!("ai_day_{}", today.format("%Y%m%d")), LimitScope::Daily, d));
    }
    out
}

fn usd(n: f64) -> String {
    if n < 100.0 {
        let s = format!("${n:.2}");
        s.strip_suffix(".00").map(str::to_string).unwrap_or(s)
    } else {
        format!("${}", n.round())
    }
}

/// The owner's words for a refusal.
pub fn limit_message(scope: LimitScope, provider: Provider, a: &BucketAnswer, month: u32) -> String {
    let used = usd(a.cap.min(a.spent + a.held));
    let m = MONTHS[(month as usize).saturating_sub(1).min(11)];
    match scope {
        LimitScope::Total => format!("Cloud AI limit reached for {m}: {used} of {}. Raise it in Admin › Local AI models.", usd(a.cap)),
        LimitScope::Daily => format!("Today's cloud AI limit is reached: {used} of {}. Raise it in Admin › Local AI models.", usd(a.cap)),
        _ => format!("{}'s limit for {m} is reached ({used} of {}), so the next provider is tried.", label(provider), usd(a.cap)),
    }
}

/// An alert at 80% or 100% of a limit.
#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub bucket: String,
    pub level: u8,
    pub title: String,
    pub body: String,
}

/// The alerts a bucket's new total crosses, each once a month (`sent` holds what was sent).
pub fn crossed(bucket: &str, a: &BucketAnswer, sent: &mut HashSet<String>) -> Vec<Alert> {
    if a.cap <= 0.0 {
        return Vec::new();
    }
    let share = a.spent / a.cap;
    let what = if bucket == "ai_cloud" {
        "the team's cloud AI limit".to_string()
    } else if bucket.starts_with("ai_day_") {
        "today's cloud AI limit".to_string()
    } else {
        format!("{}'s monthly limit", Provider::parse(&bucket[3..]).map(label).unwrap_or("A provider"))
    };
    let mut out = Vec::new();
    for level in [80u8, 100] {
        let key = format!("{}:{bucket}:{level}", a.month.clone().unwrap_or_default());
        if share * 100.0 >= level as f64 && !sent.contains(&key) {
            sent.insert(key);
            out.push(Alert {
                bucket: bucket.into(),
                level,
                title: if level == 100 { format!("Cloud AI: {what} is used up") } else { format!("Cloud AI: {level}% of {what} used") },
                body: format!(
                    "{} of {} spent. {}; an Owner or Admin can change it in Admin › Local AI models.",
                    usd(a.spent),
                    usd(a.cap),
                    if level == 100 { "AI runs on this team's Macs only until it resets or is raised" } else { "Local models keep running" }
                ),
            });
        }
    }
    out
}

/// The CloudBudget the router uses on the Mac (relayCloudBudget plus router-start.ts's alerts).
pub struct RelayCloudBudget {
    pub relay: Arc<RelayBudget>,
    pub db: Arc<Service>,
    sent: Mutex<Option<HashSet<String>>>,
}

impl RelayCloudBudget {
    pub fn new(relay: Arc<RelayBudget>, db: Arc<Service>) -> RelayCloudBudget {
        RelayCloudBudget { relay, db, sent: Mutex::new(None) }
    }

    /// Alerts already sent this month, kept across restarts in climbos_local.settings.
    async fn sent(&self) -> HashSet<String> {
        if let Some(s) = self.sent.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            return s;
        }
        let rows = self.db.query(&QueryRequest { sql: "select value from climbos_local.settings where key = $1".into(), params: vec![json!(SENT_KEY)], ..Default::default() }).await.map(|r| r.rows).unwrap_or_default();
        let s: HashSet<String> = rows.first().and_then(|r| r["value"].as_str()).and_then(|v| serde_json::from_str::<Vec<String>>(v).ok()).unwrap_or_default().into_iter().collect();
        *self.sent.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone());
        s
    }

    async fn notify(&self, bucket: &str, a: &BucketAnswer) {
        let mut sent = self.sent().await;
        let alerts = crossed(bucket, a, &mut sent);
        if alerts.is_empty() {
            return;
        }
        let month = Utc::now().format("%Y-%m").to_string();
        *self.sent.lock().unwrap_or_else(|e| e.into_inner()) = Some(sent.clone());
        let keep: Vec<&String> = sent.iter().filter(|k| k.starts_with(&month)).collect();
        let q = |sql: &str, params: Vec<Value>| QueryRequest { sql: sql.into(), params, ..Default::default() };
        let _ = self.db.query(&q("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", vec![json!(SENT_KEY), json!(json!(keep).to_string())])).await;
        // The bell for Owners and Admins in every workspace.
        let ws = self.db.query(&q("select id, slug from public.workspaces order by created_at", vec![])).await.map(|r| r.rows).unwrap_or_default();
        for a in alerts {
            for w in &ws {
                let link = format!("/app/{}/settings", w["slug"].as_str().unwrap_or(""));
                if let Err(e) = self.db.query(&q("select public.notify($1, 'ai.spend_limit', $2, $3, $4, 'owners')", vec![w["id"].clone(), json!(a.title), json!(a.body), json!(link)])).await {
                    eprintln!("[ai] spend alert not written: {e}");
                }
            }
        }
    }

    async fn reserve_now(&self, provider: Provider, amount: f64) -> Result<Hold, LimitError> {
        if (self.relay.team)().is_none() {
            return Err(LimitError { message: "This Mac isn't in a team, so climbOS can't check the team's cloud AI limit. Nothing was sent to a cloud AI; local models still answer.".into(), scope: LimitScope::NoBudget });
        }
        let limits = read_limits(&self.db).await;
        let now = Utc::now();
        let mut parts: Vec<(String, String)> = Vec::new();
        for (bucket, scope, cap) in buckets_for(provider, &limits, now.date_naive()) {
            let answer = self.relay.reserve_bucket(&bucket, amount.max(0.000001), cap.cap, cap.set_at).await;
            let a = match answer {
                Ok(a) => a,
                Err(_) => {
                    self.undo(&parts).await;
                    return Err(LimitError { message: "climbOS couldn't reach the team's budget in the climbOS cloud, so it didn't call a cloud AI. Nothing was spent; local models still answer.".into(), scope: LimitScope::NoBudget });
                }
            };
            if !a.granted {
                self.undo(&parts).await;
                if a.reason.as_deref() == Some("cap_reached") {
                    self.notify(&bucket, &BucketAnswer { spent: a.spent.max(a.cap), ..a.clone() }).await;
                    return Err(LimitError { message: limit_message(scope, provider, &a, now.month()), scope });
                }
                return Err(LimitError { message: "The team's cloud AI budget is busy with too many open calls; try again in a few minutes.".into(), scope: LimitScope::NoBudget });
            }
            parts.push((a.token.clone(), bucket));
        }
        Ok(Hold { id: parts.iter().map(|p| p.0.clone()).collect::<Vec<_>>().join(","), usd: amount, parts })
    }

    async fn undo(&self, parts: &[(String, String)]) {
        for (token, _) in parts {
            self.relay.deliver("budget_release", json!({ "token": token })).await;
        }
    }
}

impl CloudBudget for Arc<RelayCloudBudget> {
    fn reserve(&self, provider: Provider, usd: f64) -> BoxFuture<Result<Hold, LimitError>> {
        let me = self.clone();
        Box::pin(async move { me.reserve_now(provider, usd).await })
    }

    fn settle(&self, hold: Hold, usd: f64) -> BoxFuture<()> {
        let me = self.clone();
        Box::pin(async move {
            for (token, bucket) in &hold.parts {
                if let Some(out) = me.relay.deliver("budget_settle", json!({ "token": token, "actual": usd.max(0.0) })).await {
                    if let (Some(cap), Some(spent)) = (out["cap"].as_f64(), out["spent"].as_f64()) {
                        let a = BucketAnswer { granted: true, token: token.clone(), reason: None, cap, spent, held: out["held"].as_f64().unwrap_or(0.0), remaining: out["remaining"].as_f64().unwrap_or(0.0), month: out["month"].as_str().map(str::to_string) };
                        me.notify(bucket, &a).await;
                    }
                }
            }
        })
    }

    fn release(&self, hold: Hold) -> BoxFuture<()> {
        let me = self.clone();
        Box::pin(async move { me.undo(&hold.parts).await })
    }
}

/// The app's cloud budget (registered where the Node engine's router-start.ts registered it).
pub fn app_budget() -> Option<Arc<dyn CloudBudget>> {
    let db = crate::db::service().ok()?;
    Some(Arc::new(Arc::new(RelayCloudBudget::new(crate::api::budget::app_relay(), db))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_messages_and_alerts() {
        let limits = Limits { total: Cap { cap: 10.0, set_at: 0 }, daily: Some(Cap { cap: 2.0, set_at: 5 }), providers: vec![(Provider::Openai, Cap { cap: 3.0, set_at: 1 })] };
        let d = chrono::NaiveDate::from_ymd_opt(2026, 12, 3).unwrap();
        let b: Vec<String> = buckets_for(Provider::Openai, &limits, d).into_iter().map(|x| x.0).collect();
        assert_eq!(b, vec!["ai_cloud", "ai_openai", "ai_day_20261203"]);
        assert_eq!(buckets_for(Provider::Anthropic, &limits, d).len(), 2);
        let a = BucketAnswer { cap: 10.0, spent: 9.5, held: 1.0, ..Default::default() };
        assert_eq!(limit_message(LimitScope::Total, Provider::Openai, &a, 12), "Cloud AI limit reached for December: $10 of $10. Raise it in Admin › Local AI models.");
        assert_eq!(limit_message(LimitScope::Provider, Provider::Openai, &BucketAnswer { cap: 3.0, spent: 2.5, ..Default::default() }, 1), "OpenAI's limit for January is reached ($2.50 of $3), so the next provider is tried.");
        let mut sent = HashSet::new();
        let a = BucketAnswer { cap: 10.0, spent: 8.5, month: Some("2026-12".into()), ..Default::default() };
        let got = crossed("ai_cloud", &a, &mut sent);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].title, "Cloud AI: 80% of the team's cloud AI limit used");
        assert_eq!(got[0].body, "$8.50 of $10 spent. Local models keep running; an Owner or Admin can change it in Admin › Local AI models.");
        assert!(crossed("ai_cloud", &a, &mut sent).is_empty(), "once a month");
        let full = crossed("ai_openai", &BucketAnswer { cap: 3.0, spent: 3.0, month: Some("2026-12".into()), ..Default::default() }, &mut sent);
        assert_eq!(full.len(), 2);
        assert_eq!(full[1].title, "Cloud AI: OpenAI's monthly limit is used up");
    }
}
