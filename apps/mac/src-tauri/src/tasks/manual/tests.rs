//! DB tests for enrich_now and intent_check_now on a temporary cluster, with a fake website, a fake mail resolver, a
//! fake Reacher and a fake site watch. Nothing reaches the network; no paid provider is called.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::{run_manual, ManualDeps};
use crate::api::budget::RelayBudget;
use crate::tasks::enrich::verify::{Mx, MxResolver};
use crate::tasks::enrich::EnrichCfg;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::request::testing::{queue, state};
use crate::tasks::testkit::{workspace, Kit};
use crate::tasks::TaskCtx;

const HOME: &str = r#"<html><head><title>Acme Widgets</title></head>
<body><div class="team-member"><h3>Jane Doe</h3><p>Managing Director</p><a href="mailto:jane.doe@acme.co.uk">Email Jane</a></div>
<div class="team-member"><h3>Bob Smith</h3><p>Head of Sales</p></div></body></html>"#;

fn site_answer(req: &HttpRequest) -> Result<HttpResponse, crate::tasks::http::HttpError> {
        let u = url::Url::parse(&req.url).unwrap();
        let host = u.host_str().unwrap_or("").to_string();
        if host == "reacher.test" {
            let b: Value = serde_json::from_slice(&req.body).unwrap();
            let to = b["to_email"].as_str().unwrap_or("");
            let ok = to.starts_with("jane.doe@") || to.starts_with("bob.smith@");
            let body = json!({ "input": to, "is_reachable": if ok { "safe" } else { "invalid" }, "smtp": { "is_catch_all": false, "is_deliverable": ok }, "mx": { "accepts_mail": true }, "misc": {} });
            return Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() });
        }
        if host.ends_with("co.uk") && u.path() == "/" {
            let page = HOME.replace("acme.co.uk", host.trim_start_matches("www."));
            return Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "text/html".into())], body: page.into_bytes() });
        }
        Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
}

fn site() -> Arc<FakeHttp> {
    let http = FakeHttp::new(site_answer);
    for h in ["acme.co.uk", "www.acme.co.uk", "beta.co.uk", "www.beta.co.uk"] {
        http.resolve(h, &["93.184.216.34"]);
    }
    http
}

fn mx() -> MxResolver {
    Arc::new(|d: String| Box::pin(async move { if d.ends_with("co.uk") { Mx::Records(vec![(format!("mx.{d}"), 10.0)]) } else { Mx::NoDomain } }))
}

fn deps(ctx: &TaskCtx) -> ManualDeps {
    let mut d = ManualDeps::app(ctx);
    d.cfg = EnrichCfg {
        paid_cost_credits: 1.0,
        relay: Arc::new(RelayBudget::new(Arc::new(|| None), Arc::new(String::new))),
        resolver: mx(),
        hooks: Default::default(),
        known_website_online: false,
        bc_poll_ms: 0,
        reacher_backoff_ms: [0; 4],
        poll_ms: 0,
        now: crate::tasks::enrich::real_now(),
    };
    d.gap_ms = Some(0);
    d.sleep = Arc::new(|_| Box::pin(async {}));
    d.gate = Some(Arc::new(|_| Box::pin(async { None })));
    d.watch_one = None;
    d.infra = crate::tasks::intel::infra::InfraDeps { tls: Arc::new(|_| Box::pin(async { Err("no handshake in tests".to_string()) })), gap_ms: 0 };
    d
}

async fn company(kit: &Kit, ws: &str, name: &str, site: &str) -> String {
    kit.owner("insert into public.companies (workspace_id, name, website, domain, country) values ($1::uuid, $2, $3, $4, 'GB') returning id::text", &[json!(ws), json!(name), json!(format!("https://{site}")), json!(site)]).await[0]["id"].as_str().unwrap().to_string()
}

fn statuses(item: &Value) -> Vec<(String, String)> {
    item["outcomes"].as_array().unwrap().iter().map(|o| (o["part"].as_str().unwrap().to_string(), o["status"].as_str().unwrap().to_string())).collect()
}

#[test]
fn enrich_now_reads_two_websites_on_free_sources() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-enrich").await;
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        let b = company(&kit, &ws, "Beta Gears Ltd", "beta.co.uk").await;
        let http = site();
        let (ctx, _log) = kit.ctx("enrich_now", http.clone(), &[("REACHER_URL", "https://reacher.test")]);
        // A dry run first: an estimate, nothing read.
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a, b], "dry_run": true })).await;
        run_manual(&ctx, &deps(&ctx), "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["message"], json!("2 of 2 to enrich."), "{st}");
        assert_eq!(st["result"]["estimate"]["rows"], json!([]));
        assert!(http.requests().is_empty());

        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a, b] })).await;
        run_manual(&ctx, &deps(&ctx), "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        let r = &st["result"];
        assert_eq!(r["message"], json!("Enrichment done: 2 updated."), "{r}");
        assert_eq!(r["paid_used"], json!({}));
        assert_eq!(r["include_paid"], json!(false));
        let items = r["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["ref"], json!(format!("company:{a}")));
        assert!(statuses(&items[0]).contains(&("website".into(), "updated".into())), "{items:?}");
        assert!(items[0]["outcomes"][0]["text"].as_str().unwrap().starts_with("Website read: Found 2 people"), "{items:?}");
        let people = kit.owner("select count(*)::int as n from public.contacts where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(people[0]["n"], json!(4));
        // A second run straight after: the website part is fresh.
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a] })).await;
        run_manual(&ctx, &deps(&ctx), "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["items"][0]["outcomes"][0], json!({ "part": "website", "status": "fresh", "text": "Website read today, skipped" }), "{st}");
        // Nothing paid was asked.
        let paid = ["hunter.io", "tomba.io", "snov.io", "peopledatalabs", "serper.dev", "bettercontact"];
        assert!(!http.requests().iter().any(|r| paid.iter().any(|p| r.url.contains(p))));
    });
}

#[test]
fn paid_lookups_are_refused_over_the_budget_and_left_out_without_the_tick() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-paid").await;
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        kit.owner("insert into public.platform_settings (key, value) values ('web_search_monthly_cap', '0'::jsonb) on conflict (key) do update set value = excluded.value", &[]).await;
        let role = kit.owner("select public.team_role_of($1::uuid) as role", &[json!(user)]).await;
        let admin = matches!(role[0]["role"].as_str(), Some("owner") | Some("admin"));
        let http = site();
        let (ctx, _log) = kit.ctx("enrich_now", http.clone(), &[("SERPER_API_KEY", "test-key")]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a], "include_paid": true })).await;
        run_manual(&ctx, &deps(&ctx), "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        if admin {
            assert_eq!(st["status"], "failed", "{st}");
            assert_eq!(
                st["error"],
                json!("This would need up to 8 Web search (Serper or DataForSEO) searches with 0 left this month. Untick \"Include paid lookups\", choose fewer, or ask an Owner or Admin to raise the cap in Admin › Data sources.")
            );
        } else {
            assert_eq!(st["result"]["paid_note"], json!("Paid lookups weren't included: only an Owner or Admin can include them."), "{st}");
        }
        // Without the tick the run goes ahead, searches nothing and pays nothing.
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a] })).await;
        run_manual(&ctx, &deps(&ctx), "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        assert_eq!(st["result"]["paid_used"], json!({}));
        assert!(!http.requests().iter().any(|r| r.url.contains("serper")));
        assert_eq!(kit.owner("select count(*)::int as n from public.web_search_usage", &[]).await[0]["n"], json!(0));
    });
}

#[test]
fn a_cancelled_run_stops_between_chunks_and_keeps_what_it_did() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-cancel").await;
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        let b = company(&kit, &ws, "Beta Gears Ltd", "beta.co.uk").await;
        let (ctx, _log) = kit.ctx("enrich_now", site(), &[]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a, b] })).await;
        let mut d = deps(&ctx);
        d.chunk = 1;
        d.cancel_every_ms = 0.0;
        // The person presses Cancel while the first chunk runs (the gate is asked just before it).
        let calls = Arc::new(AtomicUsize::new(0));
        let (db, rid, c2) = (ctx.db.clone(), id.clone(), calls.clone());
        d.gate = Some(Arc::new(move |_| {
            let (db, rid, c2) = (db.clone(), rid.clone(), c2.clone());
            Box::pin(async move {
                if c2.fetch_add(1, Ordering::SeqCst) == 0 {
                    db.service_rows("update public.job_requests set cancel_requested_at = now() where id = $1", &[json!(rid)]).await.unwrap();
                }
                None
            })
        }));
        run_manual(&ctx, &d, "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["cancelled"], json!(true), "{st}");
        assert_eq!(st["result"]["items"].as_array().unwrap().len(), 1);
        assert_eq!(st["result"]["message"], json!("Enrichment cancelled after 1 record: 1 updated."));
    });
}

#[test]
fn intent_check_now_watches_rescores_and_records_new_evidence() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-intent").await;
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        let (ctx, _log) = kit.ctx("intent_check_now", site(), &[]);
        let mut d = deps(&ctx);
        d.watch_one = Some(Arc::new(|ctx: TaskCtx, t: crate::tasks::intel::watch_task::WatchTarget, _intent| {
            Box::pin(async move {
                let (ws, company) = (t.workspace_id, t.company_id);
                ctx.db
                    .service_rows(
                        "insert into public.company_signals (workspace_id, company_id, kind, title, detail, dedupe_key, source) values ($1, $2, 'hiring', 'Hiring 3 engineers', '{}'::jsonb, 'test:hiring', 'website')",
                        &[json!(ws), json!(company)],
                    )
                    .await
                    .map_err(|e| e.message)?;
                Ok(1)
            })
        }));
        let (id, payload) = queue(&kit, &ws, &user, "intent_check_now", json!({ "company_ids": [a] })).await;
        run_manual(&ctx, &d, "intent", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        let item = &st["result"]["items"][0];
        let got = statuses(item);
        assert!(got.contains(&("site_watch".into(), "updated".into())), "{got:?}");
        assert!(got.iter().any(|(p, _)| p == "infra"), "{got:?}");
        assert!(got.contains(&("rescore".into(), "unchanged".into())), "{got:?}");
        assert!(item["newSignals"].as_i64().unwrap() >= 1, "{item}");
        assert!(st["result"]["message"].as_str().unwrap().starts_with("Intent check done: 1 updated."), "{st}");
        assert_eq!(kit.owner("select intent_checked_at is not null as c from public.companies where id = $1::uuid", &[json!(a)]).await[0]["c"], json!(true));
    });
}

#[test]
fn intent_check_now_runs_the_intent_watch_with_its_pacing_and_crtsh_back_off() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-intent-watch").await;
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        // crt.sh is busy for this company; everything else answers from the fake site (or 404).
        let http = FakeHttp::new(|req: &HttpRequest| {
            if req.url.starts_with("https://crt.sh/") {
                return Ok(HttpResponse { status: 502, headers: vec![], body: vec![] });
            }
            site_answer(req)
        });
        for h in ["acme.co.uk", "www.acme.co.uk"] {
            http.resolve(h, &["93.184.216.34"]);
        }
        let (ctx, _log) = kit.ctx("intent_check_now", http.clone(), &[]);
        let mut d = deps(&ctx);
        d.detector_gaps = Some(0.0);
        let crtsh = || http.requests().iter().filter(|r| r.url.starts_with("https://crt.sh/")).count();
        let check = |detector: &'static str| {
            let kit = &kit;
            let a = a.clone();
            async move { kit.owner("select state, error from public.company_intent_checks where company_id = $1::uuid and detector = $2", &[json!(a), json!(detector)]).await.into_iter().next() }
        };

        // First run: the real site watch reads the website, the watch's detectors check the company, crt.sh fails.
        let (id, payload) = queue(&kit, &ws, &user, "intent_check_now", json!({ "company_ids": [a] })).await;
        run_manual(&ctx, &d, "intent", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        let got = statuses(&st["result"]["items"][0]);
        assert!(got.iter().any(|(p, s)| p == "site_watch" && s != "not_set_up"), "{got:?}");
        assert!(got.iter().any(|(p, _)| p == "web_sources"), "{got:?}");
        assert!(crtsh() >= 1);
        let c = check("crtsh").await.expect("a crt.sh check row");
        assert_eq!(c["error"], json!("crt.sh is busy (502)."), "{c}");
        assert_eq!(c["state"]["failures"], json!(1), "{c}");
        assert!(c["state"]["retry_after"].is_string());
        // The other free sources ran through the same watch (one check row each).
        for detector in ["dns", "feeds", "wayback", "hackernews"] {
            assert!(check(detector).await.is_some(), "no {detector} check");
        }
        assert!(kit.owner("select signals_checked_at is not null as c from public.companies where id = $1::uuid", &[json!(a)]).await[0]["c"] == json!(true));

        // A second failure backs the company off for two weeks…
        let (_, payload) = queue(&kit, &ws, &user, "intent_check_now", json!({ "company_ids": [a], "force": true })).await;
        run_manual(&ctx, &d, "intent", &payload).await.unwrap();
        let c = check("crtsh").await.unwrap();
        assert_eq!(c["state"]["failures"], json!(2), "{c}");
        // …so a forced run straight after leaves crt.sh alone for this company.
        let before = crtsh();
        let (_, payload) = queue(&kit, &ws, &user, "intent_check_now", json!({ "company_ids": [a], "force": true })).await;
        run_manual(&ctx, &d, "intent", &payload).await.unwrap();
        assert_eq!(crtsh(), before);
        assert_eq!(check("crtsh").await.unwrap()["state"]["failures"], json!(2));
    });
}

#[test]
fn a_run_waits_only_for_a_provider_it_still_needs_that_has_run_out() {
    use super::rules::{budget_wait_reason, ProviderBudget};
    let b = |p: &str, left: Option<f64>, source: &'static str| ProviderBudget { provider: p.into(), remaining: left, cap: Some(50.0), source, per_call: 1.0 };
    let budgets = [b("hunter", Some(0.0), "team"), b("tomba", Some(12.0), "team"), b("web_search", Some(0.0), "workspace")];
    assert_eq!(budget_wait_reason(&budgets, &["tomba".into()]), None);
    assert_eq!(
        budget_wait_reason(&budgets, &["hunter".into(), "tomba".into()]).as_deref(),
        Some("The team's Hunter budget for this month is used up. An Owner or Admin can raise it in Admin › Data sources.")
    );
    assert_eq!(budget_wait_reason(&budgets, &["web_search".into()]).as_deref(), Some("This workspace's web searches for this month are used up. An Owner or Admin can raise the cap in Admin › Data sources."));
    // No cap known, or nothing the run still needs: carry on.
    assert_eq!(budget_wait_reason(&[b("hunter", None, "team")], &["hunter".into()]), None);
    assert_eq!(budget_wait_reason(&budgets, &[]), None);
}

#[test]
fn a_paid_run_waits_while_its_budget_is_used_up_and_carries_on_when_it_comes_back() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "manual-wait").await;
        // Only an Owner or Admin runs paid lookups: make this person the team's Owner.
        kit.owner_script(&format!("set session_replication_role = replica; insert into public.team_members (user_id, role) values ('{user}', 'owner') on conflict do nothing; reset session_replication_role;")).await;
        let role = kit.owner("select public.team_role_of($1::uuid) as role", &[json!(user)]).await;
        assert_eq!(role[0]["role"], "owner");
        let a = company(&kit, &ws, "Acme Widgets Ltd", "acme.co.uk").await;
        let http = site();
        let (ctx, _log) = kit.ctx("enrich_now", http.clone(), &[("SERPER_API_KEY", "test-key")]);
        // The estimate fits (300 searches a month); then someone else uses them up, and later the cap is raised.
        let asked = Arc::new(AtomicUsize::new(0));
        let mut d = deps(&ctx);
        let n = asked.clone();
        d.budgets = Some(Arc::new(move |_| {
            let left = if n.fetch_add(1, Ordering::SeqCst) < 2 { 0.0 } else { 100.0 };
            Box::pin(async move { vec![super::rules::ProviderBudget { provider: "web_search".into(), remaining: Some(left), cap: Some(300.0), source: "workspace", per_call: 1.0 }] })
        }));
        d.budget_poll_ms = 1_000;
        let (id, payload) = queue(&kit, &ws, &user, "enrich_now", json!({ "company_ids": [a], "include_paid": true })).await;
        run_manual(&ctx, &d, "enrich", &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        // It looked three times: out, still out, back. Then it ran the company.
        assert_eq!(asked.load(Ordering::SeqCst), 3);
        assert_eq!(st["result"]["paused_ms"], json!(2_000), "{st}");
        assert_eq!(st["result"]["items"].as_array().unwrap().len(), 1);
    });
}
