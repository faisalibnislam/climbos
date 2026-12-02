//! Account discovery for the Ads connections (@climbos/ads connect.ts and google.ts, the parts connections.rs uses):
//! Meta's login dialog, code exchange, long-lived token and discovery (ad accounts with pixels and Instagram accounts,
//! Pages), and Google Ads' accessible customers and their client accounts one level down.

use std::time::Duration;

use serde_json::{json, Value};

/// API versions (packages/ads/src/versions.ts).
pub const META_VERSION: &str = "v27.0";
pub const GOOGLE_ADS_VERSION: &str = "v26";
pub const META_ADS_SCOPES: [&str; 6] = ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement", "pages_manage_ads"];
pub const GOOGLE_ADS_SCOPES: [&str; 3] = ["https://www.googleapis.com/auth/adwords", "openid", "email"];

/// Where the platforms are (tests point them at a local server).
#[derive(Clone)]
pub struct AdsUrls {
    pub meta_dialog: String,
    pub meta_graph: String,
    pub google_ads: String,
}

impl Default for AdsUrls {
    fn default() -> Self {
        AdsUrls { meta_dialog: "https://www.facebook.com".into(), meta_graph: "https://graph.facebook.com".into(), google_ads: "https://googleads.googleapis.com".into() }
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default()
}

/// A platform's refusal: its message (cut to 300/500 characters), never a token.
#[derive(Debug, Clone, PartialEq)]
pub struct AdsError(pub String);

impl std::fmt::Display for AdsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

async fn read_json(res: reqwest::Response) -> (u16, Value) {
    let status = res.status().as_u16();
    let text = res.text().await.unwrap_or_default();
    if text.is_empty() {
        return (status, json!({}));
    }
    (status, serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text.chars().take(500).collect::<String>() })))
}

fn s(v: &Value) -> String {
    match v {
        Value::String(x) => x.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn cut(x: &str, n: usize) -> String {
    x.chars().take(n).collect()
}

fn digits_between(x: &str, lo: usize, hi: usize) -> bool {
    (lo..=hi).contains(&x.len()) && x.bytes().all(|b| b.is_ascii_digit())
}

// ------------------------------------------------------------------------------------------------ Meta

/// The login dialog. With a configuration id (Facebook Login for Business) the configuration decides the permissions.
pub fn meta_authorize_url(urls: &AdsUrls, app_id: &str, redirect: &str, state: &str, config_id: Option<&str>) -> String {
    let mut q = url::form_urlencoded::Serializer::new(String::new());
    q.append_pair("client_id", app_id).append_pair("redirect_uri", redirect).append_pair("state", state).append_pair("response_type", "code");
    match config_id {
        Some(c) => q.append_pair("config_id", c),
        None => q.append_pair("scope", &META_ADS_SCOPES.join(",")),
    };
    format!("{}/{META_VERSION}/dialog/oauth?{}", urls.meta_dialog, q.finish())
}

/// HMAC-SHA256 of the access token keyed with the app secret, hex: Meta's appsecret_proof.
pub fn meta_app_secret_proof(access_token: &str, app_secret: &str) -> String {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, app_secret.as_bytes());
    ring::hmac::sign(&key, access_token.as_bytes()).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn meta_error(data: &Value, _status: u16, fallback: &str) -> AdsError {
    let e = data.get("error").filter(|e| e.is_object());
    let msg = e.and_then(|e| e.get("error_user_msg").or(e.get("message"))).and_then(Value::as_str).unwrap_or(fallback);
    AdsError(cut(msg, 300))
}

fn graph(urls: &AdsUrls, path: &str) -> String {
    format!("{}/{META_VERSION}/{path}", urls.meta_graph)
}

async fn meta_get(url: &str, token: &str, proof: Option<&str>) -> Result<Value, AdsError> {
    let mut u = url::Url::parse(url).map_err(|e| AdsError(e.to_string()))?;
    u.query_pairs_mut().append_pair("access_token", token);
    if let Some(p) = proof {
        u.query_pairs_mut().append_pair("appsecret_proof", p);
    }
    let res = http().get(u).send().await.map_err(|_| AdsError("Couldn't reach Meta.".into()))?;
    let (status, data) = read_json(res).await;
    if !(200..300).contains(&status) || data.get("error").is_some_and(Value::is_object) {
        return Err(meta_error(&data, status, &format!("Meta answered {status}.")));
    }
    Ok(if data.is_object() { data } else { json!({}) })
}

/// Follows Graph API paging (links back to the Graph API only).
async fn meta_list(urls: &AdsUrls, url: &str, token: &str, proof: Option<&str>, max_pages: usize) -> Result<Vec<Value>, AdsError> {
    let mut out = Vec::new();
    let mut next = Some(url.to_string());
    for _ in 0..max_pages {
        let Some(u) = next.take() else { break };
        let data = meta_get(&u, token, proof).await?;
        if let Some(items) = data.get("data").and_then(Value::as_array) {
            out.extend(items.iter().filter(|x| x.is_object()).cloned());
        }
        next = data.get("paging").and_then(|p| p.get("next")).and_then(Value::as_str).filter(|n| n.starts_with(&format!("{}/", urls.meta_graph))).map(str::to_string);
        // Meta's next links carry the token already; meta_get adds it again, which Meta accepts.
    }
    Ok(out)
}

/// A token and when it expires (ms since the epoch), if it does.
pub type MetaToken = (String, Option<i64>);

fn token_from(data: &Value, status: u16, fallback: &str) -> Result<MetaToken, AdsError> {
    let t = data.get("access_token").and_then(Value::as_str).filter(|_| (200..300).contains(&status)).ok_or_else(|| meta_error(data, status, fallback))?;
    let ttl = data.get("expires_in").and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).filter(|t| *t > 0.0);
    Ok((t.to_string(), ttl.map(|t| chrono::Utc::now().timestamp_millis() + (t * 1000.0) as i64)))
}

/// Trades the dialog's code for a token.
pub async fn meta_exchange_code(urls: &AdsUrls, app_id: &str, app_secret: &str, redirect: &str, code: &str) -> Result<MetaToken, AdsError> {
    let mut u = url::Url::parse(&graph(urls, "oauth/access_token")).map_err(|e| AdsError(e.to_string()))?;
    u.query_pairs_mut().append_pair("client_id", app_id).append_pair("redirect_uri", redirect).append_pair("client_secret", app_secret).append_pair("code", code);
    let res = http().get(u).send().await.map_err(|_| AdsError("Couldn't reach Meta.".into()))?;
    let (status, data) = read_json(res).await;
    token_from(&data, status, "Meta didn't return a token.")
}

/// Swaps a short-lived user token for a long-lived one (about 60 days).
pub async fn meta_long_lived_token(urls: &AdsUrls, app_id: &str, app_secret: &str, token: &str) -> Result<MetaToken, AdsError> {
    let mut u = url::Url::parse(&graph(urls, "oauth/access_token")).map_err(|e| AdsError(e.to_string()))?;
    u.query_pairs_mut().append_pair("grant_type", "fb_exchange_token").append_pair("client_id", app_id).append_pair("client_secret", app_secret).append_pair("fb_exchange_token", token);
    let res = http().get(u).send().await.map_err(|_| AdsError("Couldn't reach Meta.".into()))?;
    let (status, data) = read_json(res).await;
    token_from(&data, status, "Meta didn't return a long-lived token.")
}

/// The person (or system user), the ad accounts the token can manage with their currency, time zone, pixels and
/// Instagram accounts (for the first 25), and the Pages ads can run as.
pub async fn meta_discover(urls: &AdsUrls, token: &str, proof: Option<&str>) -> Result<Value, AdsError> {
    let me = meta_get(&graph(urls, "me?fields=id,name"), token, proof).await?;
    let accounts = meta_list(urls, &graph(urls, "me/adaccounts?fields=account_id,name,currency,timezone_name,account_status&limit=100"), token, proof, 5).await?;
    let pages = meta_list(urls, &graph(urls, "me/accounts?fields=id,name&limit=100"), token, proof, 5).await.unwrap_or_default();
    let mut ad_accounts: Vec<Value> = accounts
        .iter()
        .map(|a| {
            let id = Some(s(&a["account_id"])).filter(|x| !x.is_empty()).unwrap_or_else(|| s(&a["id"]).trim_start_matches("act_").to_string());
            let name = Some(cut(&s(&a["name"]), 120)).filter(|x| !x.is_empty()).unwrap_or_else(|| "Meta ad account".into());
            let tz = Some(cut(&s(&a["timezone_name"]), 60)).filter(|x| !x.is_empty()).unwrap_or_else(|| "UTC".into());
            let status = a["account_status"].as_f64().or_else(|| a["account_status"].as_str().and_then(|x| x.parse().ok())).unwrap_or(0.0) as i64;
            json!({ "id": id, "name": name, "currency": s(&a["currency"]).to_uppercase(), "timeZone": tz, "status": status, "pixels": [], "instagramAccounts": [] })
        })
        .filter(|a| digits_between(a["id"].as_str().unwrap_or(""), 5, 20))
        .collect();
    for a in ad_accounts.iter_mut().take(25) {
        let id = a["id"].as_str().unwrap_or("").to_string();
        let px = meta_list(urls, &graph(urls, &format!("act_{id}/adspixels?fields=id,name&limit=50")), token, proof, 1).await.unwrap_or_default();
        let ig = meta_list(urls, &graph(urls, &format!("act_{id}/instagram_accounts?fields=id,username&limit=50")), token, proof, 1).await.unwrap_or_default();
        a["pixels"] = json!(px.iter().map(|x| json!({ "id": s(&x["id"]), "name": cut(&s(&x["name"]), 120) })).filter(|x| digits_between(x["id"].as_str().unwrap_or(""), 5, 20)).collect::<Vec<_>>());
        a["instagramAccounts"] = json!(ig.iter().map(|x| json!({ "id": s(&x["id"]), "username": cut(&s(&x["username"]), 60) })).filter(|x| digits_between(x["id"].as_str().unwrap_or(""), 5, 20)).collect::<Vec<_>>());
    }
    let name = Some(cut(&s(&me["name"]), 120)).filter(|x| !x.is_empty()).unwrap_or_else(|| "Meta account".into());
    Ok(json!({
        "user": { "id": s(&me["id"]), "name": name },
        "adAccounts": ad_accounts,
        "pages": pages.iter().map(|x| json!({ "id": s(&x["id"]), "name": cut(&s(&x["name"]), 120) })).filter(|x| digits_between(x["id"].as_str().unwrap_or(""), 5, 20)).collect::<Vec<_>>(),
    }))
}

// ------------------------------------------------------------------------------------------------ Google Ads

fn google_error(data: &Value, status: u16) -> AdsError {
    let e = data.get("error").filter(|e| e.is_object());
    let detail = e
        .and_then(|e| e.get("details"))
        .and_then(Value::as_array)
        .and_then(|d| d.iter().find_map(|d| d.get("errors").and_then(Value::as_array).and_then(|errs| errs.first()).filter(|f| f.is_object())))
        .and_then(|f| f.get("message").and_then(Value::as_str));
    let msg = detail.or_else(|| e.and_then(|e| e.get("message")).and_then(Value::as_str)).map(str::to_string).unwrap_or_else(|| format!("Google Ads answered {status}."));
    AdsError(cut(&msg, 500))
}

/// Customers the signed-in person can reach directly (customers:listAccessibleCustomers).
pub async fn google_list_accessible(urls: &AdsUrls, token: &str, developer_token: &str) -> Result<Vec<String>, AdsError> {
    let res = http()
        .get(format!("{}/{GOOGLE_ADS_VERSION}/customers:listAccessibleCustomers", urls.google_ads))
        .header("authorization", format!("Bearer {token}"))
        .header("developer-token", developer_token)
        .send()
        .await
        .map_err(|_| AdsError("Couldn't reach Google Ads.".into()))?;
    let (status, data) = read_json(res).await;
    if !(200..300).contains(&status) {
        let m = data.get("error").and_then(|e| e.get("message")).and_then(Value::as_str).map(|m| cut(m, 300)).unwrap_or_else(|| format!("Google Ads answered {status}."));
        return Err(AdsError(m));
    }
    let mut out: Vec<String> = Vec::new();
    for n in data.get("resourceNames").and_then(Value::as_array).cloned().unwrap_or_default() {
        let id = s(&n).trim_start_matches("customers/").to_string();
        if digits_between(&id, 10, 10) && !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

/// GAQL search through one account, following page tokens.
async fn google_search(urls: &AdsUrls, token: &str, developer_token: &str, customer: &str, query: &str, max_pages: usize) -> Result<Vec<Value>, AdsError> {
    let mut rows = Vec::new();
    let mut page_token: Option<String> = None;
    for _ in 0..max_pages {
        let body = match &page_token {
            Some(t) => json!({ "query": query, "pageToken": t }),
            None => json!({ "query": query }),
        };
        let res = http()
            .post(format!("{}/{GOOGLE_ADS_VERSION}/customers/{customer}/googleAds:search", urls.google_ads))
            .header("authorization", format!("Bearer {token}"))
            .header("developer-token", developer_token)
            .header("login-customer-id", customer)
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| AdsError("Couldn't reach Google Ads.".into()))?;
        let (status, data) = read_json(res).await;
        if !(200..300).contains(&status) {
            return Err(google_error(&data, status));
        }
        if let Some(r) = data.get("results").and_then(Value::as_array) {
            rows.extend(r.iter().cloned());
        }
        page_token = data.get("nextPageToken").and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
        if page_token.is_none() {
            break;
        }
    }
    Ok(rows)
}

/// Every account the person can run ads in: each directly accessible account and, for manager accounts, the client
/// accounts one level below. Manager accounts themselves are left out; direct access wins over access through one.
pub async fn google_discover_customers(urls: &AdsUrls, token: &str, developer_token: &str) -> Result<Vec<Value>, AdsError> {
    let roots: Vec<String> = google_list_accessible(urls, token, developer_token).await?.into_iter().take(20).collect();
    let query = "SELECT customer_client.client_customer, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, \
                 customer_client.manager, customer_client.level, customer_client.test_account FROM customer_client \
                 WHERE customer_client.level <= 1 AND customer_client.status = 'ENABLED'";
    let mut found: Vec<Value> = Vec::new();
    for root in &roots {
        // e.g. a cancelled or not-yet-set-up account
        let Ok(rows) = google_search(urls, token, developer_token, root, query, 5).await else { continue };
        for r in rows {
            let Some(c) = r.get("customerClient").filter(|c| c.is_object()) else { continue };
            if c.get("manager") == Some(&Value::Bool(true)) {
                continue;
            }
            let id = s(&c["clientCustomer"]).trim_start_matches("customers/").to_string();
            if !digits_between(&id, 10, 10) {
                continue;
            }
            let level = c["level"].as_f64().or_else(|| c["level"].as_str().and_then(|x| x.parse().ok())).unwrap_or(0.0);
            let name = Some(cut(&s(&c["descriptiveName"]), 120)).filter(|x| !x.is_empty()).unwrap_or_else(|| format!("Google Ads {id}"));
            let tz = Some(cut(&s(&c["timeZone"]), 60)).filter(|x| !x.is_empty()).unwrap_or_else(|| "UTC".into());
            let entry = json!({ "id": id, "name": name, "currency": s(&c["currencyCode"]).to_uppercase(), "timeZone": tz, "loginCustomerId": if level > 0.0 { root.clone() } else { String::new() }, "testAccount": c.get("testAccount") == Some(&Value::Bool(true)) });
            match found.iter_mut().find(|f| f["id"] == entry["id"]) {
                None => found.push(entry),
                Some(prev) => {
                    if prev["loginCustomerId"] != "" && entry["loginCustomerId"] == "" {
                        *prev = entry;
                    }
                }
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meta_urls_and_proof() {
        let u = meta_authorize_url(&AdsUrls::default(), "app", "http://127.0.0.1:9/callback", "st", None);
        assert_eq!(u, "https://www.facebook.com/v27.0/dialog/oauth?client_id=app&redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fcallback&state=st&response_type=code&scope=ads_management%2Cads_read%2Cbusiness_management%2Cpages_show_list%2Cpages_read_engagement%2Cpages_manage_ads");
        assert!(meta_authorize_url(&AdsUrls::default(), "app", "r", "st", Some("cfg")).ends_with("&config_id=cfg"));
        // HMAC-SHA256("token", key "secret"), hex (what crypto.subtle gives).
        assert_eq!(meta_app_secret_proof("token", "secret"), "e941110e3d2bfe82621f0e3e1434730d7305d106c5f68c87165d0b27a4611a4a");
    }
}
