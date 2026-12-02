//! The read-only store connectors (packages/commerce/src/shopify.ts, stripe.ts, woocommerce.ts, http.ts and
//! oauth.ts's Shopify token refresh) over the task layer's HTTP (a fake in tests). Each list is read page by page and
//! handed to a callback that can stop it (the TypeScript's async generators, abandoned by `take`).

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use base64::Engine as _;
use serde_json::{json, Value};
use url::form_urlencoded;

use super::super::http::{Http, HttpRequest, HttpResponse};
use super::super::js;
use super::rules::{parse_ms, Customer, Line, Order, Product};

/// Why a store step failed (sync.ts's errors, http.ts CommerceApiError).
#[derive(Debug, Clone, PartialEq)]
pub enum CErr {
    /// CommerceApiError: the platform's answer and its status.
    Api(String, u16),
    /// The connection has to be made again (or a platform app isn't available).
    Reconnect(String),
    /// climbOS is closing: nothing was written after this point.
    Stopped,
    /// The database refused, with its SQLSTATE.
    Db(String, Option<String>),
    /// Anything else (a request that never got an answer, a bad shop address).
    Other(String),
}

impl CErr {
    pub fn message(&self) -> String {
        match self {
            CErr::Api(m, _) | CErr::Reconnect(m) | CErr::Other(m) | CErr::Db(m, _) => m.clone(),
            CErr::Stopped => "Stopped before finishing; it will run again.".into(),
        }
    }
}

impl From<crate::db::DbError> for CErr {
    fn from(e: crate::db::DbError) -> Self {
        CErr::Db(e.message, e.code)
    }
}

/// Whether the caller wants more items.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Flow {
    Go,
    Stop,
}

pub type Sleep = Arc<dyn Fn(u64) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// How the connectors reach the stores: the HTTP client, the wait between retries (tests skip it), retries.
#[derive(Clone)]
pub struct Net {
    pub http: Arc<dyn Http>,
    pub sleep: Sleep,
    pub max_retries: u32,
}

impl Net {
    pub fn new(http: Arc<dyn Http>) -> Self {
        Net { http, sleep: Arc::new(|ms| Box::pin(tokio::time::sleep(std::time::Duration::from_millis(ms)))), max_retries: 5 }
    }
}

fn header<'a>(res: &'a HttpResponse, name: &str) -> Option<&'a str> {
    res.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// http.ts `retryAfterMs`.
fn retry_after_ms(h: Option<&str>) -> Option<u64> {
    let h = h?;
    let n = js::number(Some(&Value::String(h.to_string())));
    if n.is_finite() {
        return Some((n * 1000.0).max(0.0) as u64);
    }
    let at = parse_ms(h)?;
    Some((at - chrono::Utc::now().timestamp_millis() as f64).max(0.0) as u64)
}

/// http.ts `requestJson`: JSON with retries on 429 and 5xx (Retry-After, else 1s, 2s, 4s… up to 30s).
async fn request_json(net: &Net, method: &str, url: &str, headers: Vec<(String, String)>, body: Option<String>, label: &str) -> Result<(Value, HttpResponse), CErr> {
    let mut attempt: u32 = 0;
    loop {
        let req = HttpRequest { method: method.into(), url: url.into(), headers: headers.clone(), body: body.clone().map(String::into_bytes).unwrap_or_default(), timeout_ms: 120_000, ..Default::default() };
        let res = net.http.send(req).await.map_err(|e| CErr::Other(e.message))?;
        if res.status == 429 || res.status >= 500 {
            if attempt >= net.max_retries {
                return Err(CErr::Api(format!("{label}: HTTP {} after {} attempts", res.status, attempt + 1), res.status));
            }
            let wait = retry_after_ms(header(&res, "retry-after")).unwrap_or_else(|| 30_000u64.min(1000 * 2u64.pow(attempt.min(20))));
            (net.sleep)(wait).await;
            attempt += 1;
            continue;
        }
        let text = res.text();
        if !res.ok() {
            return Err(CErr::Api(format!("{label}: HTTP {}: {}", res.status, js::slice(&text, 300)), res.status));
        }
        return match serde_json::from_str::<Value>(&text) {
            Ok(v) => Ok((v, res)),
            Err(_) => Err(CErr::Api(format!("{label}: response was not JSON"), res.status)),
        };
    }
}

/// http.ts `num`: a decimal string or number; None for missing or invalid values.
pub fn num(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(other) => Some(js::number(Some(other))).filter(|f| f.is_finite()),
    }
}

fn st(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from)
}

/// `String(x)` for ids the platforms send as numbers or text.
fn id_text(v: Option<&Value>) -> String {
    super::super::ads::rules::js_string(v)
}

fn form(pairs: &[(&str, String)]) -> String {
    let mut s = form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// One store's connector.
pub enum Connector {
    Shopify { net: Net, url: String, token: String, pending_wait: u64 },
    Stripe { net: Net, headers: Vec<(String, String)> },
    Woo { net: Net, base: String, auth: String },
}

pub const STRIPE_API: &str = "https://api.stripe.com/v1";
pub const STRIPE_VERSION: &str = "2024-06-20";

impl Connector {
    pub fn shopify(net: Net, shop: &str, token: &str) -> Result<Self, CErr> {
        let s = shop.trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/');
        let ok = s.to_lowercase().strip_suffix(".myshopify.com").is_some_and(|h| {
            let b = h.as_bytes();
            !b.is_empty() && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'-')
        });
        if !ok {
            return Err(CErr::Other(format!("Shopify shop must be a x.myshopify.com domain, got \"{shop}\"")));
        }
        Ok(Connector::Shopify { net, url: format!("https://{s}/admin/api/2025-10/graphql.json"), token: token.into(), pending_wait: 0 })
    }

    pub fn stripe(net: Net, secret_key: &str, account: Option<&str>) -> Self {
        let mut headers = vec![("authorization".to_string(), format!("Bearer {secret_key}")), ("stripe-version".into(), STRIPE_VERSION.into()), ("accept".into(), "application/json".into())];
        if let Some(a) = account.filter(|a| !a.is_empty()) {
            headers.push(("stripe-account".into(), a.into()));
        }
        Connector::Stripe { net, headers }
    }

    pub fn woocommerce(net: Net, site_url: &str, key: &str, secret: &str) -> Result<Self, CErr> {
        let site = url::Url::parse(site_url).map_err(|_| CErr::Other("Invalid URL".into()))?;
        if site.scheme() != "https" {
            return Err(CErr::Other("WooCommerce keys are only sent over HTTPS; the site URL must start with https://".into()));
        }
        let host = site.host_str().unwrap_or("").to_lowercase();
        let internal = ["localhost", "local", "internal", "test"].iter().any(|t| host == *t || host.ends_with(&format!(".{t}")));
        if site.port().is_some() || !site.username().is_empty() || site.password().is_some() || !host.contains('.') || host.bytes().all(|b| b.is_ascii_digit() || b == b'.') || host.starts_with('[') || internal {
            return Err(CErr::Other("WooCommerce keys are only sent to a public store address.".into()));
        }
        let origin = site.origin().ascii_serialization();
        let base = format!("{origin}{}/wp-json/wc/v3", site.path().trim_end_matches('/'));
        let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{key}:{secret}")));
        Ok(Connector::Woo { net, base, auth })
    }

    // ---------------------------------------------------------------- Shopify

    async fn gql(&mut self, query: &str, variables: Value) -> Result<Value, CErr> {
        let Connector::Shopify { net, url, token, pending_wait } = self else { return Err(CErr::Other("not Shopify".into())) };
        let wait_for = |cost: Option<&Value>, needed: f64| -> u64 {
            let t = cost.and_then(|c| c.get("throttleStatus"));
            let restore = t.and_then(|t| t.get("restoreRate")).and_then(Value::as_f64).unwrap_or(0.0);
            let Some(t) = t.filter(|_| restore > 0.0) else { return 1000 };
            let short = needed - t.get("currentlyAvailable").and_then(Value::as_f64).unwrap_or(0.0);
            if short > 0.0 {
                ((short / restore) * 1000.0).ceil() as u64
            } else {
                0
            }
        };
        let mut attempt = 0;
        loop {
            if *pending_wait > 0 {
                (net.sleep)(*pending_wait).await;
                *pending_wait = 0;
            }
            let headers = vec![("content-type".to_string(), "application/json".to_string()), ("accept".into(), "application/json".into()), ("x-shopify-access-token".into(), token.clone())];
            let (body, _) = request_json(net, "POST", url, headers, Some(json!({ "query": query, "variables": variables }).to_string()), "Shopify").await?;
            let cost = body.get("extensions").and_then(|e| e.get("cost")).cloned();
            let errors: Vec<Value> = body.get("errors").and_then(Value::as_array).cloned().unwrap_or_default();
            let throttled = errors.iter().any(|e| {
                e.get("extensions").and_then(|x| x.get("code")).and_then(Value::as_str) == Some("THROTTLED") || e.get("message").and_then(Value::as_str).is_some_and(|m| m.to_lowercase().contains("throttled"))
            });
            if throttled {
                if attempt >= net.max_retries {
                    return Err(CErr::Api("Shopify: still throttled after retries".into(), 429));
                }
                let needed = cost.as_ref().and_then(|c| c.get("requestedQueryCost")).and_then(Value::as_f64).unwrap_or(100.0);
                *pending_wait = 1000u64.max(wait_for(cost.as_ref(), needed));
                attempt += 1;
                continue;
            }
            if !errors.is_empty() {
                let msg = errors.iter().map(|e| e.get("message").and_then(Value::as_str).unwrap_or("").to_string()).collect::<Vec<_>>().join("; ");
                return Err(CErr::Api(format!("Shopify: {}", js::slice(&msg, 300)), 200));
            }
            let Some(data) = body.get("data").filter(|d| !d.is_null()).cloned() else {
                return Err(CErr::Api("Shopify: response had no data".into(), 200));
            };
            let needed = cost.as_ref().and_then(|c| c.get("requestedQueryCost")).and_then(Value::as_f64).unwrap_or(0.0);
            *pending_wait = wait_for(cost.as_ref(), needed);
            return Ok(data);
        }
    }

    async fn shopify_pages(&mut self, query: &str, vars: Value, pick: &str, each: &mut (dyn FnMut(Value) -> Flow + Send)) -> Result<Flow, CErr> {
        let mut cursor: Value = Value::Null;
        loop {
            let mut v = vars.clone();
            v["cursor"] = cursor.clone();
            let data = self.gql(query, v).await?;
            let conn = data.get(pick).cloned().unwrap_or(Value::Null);
            for n in conn.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default() {
                if each(n) == Flow::Stop {
                    return Ok(Flow::Stop);
                }
            }
            let info = conn.get("pageInfo");
            cursor = if info.and_then(|p| p.get("hasNextPage")) == Some(&Value::Bool(true)) { info.and_then(|p| p.get("endCursor")).cloned().unwrap_or(Value::Null) } else { Value::Null };
            if cursor.is_null() || cursor == json!("") {
                return Ok(Flow::Go);
            }
        }
    }

    // ---------------------------------------------------------------- lists

    /// Orders created or changed since `since` (ISO).
    pub async fn orders(&mut self, since: &str, each: &mut (dyn FnMut(Order) -> Flow + Send)) -> Result<(), CErr> {
        match self {
            Connector::Shopify { .. } => {
                let q = format!("updated_at:>={}", shop_quote(since));
                let [orders_query, lines_query] = shopify_queries();
                // Orders whose lines run past the first page are read in full before they're handed on.
                let mut nodes: Vec<Value> = Vec::new();
                let mut stopped = false;
                let mut cursor: Value = Value::Null;
                loop {
                    let data = self.gql(&orders_query, json!({ "query": q, "cursor": cursor })).await?;
                    let conn = data.get("orders").cloned().unwrap_or(Value::Null);
                    nodes.clear();
                    nodes.extend(conn.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default());
                    for n in nodes.clone() {
                        let mut lines: Vec<Line> = n.pointer("/lineItems/nodes").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(shopify_line).collect();
                        let mut lc = next_cursor(n.pointer("/lineItems/pageInfo"));
                        while let Some(c) = lc.take() {
                            let data = self.gql(&lines_query, json!({ "id": n["id"], "cursor": c })).await?;
                            let Some(conn) = data.pointer("/order/lineItems").filter(|v| !v.is_null()) else { break };
                            lines.extend(conn.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(shopify_line));
                            lc = next_cursor(conn.get("pageInfo"));
                        }
                        if each(shopify_order(&n, lines)) == Flow::Stop {
                            stopped = true;
                            break;
                        }
                    }
                    if stopped {
                        return Ok(());
                    }
                    match next_cursor(conn.get("pageInfo")) {
                        Some(c) => cursor = json!(c),
                        None => return Ok(()),
                    }
                }
            }
            Connector::Stripe { .. } => {
                let created = stripe_since(since)?;
                let mut out = Flow::Go;
                self.stripe_list("invoices", vec![("created[gte]", created.clone()), ("expand[]", "data.charge".into())], &mut |inv| {
                    if inv.get("status").and_then(Value::as_str) == Some("draft") || inv.get("total").and_then(Value::as_f64) == Some(0.0) {
                        return Flow::Go;
                    }
                    out = each(invoice_to_order(&inv));
                    out
                })
                .await?;
                if out == Flow::Stop {
                    return Ok(());
                }
                self.stripe_list("charges", vec![("created[gte]", created)], &mut |c| {
                    if super::super::ads::rules::truthy(c.get("invoice")) {
                        return Flow::Go;
                    }
                    each(charge_to_order(&c))
                })
                .await
            }
            Connector::Woo { .. } => {
                let params = vec![("modified_after", since.to_string()), ("dates_are_gmt", "true".into()), ("orderby", "id".into()), ("order", "asc".into())];
                self.woo_pages("orders", params, &mut |o| each(woo_order(&o))).await
            }
        }
    }

    pub async fn products(&mut self, each: &mut (dyn FnMut(Product) -> Flow + Send)) -> Result<(), CErr> {
        match self {
            Connector::Shopify { .. } => {
                self.shopify_pages(PRODUCTS_QUERY, json!({}), "products", &mut |p| {
                    let v = p.pointer("/variants/nodes/0").cloned().unwrap_or(Value::Null);
                    let status = match p.get("status").and_then(Value::as_str) {
                        Some("DRAFT") => "draft",
                        Some("ARCHIVED") => "archived",
                        _ => "active",
                    };
                    each(Product {
                        id: id_text(p.get("id")),
                        title: p.get("title").and_then(Value::as_str).unwrap_or("").into(),
                        kind: st(&p, "productType"),
                        vendor: st(&p, "vendor"),
                        price: num(v.get("price")),
                        cost: num(v.pointer("/inventoryItem/unitCost/amount")),
                        inventory: if p.get("tracksInventory") == Some(&Value::Bool(false)) { None } else { p.get("totalInventory").and_then(Value::as_f64) },
                        url: p.get("onlineStoreUrl").and_then(Value::as_str).map(String::from),
                        status: status.into(),
                        source: "shopify".into(),
                    })
                })
                .await
                .map(|_| ())
            }
            Connector::Stripe { .. } => {
                self.stripe_list("products", vec![("expand[]", "data.default_price".into())], &mut |p| {
                    let price = p.get("default_price").filter(|d| d.is_object());
                    each(Product {
                        id: id_text(p.get("id")),
                        title: p.get("name").and_then(Value::as_str).unwrap_or("").into(),
                        kind: price.map(|pr| if super::super::ads::rules::truthy(pr.get("recurring")) { "subscription".into() } else { "one_time".into() }),
                        vendor: None,
                        price: price.and_then(|pr| pr.get("unit_amount").and_then(Value::as_f64).map(|a| from_minor(Some(a), pr.get("currency").and_then(Value::as_str).unwrap_or("")))),
                        cost: num(p.pointer("/metadata/cost")),
                        inventory: None,
                        url: st(&p, "url"),
                        status: if p.get("active") == Some(&Value::Bool(true)) { "active".into() } else { "archived".into() },
                        source: "stripe".into(),
                    })
                })
                .await
            }
            Connector::Woo { .. } => {
                self.woo_pages("products", vec![("status", "any".into()), ("orderby", "id".into()), ("order", "asc".into())], &mut |p| {
                    let status = match p.get("status").and_then(Value::as_str) {
                        Some("publish") => "active",
                        Some("trash") => "archived",
                        _ => "draft",
                    };
                    each(Product {
                        id: id_text(p.get("id")),
                        title: p.get("name").and_then(Value::as_str).unwrap_or("").into(),
                        kind: p.pointer("/categories/0/name").and_then(Value::as_str).map(String::from),
                        vendor: p.pointer("/brands/0/name").and_then(Value::as_str).map(String::from),
                        price: num(p.get("price")).or_else(|| num(p.get("regular_price"))),
                        cost: num(p.pointer("/cost_of_goods_sold/total_value")).or_else(|| meta_num(p.get("meta_data"), &["_wc_cog_cost", "_alg_wc_cog_cost"])),
                        inventory: if p.get("manage_stock") == Some(&Value::Bool(true)) { p.get("stock_quantity").and_then(Value::as_f64) } else { None },
                        url: st(&p, "permalink"),
                        status: status.into(),
                        source: "woocommerce".into(),
                    })
                })
                .await
            }
        }
    }

    pub async fn customers(&mut self, since: &str, each: &mut (dyn FnMut(Customer) -> Flow + Send)) -> Result<(), CErr> {
        match self {
            Connector::Shopify { .. } => {
                let q = format!("updated_at:>={}", shop_quote(since));
                self.shopify_pages(CUSTOMERS_QUERY, json!({ "query": q }), "customers", &mut |c| {
                    each(Customer {
                        id: id_text(c.get("id")),
                        email: c.pointer("/defaultEmailAddress/emailAddress").and_then(Value::as_str).map(String::from),
                        created_at: c.get("createdAt").and_then(Value::as_str).unwrap_or("").into(),
                        orders_count: num(c.get("numberOfOrders")).unwrap_or(0.0),
                        total_spent: num(c.pointer("/amountSpent/amount")).unwrap_or(0.0),
                        source: "shopify".into(),
                    })
                })
                .await
                .map(|_| ())
            }
            Connector::Stripe { .. } => {
                let created = stripe_since(since)?;
                self.stripe_list("customers", vec![("created[gte]", created)], &mut |c| {
                    each(Customer {
                        id: id_text(c.get("id")),
                        email: st(&c, "email"),
                        created_at: js::iso(c.get("created").and_then(Value::as_f64).unwrap_or(0.0) * 1000.0),
                        orders_count: 0.0,
                        total_spent: 0.0,
                        source: "stripe".into(),
                    })
                })
                .await
            }
            Connector::Woo { .. } => {
                let since_ms = parse_ms(since);
                self.woo_pages("customers", vec![("role", "all".into()), ("orderby", "id".into()), ("order", "asc".into())], &mut |c| {
                    let changed_raw = st(&c, "date_modified_gmt").or_else(|| st(&c, "date_created_gmt")).unwrap_or_default();
                    let changed = parse_ms(&woo_date(&changed_raw));
                    if let (Some(s), Some(ch)) = (since_ms, changed) {
                        if ch < s {
                            return Flow::Go;
                        }
                    }
                    each(Customer {
                        id: id_text(c.get("id")),
                        email: st(&c, "email"),
                        created_at: woo_date(c.get("date_created_gmt").and_then(Value::as_str).unwrap_or("")),
                        orders_count: c.get("orders_count").and_then(Value::as_f64).unwrap_or(0.0),
                        total_spent: num(c.get("total_spent")).unwrap_or(0.0),
                        source: "woocommerce".into(),
                    })
                })
                .await
            }
        }
    }

    async fn stripe_list(&mut self, path: &str, params: Vec<(&str, String)>, each: &mut (dyn FnMut(Value) -> Flow + Send)) -> Result<(), CErr> {
        let Connector::Stripe { net, headers } = self else { return Ok(()) };
        let mut after: Option<String> = None;
        loop {
            let mut pairs: Vec<(&str, String)> = vec![("limit", "100".into())];
            pairs.extend(params.iter().cloned());
            if let Some(a) = &after {
                pairs.push(("starting_after", a.clone()));
            }
            let (body, _) = request_json(net, "GET", &format!("{STRIPE_API}/{path}?{}", form(&pairs)), headers.clone(), None, "Stripe").await?;
            let data = body.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
            for d in &data {
                if each(d.clone()) == Flow::Stop {
                    return Ok(());
                }
            }
            let last = data.last().map(|l| id_text(l.get("id")));
            match (body.get("has_more") == Some(&Value::Bool(true)), last) {
                (true, Some(l)) => after = Some(l),
                _ => return Ok(()),
            }
        }
    }

    async fn woo_pages(&mut self, path: &str, params: Vec<(&str, String)>, each: &mut (dyn FnMut(Value) -> Flow + Send)) -> Result<(), CErr> {
        let Connector::Woo { net, base, auth } = self else { return Ok(()) };
        let mut page = 1u64;
        loop {
            let mut pairs = params.clone();
            pairs.push(("per_page", "100".into()));
            pairs.push(("page", page.to_string()));
            let (body, res) = request_json(net, "GET", &format!("{base}/{path}?{}", form(&pairs)), vec![("authorization".into(), auth.clone()), ("accept".into(), "application/json".into())], None, "WooCommerce").await?;
            let items = body.as_array().cloned().unwrap_or_default();
            for it in &items {
                if each(it.clone()) == Flow::Stop {
                    return Ok(());
                }
            }
            let total = num(header(&res, "x-wp-totalpages").map(|h| Value::String(h.into())).as_ref());
            let done = match total {
                Some(t) => page as f64 >= t,
                None => items.len() < 100,
            };
            if done {
                return Ok(());
            }
            page += 1;
        }
    }
}

fn next_cursor(info: Option<&Value>) -> Option<String> {
    let info = info?;
    if info.get("hasNextPage") != Some(&Value::Bool(true)) {
        return None;
    }
    info.get("endCursor").and_then(Value::as_str).filter(|c| !c.is_empty()).map(String::from)
}

/// A value quoted for Shopify's search syntax.
fn shop_quote(v: &str) -> String {
    format!("'{}'", v.replace('\'', "\\'"))
}

const LINE_FIELDS: &str = "
  quantity sku title
  product { id }
  variant { id inventoryItem { unitCost { amount } } }
  originalUnitPriceSet { shopMoney { amount currencyCode } }";

const ORDERS_QUERY: &str = "query Orders($cursor: String, $query: String) {
  orders(first: 10, after: $cursor, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id createdAt cancelledAt displayFinancialStatus email
      customer { id }
      subtotalPriceSet { shopMoney { amount currencyCode } }
      totalDiscountsSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount currencyCode } }
      totalTaxSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      totalPriceSet { shopMoney { amount currencyCode } }
      lineItems(first: 10) { pageInfo { hasNextPage endCursor } nodes { LINE } }
    }
  }
}";

const ORDER_LINES_QUERY: &str = "query OrderLines($id: ID!, $cursor: String) {
  order(id: $id) {
    lineItems(first: 50, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { LINE } }
  }
}";

const PRODUCTS_QUERY: &str = "query Products($cursor: String) {
  products(first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title productType vendor status onlineStoreUrl totalInventory tracksInventory
      variants(first: 1) { nodes { price inventoryItem { unitCost { amount } } } }
    }
  }
}";

const CUSTOMERS_QUERY: &str = "query Customers($cursor: String, $query: String) {
  customers(first: 100, after: $cursor, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes { id createdAt numberOfOrders defaultEmailAddress { emailAddress } amountSpent { amount currencyCode } }
  }
}";

/// The Shopify queries with the line fields filled in (shopify.ts's template strings).
pub fn shopify_queries() -> [String; 2] {
    [ORDERS_QUERY.replace("LINE", LINE_FIELDS), ORDER_LINES_QUERY.replace("LINE", LINE_FIELDS)]
}

fn shopify_amount(m: Option<&Value>) -> f64 {
    num(m.and_then(|m| m.pointer("/shopMoney/amount"))).unwrap_or(0.0)
}

fn shopify_line(n: &Value) -> Line {
    Line {
        product_id: n.pointer("/product/id").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("deleted:{}", n.get("title").and_then(Value::as_str).unwrap_or(""))),
        variant_id: n.pointer("/variant/id").and_then(Value::as_str).map(String::from),
        title: n.get("title").and_then(Value::as_str).unwrap_or("").into(),
        sku: st(n, "sku"),
        quantity: n.get("quantity").and_then(Value::as_f64).unwrap_or(0.0),
        unit_price: shopify_amount(n.get("originalUnitPriceSet")),
        unit_cost: num(n.pointer("/variant/inventoryItem/unitCost/amount")),
    }
}

/// shopify.ts `shopifyStatus`.
pub fn shopify_status(financial: Option<&str>, cancelled_at: Option<&str>) -> &'static str {
    if cancelled_at.is_some_and(|c| !c.is_empty()) {
        return "cancelled";
    }
    match financial {
        Some("PAID") => "paid",
        Some("PARTIALLY_REFUNDED") => "partially_refunded",
        Some("REFUNDED") => "refunded",
        Some("VOIDED") => "cancelled",
        _ => "pending",
    }
}

pub fn shopify_order(n: &Value, lines: Vec<Line>) -> Order {
    let discounts = shopify_amount(n.get("totalDiscountsSet"));
    Order {
        id: id_text(n.get("id")),
        created_at: n.get("createdAt").and_then(Value::as_str).unwrap_or("").into(),
        customer_id: n.pointer("/customer/id").and_then(Value::as_str).map(String::from),
        email: st(n, "email"),
        currency: n.pointer("/totalPriceSet/shopMoney/currencyCode").and_then(Value::as_str).unwrap_or("").to_uppercase(),
        subtotal: shopify_amount(n.get("subtotalPriceSet")) + discounts,
        discounts,
        shipping: shopify_amount(n.get("totalShippingPriceSet")),
        tax: shopify_amount(n.get("totalTaxSet")),
        refunds: shopify_amount(n.get("totalRefundedSet")),
        total: shopify_amount(n.get("totalPriceSet")),
        lines,
        source: "shopify".into(),
        status: shopify_status(n.get("displayFinancialStatus").and_then(Value::as_str), n.get("cancelledAt").and_then(Value::as_str)).into(),
    }
}

// ---------------------------------------------------------------- Stripe (stripe.ts)

/// Minor units to major units for a currency.
pub fn from_minor(amount: Option<f64>, currency: &str) -> f64 {
    let a = amount.unwrap_or(0.0);
    if a == 0.0 || a.is_nan() {
        return 0.0;
    }
    let c = currency.to_lowercase();
    let zero = "bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf".split(' ').any(|z| z == c);
    let three = "bhd jod kwd omr tnd".split(' ').any(|z| z == c);
    a / 10f64.powi(if zero { 0 } else if three { 3 } else { 2 })
}

fn id_of(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Object(o)) => o.get("id").and_then(Value::as_str).map(String::from),
        _ => None,
    }
}

fn stripe_since(since: &str) -> Result<String, CErr> {
    match parse_ms(since) {
        Some(ms) => Ok(format!("{}", (ms / 1000.0).floor() as i64)),
        None => Err(CErr::Other(format!("Invalid since date \"{since}\""))),
    }
}

pub fn charge_status(c: &Value) -> &'static str {
    match c.get("status").and_then(Value::as_str) {
        Some("failed") => "cancelled",
        Some("pending") => "pending",
        _ if c.get("refunded") == Some(&Value::Bool(true)) => "refunded",
        _ if c.get("amount_refunded").and_then(Value::as_f64).unwrap_or(0.0) > 0.0 => "partially_refunded",
        _ => "paid",
    }
}

pub fn charge_to_order(c: &Value) -> Order {
    let cur = c.get("currency").and_then(Value::as_str).unwrap_or("");
    let total = from_minor(c.get("amount").and_then(Value::as_f64), cur);
    let title = st(c, "description").unwrap_or_else(|| "One-off payment".into());
    Order {
        id: id_text(c.get("id")),
        created_at: js::iso(c.get("created").and_then(Value::as_f64).unwrap_or(0.0) * 1000.0),
        customer_id: id_of(c.get("customer")),
        email: c.pointer("/billing_details/email").and_then(Value::as_str).filter(|e| !e.is_empty()).map(String::from).or_else(|| st(c, "receipt_email")),
        currency: cur.to_uppercase(),
        subtotal: total,
        discounts: 0.0,
        shipping: 0.0,
        tax: 0.0,
        refunds: from_minor(c.get("amount_refunded").and_then(Value::as_f64), cur),
        total,
        lines: vec![Line {
            product_id: c.pointer("/metadata/product_id").and_then(Value::as_str).filter(|p| !p.is_empty()).unwrap_or("one_off_payment").into(),
            variant_id: None,
            title,
            sku: None,
            quantity: 1.0,
            unit_price: total,
            unit_cost: None,
        }],
        source: "stripe".into(),
        status: charge_status(c).into(),
    }
}

pub fn invoice_to_order(inv: &Value) -> Order {
    let cur = inv.get("currency").and_then(Value::as_str).unwrap_or("");
    let charge = inv.get("charge").filter(|c| c.is_object());
    let refunds = from_minor(charge.and_then(|c| c.get("amount_refunded")).and_then(Value::as_f64), cur);
    let lines: Vec<Line> = inv
        .pointer("/lines/data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|l| {
            let qty = l.get("quantity").and_then(Value::as_f64).unwrap_or(1.0);
            let price = l.get("price").filter(|p| !p.is_null());
            let product = price.and_then(|p| p.get("product"));
            let title = product.filter(|p| p.is_object()).and_then(|p| p.get("name")).and_then(Value::as_str).map(String::from).or_else(|| l.get("description").and_then(Value::as_str).map(String::from)).unwrap_or_else(|| "Invoice item".into());
            Line {
                product_id: id_of(product).or_else(|| price.and_then(|p| p.get("id")).and_then(Value::as_str).map(String::from)).unwrap_or_else(|| "invoice_item".into()),
                variant_id: price.and_then(|p| p.get("id")).and_then(Value::as_str).map(String::from),
                title,
                sku: None,
                quantity: qty,
                unit_price: from_minor(l.get("amount").and_then(Value::as_f64), cur) / if qty == 0.0 { 1.0 } else { qty },
                unit_cost: None,
            }
        })
        .collect();
    let disc: f64 = inv.get("total_discount_amounts").and_then(Value::as_array).map(|a| a.iter().fold(0.0, |s, d| s + d.get("amount").and_then(Value::as_f64).unwrap_or(0.0))).unwrap_or(0.0);
    let status = match inv.get("status").and_then(Value::as_str) {
        Some("paid") => {
            if charge.and_then(|c| c.get("refunded")) == Some(&Value::Bool(true)) {
                "refunded"
            } else if refunds > 0.0 {
                "partially_refunded"
            } else {
                "paid"
            }
        }
        Some("void") | Some("uncollectible") => "cancelled",
        _ => "pending",
    };
    Order {
        id: id_text(inv.get("id")),
        created_at: js::iso(inv.get("created").and_then(Value::as_f64).unwrap_or(0.0) * 1000.0),
        customer_id: id_of(inv.get("customer")),
        email: st(inv, "customer_email"),
        currency: cur.to_uppercase(),
        subtotal: from_minor(inv.get("subtotal").and_then(Value::as_f64), cur),
        discounts: from_minor(Some(disc), cur),
        shipping: 0.0,
        tax: from_minor(inv.get("tax").and_then(Value::as_f64), cur),
        refunds,
        total: from_minor(inv.get("total").and_then(Value::as_f64), cur),
        lines,
        source: "stripe".into(),
        status: status.into(),
    }
}

// ---------------------------------------------------------------- WooCommerce (woocommerce.ts)

/// WooCommerce GMT dates have no zone suffix; mark them as UTC.
pub fn woo_date(d: &str) -> String {
    let b = d.as_bytes();
    let has_zone = d.ends_with('Z') || d.ends_with('z') || {
        let n = b.len();
        let tail = |k: usize| n >= k && (b[n - k] == b'+' || b[n - k] == b'-');
        (tail(6) && b[n - 3] == b':' && b[n - 5..n - 3].iter().all(u8::is_ascii_digit) && b[n - 2..].iter().all(u8::is_ascii_digit))
            || (tail(5) && b[n - 4..].iter().all(u8::is_ascii_digit))
    };
    if has_zone {
        d.to_string()
    } else {
        format!("{d}Z")
    }
}

fn meta_num(meta: Option<&Value>, keys: &[&str]) -> Option<f64> {
    let list = meta.and_then(Value::as_array)?;
    for k in keys {
        if let Some(n) = list.iter().find(|m| m.get("key").and_then(Value::as_str) == Some(*k)).and_then(|m| num(m.get("value"))) {
            return Some(n);
        }
    }
    None
}

pub fn woo_status(status: &str, refunds: f64) -> &'static str {
    match status {
        "completed" | "processing" => {
            if refunds > 0.0 {
                "partially_refunded"
            } else {
                "paid"
            }
        }
        "refunded" => "refunded",
        "cancelled" | "failed" | "trash" => "cancelled",
        _ => "pending",
    }
}

pub fn woo_order(o: &Value) -> Order {
    let lines: Vec<Line> = o
        .get("line_items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|l| {
            let qty = l.get("quantity").and_then(Value::as_f64).filter(|q| *q != 0.0 && !q.is_nan()).unwrap_or(0.0);
            let subtotal = num(l.get("subtotal")).unwrap_or(0.0);
            let cogs = num(l.pointer("/cost_of_goods_sold/total_value"));
            let variation = l.get("variation_id").filter(|v| super::super::ads::rules::truthy(Some(v)));
            Line {
                product_id: id_text(l.get("product_id")),
                variant_id: variation.map(|v| id_text(Some(v))),
                title: l.get("name").and_then(Value::as_str).unwrap_or("").into(),
                sku: st(l, "sku"),
                quantity: qty,
                unit_price: if qty != 0.0 { subtotal / qty } else { num(l.get("price")).unwrap_or(0.0) },
                unit_cost: match cogs {
                    Some(c) if qty != 0.0 => Some(c / qty),
                    _ => meta_num(l.get("meta_data"), &["_wc_cog_item_cost", "_alg_wc_cog_item_cost"]),
                },
            }
        })
        .collect();
    let refunds = o.get("refunds").and_then(Value::as_array).map(|r| r.iter().fold(0.0, |s, x| s + num(x.get("total")).unwrap_or(0.0).abs())).unwrap_or(0.0);
    let status = o.get("status").and_then(Value::as_str).unwrap_or("");
    Order {
        id: id_text(o.get("id")),
        created_at: woo_date(o.get("date_created_gmt").and_then(Value::as_str).unwrap_or("")),
        customer_id: o.get("customer_id").filter(|c| super::super::ads::rules::truthy(Some(c))).map(|c| id_text(Some(c))),
        email: o.pointer("/billing/email").and_then(Value::as_str).filter(|e| !e.is_empty()).map(String::from),
        currency: o.get("currency").and_then(Value::as_str).unwrap_or("").to_uppercase(),
        subtotal: lines.iter().fold(0.0, |s, l| s + l.unit_price * l.quantity),
        discounts: num(o.get("discount_total")).unwrap_or(0.0),
        shipping: num(o.get("shipping_total")).unwrap_or(0.0),
        tax: num(o.get("total_tax")).unwrap_or(0.0),
        refunds,
        total: num(o.get("total")).unwrap_or(0.0),
        lines,
        source: "woocommerce".into(),
        status: woo_status(status, refunds).into(),
    }
}

// ---------------------------------------------------------------- Shopify tokens (oauth.ts)

/// True when an expiring token has less than five minutes left.
pub fn shopify_needs_refresh(secret: &Value, now_ms: f64) -> bool {
    let exp = secret.get("expiresAt").and_then(Value::as_str).filter(|s| !s.is_empty());
    let has_refresh = secret.get("refreshToken").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    match (exp, has_refresh) {
        (Some(e), true) => parse_ms(e).map(|t| t - 300_000.0 <= now_ms).unwrap_or(false),
        _ => false,
    }
}

/// `shopifyRefresh`: a renewed token pair, as the secret's fields.
pub async fn shopify_refresh(http: &dyn Http, shop: &str, client_id: &str, client_secret: &str, refresh_token: &str, now_ms: f64) -> Result<Value, CErr> {
    let ok = shop.strip_suffix(".myshopify.com").is_some_and(|h| {
        let b = h.as_bytes();
        !b.is_empty() && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'-')
    });
    if !ok {
        return Err(CErr::Other("Not a myshopify.com domain.".into()));
    }
    let body = form(&[("client_id", client_id.into()), ("client_secret", client_secret.into()), ("grant_type", "refresh_token".into()), ("refresh_token", refresh_token.into())]);
    let req = HttpRequest {
        method: "POST".into(),
        url: format!("https://{shop}/admin/oauth/access_token"),
        headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into()), ("accept".into(), "application/json".into())],
        body: body.into_bytes(),
        timeout_ms: 15_000,
        ..Default::default()
    };
    let res = http.send(req).await.map_err(|e| CErr::Other(e.message))?;
    let text = res.text();
    if !res.ok() {
        return Err(CErr::Api(format!("Shopify: HTTP {}: {}", res.status, js::slice(&text, 200)), res.status));
    }
    let r: Value = serde_json::from_str(&text).map_err(|_| CErr::Api("Shopify: response was not JSON".into(), res.status))?;
    let Some(access) = r.get("access_token").and_then(Value::as_str).filter(|a| !a.is_empty()) else {
        return Err(CErr::Api("Shopify: no access token in the response".into(), 502));
    };
    let mut out = json!({ "accessToken": access, "scope": r.get("scope").and_then(Value::as_str).unwrap_or("") });
    if let Some(e) = r.get("expires_in").and_then(Value::as_f64).filter(|e| *e != 0.0) {
        out["expiresAt"] = json!(js::iso(now_ms + e * 1000.0));
    }
    if let Some(t) = r.get("refresh_token").and_then(Value::as_str).filter(|t| !t.is_empty()) {
        out["refreshToken"] = json!(t);
    }
    if let Some(e) = r.get("refresh_token_expires_in").and_then(Value::as_f64).filter(|e| *e != 0.0) {
        out["refreshExpiresAt"] = json!(js::iso(now_ms + e * 1000.0));
    }
    Ok(out)
}
