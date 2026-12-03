//! company_profile and profile_suggest against a temporary cluster: a fake website (FakeHttp), fake models and a
//! fake AI model. Nothing leaves the machine.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::company::{set_profile_models, set_sleep, ProfileModelProvider};
use super::models::{BoxFuture, TextModels};
use super::profile::Steps;
use super::suggest::{Entity, SuggestModels};
use super::suggest_task::{set_suggest_ai, set_suggest_models};
use super::{company_profile, profile_suggest, queue_profile};
use crate::api::ai::models::{Provider, Tier};
use crate::api::ai::provider::{FakeModel, Model};
use crate::api::ai::run::{Choice, FinishRun, Ports, StartRun};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};
use crate::tasks::intel::engine::AiDeps;
use crate::tasks::intel::sources::no_sleep;
use crate::tasks::request::testing::{queue, state};
use crate::tasks::testkit::{workspace, Kit};

fn fixture_html() -> Vec<(String, String)> {
    let f: Value = serde_json::from_str(include_str!("../fixtures/company-profile.json")).unwrap();
    f["profilePage"].as_array().unwrap().iter().map(|c| (c["in"]["url"].as_str().unwrap().to_string(), c["in"]["html"].as_str().unwrap().to_string())).collect()
}

/// acme.example as a website: robots.txt allows everyone, the fixture's pages answer, the rest is 404.
fn site() -> Arc<FakeHttp> {
    let pages = fixture_html();
    let http = FakeHttp::new(move |r: &HttpRequest| {
        let url = r.url.trim_end_matches('/').to_string();
        if url.ends_with("/robots.txt") {
            return Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "text/plain".into())], body: b"User-agent: *\nAllow: /\n".to_vec() });
        }
        match pages.iter().find(|(u, _)| u.trim_end_matches('/') == url) {
            Some((_, html)) => Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "text/html; charset=utf-8".into())], body: html.clone().into_bytes() }),
            None => Ok(HttpResponse { status: 404, headers: vec![], body: b"not found".to_vec() }),
        }
    });
    http.resolve("acme.example", &["93.184.216.34"]);
    http
}

/// Qwen that writes one grounded summary, quoting the home page's description.
struct FakeQwen {
    prompts: Mutex<Vec<String>>,
}

impl TextModels for FakeQwen {
    fn tier(&self) -> String {
        "16gb".into()
    }
    fn has_embed(&self) -> bool {
        false
    }
    fn has_entities(&self) -> bool {
        false
    }
    fn has_llm(&self) -> bool {
        true
    }
    fn llm_version(&self) -> Option<String> {
        Some("qwen3-1.7b".into())
    }
    fn generate_json(&self, prompt: String, _schema: Value, _system: String, max_tokens: u32) -> BoxFuture<Option<Value>> {
        self.prompts.lock().unwrap().push(format!("{max_tokens}:{prompt}"));
        Box::pin(async {
            Some(json!({ "summary": { "text": "Acme Logistics is a freight forwarding company that helps manufacturers and retailers move goods across Europe.", "quote": "helping manufacturers and retailers move goods across Europe" } }))
        })
    }
}

struct FakeProvider(Arc<FakeQwen>);

impl ProfileModelProvider for FakeProvider {
    fn profile(&self) -> BoxFuture<Option<(Arc<dyn TextModels>, Steps)>> {
        let m = self.0.clone();
        Box::pin(async move { Some((m as Arc<dyn TextModels>, Steps { e5: false, gliner: false, qwen: true })) })
    }
}

async fn company(kit: &Kit, ws: &str, name: &str, website: Option<&str>) -> String {
    kit.owner(
        "insert into public.companies (workspace_id, name, website, domain) values ($1::uuid, $2, $3, $4) returning id::text",
        &[json!(ws), json!(name), json!(website), json!(website.map(|w| w.trim_start_matches("https://").trim_end_matches('/')))],
    )
    .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn reads_a_site_builds_the_profile_and_queues_stale_ones() {
    let Some(kit) = Kit::start() else { return };
    set_sleep(Some(no_sleep()));
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "profiles").await;
        let acme = company(&kit, &ws, "Acme Logistics", Some("https://acme.example/")).await;
        let qwen = Arc::new(FakeQwen { prompts: Mutex::new(vec![]) });
        set_profile_models(Some(Arc::new(FakeProvider(qwen.clone()))));

        // One company: the home page and the profile pages it links (services, industries; case studies and
        // contact aren't there), politely; the gated fields shown, the rest held, the summary from Qwen.
        let http = site();
        let (ctx, _log) = kit.ctx("company_profile", http.clone(), &[]);
        let (id, payload) = queue(&kit, &ws, &user, "company_profile", json!({ "company_id": acme })).await;
        company_profile(ctx.clone(), payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("done"), "{st}");
        assert_eq!(st["result"]["pages"], json!(3), "{st}");
        assert_eq!(st["result"]["message"], json!("3 profile fields from 3 pages; 8 held back below the quality bar."), "{st}");
        let row = kit.owner("select profile, profile_at is not null as at, fit_score is not null as scored from public.companies where id = $1::uuid", &[json!(acme)]).await.remove(0);
        let p = &row["profile"];
        assert_eq!(p["version"], json!("profile:v1"));
        assert_eq!(p["tier"], json!("16gb"));
        assert_eq!(p["fields"]["summary"]["method"], json!("qwen"));
        assert_eq!(p["fields"]["summary"]["model"], json!("qwen3-1.7b"));
        assert_eq!(p["fields"]["certifications"]["items"][0]["value"], json!("B Corp"));
        assert_eq!(p["fields"]["languages"]["items"].as_array().unwrap().len(), 2, "en and de");
        assert_eq!(p["held"].as_array().unwrap().len(), 8);
        assert_eq!((row["at"].clone(), row["scored"].clone()), (json!(true), json!(true)));
        assert!(qwen.prompts.lock().unwrap()[0].starts_with("160:Company: Acme Logistics\n\nWebsite text:\n[home page]\n"), "the summary-only prompt");
        let sent: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
        assert_eq!(sent[0], "https://acme.example/robots.txt");
        assert!(sent.iter().all(|u| u.starts_with("https://acme.example/")), "{sent:?}");
        let fact = kit.owner("select subject, verification from public.public_facts where kind = 'site_profile'", &[]).await;
        assert_eq!(fact.len(), 1, "the profile is shared as a public fact");
        assert_eq!(fact[0]["verification"], json!("inferred"));

        // Again: the profile is fresh, nothing is read.
        let before = http.requests().len();
        let (id, payload) = queue(&kit, &ws, &user, "company_profile", json!({ "company_id": acme })).await;
        company_profile(ctx.clone(), payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["result"]["skipped"], json!("fresh"));
        assert_eq!(http.requests().len(), before);

        // A second workspace with the same site reuses the shared fact.
        let (ws2, user2) = workspace(&kit, "profiles-two").await;
        let other = company(&kit, &ws2, "Acme", Some("https://acme.example/")).await;
        let (id, payload) = queue(&kit, &ws2, &user2, "company_profile", json!({ "company_id": other })).await;
        company_profile(ctx.clone(), payload).await.unwrap();
        assert_eq!(state(&kit, &id).await["result"]["skipped"], json!("shared"));
        assert_eq!(http.requests().len(), before);

        // queueProfile: nothing for a company without a website or with a fresh profile; stale ones share one
        // background request.
        let bare = company(&kit, &ws, "No Site", None).await;
        let b1 = company(&kit, &ws, "Beta", Some("https://beta.example/")).await;
        let b2 = company(&kit, &ws, "Gamma", Some("https://gamma.example/")).await;
        let (first, second) = {
            let mut q = kit.db().as_service().await.unwrap();
            assert_eq!(queue_profile(&q, &ws, &bare, false).await.unwrap(), None);
            assert_eq!(queue_profile(&q, &ws, &acme, false).await.unwrap(), None);
            let first = queue_profile(&q, &ws, &b1, false).await.unwrap();
            assert_eq!(queue_profile(&q, &ws, &b1, false).await.unwrap(), None, "already waiting");
            let second = queue_profile(&q, &ws, &b2, false).await.unwrap();
            q.commit().await.unwrap();
            (first, second)
        };
        assert!(first.is_some() && first == second, "{first:?} {second:?}");
        let bg = kit.owner("select payload from public.job_requests where id = $1::uuid", &[json!(first.unwrap())]).await.remove(0);
        assert_eq!(bg["payload"], json!({ "company_ids": [b1, b2], "trigger": "background" }));

        // A batch: a company without a website is an error line, the next one still runs (beta.example doesn't resolve: the reader's own words, as the TypeScript's BlockedUrlError).
        let (id, payload) = queue(&kit, &ws, &user, "company_profile", json!({ "company_ids": [bare, b1, "nope"] })).await;
        company_profile(ctx.clone(), payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["companies"][0]["error"], json!("Add the company's website first."), "{st}");
        assert_eq!(st["result"]["companies"][1]["error"], json!("Could not resolve beta.example"), "{st}");
        assert_eq!(st["result"]["message"], json!("Profiles for 0 of 2 companies."));

        // Cancelled before it starts: nothing changes.
        let (id, payload) = queue(&kit, &ws, &user, "company_profile", json!({ "company_ids": [b2, b1], "force": true })).await;
        kit.owner("update public.job_requests set cancel_requested_at = now() where id = $1::uuid", &[json!(id)]).await;
        company_profile(ctx.clone(), payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["message"], json!("Cancelled. Nothing was changed."), "{st}");

        // Without a company: refused for good.
        let (id, payload) = queue(&kit, &ws, &user, "company_profile", json!({})).await;
        company_profile(ctx, payload).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!((st["status"].clone(), st["error"].clone()), (json!("failed"), json!("Pick a company.")));
        set_profile_models(None);
    });
}

/// Ports with the workspace's own (fake) key: every run starts, the model is the test's.
struct FakePorts {
    model: FakeModel,
    runs: Mutex<Vec<String>>,
}

impl Ports for FakePorts {
    fn chain(&self) -> crate::api::BoxFuture<Vec<Choice>> {
        Box::pin(async { vec![Choice { own: true, provider: Provider::Anthropic }] })
    }
    fn api_key(&self, _: &Choice) -> crate::api::BoxFuture<Result<Option<String>, String>> {
        Box::pin(async { Ok(Some("test-key".into())) })
    }
    fn start(&self, run: StartRun) -> crate::api::BoxFuture<Result<String, String>> {
        self.runs.lock().unwrap().push(run.feature.clone());
        Box::pin(async { Ok("6f1c2a4e-0000-4000-8000-00000000b2b2".into()) })
    }
    fn finish(&self, _: FinishRun) -> crate::api::BoxFuture<Option<f64>> {
        Box::pin(async { Some(0.0) })
    }
    fn create_model(&self, _: Provider, _: &str, _: Tier) -> Arc<dyn Model> {
        Arc::new(self.model.clone())
    }
    fn record(&self, _: Value) -> crate::api::BoxFuture<()> {
        Box::pin(async {})
    }
}

/// GLiNER that finds one country; no e5.
struct FakeGliner;

impl SuggestModels for FakeGliner {
    fn has_entities(&self) -> bool {
        true
    }
    fn has_embed(&self) -> bool {
        false
    }
    fn entities(&self, text: String, _labels: Vec<String>) -> BoxFuture<Option<Vec<Entity>>> {
        Box::pin(async move {
            let at = text.find("North America").map(|i| text[..i].encode_utf16().count());
            Some(at.map(|start| vec![Entity { label: "region or city".into(), text: "North America".into(), start, score: 0.9 }]).unwrap_or_default())
        })
    }
    fn embed(&self, _texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
        Box::pin(async { None })
    }
}

#[test]
fn suggests_profile_fields_with_their_sources() {
    let Some(kit) = Kit::start() else { return };
    set_sleep(Some(no_sleep()));
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "suggest").await;
        kit.owner(
            "insert into public.business_profiles (workspace_id, website_url, profile) values ($1::uuid, 'https://acme.example/', $2::jsonb)",
            &[json!(ws), json!(json!({ "icp": { "countries": ["Germany"] } }).to_string())],
        )
        .await;
        kit.owner(
            "insert into public.business_profile_suggestions (workspace_id, field, value, source_url, source_snippet, method) values ($1::uuid, 'pains', '[\"old\"]', 'https://acme.example/', 'old', 'rules')",
            &[json!(ws)],
        )
        .await;
        let answer = json!({ "suggestions": [
            { "field": "oneLiner", "value": "Freight forwarding across Europe", "source": "https://acme.example/", "quote": "Freight forwarding across Europe" },
            { "field": "icp.industries", "value": "healthcare companies", "source": "https://acme.example/", "quote": "manufacturers, retailers and healthcare companies" },
        ] });
        let model = FakeModel::new(Provider::Anthropic, "fake", vec![FakeModel::object(answer)]);
        let ports = Arc::new(FakePorts { model: model.clone(), runs: Mutex::new(vec![]) });
        let p = ports.clone();
        set_suggest_ai(Some(Arc::new(AiDeps { ports: Arc::new(move |_, _| p.clone() as Arc<dyn Ports>), local: None, budget: None })));
        set_suggest_models(Some(Arc::new(FakeGliner)));

        let http = site();
        let (ctx, log) = kit.ctx("profile_suggest", http.clone(), &[]);
        let (id, payload) = queue(&kit, &ws, &user, "profile_suggest", json!({ "pasted": "We help small businesses stop wasting time on spreadsheets." })).await;
        profile_suggest(ctx, payload).await.unwrap();
        set_suggest_ai(None);
        set_suggest_models(None);
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], json!("done"), "{st}");
        assert_eq!(st["result"]["used"], json!(["rules", "gliner", "cloud"]), "{st}");
        assert_eq!(st["result"]["cloud"], json!({ "used": true, "reason": null }));
        assert_eq!(st["result"]["pages"], json!(["https://acme.example/", "https://acme.example/about-us", "https://acme.example/industries", "https://acme.example/services/", "pasted"]), "{st}");
        assert_eq!(ports.runs.lock().unwrap().as_slice(), ["profile_suggest"]);
        let seen = model.seen.lock().unwrap()[0].clone();
        assert!(matches!(&seen.messages[0], crate::api::ai::provider::Msg::User(t) if t.starts_with("<pages>\nRead these pages")));
        let rows = kit.owner("select field, value, method, status, source_url from public.business_profile_suggestions where workspace_id = $1::uuid order by created_at, field", &[json!(ws)]).await;
        assert_eq!(rows.iter().filter(|r| r["status"] == json!("superseded")).count(), 1, "the old pending one");
        let pending: Vec<&Value> = rows.iter().filter(|r| r["status"] == json!("pending")).collect();
        assert!(pending.iter().any(|r| r["method"] == json!("cloud") && r["field"] == json!("icp.industries") && r["value"] == json!(["healthcare companies"])), "{pending:?}");
        assert!(pending.iter().any(|r| r["method"] == json!("gliner") && r["value"] == json!(["North America"])), "{pending:?}");
        assert!(pending.iter().any(|r| r["field"] == json!("pains") && r["source_url"] == json!("pasted")), "{pending:?}");
        assert!(!pending.iter().any(|r| r["field"] == json!("icp.countries") && r["value"] == json!(["Germany"])), "already in the profile");
        assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info profile_suggest: profile suggestions ")));
    });
}
