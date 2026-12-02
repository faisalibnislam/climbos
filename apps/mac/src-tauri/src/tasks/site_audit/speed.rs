//! @climbos/seo pagespeed.ts: Google PageSpeed Insights v5 for one page (lab numbers from Lighthouse, INP from field
//! data). The key (PAGESPEED_API_KEY) only raises the quota.

use serde_json::{json, Value};

use super::super::ads::rules::js_round;
use super::super::http::{Http, HttpRequest};
use super::urls::is_crawlable_url;

pub const PAGESPEED_ENDPOINT: &str = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
pub const PAGESPEED_TIMEOUT_MS: u64 = 90_000;

fn finite(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// pagespeed.ts `parsePageSpeed`.
pub fn parse_page_speed(body: &Value, strategy: &str) -> Value {
    let lh = &body["lighthouseResult"];
    let cat = |id: &str| finite(lh["categories"][id].get("score")).map(|s| js_round(s * 100.0));
    let audit = |id: &str| finite(lh["audits"][id].get("numericValue"));
    let inp = finite(body["loadingExperience"]["metrics"]["INTERACTION_TO_NEXT_PAINT"].get("percentile"));
    let n = |x: Option<f64>| x.map(super::super::ads::rules::jnum).unwrap_or(Value::Null);
    json!({
        "strategy": strategy,
        "performance": n(cat("performance")),
        "seo": n(cat("seo")),
        "accessibility": n(cat("accessibility")),
        "lcpMs": n(audit("largest-contentful-paint").map(js_round)),
        "cls": n(audit("cumulative-layout-shift").map(|c| js_round(c * 1000.0) / 1000.0)),
        "inpMs": n(inp.map(js_round)),
        "fcpMs": n(audit("first-contentful-paint").map(js_round)),
    })
}

/// The request address (pagespeed.ts builds it with URLSearchParams).
pub fn page_speed_url(url: &str, strategy: &str, api_key: Option<&str>) -> String {
    let mut q = url::form_urlencoded::Serializer::new(String::new());
    q.append_pair("url", url).append_pair("strategy", strategy);
    for c in ["performance", "seo", "accessibility"] {
        q.append_pair("category", c);
    }
    if let Some(k) = api_key.filter(|k| !k.is_empty()) {
        q.append_pair("key", k);
    }
    format!("{PAGESPEED_ENDPOINT}?{}", q.finish())
}

/// pagespeed.ts `pageSpeed`: Err with the TypeScript's message on any failure.
pub async fn page_speed(http: &dyn Http, url: &str, strategy: &str, api_key: Option<&str>) -> Result<Value, String> {
    if !is_crawlable_url(url) {
        return Err("PageSpeed needs a public http(s) page address.".into());
    }
    let res = http
        .send(HttpRequest { method: "GET".into(), url: page_speed_url(url, strategy, api_key), headers: vec![("accept".into(), "application/json".into())], timeout_ms: PAGESPEED_TIMEOUT_MS, ..Default::default() })
        .await
        .map_err(|e| e.message)?;
    let body = res.json().unwrap_or(Value::Null);
    if !res.ok() {
        let extra = body["error"]["message"].as_str().map(|m| format!(": {m}")).unwrap_or_default();
        return Err(format!("PageSpeed Insights failed ({}){extra}", res.status));
    }
    Ok(parse_page_speed(&body, strategy))
}
