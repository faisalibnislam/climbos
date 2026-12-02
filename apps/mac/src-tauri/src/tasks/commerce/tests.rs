//! Parity with @climbos/commerce and @climbos/insights (fixtures/commerce.json), and commerce_sync on a temporary
//! native cluster against fake stores: nothing reaches a real store.

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpResponse};
use super::super::request::testing::{queue, state};
use super::super::testkit::{workspace, Kit};
use super::connectors::*;
use super::rules::*;
use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/commerce.json")).unwrap()
}

fn orders_of(v: &Value) -> Vec<Order> {
    v.as_array().unwrap().iter().map(Order::from_json).collect()
}

#[test]
fn rules_match_the_typescript() {
    let f = fixture();
    let each = |name: &str, check: &dyn Fn(&Value) -> Value| {
        for c in f[name].as_array().unwrap() {
            assert_eq!(check(&c["in"]), c["out"], "{name}");
        }
    };
    each("ordersToFacts", &|i| Value::Array(orders_to_facts(&orders_of(&i["orders"])).iter().map(Fact::to_json).collect()));
    each("productInsights", &|i| {
        let products: Vec<Product> = i["products"].as_array().unwrap().iter().map(Product::from_json).collect();
        let full = product_insights(&orders_of(&i["orders"]), &products, i["from"].as_str(), i["to"].as_str(), i["currency"].as_str());
        json!({ "full": full, "trimmed": trim_insights(&full) })
    });
    each("fillCustomerTotals", &|i| {
        let cs: Vec<Customer> = i["customers"].as_array().unwrap().iter().map(Customer::from_json).collect();
        Value::Array(fill_customer_totals(&cs, &orders_of(&i["orders"])).iter().map(Customer::to_json).collect())
    });
    each("buildSnapshot", &|i| build_snapshot(&orders_of(&i["orders"]), i["asOf"].as_str().unwrap(), i["since"].as_str().unwrap(), i["currency"].as_str(), i["partial"] == json!(true)));
    each("chargeToOrder", &|i| charge_to_order(i).to_json());
    each("invoiceToOrder", &|i| invoice_to_order(i).to_json());
    each("wooOrder", &|i| woo_order(i).to_json());
    each("wooDate", &|i| json!(woo_date(i.as_str().unwrap())));
    each("shopifyStatus", &|i| json!(shopify_status(i[0].as_str(), i[1].as_str())));
}

// ---------------------------------------------------------------- on a database

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";

fn ok(v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
}

fn no_sleep(http: Arc<FakeHttp>) -> Net {
    Net { http, sleep: Arc::new(|_| Box::pin(async {})), max_retries: 2 }
}

fn deps(http: Arc<FakeHttp>, now: f64) -> Deps {
    Deps { key: crate::api::secrets::parse_key(KEY), shopify: Some(("app-id".into(), "app-secret".into())), stripe_secret_key: Some("sk_platform".into()), net: no_sleep(http), now: Arc::new(move || now) }
}

/// The workspace's creator as the team's owner, so row-level security lets them read and write it.
async fn owner_of(kit: &Kit, user: &str) {
    kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
}

async fn connection(kit: &Kit, ws: &str, provider: &str, settings: Value, secret: Value) -> String {
    let key = crate::api::secrets::parse_key(KEY).unwrap();
    let sealed = crate::api::secrets::seal(&secret.to_string(), &key, if provider == "woocommerce" { Some("connection:woocommerce") } else { None }).unwrap();
    kit.owner(
        "insert into public.connections (workspace_id, provider, external_id, settings, secret_ciphertext, status) values ($1::uuid, $2, 'store-1', $3::jsonb, $4, 'connected') returning id::text",
        &[json!(ws), json!(provider), Value::String(settings.to_string()), json!(sealed)],
    )
    .await[0]["id"]
    .as_str()
    .unwrap()
    .to_string()
}

#[test]
fn shopify_sync_writes_facts_and_renews_an_expiring_token() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "store-sync").await;
        owner_of(&kit, &user).await;
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-01T12:00:00Z").unwrap().timestamp_millis() as f64;
        let conn = connection(&kit, &ws, "shopify", json!({ "shop": "acme.myshopify.com" }), json!({ "accessToken": "old", "refreshToken": "r1", "expiresAt": "2026-12-01T12:01:00.000Z" })).await;
        let http = FakeHttp::new(|r| {
            if r.url.ends_with("/admin/oauth/access_token") {
                return ok(json!({ "access_token": "fresh", "expires_in": 3600, "refresh_token": "r2" }));
            }
            let body: Value = serde_json::from_slice(&r.body).unwrap();
            let q = body["query"].as_str().unwrap();
            let money = |a: &str| json!({ "shopMoney": { "amount": a, "currencyCode": "GBP" } });
            if q.starts_with("query Orders") {
                return ok(json!({ "data": { "orders": { "pageInfo": { "hasNextPage": false, "endCursor": null }, "nodes": [{
                    "id": "gid://shopify/Order/1", "createdAt": "2026-11-20T10:00:00Z", "cancelledAt": null, "displayFinancialStatus": "PAID", "email": "ada@x.test",
                    "customer": { "id": "gid://shopify/Customer/1" }, "subtotalPriceSet": money("40.00"), "totalDiscountsSet": money("0"), "totalShippingPriceSet": money("5"),
                    "totalTaxSet": money("5"), "totalRefundedSet": money("0"), "totalPriceSet": money("50.00"),
                    "lineItems": { "pageInfo": { "hasNextPage": false, "endCursor": null }, "nodes": [{ "quantity": 2, "sku": "S1", "title": "Shoe", "product": { "id": "gid://shopify/Product/9" },
                        "variant": { "id": "v", "inventoryItem": { "unitCost": { "amount": "8" } } }, "originalUnitPriceSet": money("20.00") }] }
                }] } }, "extensions": { "cost": { "requestedQueryCost": 10, "throttleStatus": { "maximumAvailable": 1000, "currentlyAvailable": 990, "restoreRate": 50 } } } }));
            }
            if q.starts_with("query Products") {
                return ok(json!({ "data": { "products": { "pageInfo": { "hasNextPage": false }, "nodes": [{ "id": "gid://shopify/Product/9", "title": "Shoe", "status": "ACTIVE", "totalInventory": 3, "tracksInventory": true, "variants": { "nodes": [{ "price": "20.00", "inventoryItem": null }] } }] } } }));
            }
            ok(json!({ "data": { "customers": { "pageInfo": { "hasNextPage": false }, "nodes": [] } } }))
        });
        let (id, _) = queue(&kit, &ws, &user, "commerce_sync", json!({ "connection_id": conn })).await;
        let (ctx, log) = kit.ctx("commerce_sync", http.clone(), &[]);
        run(&ctx, &deps(http.clone(), now), &json!({ "request_id": id, "workspace_id": ws })).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("done"), "{st} {:?}", log.lock().unwrap());
        assert_eq!(st["result"]["message"], json!("Synced 1 orders into 9 daily numbers."), "{st}");
        // The renewed token pair was sealed back straight away, and used.
        let reqs = http.requests();
        assert!(reqs[0].url == "https://acme.myshopify.com/admin/oauth/access_token");
        assert!(reqs[1].headers.contains(&("x-shopify-access-token".into(), "fresh".into())));
        let sealed = kit.owner("select secret_ciphertext from public.connections where id = $1::uuid", &[json!(conn)]).await[0]["secret_ciphertext"].as_str().unwrap().to_string();
        let secret: Value = serde_json::from_str(&crate::api::secrets::open(&sealed, &crate::api::secrets::parse_key(KEY).unwrap(), None).unwrap()).unwrap();
        assert_eq!((secret["accessToken"].as_str(), secret["refreshToken"].as_str()), (Some("fresh"), Some("r2")));
        let facts = kit.owner("select metric, dimension, value::text from public.daily_facts where workspace_id = $1::uuid and date = '2026-11-20' order by metric, dimension", &[json!(ws)]).await;
        assert!(facts.contains(&json!({ "metric": "revenue", "dimension": "", "value": "45" })), "{facts:?}");
        assert!(facts.contains(&json!({ "metric": "cogs", "dimension": "", "value": "16" })), "{facts:?}");
        let settings = kit.owner("select settings from public.connections where id = $1::uuid", &[json!(conn)]).await[0]["settings"].clone();
        assert_eq!(settings["currency"], json!("GBP"));
        assert_eq!(settings["sync"]["orders"], json!(1));
        assert_eq!(settings["insights"]["bestSellers"][0]["title"], json!("Shoe"));
    });
}

#[test]
fn stripe_segments_and_a_refused_key() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "store-seg").await;
        owner_of(&kit, &user).await;
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-01T12:00:00Z").unwrap().timestamp_millis() as f64;
        let conn = connection(&kit, &ws, "stripe", json!({ "currency": "USD" }), json!({ "stripeAccount": "acct_123456" })).await;
        let http = FakeHttp::new(|r| {
            if r.url.contains("/v1/invoices?") {
                return ok(json!({ "data": [], "has_more": false }));
            }
            if r.url.contains("/v1/charges?") {
                let ch = |id: &str, email: &str, amt: i64, created: i64| json!({ "id": id, "created": created, "currency": "usd", "amount": amt, "amount_refunded": 0, "refunded": false, "status": "succeeded", "customer": null, "invoice": null, "receipt_email": email, "description": "Plan" });
                return ok(json!({ "data": [ch("ch_1", "a@x.test", 5000, 1795000000), ch("ch_2", "a@x.test", 2500, 1796000000), ch("ch_3", "b@x.test", 900, 1764000000)], "has_more": false }));
            }
            Ok(HttpResponse { status: 401, headers: vec![], body: br#"{"error":{"message":"Invalid API Key"}}"#.to_vec() })
        });
        let (id, _) = queue(&kit, &ws, &user, "commerce_sync", json!({ "connection_id": conn, "mode": "segments" })).await;
        let (ctx, log) = kit.ctx("commerce_sync", http.clone(), &[]);
        run(&ctx, &deps(http.clone(), now), &json!({ "request_id": id, "workspace_id": ws })).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("done"), "{st} {:?}", log.lock().unwrap());
        assert_eq!(st["result"]["message"], json!("Built segments for 1 customers from 2 orders."), "{st}");
        assert!(http.requests()[0].headers.contains(&("stripe-account".into(), "acct_123456".into())));
        assert!(http.requests()[0].headers.contains(&("authorization".into(), "Bearer sk_platform".into())));
        let snap = kit.owner("select orders, customers, currency, data->'segments' as segments from public.customer_snapshots where connection_id = $1::uuid", &[json!(conn)]).await;
        assert_eq!((snap[0]["orders"].clone(), snap[0]["customers"].clone(), snap[0]["currency"].clone()), (json!(2), json!(1), json!("USD")));

        // Stripe refuses: a sync fails for good, with the plain message, recorded on the connection.
        let refused = FakeHttp::new(|_| Ok(HttpResponse { status: 401, headers: vec![], body: br#"{"error":{"message":"Invalid API Key sk_live_xyz"}}"#.to_vec() }));
        let (id, _) = queue(&kit, &ws, &user, "commerce_sync", json!({ "connection_id": conn })).await;
        let (ctx, _) = kit.ctx("commerce_sync", refused.clone(), &[]);
        run(&ctx, &deps(refused, now), &json!({ "request_id": id, "workspace_id": ws })).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!((st["status"].as_str(), st["error"].as_str()), (Some("failed"), Some("Stripe stopped giving climbOS access. Disconnect it and connect again.")), "{st}");
        let c = kit.owner("select last_error from public.connections where id = $1::uuid", &[json!(conn)]).await;
        assert_eq!(c[0]["last_error"], json!("Stripe stopped giving climbOS access. Disconnect it and connect again."));
    });
}
