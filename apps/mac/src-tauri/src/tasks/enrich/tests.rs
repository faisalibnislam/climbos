//! DB tests for enrich_company and bulk_enrich on a temporary cluster, with a fake website, a fake mail resolver, a
//! fake Reacher and fake providers. Nothing reaches the network; no paid provider is called for real.

use std::sync::Arc;

use serde_json::{json, Value};

use super::task::{bulk_enrich_with, enrich_company_with, BulkOpts, EnrichCfg};
use super::verify::{Mx, MxResolver};
use crate::api::budget::RelayBudget;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::request::testing::{queue, state};
use crate::tasks::testkit::{workspace, Kit};

const HOME: &str = r#"<html><head><title>Acme Widgets</title><meta name="description" content="Widgets made in Leeds."></head>
<body><a href="/team">Our team</a><a href="/contact">Contact</a>
<div class="team-member"><h3>Jane Doe</h3><p>Managing Director</p><a href="mailto:jane.doe@acme.co.uk">Email Jane</a></div>
<div class="team-member"><h3>Bob Smith</h3><p>Head of Sales</p></div>
<p>Write to info@acme.co.uk or call 0113 496 0000.</p></body></html>"#;

fn html(body: &str) -> HttpResponse {
    HttpResponse { status: 200, headers: vec![("content-type".into(), "text/html".into())], body: body.as_bytes().to_vec() }
}

fn reacher_answer(req: &HttpRequest) -> HttpResponse {
    let b: Value = serde_json::from_slice(&req.body).unwrap();
    let to = b["to_email"].as_str().unwrap_or("");
    let reachable = if to == "bob.smith@acme.co.uk" || to == "jane.doe@acme.co.uk" { "safe" } else { "invalid" };
    HttpResponse { status: 200, headers: vec![], body: json!({ "input": to, "is_reachable": reachable, "smtp": { "is_catch_all": false, "is_deliverable": reachable == "safe" }, "mx": { "accepts_mail": true }, "misc": {} }).to_string().into_bytes() }
}

/// acme.co.uk's site (each company host gets the same pages) and Reacher; anything else is a 404.
fn site() -> Arc<FakeHttp> {
    let http = FakeHttp::new(|req: &HttpRequest| {
        let u = url::Url::parse(&req.url).unwrap();
        let host = u.host_str().unwrap_or("");
        if host == "reacher.test" {
            return Ok(reacher_answer(req));
        }
        if host.ends_with("co.uk") && u.path() == "/" {
            return Ok(html(&HOME.replace("acme.co.uk", host.trim_start_matches("www."))));
        }
        Ok(HttpResponse { status: 404, headers: vec![], body: vec![] })
    });
    for h in ["acme.co.uk", "www.acme.co.uk", "beta.co.uk", "gamma.co.uk"] {
        http.resolve(h, &["93.184.216.34"]);
    }
    http
}

fn mx() -> MxResolver {
    Arc::new(|d: String| Box::pin(async move { if d.ends_with("co.uk") { Mx::Records(vec![(format!("mx.{d}"), 10.0)]) } else { Mx::NoDomain } }))
}

fn cfg() -> EnrichCfg {
    EnrichCfg {
        paid_cost_credits: 1.0,
        relay: Arc::new(RelayBudget::new(Arc::new(|| None), Arc::new(String::new))),
        resolver: mx(),
        hooks: Default::default(),
        known_website_online: false,
        bc_poll_ms: 0,
        reacher_backoff_ms: [0; 4],
        poll_ms: 0,
        now: super::real_now(),
    }
}

async fn company(kit: &Kit, ws: &str, name: &str, website: Option<&str>) -> String {
    let domain = website.map(|w| w.trim_start_matches("https://").trim_end_matches('/').to_string());
    kit.owner("insert into public.companies (workspace_id, name, website, domain, country) values ($1::uuid, $2, $3, $4, 'GB') returning id::text", &[json!(ws), json!(name), json!(website), json!(domain)]).await[0]["id"].as_str().unwrap().to_string()
}

#[test]
fn a_company_is_enriched_from_its_website() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "enrich").await;
        let co = company(&kit, &ws, "Acme Widgets Ltd", Some("https://acme.co.uk")).await;
        let http = site();
        let (ctx, _log) = kit.ctx("enrich_company", http.clone(), &[("REACHER_URL", "https://reacher.test")]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": co })).await;
        enrich_company_with(&ctx, &cfg(), &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        assert_eq!(st["result"]["message"], "Found 2 people, 3 emails (2 verified) and 1 phone.", "{st}");
        let people = kit.owner("select full_name, role, seniority, email, email_status, consent, kind from public.contacts where company_id = $1::uuid order by full_name", &[json!(co)]).await;
        assert_eq!(
            people,
            vec![
                json!({ "full_name": "Bob Smith", "role": "Head of Sales", "seniority": "director", "email": "bob.smith@acme.co.uk", "email_status": "valid", "consent": "none", "kind": "business" }),
                json!({ "full_name": "Jane Doe", "role": "Managing Director", "seniority": "owner", "email": "jane.doe@acme.co.uk", "email_status": "valid", "consent": "none", "kind": "business" }),
            ]
        );
        let c = kit.owner("select email, email_pattern->>'pattern' as pattern, enrichment->'email'->>'source' as src, fit_score is not null as scored from public.companies where id = $1::uuid", &[json!(co)]).await;
        assert_eq!(c[0], json!({ "email": "info@acme.co.uk", "pattern": "first.last", "src": "website", "scored": true }));
        let run = kit.owner("select status, summary->>'verified' as verified from public.enrichment_runs where company_id = $1::uuid", &[json!(co)]).await;
        assert_eq!(run, vec![json!({ "status": "done", "verified": "2" })]);
        let sources = kit.owner("select source from public.enrichment_log where company_id = $1::uuid order by id", &[json!(co)]).await;
        let sources: Vec<&str> = sources.iter().map(|r| r["source"].as_str().unwrap()).collect();
        assert!(sources.contains(&"website") && sources.contains(&"pattern") && sources.contains(&"reacher"), "{sources:?}");
        // Robots, the home page, the sitemap and the linked pages; Reacher for Bob's guess (Jane's address is on the site);
        // the free registries and public sources (all answered by the fake). Never a paid provider.
        let urls: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
        assert!(urls.iter().any(|u| u.starts_with("https://reacher.test/")), "{urls:?}");
        let paid = ["bettercontact", "hunter.io", "tomba.io", "snov.io", "peopledatalabs", "serper.dev", "search.brave.com", "dataforseo"];
        assert!(!urls.iter().any(|u| paid.iter().any(|p| u.contains(p))), "{urls:?}");
        let activity = kit.owner("select title from public.activities where company_id = $1::uuid", &[json!(co)]).await;
        assert!(activity[0]["title"].as_str().unwrap().starts_with("Enriched. Found 2 people"));
    });
}

#[test]
fn the_email_pattern_also_uses_the_directorys_known_addresses() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "enrich-pattern").await;
        let co = company(&kit, &ws, "Beta Ltd", Some("https://beta.co.uk")).await;
        // The website names one address (jane.doe@, first.last); the Directory knows four people at the domain as flast.
        let mut c = cfg();
        c.hooks.directory_emails = Some(Arc::new(|domain: String| {
            Box::pin(async move {
                assert_eq!(domain, "beta.co.uk");
                ["Ann Lee", "Tom Ray", "Sam Fox", "Kim Poe"]
                    .iter()
                    .map(|n| {
                        let (f, l) = n.split_once(' ').unwrap();
                        (n.to_string(), format!("{}{}@beta.co.uk", f[..1].to_lowercase(), l.to_lowercase()))
                    })
                    .collect()
            })
        }));
        let (ctx, _log) = kit.ctx("enrich_company", site(), &[("REACHER_URL", "https://reacher.test")]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": co })).await;
        enrich_company_with(&ctx, &c, &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], "done");
        let p = kit.owner("select email_pattern->>'pattern' as pattern from public.companies where id = $1::uuid", &[json!(co)]).await;
        assert_eq!(p[0]["pattern"], "flast");
    });
    let mut pairs = vec![("Jane Doe".to_string(), "jane.doe@beta.co.uk".to_string())];
    let added = super::people::add_known_pairs(&mut pairs, vec![("Jane D".into(), "Jane.Doe@beta.co.uk".into()), (" ".into(), "x@beta.co.uk".into()), ("Ann Lee".into(), "alee@beta.co.uk".into())]);
    assert_eq!((added, pairs.len()), (1, 2));
}

#[test]
fn paid_lookups_are_refused_without_budget() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "nopaid").await;
        kit.owner("insert into public.lead_settings (workspace_id, allow_paid_lookups, monthly_paid_cap_credits) values ($1::uuid, true, 0) on conflict (workspace_id) do update set allow_paid_lookups = true, monthly_paid_cap_credits = 0", &[json!(ws)]).await;
        let co = company(&kit, &ws, "Acme", Some("https://acme.co.uk")).await;
        let http = site();
        // BetterContact's and Hunter's keys are set, but this run wasn't started with paid lookups by an Owner or
        // Admin (and the cap leaves nothing to reserve), so neither is asked.
        let (ctx, _) = kit.ctx("enrich_company", http.clone(), &[("BETTERCONTACT_API_KEY", "bc-test"), ("HUNTER_API_KEY", "h-test")]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": co })).await;
        enrich_company_with(&ctx, &cfg(), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], "done");
        let hosts: Vec<String> = http.requests().iter().map(|r| url::Url::parse(&r.url).unwrap().host_str().unwrap().to_string()).collect();
        assert!(!hosts.iter().any(|h| h.contains("bettercontact") || h.contains("hunter")), "{hosts:?}");
        let cost = kit.owner("select coalesce(sum(cost_credits), 0)::int as c from public.enrichment_log where company_id = $1::uuid", &[json!(co)]).await;
        assert_eq!(cost[0]["c"], 0);
        let hunter = kit.owner("select count(*)::int as n from public.enrichment_log where company_id = $1::uuid and source = 'hunter'", &[json!(co)]).await;
        // G1: a run nobody clicked with "Include paid lookups" never builds the paid steps, so Hunter isn't even tried.
        assert_eq!(hunter[0]["n"], 0, "Hunter is never tried on a run nobody asked to pay for");
    });
}

#[test]
fn bulk_enriches_several_companies() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "bulk").await;
        let a = company(&kit, &ws, "Acme", Some("https://acme.co.uk")).await;
        let b = company(&kit, &ws, "Beta", Some("https://beta.co.uk")).await;
        let g = company(&kit, &ws, "Gamma", Some("https://gamma.co.uk")).await;
        let (ctx, _) = kit.ctx("bulk_enrich", site(), &[("REACHER_URL", "https://reacher.test")]);
        let (id, payload) = queue(&kit, &ws, &user, "bulk_enrich", json!({ "company_ids": [a, b, g, a, "nope"] })).await;
        bulk_enrich_with(&ctx, &cfg(), &payload, BulkOpts { gap_ms: 0, ..Default::default() }).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        let r = &st["result"];
        assert_eq!((r["total"].clone(), r["done"].clone(), r["failed"].clone(), r["skipped"].clone()), (json!(3), json!(3), json!(0), json!(0)), "{r}");
        assert_eq!(r["people_added"], 6);
        let runs = kit.owner("select count(*)::int as n from public.enrichment_runs where trigger = 'bulk' and status = 'done'", &[]).await;
        assert_eq!(runs[0]["n"], 3);

        let (id, payload) = queue(&kit, &ws, &user, "bulk_enrich", json!({ "company_ids": [] })).await;
        bulk_enrich_with(&ctx, &cfg(), &payload, BulkOpts::default()).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!((st["status"].clone(), st["error"].clone()), (json!("failed"), json!("Pick at least one company.")));
    });
}

#[test]
fn a_company_without_a_website_is_enriched_from_what_is_known() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "nosite").await;
        let co = company(&kit, &ws, "Nowhere Ltd", None).await;
        let (ctx, _) = kit.ctx("enrich_company", FakeHttp::status(404), &[]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": co })).await;
        enrich_company_with(&ctx, &cfg(), &payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        assert_eq!(st["result"]["message"], "Website not found. Found 0 people and 0 emails.");
        let log = kit.owner("select source, ok, note from public.enrichment_log where company_id = $1::uuid order by id", &[json!(co)]).await;
        assert_eq!(log[0]["source"], "website");
        assert_eq!(log[0]["note"], "No website found: web search isn't set up to look for one. Enriched from registries and what's already known.");
        let c = kit.owner("select enrichment->'website'->>'source' as w, enriched_at is not null as done from public.companies where id = $1::uuid", &[json!(co)]).await;
        assert_eq!(c[0], json!({ "w": "not_found", "done": true }));

        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": "x" })).await;
        enrich_company_with(&ctx, &cfg(), &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["error"], "company_id is required.");
    });
}

#[test]
fn the_local_models_refine_the_facts_and_the_common_crawl_rank_is_kept() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "enrich-refine").await;
        let co = company(&kit, &ws, "Acme Widgets Ltd", Some("https://acme.co.uk")).await;
        kit.owner("insert into public.platform_settings (key, value) values ('source_common_crawl_ranks', 'true'::jsonb) on conflict (key) do update set value = excluded.value", &[]).await;
        let dir = std::env::temp_dir().join(format!("climbos-enrich-rank-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut c = cfg();
        c.hooks.rank_store = Some(Arc::new(crate::api::endpoints::ranks::test_store(&dir, &["com.other", "uk.co.acme"])));
        // The models' pass sees the kept pages and adds a summary and its step.
        c.hooks.refine_facts = Some(Arc::new(|mut facts: Value, company: Value| {
            Box::pin(async move {
                assert!(facts["pages"].as_array().is_some_and(|p| !p.is_empty()), "the pages are kept for the models");
                assert_eq!(company["name"], "Acme Widgets Ltd");
                facts["model"] = json!({ "summary": "Acme makes widgets in Leeds.", "summarySource": "qwen3-4b" });
                Ok((facts, vec![super::StepLog::new("local_models", true, &[], None, 0.0, 1.0).note("Local models: summaries."), super::StepLog::new("local_summary", true, &["summary"], Some(0.6), 0.0, 1.0).note("Acme makes widgets in Leeds.")]))
            })
        }));
        let (ctx, _log) = kit.ctx("enrich_company", site(), &[("REACHER_URL", "https://reacher.test")]);
        let (id, payload) = queue(&kit, &ws, &user, "enrich_company", json!({ "company_id": co })).await;
        enrich_company_with(&ctx, &c, &payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["status"], "done");
        let sources = kit.owner("select source from public.enrichment_log where company_id = $1::uuid order by id", &[json!(co)]).await;
        let sources: Vec<&str> = sources.iter().map(|r| r["source"].as_str().unwrap()).collect();
        assert!(sources.contains(&"local_models") && sources.contains(&"local_summary"), "{sources:?}");
        let summary = kit.owner("select enrichment->'summary'->>'value' as s, enrichment->'summary'->>'source' as src from public.companies where id = $1::uuid", &[json!(co)]).await;
        assert_eq!(summary[0], json!({ "s": "Acme makes widgets in Leeds.", "src": "qwen3-4b" }));
        let rank = kit.owner("select domain, source, data->'rank'->>'name' as name, (data->'rank'->>'rank')::int as rank, data->>'level' as level from public.site_metrics where workspace_id = $1::uuid", &[json!(ws)]).await;
        assert_eq!(rank, vec![json!({ "domain": "acme.co.uk", "source": "commoncrawl", "name": "acme.co.uk", "rank": 2, "level": "domain" })]);
        let _ = std::fs::remove_dir_all(&dir);
    });
}

/// G1: paid finders run on demand only. With Hunter, Tomba, Snov.io and People Data Labs keys set, an automatic or
/// import run, a run without "Include paid lookups", and a Member's run with it never call a paid finder; an Owner's
/// click with it does go to the paid-finder gate (refused here: no team, so still nothing is called or charged).
#[test]
fn paid_finders_only_run_when_someone_asks_for_them() {
    let Some(kit) = Kit::start() else { return };
    crate::rt::block_on(async {
        let (ws, user) = workspace(&kit, "enrich-paid").await;
        kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
        let env = [("REACHER_URL", "https://reacher.test"), ("HUNTER_API_KEY", "hk"), ("TOMBA_KEY", "tk"), ("TOMBA_SECRET", "ts"), ("SNOV_CLIENT_ID", "si"), ("SNOV_CLIENT_SECRET", "ss"), ("PDL_API_KEY", "pk")];
        for (i, payload) in [
            json!({ "trigger": "auto", "include_paid": true }),
            json!({ "trigger": "import", "include_paid": true }),
            json!({ "trigger": "manual" }),
            json!({ "trigger": "manual", "include_paid": true }),
        ]
        .into_iter()
        .enumerate()
        {
            let host = ["acme.co.uk", "beta.co.uk", "gamma.co.uk", "delta.co.uk"][i];
            let co = company(&kit, &ws, &format!("Acme {i}"), Some(&format!("https://{host}"))).await;
            let http = site();
            http.resolve("delta.co.uk", &["93.184.216.34"]);
            let (ctx, _log) = kit.ctx("enrich_company", http.clone(), &env);
            let mut p = payload.clone();
            p["company_id"] = json!(co);
            let (id, queued) = queue(&kit, &ws, &user, "enrich_company", p).await;
            enrich_company_with(&ctx, &cfg(), &queued).await.unwrap();
            assert_eq!(state(&kit, &id).await["status"], "done");
            let urls: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
            let paid = ["hunter.io", "tomba.io", "snov.io", "peopledatalabs", "bettercontact"];
            assert!(!urls.iter().any(|u| paid.iter().any(|x| u.contains(x))), "{payload}: {urls:?}");
        }
        assert!(kit.owner("select 1 from public.paid_finder_calls", &[]).await.is_empty(), "nothing paid, nothing logged as paid");
        // The gate itself: only an Owner or Admin's click with paid lookups gets one.
        let (ctx, _log) = kit.ctx("enrich_company", site(), &env);
        let owner = super::task::on_demand_gate(&ctx, &cfg(), &ws, &json!({ "include_paid": true }), Some(&user), &uuid::Uuid::new_v4().to_string(), "manual").await;
        assert!(owner.is_some());
        let auto = super::task::on_demand_gate(&ctx, &cfg(), &ws, &json!({ "include_paid": true }), Some(&user), &uuid::Uuid::new_v4().to_string(), "auto").await;
        assert!(auto.is_none());
        let nobody = super::task::on_demand_gate(&ctx, &cfg(), &ws, &json!({ "include_paid": true }), None, &uuid::Uuid::new_v4().to_string(), "manual").await;
        assert!(nobody.is_none());
    });
}
