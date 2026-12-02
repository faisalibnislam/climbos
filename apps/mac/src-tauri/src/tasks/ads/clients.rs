//! The Meta and Google Ads clients the ads tasks use (packages/ads/src/meta.ts, google.ts, http.ts), over the task
//! layer's HTTP (tasks/http.rs: the window's fetch, a fake in tests). Everything is created paused; `enable` switches it
//! on afterwards. Nothing here decides whether to spend: the tasks only call these for campaigns whose approval
//! matches (the ads migration checks again on every status change).
//!
//! Dry runs use [`Recorder`] (http.ts `recordingFetch`): it records each call with made-up answers, so the exact
//! requests a launch would send can be shown without sending them.

use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use url::form_urlencoded;

use super::super::http::{Http, HttpError, HttpErrorKind, HttpFuture, HttpRequest, HttpResponse};
use super::super::js;
use super::rules::{self, J};

pub const META_VERSION: &str = "v27.0";
pub const GOOGLE_ADS_VERSION: &str = "v26";
pub const META_GRAPH_BASE: &str = "https://graph.facebook.com";
pub const GOOGLE_ADS_BASE: &str = "https://googleads.googleapis.com";
pub const GOOGLE_OAUTH_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// The window's ads fetch gives up after 30 seconds (ads.ts realFetch).
const TIMEOUT_MS: u64 = 30_000;

/// A failed step. `api` is an AdsApiError (a platform's answer; `retryable` for rate limits and outages); anything
/// else (a refused request, a database error) is not. `partial` holds the ids a launch made before failing.
#[derive(Debug, Clone, PartialEq)]
pub struct AdsFail {
    pub message: String,
    pub api: bool,
    pub retryable: bool,
    pub partial: Option<Value>,
}

impl AdsFail {
    pub fn api(message: impl Into<String>, retryable: bool) -> Self {
        AdsFail { message: message.into(), api: true, retryable, partial: None }
    }
    pub fn other(message: impl Into<String>) -> Self {
        AdsFail { message: message.into(), api: false, retryable: false, partial: None }
    }
}

impl From<crate::db::DbError> for AdsFail {
    fn from(e: crate::db::DbError) -> Self {
        AdsFail::other(e.message)
    }
}

fn http_fail(e: HttpError) -> AdsFail {
    AdsFail::other(e.message)
}

/// http.ts `readJson`: {} for an empty body, `{raw}` for one that isn't JSON.
fn read_json(res: &HttpResponse) -> Value {
    let text = res.text();
    if text.is_empty() {
        return json!({});
    }
    serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": js::slice(&text, 500) }))
}

fn form(pairs: &[(String, String)]) -> String {
    let mut s = form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

fn parse_form(body: &str) -> Vec<(String, String)> {
    form_urlencoded::parse(body.as_bytes()).into_owned().collect()
}

/// URLSearchParams#set: replaces the first, drops the rest, or appends.
fn set_pair(pairs: &mut Vec<(String, String)>, key: &str, value: &str) {
    match pairs.iter().position(|(k, _)| k == key) {
        Some(i) => {
            pairs[i].1 = value.into();
            let mut n = 0;
            pairs.retain(|(k, _)| {
                if k == key {
                    n += 1;
                    n == 1
                } else {
                    true
                }
            });
        }
        None => pairs.push((key.into(), value.into())),
    }
}

async fn send(http: &dyn Http, method: &str, url: &str, headers: Vec<(String, String)>, body: Option<String>) -> Result<HttpResponse, AdsFail> {
    let req = HttpRequest { method: method.into(), url: url.into(), headers, body: body.map(String::into_bytes).unwrap_or_default(), timeout_ms: TIMEOUT_MS, ..Default::default() };
    http.send(req).await.map_err(http_fail)
}

// ---------------------------------------------------------------- Meta

pub struct Meta {
    http: Arc<dyn Http>,
    token: String,
    pub account_path: String,
    proof: Option<String>,
}

impl Meta {
    pub fn new(http: Arc<dyn Http>, access_token: &str, ad_account_id: &str, proof: Option<String>) -> Result<Self, AdsFail> {
        let id = ad_account_id.strip_prefix("act_").unwrap_or(ad_account_id);
        if !(5..=20).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AdsFail::other("Meta ad account ids are numbers."));
        }
        if access_token.is_empty() {
            return Err(AdsFail::other("A Meta access token is required."));
        }
        Ok(Meta { http, token: access_token.into(), account_path: format!("act_{id}"), proof })
    }

    fn url(&self, path: &str, query: Vec<(String, String)>) -> String {
        let mut q = query;
        if let Some(p) = &self.proof {
            set_pair(&mut q, "appsecret_proof", p);
        }
        let qs = form(&q);
        format!("{META_GRAPH_BASE}/{META_VERSION}/{path}{}", if qs.is_empty() { String::new() } else { format!("?{qs}") })
    }

    /// meta.ts `call`: the token as access_token (form body for POST, query for GET), errors without the token.
    async fn call(&self, method: &str, url: &str, params: Option<Vec<(String, J)>>) -> Result<Map<String, Value>, AdsFail> {
        let mut body: Option<String> = params.map(|ps| {
            let pairs: Vec<(String, String)> = ps
                .into_iter()
                .filter(|(_, v)| !matches!(v, J::V(Value::Null)))
                .map(|(k, v)| {
                    let text = match &v {
                        J::V(Value::String(s)) => s.clone(),
                        other => other.to_json_text(),
                    };
                    (k, text)
                })
                .collect();
            form(&pairs)
        });
        let mut target = url.to_string();
        if method == "GET" {
            let (base, query) = url.split_once('?').unwrap_or((url, ""));
            let mut pairs = parse_form(query);
            set_pair(&mut pairs, "access_token", &self.token);
            if let Some(p) = &self.proof {
                if !pairs.iter().any(|(k, _)| k == "appsecret_proof") {
                    pairs.push(("appsecret_proof".into(), p.clone()));
                }
            }
            target = format!("{base}?{}", form(&pairs));
        } else {
            let mut pairs = parse_form(body.as_deref().unwrap_or(""));
            set_pair(&mut pairs, "access_token", &self.token);
            body = Some(form(&pairs));
        }
        let headers = if method == "POST" { vec![("content-type".to_string(), "application/x-www-form-urlencoded".to_string())] } else { vec![] };
        let res = send(&*self.http, method, &target, headers, body).await?;
        let data = read_json(&res);
        let err = data.get("error").filter(|e| e.is_object());
        if !res.ok() || err.is_some() {
            let e = err.cloned().unwrap_or(json!({}));
            let code = e.get("code").and_then(Value::as_f64);
            let retryable = res.status >= 500 || e.get("is_transient") == Some(&Value::Bool(true)) || code.is_some_and(|c| [1.0, 2.0, 4.0, 17.0, 32.0, 613.0].contains(&c));
            let raw = e
                .get("error_user_msg")
                .and_then(Value::as_str)
                .or_else(|| e.get("message").and_then(Value::as_str))
                .map(String::from)
                .unwrap_or_else(|| format!("Meta answered {}.", res.status));
            let msg = rules::redact_meta_token(&raw, Some(&self.token));
            return Err(AdsFail::api(js::slice(&msg, 500), retryable));
        }
        Ok(data.as_object().cloned().unwrap_or_default())
    }

    async fn create(&self, edge: &str, params: Vec<(String, J)>) -> Result<String, AdsFail> {
        let out = self.call("POST", &self.url(&format!("{}/{edge}", self.account_path), vec![]), Some(params)).await?;
        match out.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            Some(id) => Ok(id.into()),
            None => Err(AdsFail::api(format!("Meta didn't return an id for the new {edge}."), false)),
        }
    }

    pub async fn set_status(&self, object_id: &str, status: &str) -> Result<(), AdsFail> {
        self.call("POST", &self.url(object_id, vec![]), Some(vec![("status".into(), J::s(status))])).await.map(|_| ())
    }

    pub async fn set_ad_set_daily_budget(&self, ad_set_id: &str, minor: f64) -> Result<(), AdsFail> {
        self.call("POST", &self.url(ad_set_id, vec![]), Some(vec![("daily_budget".into(), J::s(&js_num(minor)))])).await.map(|_| ())
    }

    /// meta.ts `insights`: daily campaign insights, following paging back to the Graph API only.
    pub async fn insights(&self, since: &str, until: &str, campaign_ids: &[String], currency: &str) -> Result<Vec<rules::CampaignDay>, AdsFail> {
        let mut query = vec![
            ("level".to_string(), "campaign".to_string()),
            ("time_increment".into(), "1".into()),
            ("time_range".into(), J::O(vec![("since".into(), J::s(since)), ("until".into(), J::s(until))]).to_json_text()),
            ("fields".into(), "campaign_id,spend,impressions,clicks,actions,action_values".into()),
            ("limit".into(), "500".into()),
        ];
        if !campaign_ids.is_empty() {
            let ids = J::A(campaign_ids.iter().map(|i| J::s(i)).collect());
            query.push(("filtering".into(), J::A(vec![J::O(vec![("field".into(), J::s("campaign.id")), ("operator".into(), J::s("IN")), ("value".into(), ids)])]).to_json_text()));
        }
        let mut url = Some(self.url(&format!("{}/insights", self.account_path), query));
        let mut rows = Vec::new();
        let mut page = 0;
        while let Some(u) = url.take() {
            if page >= 20 {
                break;
            }
            let out = self.call("GET", &u, None).await?;
            if let Some(d) = out.get("data").and_then(Value::as_array) {
                rows.extend(d.iter().cloned());
            }
            let next = out.get("paging").and_then(|p| p.get("next")).and_then(Value::as_str);
            url = next.filter(|n| n.starts_with(&format!("{META_GRAPH_BASE}/"))).map(String::from);
            page += 1;
        }
        Ok(rules::meta_insight_rows(&rows, currency))
    }

    /// meta.ts `launchPaused`: campaign, ad set, then a creative and an ad per creative, all paused. On failure the
    /// ids made so far are on the error's `partial`.
    pub async fn launch_paused(&self, plan: &Plan, settings: &MetaSettings) -> Result<Value, AdsFail> {
        let mut ids = json!({ "creativeIds": [], "adIds": [] });
        match self.launch_steps(plan, settings, &mut ids).await {
            Ok(()) => Ok(ids),
            Err(mut e) => {
                e.partial = Some(ids);
                Err(e)
            }
        }
    }

    async fn launch_steps(&self, plan: &Plan, a: &MetaSettings, ids: &mut Value) -> Result<(), AdsFail> {
        let (objective, goal, promoted) = rules::meta_objective(&plan.objective, a.pixel_id.as_deref()).map_err(|m| AdsFail::api(m, false))?;
        let campaign = self
            .create(
                "campaigns",
                vec![
                    ("name".into(), J::s(&plan.name)),
                    ("objective".into(), J::s(objective)),
                    ("status".into(), J::s("PAUSED")),
                    ("buying_type".into(), J::s("AUCTION")),
                    ("special_ad_categories".into(), J::A(vec![])),
                    ("spend_cap".into(), J::V(rules::meta_spend_cap(plan.lifetime_cap_minor, &plan.currency).map(rules::jnum).unwrap_or(Value::Null))),
                    ("is_adset_budget_sharing_enabled".into(), J::V(json!(false))),
                ],
            )
            .await?;
        ids["campaignId"] = json!(campaign);
        let promoted = promoted.map(|p| J::O(p.into_iter().map(|(k, v)| (k, J::s(&v))).collect())).unwrap_or(J::V(Value::Null));
        let ad_set = self
            .create(
                "adsets",
                vec![
                    ("name".into(), J::s(&format!("{} · ad set", plan.name))),
                    ("campaign_id".into(), J::s(&campaign)),
                    ("daily_budget".into(), J::s(&js_num(plan.daily_budget_minor))),
                    ("billing_event".into(), J::s("IMPRESSIONS")),
                    ("optimization_goal".into(), J::s(goal)),
                    ("bid_strategy".into(), J::s("LOWEST_COST_WITHOUT_CAP")),
                    ("promoted_object".into(), promoted),
                    ("targeting".into(), rules::meta_targeting(&plan.audience)),
                    ("start_time".into(), J::s(&js::iso(plan.start_ms))),
                    ("end_time".into(), J::s(&js::iso(plan.end_ms))),
                    ("status".into(), J::s("PAUSED")),
                ],
            )
            .await?;
        ids["adSetId"] = json!(ad_set);
        for (i, c) in plan.creatives.iter().enumerate() {
            let link = plan.landing_url.clone();
            let first = |k: &str| c.get(k).and_then(Value::as_array).and_then(|a| a.first()).cloned();
            let message = first("primaryTexts").filter(|v| !v.is_null()).unwrap_or(json!(""));
            let headline = first("headlines").filter(|v| !v.is_null()).unwrap_or(json!(plan.name));
            let cta = c.get("callToAction").filter(|v| !v.is_null()).cloned().unwrap_or(json!("LEARN_MORE"));
            let mut link_data = vec![
                ("link".to_string(), J::s(&link)),
                ("message".into(), J::V(message)),
                ("name".into(), J::V(headline)),
                ("description".into(), J::V(first("descriptions").unwrap_or(Value::Null))),
                ("call_to_action".into(), J::O(vec![("type".into(), J::V(cta)), ("value".into(), J::O(vec![("link".into(), J::s(&link))]))])),
            ];
            let image_hash = c.get("imageHash").filter(|v| rules::truthy(Some(v)));
            let image_url = c.get("imageUrl").filter(|v| rules::truthy(Some(v)));
            if let Some(h) = image_hash {
                link_data.push(("image_hash".into(), J::V(h.clone())));
            } else if let Some(u) = image_url {
                link_data.push(("picture".into(), J::V(u.clone())));
            }
            let mut story = vec![("page_id".to_string(), J::s(&a.page_id))];
            if let Some(ig) = a.instagram_user_id.as_ref().filter(|s| !s.is_empty()) {
                story.push(("instagram_user_id".into(), J::s(ig)));
            }
            story.push(("link_data".into(), J::O(link_data)));
            let creative = self
                .create(
                    "adcreatives",
                    vec![
                        ("name".into(), J::s(&format!("{} · creative {}", plan.name, i + 1))),
                        ("object_story_spec".into(), J::O(story)),
                        ("url_tags".into(), J::V(plan.url_tags.clone().map(Value::String).unwrap_or(Value::Null))),
                    ],
                )
                .await?;
            push(ids, "creativeIds", &creative);
            let ad = self
                .create(
                    "ads",
                    vec![
                        ("name".into(), J::s(&format!("{} · ad {}", plan.name, i + 1))),
                        ("adset_id".into(), J::s(&ad_set)),
                        ("creative".into(), J::O(vec![("creative_id".into(), J::s(&creative))])),
                        ("status".into(), J::s("PAUSED")),
                    ],
                )
                .await?;
            push(ids, "adIds", &ad);
        }
        Ok(())
    }

    /// Ads, then the ad set, then the campaign.
    pub async fn enable(&self, ids: &Value) -> Result<(), AdsFail> {
        for id in ids.get("adIds").and_then(Value::as_array).cloned().unwrap_or_default() {
            self.set_status(&rules::js_string(Some(&id)), "ACTIVE").await?;
        }
        if rules::truthy(ids.get("adSetId")) {
            self.set_status(&rules::js_string(ids.get("adSetId")), "ACTIVE").await?;
        }
        if rules::truthy(ids.get("campaignId")) {
            self.set_status(&rules::js_string(ids.get("campaignId")), "ACTIVE").await?;
        }
        Ok(())
    }
}

fn push(ids: &mut Value, key: &str, id: &str) {
    if let Some(a) = ids.get_mut(key).and_then(Value::as_array_mut) {
        a.push(json!(id));
    }
}

/// `String(n)` for a whole number of minor units.
fn js_num(n: f64) -> String {
    rules::js_string(Some(&rules::jnum(n)))
}

/// The ad account's Meta settings (ad_accounts.settings).
#[derive(Debug, Clone, Default)]
pub struct MetaSettings {
    pub page_id: String,
    pub pixel_id: Option<String>,
    pub instagram_user_id: Option<String>,
}

/// A campaign as the clients take it (plan.ts `CampaignPlan`); creatives and the audience as stored.
#[derive(Debug, Clone)]
pub struct Plan {
    pub name: String,
    pub objective: String,
    pub audience: Value,
    pub creatives: Vec<Value>,
    pub landing_url: String,
    pub url_tags: Option<String>,
    pub daily_budget_minor: f64,
    pub lifetime_cap_minor: f64,
    pub currency: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

// ---------------------------------------------------------------- Google Ads

pub struct Google {
    http: Arc<dyn Http>,
    pub customer_id: String,
    login_customer_id: Option<String>,
    developer_token: String,
    token: String,
}

fn digits(id: &str) -> String {
    id.replace('-', "")
}

fn ten_digits(s: &str) -> bool {
    s.len() == 10 && s.bytes().all(|b| b.is_ascii_digit())
}

/// "yyyy-MM-dd HH:mm:ss" from the UTC date, whole days.
fn g_start(ms: f64) -> String {
    format!("{} 00:00:00", &js::iso(ms)[..10])
}
fn g_end(ms: f64) -> String {
    format!("{} 23:59:59", &js::iso(ms)[..10])
}

fn country_geo(c: &str) -> Option<u32> {
    match c {
        "US" => Some(2840),
        "GB" => Some(2826),
        "CA" => Some(2124),
        "AU" => Some(2036),
        "NZ" => Some(2554),
        "IE" => Some(2372),
        _ => None,
    }
}

impl Google {
    pub fn new(http: Arc<dyn Http>, customer_id: &str, login_customer_id: Option<&str>, developer_token: &str, access_token: &str) -> Result<Self, AdsFail> {
        let id = digits(customer_id);
        if !ten_digits(&id) {
            return Err(AdsFail::other("Google Ads customer ids are 10 digits."));
        }
        if let Some(l) = login_customer_id.filter(|l| !l.is_empty()) {
            if !ten_digits(&digits(l)) {
                return Err(AdsFail::other("The manager account id must be 10 digits."));
            }
        }
        if developer_token.is_empty() {
            return Err(AdsFail::other("A Google Ads developer token is required."));
        }
        if access_token.is_empty() {
            return Err(AdsFail::other("A Google access token is required."));
        }
        Ok(Google {
            http,
            customer_id: id,
            login_customer_id: login_customer_id.filter(|l| !l.is_empty()).map(String::from),
            developer_token: developer_token.into(),
            token: access_token.into(),
        })
    }

    async fn post(&self, path: &str, body: &Value) -> Result<Map<String, Value>, AdsFail> {
        let mut headers = vec![
            ("authorization".to_string(), format!("Bearer {}", self.token)),
            ("developer-token".into(), self.developer_token.clone()),
            ("content-type".into(), "application/json".into()),
        ];
        if let Some(l) = &self.login_customer_id {
            headers.push(("login-customer-id".into(), digits(l)));
        }
        let url = format!("{GOOGLE_ADS_BASE}/{GOOGLE_ADS_VERSION}/customers/{}/{path}", self.customer_id);
        let res = send(&*self.http, "POST", &url, headers, Some(body.to_string())).await?;
        let data = read_json(&res);
        if !res.ok() {
            let e = data.get("error").filter(|e| e.is_object()).cloned().unwrap_or(json!({}));
            let mut detail: Option<String> = None;
            if let Some(details) = e.get("details").and_then(Value::as_array) {
                for d in details {
                    if let Some(first) = d.get("errors").and_then(Value::as_array).and_then(|a| a.first()).filter(|f| f.is_object()) {
                        detail = first.get("message").and_then(Value::as_str).map(String::from);
                        break;
                    }
                }
            }
            let status = e.get("status").and_then(Value::as_str);
            let retryable = res.status == 429 || res.status >= 500 || status == Some("RESOURCE_EXHAUSTED") || status == Some("UNAVAILABLE");
            let msg = detail.or_else(|| e.get("message").and_then(Value::as_str).map(String::from)).unwrap_or_else(|| format!("Google Ads answered {}.", res.status));
            return Err(AdsFail::api(js::slice(&msg, 500), retryable));
        }
        Ok(data.as_object().cloned().unwrap_or_default())
    }

    /// One mutate; the resource names it made, in order.
    pub async fn mutate(&self, service: &str, operations: Vec<Value>) -> Result<Vec<String>, AdsFail> {
        if operations.is_empty() {
            return Ok(vec![]);
        }
        let n = operations.len();
        let out = self.post(&format!("{service}:mutate"), &json!({ "operations": operations })).await?;
        let results = out.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
        let names: Vec<String> = results.iter().map(|r| r.get("resourceName").and_then(Value::as_str).unwrap_or("").to_string()).collect();
        if names.len() != n || names.iter().any(String::is_empty) {
            return Err(AdsFail::api(format!("Google Ads didn't return every new {service} resource."), false));
        }
        Ok(names)
    }

    async fn search(&self, query: &str) -> Result<Vec<Value>, AdsFail> {
        let mut rows = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..20 {
            let body = match &token {
                Some(t) => json!({ "query": query, "pageToken": t }),
                None => json!({ "query": query }),
            };
            let out = self.post("googleAds:search", &body).await?;
            if let Some(r) = out.get("results").and_then(Value::as_array) {
                rows.extend(r.iter().cloned());
            }
            token = out.get("nextPageToken").and_then(Value::as_str).filter(|t| !t.is_empty()).map(String::from);
            if token.is_none() {
                break;
            }
        }
        Ok(rows)
    }

    pub async fn set_campaign_status(&self, campaign: &str, status: &str) -> Result<(), AdsFail> {
        self.mutate("campaigns", vec![json!({ "update": { "resourceName": campaign, "status": status }, "updateMask": "status" })]).await.map(|_| ())
    }

    pub async fn set_budget(&self, budget: &str, minor: f64, currency: &str) -> Result<(), AdsFail> {
        let micros = rules::minor_to_micros(minor, currency).map_err(AdsFail::other)?;
        self.mutate("campaignBudgets", vec![json!({ "update": { "resourceName": budget, "amountMicros": js_num(micros) }, "updateMask": "amount_micros" })]).await.map(|_| ())
    }

    pub async fn insights(&self, since: &str, until: &str, campaign_ids: &[String], currency: &str) -> Result<Vec<rules::CampaignDay>, AdsFail> {
        let is_date = |s: &str| s.len() == 10 && s.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
        if !is_date(since) || !is_date(until) {
            return Err(AdsFail::other("Dates must be YYYY-MM-DD."));
        }
        let ids: Vec<&String> = campaign_ids.iter().filter(|i| !i.is_empty() && i.bytes().all(|b| b.is_ascii_digit())).collect();
        let mut parts = vec![
            "SELECT campaign.id, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value".to_string(),
            "FROM campaign".into(),
            format!("WHERE segments.date BETWEEN '{since}' AND '{until}'"),
        ];
        if !ids.is_empty() {
            parts.push(format!("AND campaign.id IN ({})", ids.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
        }
        Ok(rules::google_insight_rows(&self.search(&parts.join(" ")).await?, currency))
    }

    /// google.ts `launchPaused`: budget, Search campaign, countries, an ad group with the keywords and a responsive
    /// search ad per creative. On failure the resources made so far are on the error's `partial`.
    pub async fn launch_paused(&self, plan: &Plan) -> Result<Value, AdsFail> {
        let mut ids = json!({ "ads": [] });
        match self.launch_steps(plan, &mut ids).await {
            Ok(()) => Ok(ids),
            Err(mut e) => {
                e.partial = Some(ids);
                Err(e)
            }
        }
    }

    async fn launch_steps(&self, plan: &Plan, ids: &mut Value) -> Result<(), AdsFail> {
        let micros = rules::minor_to_micros(plan.daily_budget_minor, &plan.currency).map_err(AdsFail::other)?;
        let budget = self
            .mutate("campaignBudgets", vec![json!({ "create": { "name": format!("{} · budget", plan.name), "amountMicros": js_num(micros), "deliveryMethod": "STANDARD", "explicitlyShared": false } })])
            .await?
            .remove(0);
        ids["budget"] = json!(budget);
        let mut create = json!({
            "name": plan.name, "status": "PAUSED", "advertisingChannelType": "SEARCH", "campaignBudget": budget,
            "networkSettings": { "targetGoogleSearch": true, "targetSearchNetwork": false, "targetContentNetwork": false, "targetPartnerSearchNetwork": false },
            "startDateTime": g_start(plan.start_ms), "endDateTime": g_end(plan.end_ms),
            "containsEuPoliticalAdvertising": "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
            "geoTargetTypeSetting": { "positiveGeoTargetType": "PRESENCE" }
        });
        create[if plan.objective == "traffic" { "targetSpend" } else { "maximizeConversions" }] = json!({});
        if let Some(t) = &plan.url_tags {
            create["finalUrlSuffix"] = json!(t);
        }
        let campaign = self.mutate("campaigns", vec![json!({ "create": create })]).await?.remove(0);
        ids["campaign"] = json!(campaign);
        ids["campaignId"] = json!(campaign.rsplit('/').next().unwrap_or(""));
        let mut ops = Vec::new();
        for c in plan.audience.get("countries").and_then(Value::as_array).cloned().unwrap_or_default() {
            let code = rules::js_string(Some(&c));
            let Some(geo) = country_geo(&code) else {
                return Err(AdsFail::api(format!("No Google location for {code}."), false));
            };
            ops.push(json!({ "create": { "campaign": campaign, "location": { "geoTargetConstant": format!("geoTargetConstants/{geo}") } } }));
        }
        self.mutate("campaignCriteria", ops).await?;
        let group = self.mutate("adGroups", vec![json!({ "create": { "name": format!("{} · ad group", plan.name), "campaign": campaign, "status": "ENABLED", "type": "SEARCH_STANDARD" } })]).await?.remove(0);
        ids["adGroup"] = json!(group);
        let keywords: Vec<Value> = plan
            .audience
            .get("keywords")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|k| k.get("text").and_then(Value::as_str).is_some_and(|t| !t.trim().is_empty()))
            .map(|k| {
                let m = k.get("match").and_then(Value::as_str).unwrap_or("").to_uppercase();
                json!({ "create": { "adGroup": group, "status": "ENABLED", "keyword": { "text": k["text"], "matchType": m } } })
            })
            .collect();
        self.mutate("adGroupCriteria", keywords).await?;
        for c in &plan.creatives {
            let texts = |k: &str| c.get(k).and_then(Value::as_array).cloned().unwrap_or_default().into_iter().map(|t| json!({ "text": t })).collect::<Vec<_>>();
            let paths = c.get("paths").and_then(Value::as_array).cloned().unwrap_or_default();
            let path1 = paths.first().filter(|p| rules::truthy(Some(p))).cloned();
            let mut rsa = json!({ "headlines": texts("headlines"), "descriptions": texts("descriptions") });
            if let Some(p1) = &path1 {
                rsa["path1"] = p1.clone();
                if let Some(p2) = paths.get(1).filter(|p| rules::truthy(Some(p))) {
                    rsa["path2"] = p2.clone();
                }
            }
            let ad = self
                .mutate("adGroupAds", vec![json!({ "create": { "adGroup": group, "status": "ENABLED", "ad": { "finalUrls": [plan.landing_url], "responsiveSearchAd": rsa } } })])
                .await?
                .remove(0);
            push(ids, "ads", &ad);
        }
        Ok(())
    }
}

/// google.ts `refreshGoogleAccessToken`.
pub async fn refresh_google_access_token(http: &dyn Http, client_id: &str, client_secret: &str, refresh_token: &str) -> Result<String, AdsFail> {
    let body = form(&[
        ("grant_type".into(), "refresh_token".into()),
        ("client_id".into(), client_id.into()),
        ("client_secret".into(), client_secret.into()),
        ("refresh_token".into(), refresh_token.into()),
    ]);
    let res = send(http, "POST", GOOGLE_OAUTH_TOKEN_URL, vec![("content-type".into(), "application/x-www-form-urlencoded".into())], Some(body)).await?;
    let data = read_json(&res);
    match data.get("access_token").and_then(Value::as_str) {
        Some(t) if res.ok() => Ok(t.to_string()),
        _ => {
            let err = data.get("error").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("status {}", res.status));
            Err(AdsFail::api(format!("Google sign-in for ads failed ({err}). Reconnect the account."), res.status >= 500))
        }
    }
}

// ---------------------------------------------------------------- dry runs

/// http.ts `recordingFetch`: records every call (without credentials) and answers with made-up ids.
#[derive(Default)]
pub struct Recorder {
    pub calls: Mutex<Vec<Value>>,
}

impl Recorder {
    pub fn calls(&self) -> Vec<Value> {
        self.calls.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

impl Http for Recorder {
    fn send(&self, req: HttpRequest) -> HttpFuture<'_, HttpResponse> {
        let mut calls = self.calls.lock().unwrap_or_else(|e| e.into_inner());
        let n = calls.len() + 1;
        let raw = String::from_utf8_lossy(&req.body).into_owned();
        let mut entry = Map::new();
        entry.insert("method".into(), json!(if req.method.is_empty() { "GET" } else { req.method.as_str() }));
        static TOKEN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let url = TOKEN.get_or_init(|| regex::Regex::new(r"access_token=[^&]+").unwrap()).replace(&req.url, "access_token=REDACTED").into_owned();
        entry.insert("url".into(), json!(url));
        // GETs carry no body: JSON.stringify leaves `body: undefined` out.
        if !req.body.is_empty() {
            let mut body = serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| Value::Object(parse_form(&raw).into_iter().map(|(k, v)| (k, json!(v))).collect()));
            if let Some(o) = body.as_object_mut() {
                o.remove("access_token");
            }
            entry.insert("body".into(), body);
        }
        calls.push(Value::Object(entry));
        let id = format!("dryrun_{n}");
        let answer = if req.url.contains("googleads.googleapis.com") { json!({ "results": [{ "resourceName": format!("customers/0/dryRun/{id}") }] }) } else { json!({ "id": id, "data": [], "success": true }) };
        Box::pin(async move { Ok(HttpResponse { status: 200, headers: vec![], body: answer.to_string().into_bytes() }) })
    }
    fn lookup(&self, host: String) -> HttpFuture<'_, Vec<std::net::IpAddr>> {
        Box::pin(async move { Err(HttpError { kind: HttpErrorKind::Failed, message: format!("getaddrinfo ENOTFOUND {host}") }) })
    }
}
