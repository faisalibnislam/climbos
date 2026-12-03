//! RunServices.pages and RunServices.commerce (apps/worker/src/playbook-services-pages.ts). Writes run as the person who
//! started the run, through save_playbook_page_draft() and request_page_publish() (which only asks for approval:
//! nothing goes live until someone approves); reads of the run's own workspace use the service role. The owner's
//! website is read with the site audit's guarded fetch (public addresses only, redirects checked by hand), and the
//! store with the same read-only connectors and secrets as commerce_sync.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::DbServices;
use crate::tasks::commerce::connectors::Flow;
use crate::tasks::commerce::rules::{customer_key, is_sale, Order};
use crate::tasks::runs::actions::money::math::summarize_store;
use crate::tasks::runs::types::OnProgress;
use crate::tasks::site_audit::html::{parse, Handler};
use crate::tasks::site_audit::{fetch, urls};
use crate::tasks::{Cancel, JobInfo, TaskCtx};

const STORES: [&str; 3] = ["shopify", "woocommerce", "stripe"];
const ORDER_LIMIT: usize = 25_000;
const ORDER_BUDGET_MS: u128 = 200_000;

pub async fn call(s: &DbServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    let strs = |v: &Value| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>()).unwrap_or_default();
    match (area, verb) {
        ("pages", "landing") => landing(s, &strs(&arg(0))).await,
        ("pages", "saveDraft") => {
            let rows = s.user_rows("select public.save_playbook_page_draft($1, $2, $3::jsonb) as id", &[json!(s.run.run_id), arg(0), json!(arg(1).to_string())]).await?;
            Ok(json!({ "draftId": rows.first().map(|r| r["id"].clone()).unwrap_or(Value::Null) }))
        }
        ("pages", "requestPublish") => {
            let mut tx = s.user_tx().await?;
            match tx.query("select public.request_page_publish($1) as id", &[arg(0)]).await {
                Ok(rows) => {
                    tx.commit().await.map_err(|e| e.message)?;
                    Ok(json!({ "ok": true, "approvalId": rows.first().map(|r| r["id"].clone()).unwrap_or(Value::Null) }))
                }
                // The page's own checks (no blocks, a form without a privacy link, already live) are for the owner.
                Err(e) if e.code.as_deref() == Some("P0001") => Ok(json!({ "ok": false, "reason": crate::tasks::runs::schemas::slice(&e.message, 200) })),
                Err(e) => Err(e.message),
            }
        }
        ("pages", "inspect") => {
            let mut out = vec![];
            for u in strs(&arg(0)).iter().take(5) {
                out.push(read_page_elements(s, u).await);
            }
            Ok(json!(out))
        }
        ("pages", "quotes") => {
            let ids = strs(&arg(0));
            if ids.is_empty() {
                return Ok(json!([]));
            }
            Ok(json!(s
                .service_rows(
                    "select id, text, author, rating::float8 as rating, source, to_char(created_at, 'YYYY-MM-DD') as at
             from public.feedback where workspace_id = $1 and id = any($2::uuid[])",
                    &[json!(s.ws()), json!(ids)],
                )
                .await?))
        }
        ("commerce", "store") => {
            let Some(c) = connection(s).await? else { return Ok(Value::Null) };
            let rows = s
                .service_rows(
                    "select metric, sum(value)::float8 as v from public.daily_facts
             where workspace_id = $1 and source = $2 and dimension = '' and date > current_date - 90 and metric = any($3::text[])
             group by metric",
                    &[json!(s.ws()), c["provider"].clone(), json!(["orders", "revenue", "discounts", "shipping"])],
                )
                .await?;
            let mut totals = serde_json::Map::new();
            for r in rows {
                totals.insert(r["metric"].as_str().unwrap_or_default().to_string(), r["v"].clone());
            }
            Ok(summarize_store(&c, &Value::Object(totals)))
        }
        ("commerce", "orders") => orders(s, arg(0).as_f64().unwrap_or(90.0)).await,
        _ => Err(super::unknown(area, verb)),
    }
}

async fn landing(s: &DbServices, ids: &[String]) -> Result<Value, String> {
    if ids.is_empty() {
        return Ok(json!([]));
    }
    let rows = s
        .service_rows(
            "select p.id, p.title, p.slug, p.status::text as status, p.data, p.seo_title, p.seo_description,
               to_char(p.updated_at at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as updated_at, w.slug as ws_slug,
               coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day > current_date - 30), 0)::integer as views
             from public.landing_pages p join public.workspaces w on w.id = p.workspace_id where p.workspace_id = $1 and p.id = any($2::uuid[])",
            &[json!(s.ws()), json!(ids)],
        )
        .await?;
    let base = s.app_url.trim_end_matches('/');
    Ok(json!(ids
        .iter()
        .filter_map(|id| rows.iter().find(|r| r["id"].as_str() == Some(id.as_str())))
        .map(|r| json!({
            "id": r["id"], "title": r["title"], "slug": r["slug"], "status": r["status"], "data": r["data"], "seoTitle": r["seo_title"], "seoDescription": r["seo_description"],
            "updatedAt": r["updated_at"], "publicUrl": format!("{base}/p/{}/{}", r["ws_slug"].as_str().unwrap_or_default(), r["slug"].as_str().unwrap_or_default()), "views30": r["views"],
        }))
        .collect::<Vec<_>>()))
}

async fn connection(s: &DbServices) -> Result<Option<Value>, String> {
    Ok(s.service_rows(
        "select id, provider, settings, status::text as status, external_id, account_label, scopes, last_synced_at
           from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'
           order by last_synced_at desc nulls last, updated_at desc limit 1",
        &[json!(s.ws()), json!(STORES)],
    )
    .await?
    .into_iter()
    .next())
}

/// A sale without personal data (orderLite): the customer is an opaque key.
pub fn order_lite(o: &Order) -> Value {
    let customer = customer_key(&o.email, &o.customer_id, &o.source).map(|k| hex::encode(Sha256::digest(k.as_bytes()))[..24].to_string());
    json!({
        "createdAt": o.created_at, "currency": o.currency, "subtotal": o.subtotal, "discounts": o.discounts, "shipping": o.shipping, "tax": o.tax, "total": o.total,
        "customer": customer,
        "lines": o.lines.iter().map(|l| json!({ "productId": l.product_id, "title": crate::tasks::runs::schemas::slice(&l.title, 120), "quantity": l.quantity, "unitPrice": l.unit_price })).collect::<Vec<_>>(),
    })
}

async fn orders(s: &DbServices, days: f64) -> Result<Value, String> {
    let Some(c) = connection(s).await? else { return Ok(json!({ "ok": false, "reason": "No store is connected." })) };
    let provider = c["provider"].as_str().unwrap_or_default().to_string();
    if !STORES.contains(&provider.as_str()) {
        return Ok(json!({ "ok": false, "reason": "No store is connected." }));
    }
    let ctx = TaskCtx { db: s.db.clone(), log: s.log.clone(), cancel: Cancel::default(), job: JobInfo::default(), env: s.env.clone(), http: s.http.clone(), pages: None };
    let deps = crate::tasks::commerce::Deps::from_ctx(&ctx);
    if deps.key.is_none() {
        return Ok(json!({ "ok": false, "reason": "Reading orders isn't set up on climbOS's background worker yet." }));
    }
    let conn = crate::tasks::commerce::Conn {
        id: c["id"].as_str().unwrap_or_default().into(),
        provider,
        settings: if c["settings"].is_null() { json!({}) } else { c["settings"].clone() },
        external_id: c["external_id"].clone(),
        account_label: c["account_label"].clone(),
        scopes: c["scopes"].clone(),
    };
    let failed = || json!({ "ok": false, "reason": "The store didn't answer. Check the connection in Money and try again." });
    let Ok(mut connector) = crate::tasks::commerce::open_connector(&ctx, &deps, &s.run.user_id, s.ws(), &conn).await else { return Ok(failed()) };
    let since = crate::tasks::js::iso(chrono::Utc::now().timestamp_millis() as f64 - days * 86_400_000.0);
    let started = Instant::now();
    let out: Arc<Mutex<(Vec<Value>, bool)>> = Arc::default();
    let o2 = out.clone();
    let since2 = since.clone();
    let mut each = move |o: Order| {
        let mut g = o2.lock().unwrap_or_else(|e| e.into_inner());
        if o.created_at >= since2 && is_sale(&o) {
            g.0.push(order_lite(&o));
        }
        if g.0.len() >= ORDER_LIMIT || started.elapsed().as_millis() > ORDER_BUDGET_MS {
            g.1 = true;
            return Flow::Stop;
        }
        Flow::Go
    };
    if connector.orders(&since, &mut each).await.is_err() {
        return Ok(failed());
    }
    let (list, partial) = std::mem::take(&mut *out.lock().unwrap_or_else(|e| e.into_inner()));
    Ok(json!({ "ok": true, "orders": list, "partial": partial }))
}

// ---------------------------------------------------------------- the owner's website (@climbos/seo page-elements.ts)

fn squash(s: &str) -> String {
    crate::tasks::runs::schemas::trim(&crate::tasks::runs::schemas::collapse_spaces(s)).to_string()
}

fn cut(s: &str, n: usize) -> String {
    crate::tasks::runs::schemas::slice(s, n)
}

fn action_words() -> &'static regex::Regex {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        regex::Regex::new(r"(?i)^(book|buy|shop|order|get|start|try|call|contact|request|schedule|reserve|join|sign up|subscribe|enquire|inquire|apply|claim|download|talk|chat|see (our )?(prices|plans)|view (prices|plans)|add to (cart|basket)|check availability|make an? (appointment|booking))(?-u:\b)").unwrap()
    })
}

fn re(src: &'static str, cell: &'static std::sync::OnceLock<regex::Regex>) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(src).unwrap())
}

fn buttonish(s: &str) -> bool {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(r"(?i)(?-u:\b)(btn|button|cta)(?-u:\b)", &R).is_match(s)
}

fn quoteish(s: &str) -> bool {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(r"(?i)(?-u:\b)(testimonial|review|quote)s?(?-u:\b)", &R).is_match(s)
}

fn prices_in(s: &str) -> Vec<String> {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let r = re(
        r"(?i)(?:(?-u:\b)(?:from|starting at)[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+)?(?:[$£€¥₹][\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]?[0-9]{1,3}(?:(?:[,.]|[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}])[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]?(?:USD|GBP|EUR|AUD|CAD)(?-u:\b))",
        &R,
    );
    let mut out: Vec<String> = vec![];
    for m in r.find_iter(s) {
        let p = squash(m.as_str());
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out.truncate(10);
    out
}

#[derive(Default)]
struct Form {
    fields: Vec<usize>,
    submit: Option<String>,
}

#[derive(Default)]
struct Extract {
    title: String,
    in_title: bool,
    h1: Option<String>,
    h1_text: Option<String>,
    skip: usize,
    chrome: usize,
    quotes: usize,
    text: Vec<String>,
    forms: Vec<Form>,
    form: Option<Form>,
    fields: Vec<Value>,
    labels_for: Vec<(String, String)>,
    field_ids: Vec<(usize, String)>,
    labels: Vec<(Option<String>, String, Vec<usize>)>,
    link: Option<(Option<String>, String, bool)>,
    button: Option<(String, String, bool)>,
    actions: Vec<(String, Option<String>)>,
}

fn attr<'a>(a: &'a [(String, String)], k: &str) -> Option<&'a str> {
    a.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

impl Extract {
    fn add_field(&mut self, a: &[(String, String)], tag: &str) {
        let Some(form) = self.form.as_mut() else { return };
        let ty = attr(a, "type").map(str::to_string).unwrap_or_else(|| (if tag == "textarea" { "textarea" } else if tag == "select" { "select" } else { "text" }).into()).to_lowercase();
        if tag == "input" && ["hidden", "submit", "button", "image", "reset"].contains(&ty.as_str()) {
            if ty == "submit" {
                if let Some(v) = attr(a, "value").filter(|v| !v.is_empty()) {
                    if form.submit.is_none() {
                        form.submit = Some(cut(&squash(v), 60));
                    }
                }
            }
            return;
        }
        let name = cut(attr(a, "name").or_else(|| attr(a, "id")).unwrap_or_default(), 80);
        let label = cut(&squash(attr(a, "aria-label").or_else(|| attr(a, "placeholder")).unwrap_or_default()), 80);
        let required = attr(a, "required").is_some() || attr(a, "aria-required") == Some("true");
        let idx = self.fields.len();
        self.fields.push(json!({ "name": name, "label": label, "type": ty, "required": required }));
        form.fields.push(idx);
        if let Some(id) = attr(a, "id") {
            self.field_ids.push((idx, id.to_string()));
        }
        if let Some(l) = self.labels.last_mut() {
            l.2.push(idx);
        }
    }
}

impl Handler for Extract {
    fn open_tag(&mut self, name: &str, a: &[(String, String)]) {
        if matches!(name, "script" | "style" | "noscript" | "template") {
            self.skip += 1;
        }
        if name == "nav" || name == "footer" {
            self.chrome += 1;
        }
        if name == "title" {
            self.in_title = true;
        }
        if name == "h1" && self.h1.is_none() {
            self.h1_text = Some(String::new());
        }
        if name == "blockquote" || quoteish(attr(a, "class").unwrap_or_default()) {
            self.quotes += 1;
        }
        if name == "form" {
            self.form = Some(Form::default());
        }
        if name == "label" {
            self.labels.push((attr(a, "for").map(String::from), String::new(), vec![]));
        }
        if name == "input" || name == "textarea" || name == "select" {
            self.add_field(a, name);
        }
        if name == "a" && self.chrome == 0 {
            let b = buttonish(&format!("{} {}", attr(a, "class").unwrap_or_default(), attr(a, "id").unwrap_or_default())) || attr(a, "role") == Some("button");
            self.link = Some((attr(a, "href").map(String::from), String::new(), b));
        }
        if name == "button" {
            self.button = Some((String::new(), attr(a, "type").unwrap_or("submit").to_lowercase(), self.form.is_some()));
        }
    }

    fn text(&mut self, t: &str) {
        if self.skip > 0 {
            return;
        }
        if self.in_title {
            self.title.push_str(t);
        }
        if let Some(h) = self.h1_text.as_mut() {
            h.push_str(t);
        }
        if let Some(l) = self.link.as_mut() {
            l.1.push_str(t);
        }
        if let Some(b) = self.button.as_mut() {
            b.0.push_str(t);
        }
        for l in self.labels.iter_mut() {
            l.1.push_str(t);
        }
        self.text.push(t.to_string());
    }

    fn close_tag(&mut self, name: &str) {
        if matches!(name, "script" | "style" | "noscript" | "template") {
            self.skip = self.skip.saturating_sub(1);
        }
        if name == "nav" || name == "footer" {
            self.chrome = self.chrome.saturating_sub(1);
        }
        if name == "title" {
            self.in_title = false;
        }
        if name == "h1" {
            if let Some(h) = self.h1_text.take() {
                let s = cut(&squash(&h), 200);
                self.h1 = (!s.is_empty()).then_some(s);
            }
        }
        if name == "label" {
            if let Some((f, text, fields)) = self.labels.pop() {
                let t = squash(&text);
                let t = cut(t.strip_suffix('*').map(|x| x.trim_end_matches(crate::tasks::runs::schemas::is_js_space)).unwrap_or(&t), 80);
                if let Some(f) = f {
                    self.labels_for.push((f, t.clone()));
                }
                if !t.is_empty() {
                    for i in fields {
                        self.fields[i]["label"] = json!(t);
                    }
                }
            }
        }
        if name == "a" {
            if let Some((href, text, b)) = self.link.take() {
                let t = cut(&squash(&text), 60);
                if !t.is_empty() && (b || action_words().is_match(&t)) {
                    self.actions.push((t, href));
                }
            }
        }
        if name == "button" {
            if let Some((text, ty, in_form)) = self.button.take() {
                let t = cut(&squash(&text), 60);
                if !t.is_empty() {
                    let open_form = self.form.as_mut().filter(|f| in_form && ty == "submit" && f.submit.is_none());
                    if let Some(f) = open_form {
                        f.submit = Some(t);
                    } else if !in_form && self.chrome == 0 {
                        self.actions.push((t, None));
                    }
                }
            }
        }
        if name == "form" {
            if let Some(f) = self.form.take() {
                self.forms.push(f);
            }
        }
    }
}

/// extractPageElements(): forms, calls to action, prices and quotes from a page's HTML.
pub fn extract_page_elements(html: &str, url: &str) -> Value {
    let mut x = Extract::default();
    parse(html, &mut x);
    for (idx, id) in &x.field_ids {
        // labelsFor keeps the last label for an id.
        if let Some((_, t)) = x.labels_for.iter().rev().find(|(f, _)| f == id) {
            if !t.is_empty() {
                x.fields[*idx]["label"] = json!(t);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let actions: Vec<Value> = x.actions.iter().filter(|(t, _)| seen.insert(t.to_lowercase())).take(20).map(|(t, h)| json!({ "text": t, "href": h })).collect();
    let forms: Vec<Value> = x.forms.iter().take(5).map(|f| json!({ "fields": f.fields.iter().map(|i| x.fields[*i].clone()).collect::<Vec<_>>(), "submit": f.submit })).collect();
    let title = cut(&squash(&x.title), 200);
    json!({
        "url": url, "ok": true, "title": if title.is_empty() { Value::Null } else { json!(title) }, "h1": x.h1, "forms": forms, "actions": actions,
        "prices": prices_in(&squash(&x.text.join(" "))), "quotes": x.quotes.min(50),
    })
}

/// readPageElements(): reads one public page and extracts its elements; never fails (ok: false with the reason).
pub async fn read_page_elements(s: &DbServices, url: &str) -> Value {
    let fail = |problem: &str| json!({ "url": url, "ok": false, "problem": problem, "title": null, "h1": null, "forms": [], "actions": [], "prices": [], "quotes": 0 });
    if !urls::is_crawlable_url(url) {
        return fail("that address can't be read");
    }
    let f = fetch::Fetcher { http: s.http.clone(), user_agent: fetch::DEFAULT_USER_AGENT.into(), dns: Default::default(), deadline: Instant::now() + Duration::from_millis(20_000), request_timeout_ms: fetch::REQUEST_TIMEOUT_MS };
    let out = fetch::fetch_manual(&f, url, fetch::PAGE_ACCEPT, fetch::MAX_HTML_BYTES).await;
    if out.refused {
        return fail("it points to a private address");
    }
    let Some(res) = out.response else { return fail(if out.error.is_some() { "it didn't answer in time" } else { "it didn't answer" }) };
    if res.status >= 400 {
        return fail(&format!("it answered with error {}", res.status));
    }
    let ty = fetch::header(&res, "content-type").unwrap_or_default();
    if !ty.is_empty() && !ty.to_lowercase().contains("html") {
        return fail("it isn't a web page");
    }
    let html = fetch::text_up_to(&res, fetch::MAX_HTML_BYTES);
    extract_page_elements(&html, out.hops.last().map(String::as_str).unwrap_or(url))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::HttpResponse;
    use crate::tasks::runs::services::testing::{services, FakeAi};
    use crate::tasks::runs::types::Services;
    use crate::tasks::testkit::{workspace, Kit};

    #[test]
    fn reads_a_page_for_its_forms_buttons_prices_and_quotes() {
        let html = r#"<html><head><title>Bright Smile</title></head><body><nav><a class="btn" href="/x">Menu button</a></nav>
          <h1>Family <b>dentist</b></h1><a class="cta" href="/book">Book a visit</a><a href="/blog">Read more</a>
          <p>Whitening from $250 and check-ups 99 USD</p><blockquote>Great</blockquote><div class="reviews">x</div>
          <form><label for="e">Email *</label><input id="e" type="email" name="email" required>
          <label>Phone<input type="tel" name="phone"></label><input type="hidden" name="t"><button>Send it</button></form>
          <button>Call us</button></body></html>"#;
        let v = extract_page_elements(html, "https://a.example/");
        assert_eq!(v["title"], "Bright Smile");
        assert_eq!(v["h1"], "Family dentist");
        assert_eq!(v["actions"], json!([{ "text": "Book a visit", "href": "/book" }, { "text": "Call us", "href": null }]));
        assert_eq!(v["forms"][0]["submit"], "Send it");
        assert_eq!(v["forms"][0]["fields"], json!([{ "name": "email", "label": "Email", "type": "email", "required": true }, { "name": "phone", "label": "Phone", "type": "tel", "required": false }]));
        assert_eq!(v["prices"], json!(["from $250", "99 USD"]));
        assert_eq!(v["quotes"], 2);
    }

    #[test]
    fn pages_and_store_through_the_database() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "runs-pages").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            let http = FakeHttp::new(|_| Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "text/html".into())], body: b"<title>Hi</title><a class=btn href=/b>Book now</a>".to_vec() }));
            http.resolve("site.example", &["93.184.216.34"]);
            let (ctx, _) = kit.ctx("playbook_run", http, &[]);
            let run = kit
                .owner("insert into public.playbook_runs (workspace_id, playbook_key, title, status, started_by, created_by) values ($1::uuid, 'one-clear-next-step', 'A test run', 'running', $2::uuid, $2::uuid) returning id::text", &[json!(ws), json!(user)])
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let page = kit
                .owner(
                    "insert into public.landing_pages (workspace_id, title, slug, data, created_by) values ($1::uuid, 'Spring offer', 'spring', $2::jsonb, $3::uuid) returning id::text",
                    &[json!(ws), json!(json!({ "root": { "props": {} }, "content": [] }).to_string()), json!(user)],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let s = services(&ctx, &ws, &user, &run, Arc::new(FakeAi(Box::new(|_, _| json!({ "ok": false, "reason": "no" })))), None);
            let got = s.call("pages.landing", vec![json!([page])], None).await.unwrap();
            assert_eq!(got[0]["title"], "Spring offer");
            assert_eq!(got[0]["publicUrl"], "https://climbos.app/p/runs-pages/spring");
            assert_eq!(got[0]["views30"], 0);
            assert!(got[0]["updatedAt"].as_str().unwrap().ends_with('Z'));

            let data = json!({ "root": { "props": {} }, "content": [{ "type": "CallToAction", "props": { "id": "CallToAction-1", "anchor": "", "heading": "Hi", "body": "", "buttonLabel": "Book", "buttonHref": "#contact", "tone": "light" } }] });
            let saved = s.call("pages.saveDraft", vec![json!(page), data.clone()], None).await.unwrap();
            assert!(saved["draftId"].is_string());
            let stored = kit.owner("select data from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(stored[0]["data"], data);

            // Publishing only asks for approval; the page's own checks come back as a reason.
            let r = s.call("pages.requestPublish", vec![json!(page)], None).await.unwrap();
            assert!(r["ok"] == json!(true) || r["reason"].is_string(), "{r}");
            let live = kit.owner("select status::text as status from public.landing_pages where id = $1::uuid", &[json!(page)]).await;
            assert_eq!(live[0]["status"], "draft");

            assert_eq!(s.call("pages.quotes", vec![json!([])], None).await.unwrap(), json!([]));
            assert_eq!(s.call("commerce.store", vec![], None).await.unwrap(), Value::Null);
            assert_eq!(s.call("commerce.orders", vec![json!(30)], None).await.unwrap(), json!({ "ok": false, "reason": "No store is connected." }));

            let pages = s.call("pages.inspect", vec![json!(["https://site.example/", "http://127.0.0.1/"])], None).await.unwrap();
            assert_eq!(pages[0]["ok"], true);
            assert_eq!(pages[0]["actions"][0]["text"], "Book now");
            assert_eq!(pages[1]["problem"], "that address can't be read");
        });
    }
}
