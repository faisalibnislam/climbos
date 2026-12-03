//! commerce_sync (apps/worker/src/tasks/commerce-sync.ts): a store sync or "Build segments" handed over by the web
//! app. Payload (on the job request): { connection_id, mode?: "sync" | "segments" }.
//!
//! - sync: @climbos/commerce syncStore: 12 months of orders, products and customers into daily facts (upsert_facts),
//!   the results on the connection (set_connection_settings), failures recorded on it (record_connection_error).
//! - segments: the same order pull and @climbos/insights buildSnapshot, saved in customer_snapshots.
//!
//! Runs as the person who asked: every write goes through the same RPCs (and their editor checks) and row-level
//! security as in the web app, each step its own short transaction. WooCommerce keys are sealed v2 with a purpose.

pub mod connectors;
pub mod rules;

use std::sync::Arc;

use serde_json::{json, Value};

use super::request::{is_uuid, run_request, ReqError};
use super::{js, TaskCtx, TaskFuture, TaskResult};
use connectors::{CErr, Connector, Flow, Net};
use rules::{Customer, Order, Product};

pub const COMMERCE_NOT_SET_UP: &str = "Store syncing isn't set up on the background worker yet.";
const BUDGET_MS: f64 = 230_000.0;
const MAX_ORDERS: usize = 25_000;
const MAX_PRODUCTS: usize = 5_000;
const MAX_CUSTOMERS: usize = 20_000;
const FACT_BATCH: usize = 2_000;
const INSIGHT_DAYS: f64 = 90.0;

pub fn label(provider: &str) -> &'static str {
    match provider {
        "shopify" => "Shopify",
        "woocommerce" => "WooCommerce",
        _ => "Stripe",
    }
}

fn purpose(provider: &str) -> Option<&'static str> {
    (provider == "woocommerce").then_some("connection:woocommerce")
}

/// The platform's own app credentials (CommerceApps) and the clock and network the sync uses.
#[derive(Clone)]
pub struct Deps {
    pub key: Option<[u8; 32]>,
    pub shopify: Option<(String, String)>,
    pub stripe_secret_key: Option<String>,
    pub net: Net,
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl Deps {
    /// CONNECTIONS_KEY, SHOPIFY_API_KEY/SECRET and STRIPE_CLIENT_ID/SECRET_KEY, as the web app reads them.
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        let e = |k: &str| ctx.env.get(k);
        let shopify = match (e("SHOPIFY_API_KEY"), e("SHOPIFY_API_SECRET")) {
            (Some(a), Some(b)) => Some((a, b)),
            _ => None,
        };
        let stripe_secret_key = if e("STRIPE_CLIENT_ID").is_some() { e("STRIPE_SECRET_KEY") } else { None };
        Deps {
            key: e("CONNECTIONS_KEY").and_then(|k| crate::api::secrets::parse_key(&k)),
            shopify,
            stripe_secret_key,
            net: Net::new(ctx.http.clone()),
            now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64),
        }
    }
}

/// leads-import.ts `isPermanentDbError`.
fn permanent_db(code: &Option<String>) -> bool {
    code.as_deref().is_some_and(|c| c == "42501" || c == "22023" || c == "P0002" || c.starts_with("23"))
}

/// sync.ts `isPermanentSyncError`.
fn permanent_sync(e: &CErr) -> bool {
    match e {
        CErr::Reconnect(_) => true,
        CErr::Api(_, s) => (400..500).contains(s) && *s != 429,
        _ => false,
    }
}

/// sync.ts `syncErrorMessage`: never the platform's own text.
fn sync_error_message(provider: &str, e: &CErr) -> String {
    let name = label(provider);
    match e {
        CErr::Reconnect(m) => m.clone(),
        CErr::Api(_, 401) | CErr::Api(_, 403) => format!("{name} stopped giving climbOS access. Disconnect it and connect again."),
        CErr::Api(_, 404) => format!("{name} couldn't find that store. Disconnect it and connect again."),
        CErr::Api(_, 429) => format!("{name} is rate limiting us. Try again in a few minutes."),
        CErr::Api(_, s) if *s >= 500 => format!("{name} had a problem on their side. Try again later."),
        _ => format!("We couldn't reach {name}. Try again in a few minutes."),
    }
}

fn segments_error_message(provider: &str) -> String {
    format!("We couldn't read orders from {}. Check the connection on the Money page, then try again.", label(provider))
}

/// One connection as the task reads it (also playbook runs' store reads, tasks/runs/services/pages.rs).
pub(crate) struct Conn {
    pub(crate) id: String,
    pub(crate) provider: String,
    pub(crate) settings: Value,
    pub(crate) external_id: Value,
    pub(crate) account_label: Value,
    pub(crate) scopes: Value,
}

// ---------------------------------------------------------------- the connection's secret (secretPort)

async fn read_secret(ctx: &TaskCtx, deps: &Deps, user: &str, conn: &Conn) -> Result<Value, CErr> {
    let key = deps.key.ok_or_else(|| CErr::Other(COMMERCE_NOT_SET_UP.into()))?;
    let mut q = ctx.db.as_user(user).await?;
    let sealed = q.row("select public.connection_secret($1) as s", &[json!(conn.id)]).await?.and_then(|r| r.get("s").and_then(Value::as_str).map(String::from));
    q.commit().await?;
    let Some(sealed) = sealed else { return Err(CErr::Other("No secret stored".into())) };
    let plain = crate::api::secrets::open(&sealed, &key, purpose(&conn.provider)).map_err(CErr::Other)?;
    serde_json::from_str(&plain).map_err(|e| CErr::Other(e.to_string()))
}

async fn save_secret(ctx: &TaskCtx, deps: &Deps, user: &str, ws: &str, conn: &Conn, next: &Value) -> Result<(), CErr> {
    let key = deps.key.ok_or_else(|| CErr::Other(COMMERCE_NOT_SET_UP.into()))?;
    let sealed = crate::api::secrets::seal(&next.to_string(), &key, purpose(&conn.provider)).map_err(CErr::Other)?;
    let mut q = ctx.db.as_user(user).await?;
    q.query(
        "select public.save_connection($1, $2, $3, $4, $5, $6, '{}'::jsonb)",
        &[json!(ws), json!(conn.provider), conn.external_id.clone(), conn.account_label.clone(), if conn.scopes.is_null() { json!([]) } else { conn.scopes.clone() }, json!(sealed)],
    )
    .await?;
    q.commit().await?;
    Ok(())
}

/// sync.ts `openConnector`: the secret (a Shopify token renewed and saved when due), then the connector.
pub(crate) async fn open_connector(ctx: &TaskCtx, deps: &Deps, user: &str, ws: &str, conn: &Conn) -> Result<Connector, CErr> {
    let mut s = read_secret(ctx, deps, user, conn).await?;
    let shop = conn.settings.get("shop").and_then(Value::as_str).unwrap_or("").to_string();
    if conn.provider == "shopify" && connectors::shopify_needs_refresh(&s, (deps.now)()) {
        let Some((id, secret)) = &deps.shopify else { return Err(CErr::Reconnect("Shopify isn't available right now. Try again later.".into())) };
        let refresh = s.get("refreshToken").and_then(Value::as_str).unwrap_or("").to_string();
        let next = match connectors::shopify_refresh(&*deps.net.http, &shop, id, secret, &refresh, (deps.now)()).await {
            Ok(n) => n,
            Err(CErr::Api(_, st)) if (400..500).contains(&st) && st != 429 => {
                return Err(CErr::Reconnect("Shopify asked climbOS to sign in again. Disconnect the store and connect it again.".into()));
            }
            Err(e) => return Err(e),
        };
        save_secret(ctx, deps, user, ws, conn, &next).await?;
        s = next;
    }
    let str_of = |k: &str| s.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    match conn.provider.as_str() {
        "shopify" => Connector::shopify(deps.net.clone(), &shop, &str_of("accessToken")),
        "woocommerce" => {
            if str_of("siteUrl").is_empty() {
                return Err(CErr::Reconnect("Disconnect WooCommerce and connect it again so climbOS can keep syncing.".into()));
            }
            Connector::woocommerce(deps.net.clone(), &str_of("siteUrl"), &str_of("consumerKey"), &str_of("consumerSecret"))
        }
        _ => {
            if !str_of("stripeAccount").is_empty() {
                let Some(platform_key) = &deps.stripe_secret_key else { return Err(CErr::Reconnect("Stripe isn't available right now. Try again later.".into())) };
                return Ok(Connector::stripe(deps.net.clone(), platform_key, Some(&str_of("stripeAccount"))));
            }
            Ok(Connector::stripe(deps.net.clone(), &str_of("secretKey"), None))
        }
    }
}

// ---------------------------------------------------------------- the store sync (syncStore)

struct Taken<T> {
    items: Vec<T>,
    cut: bool,
}

/// What a sync that worked tells the person, or why it failed.
enum SyncOutcome {
    Ok { orders: usize, written: f64, partial: bool },
    Failed { message: String, permanent: bool, error: CErr },
}

async fn sync_store(ctx: &TaskCtx, deps: &Deps, user: &str, ws: &str, conn: &Conn) -> Result<SyncOutcome, CErr> {
    let r = sync_steps(ctx, deps, user, ws, conn).await;
    match r {
        Ok(o) => Ok(o),
        Err(CErr::Stopped) => Err(CErr::Stopped),
        Err(e) => {
            let message = sync_error_message(&conn.provider, &e);
            if let Ok(mut q) = ctx.db.as_user(user).await {
                if q.query("select public.record_connection_error($1, $2)", &[json!(conn.id), json!(message)]).await.is_ok() {
                    let _ = q.commit().await;
                }
            }
            Ok(SyncOutcome::Failed { message, permanent: permanent_sync(&e), error: e })
        }
    }
}

async fn sync_steps(ctx: &TaskCtx, deps: &Deps, user: &str, ws: &str, conn: &Conn) -> Result<SyncOutcome, CErr> {
    let now = deps.now.clone();
    let stop = || ctx.stopping();
    let mut c = open_connector(ctx, deps, user, ws, conn).await?;
    let started = now();
    let deadline = started + BUDGET_MS;
    let since_day = js::iso(started - 365.0 * rules::DAY_MS)[..10].to_string();
    let since = format!("{since_day}T00:00:00Z");

    let mut orders = Taken::<Order> { items: vec![], cut: false };
    c.orders(&since, &mut |o| {
        orders.items.push(o);
        if orders.items.len() >= MAX_ORDERS || now() > deadline || stop() {
            orders.cut = true;
            return Flow::Stop;
        }
        Flow::Go
    })
    .await?;
    // Products and customers get what time is left, with a floor so a long order pull still leaves room for titles.
    let pd = deadline.max(now() + 20_000.0);
    let mut products = Taken::<Product> { items: vec![], cut: false };
    c.products(&mut |p| {
        products.items.push(p);
        if products.items.len() >= MAX_PRODUCTS || now() > pd || stop() {
            products.cut = true;
            return Flow::Stop;
        }
        Flow::Go
    })
    .await?;
    let cd = deadline.max(now() + 15_000.0);
    let mut customers = Taken::<Customer> { items: vec![], cut: false };
    c.customers(&since, &mut |x| {
        customers.items.push(x);
        if customers.items.len() >= MAX_CUSTOMERS || now() > cd || stop() {
            customers.cut = true;
            return Flow::Stop;
        }
        Flow::Go
    })
    .await?;
    if stop() {
        return Err(CErr::Stopped);
    }

    // Orders changed recently but created earlier would give partial old days; keep whole days only.
    let all: Vec<rules::Fact> = rules::orders_to_facts(&orders.items).into_iter().filter(|f| f.date >= since_day).collect();
    let mut counts: rules::OMap<f64> = rules::OMap::default();
    for f in &all {
        if f.metric == "orders" && f.dimension.is_none() {
            *counts.entry(&f.currency, || 0.0) += f.value;
        }
    }
    let mut ranked: Vec<(&String, &f64)> = counts.iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(a.1).unwrap_or(std::cmp::Ordering::Equal));
    let currency: Option<String> = ranked.first().map(|(c, _)| (*c).clone()).or_else(|| conn.settings.get("currency").and_then(Value::as_str).map(String::from));
    let kept: Vec<&rules::Fact> = all.iter().filter(|f| Some(&f.currency) == currency.as_ref()).collect();
    let facts: Vec<Value> = kept.iter().map(|f| json!({ "date": f.date, "metric": f.metric, "dimension": f.dimension.clone().unwrap_or_default(), "value": super::ads::rules::jnum(f.value) })).collect();

    let mut written = 0.0;
    for batch in facts.chunks(FACT_BATCH) {
        // Facts are upserts, so stopping between batches and running again is safe.
        if stop() {
            return Err(CErr::Stopped);
        }
        let mut q = ctx.db.as_user(user).await?;
        let n = q.row("select public.upsert_facts($1, $2::jsonb) as n", &[json!(conn.id), Value::String(Value::Array(batch.to_vec()).to_string())]).await?;
        q.commit().await?;
        written += n.map(|r| super::db::num(&r, "n")).unwrap_or(0.0);
    }

    let to = js::iso(now())[..10].to_string();
    let from = js::iso(now() - (INSIGHT_DAYS - 1.0) * rules::DAY_MS)[..10].to_string();
    let insights = rules::trim_insights(&rules::product_insights(&orders.items, &products.items, Some(&from), Some(&to), currency.as_deref()));
    let with_totals = rules::fill_customer_totals(&customers.items, &orders.items);
    let repeat = if with_totals.is_empty() { Value::Null } else { json!(with_totals.iter().filter(|x| x.orders_count >= 2.0).count() as f64 / with_totals.len() as f64) };
    let partial = orders.cut || products.cut || customers.cut;
    let mut others: Vec<String> = counts.iter().map(|(k, _)| k.clone()).filter(|k| Some(k) != currency.as_ref()).collect();
    others.sort();
    let mut next = conn.settings.as_object().cloned().unwrap_or_default();
    next.insert("currency".into(), currency.clone().map(Value::String).unwrap_or(Value::Null));
    next.insert("insights".into(), insights);
    next.insert("insightsWindow".into(), json!({ "from": from, "to": to }));
    next.insert(
        "sync".into(),
        json!({
            "at": js::iso(now()), "orders": orders.items.len(), "products": products.items.len(), "customers": customers.items.len(),
            "repeatCustomers": repeat, "partial": partial, "otherCurrencies": others, "cogsEstimated": kept.iter().any(|f| f.estimated), "facts": super::ads::rules::jnum(written)
        }),
    );
    let mut q = ctx.db.as_user(user).await?;
    q.query("select public.set_connection_settings($1, $2::jsonb)", &[json!(conn.id), Value::String(Value::Object(next).to_string())]).await?;
    q.commit().await?;
    Ok(SyncOutcome::Ok { orders: orders.items.len(), written, partial })
}

/// sync.ts `pullRecentOrders`: the last 12 months of orders, for segments.
async fn pull_recent_orders(ctx: &TaskCtx, deps: &Deps, c: &mut Connector) -> Result<(Vec<Order>, String, bool), CErr> {
    let now = deps.now.clone();
    let started = now();
    let since = format!("{}T00:00:00Z", &js::iso(started - 365.0 * rules::DAY_MS)[..10]);
    let mut orders = Vec::new();
    let mut partial = false;
    let mut stopped = false;
    c.orders(&since, &mut |o| {
        if o.created_at >= since {
            orders.push(o);
        }
        if orders.len() >= MAX_ORDERS || now() - started > BUDGET_MS {
            partial = true;
            return Flow::Stop;
        }
        if ctx.stopping() {
            stopped = true;
            return Flow::Stop;
        }
        Flow::Go
    })
    .await?;
    if stopped {
        return Err(CErr::Stopped);
    }
    Ok((orders, since, partial))
}

// ---------------------------------------------------------------- the task

pub fn commerce_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run(&ctx, &deps, &payload).await
    })
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    run_request(ctx, "commerce_sync", payload, |request, progress| async move {
        let ws = request.workspace_id.clone();
        let id = request.payload.get("connection_id").cloned().unwrap_or(Value::Null);
        let mode = if request.payload.get("mode").and_then(Value::as_str) == Some("segments") { "segments" } else { "sync" };
        if !is_uuid(&id) {
            return Err(ReqError::permanent("connection_id is required."));
        }
        let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This sync has no owner.")) };
        if deps.key.is_none() {
            return Err(ReqError::permanent(COMMERCE_NOT_SET_UP));
        }
        let row = async {
            let mut q = ctx.db.as_user(&user).await?;
            let r = q.row("select id, provider, settings, status, external_id, account_label, scopes from public.connections where id = $1 and workspace_id = $2", &[id.clone(), json!(ws)]).await?;
            q.commit().await?;
            Ok::<_, ReqError>(r)
        }
        .await;
        let row = match row {
            Ok(r) => r,
            Err(e) if e.is_permanent_db_error() => return Err(ReqError::permanent("Connection not found.")),
            Err(e) => return Err(e),
        };
        let provider = row.as_ref().and_then(|r| r.get("provider")).and_then(Value::as_str).unwrap_or("").to_string();
        let Some(row) = row.filter(|_| ["shopify", "woocommerce", "stripe"].contains(&provider.as_str())) else {
            return Err(ReqError::permanent(if mode == "segments" { "Store connection not found." } else { "Connection not found." }));
        };
        let conn = Conn {
            id: row["id"].as_str().unwrap_or("").into(),
            provider: provider.clone(),
            settings: row.get("settings").filter(|s| s.is_object()).cloned().unwrap_or(json!({})),
            external_id: row.get("external_id").cloned().unwrap_or(Value::Null),
            account_label: row.get("account_label").cloned().unwrap_or(Value::Null),
            scopes: row.get("scopes").cloned().unwrap_or(Value::Null),
        };
        let meta = json!({ "provider": provider, "connection_id": conn.id, "mode": mode });
        let with = |extra: Value| {
            let mut m = meta.clone();
            if let (Some(o), Value::Object(e)) = (m.as_object_mut(), extra) {
                o.extend(e);
            }
            m
        };

        if mode == "sync" {
            if row.get("status").and_then(Value::as_str) == Some("revoked") {
                return Err(ReqError::permanent(format!("{} removed climbOS's access. Disconnect it and connect again.", label(&provider))));
            }
            progress.report("Reading your store's orders", Some("the last 90 days"), None);
            let r = sync_store(ctx, deps, &user, &ws, &conn).await.map_err(|e| ReqError::retry(e.message()))?;
            return match r {
                SyncOutcome::Ok { orders, written, partial } => {
                    ctx.log.info("store sync done", Some(with(json!({ "orders": orders, "facts": super::ads::rules::jnum(written), "partial": partial }))));
                    Ok(json!({ "orders": orders, "facts": super::ads::rules::jnum(written), "partial": partial, "message": rules::sync_done_message(orders as f64, written, partial) }))
                }
                SyncOutcome::Failed { message, permanent, error } => {
                    ctx.log.warn("store sync failed", Some(with(json!({ "error": super::ads::rules::redact_string(&error.message()) }))));
                    let message = super::ads::rules::redact_string(&message);
                    let db_permanent = matches!(&error, CErr::Db(_, code) if permanent_db(code));
                    if permanent || db_permanent {
                        Err(ReqError::permanent(message))
                    } else {
                        Err(ReqError::retry(message))
                    }
                }
            };
        }

        let r: Result<Value, CErr> = async {
            progress.report("Connecting to your store", None, None);
            let mut c = open_connector(ctx, deps, &user, &ws, &conn).await?;
            progress.report("Reading recent orders", None, None);
            let (orders, since, partial) = pull_recent_orders(ctx, deps, &mut c).await?;
            progress.report("Building customer segments", Some(&format!("{} orders", rules::en_gb(orders.len() as f64))), None);
            let at = js::iso((deps.now)());
            let currency = conn.settings.get("currency").and_then(Value::as_str).map(String::from);
            let snapshot = rules::build_snapshot(&orders, &at, &since, currency.as_deref(), partial);
            let mut q = ctx.db.as_user(&user).await?;
            q.query(
                "insert into public.customer_snapshots (connection_id, workspace_id, computed_at, orders, customers, currency, data)
             values ($1, $2, $3, $4, $5, $6, $7::jsonb)
             on conflict (connection_id) do update set
               workspace_id = excluded.workspace_id, computed_at = excluded.computed_at, orders = excluded.orders,
               customers = excluded.customers, currency = excluded.currency, data = excluded.data",
                &[json!(conn.id), json!(ws), json!(at), snapshot["orders"].clone(), snapshot["customers"].clone(), snapshot["currency"].clone(), Value::String(snapshot.to_string())],
            )
            .await?;
            q.commit().await?;
            ctx.log.info("segments built", Some(with(json!({ "orders": snapshot["orders"], "customers": snapshot["customers"], "partial": partial }))));
            Ok(json!({
                "orders": snapshot["orders"], "customers": snapshot["customers"], "partial": partial,
                "message": rules::segments_done_message(snapshot["customers"].as_f64().unwrap_or(0.0), snapshot["orders"].as_f64().unwrap_or(0.0), partial)
            }))
        }
        .await;
        match r {
            Ok(v) => Ok(v),
            Err(CErr::Stopped) => Err(ReqError::retry(CErr::Stopped.message())),
            Err(e) => {
                ctx.log.warn("segments failed", Some(with(json!({ "error": super::ads::rules::redact_string(&e.message()) }))));
                let message = segments_error_message(&provider);
                let db_permanent = matches!(&e, CErr::Db(_, code) if permanent_db(code));
                if permanent_sync(&e) || db_permanent {
                    Err(ReqError::permanent(message))
                } else {
                    Err(ReqError::retry(message))
                }
            }
        }
    })
    .await
}

#[cfg(test)]
mod tests;
