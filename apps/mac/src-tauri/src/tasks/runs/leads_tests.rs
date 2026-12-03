//! The leads area of the playbook port: parity with @climbos/runs (fixtures/runs-leads.json), the services' SQL on a
//! temporary native cluster, and lead search (OpenStreetMap, the 7-day cache) and enrichment (enrichOneCompany) on a
//! fake network.

use std::sync::Arc;

use serde_json::{json, Value};

use super::actions::leads::{company_key, pre_score, priority_score, profile_from_json, relationship_of};
use super::actions::outreach::{send_date, template_draft};
use super::engine::{execute_run, ExecuteDeps, ExecuteResult, MemoryStore};
use super::fakes::{number_ids, run_info, FakeServices, NOW_MS};
use super::parity_tests::{check_file, common};
use super::recipes::leads::per_search;
use super::registry::recipe_for;
use super::services::leads::{age_text, lead_search_cache_key};
use super::services::testing::{services, FakeAi};
use super::types::Services;
use super::writers::draft::{check_draft, draft_email};
use crate::api::ai::models::Provider;
use crate::api::ai::provider::{FakeModel, Msg};
use crate::api::ai::run::Outcome;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::testkit::{workspace, Kit};
use crate::tasks::Cancel;

fn ms(iso: &str) -> f64 {
    chrono::DateTime::parse_from_rfc3339(iso).map(|d| d.timestamp_millis() as f64).unwrap_or(f64::NAN)
}

/// leads.ts scenarioResume: a run that pauses, answered with the first `pick` options, carried on in the same world.
async fn scenario_resume(i: &Value) -> Value {
    let fake = FakeServices::new(i.get("seed").unwrap_or(&Value::Null));
    let store = Arc::new(MemoryStore::default());
    let recipe = recipe_for(i["playbook"].as_str().unwrap_or_default()).unwrap();
    let deps = ExecuteDeps { services: Arc::new(fake.clone()), store: store.clone(), progress: None, now: Arc::new(|| NOW_MS), cancel: Cancel::default() };
    let run = run_info();
    let first = execute_run(recipe, &i["params"], &run, None, &deps).await.unwrap();
    let ExecuteResult::NeedsInput(state, waiting) = first.clone() else {
        return number_ids(&json!({ "first": { "status": first.status(), "waiting": null }, "calls": fake.world().calls }));
    };
    let pick = i["pick"].as_u64().unwrap_or(0) as usize;
    let picked: Vec<Value> = waiting["options"].as_array().map(|o| o.iter().take(pick).map(|x| x["value"].clone()).collect()).unwrap_or_default();
    let mut stored = state.to_json();
    stored["answers"][waiting["key"].as_str().unwrap_or_default()] = json!(picked);
    let r = execute_run(recipe, &i["params"], &run, Some(&stored), &deps).await.unwrap();
    let (error, wait) = match &r {
        ExecuteResult::Failed(_, e) => (json!(e), Value::Null),
        ExecuteResult::NeedsInput(_, w) => (Value::Null, w.clone()),
        _ => (Value::Null, Value::Null),
    };
    let w = fake.world();
    let mut world = serde_json::Map::new();
    super::fakes::leads::snapshot(&w, &mut world);
    super::fakes::journeys::snapshot(&w, &mut world);
    super::fakes::pages::snapshot(&w, &mut world);
    super::fakes::site::snapshot(&w, &mut world);
    super::fakes::content::snapshot(&w, &mut world);
    let items: Vec<Value> = store.items.lock().unwrap().iter().map(|x| x.to_json()).collect();
    number_ids(&json!({
        "first": { "status": first.status(), "waiting": waiting }, "status": r.status(), "error": error, "waiting": wait, "state": r.state().to_json(),
        "items": items, "log": w.log, "calls": w.calls, "world": world,
    }))
}

/// leads.ts draftEmail: the prompt the model got and the checked result.
async fn draft_parity(i: &Value) -> Value {
    let model = FakeModel::new(Provider::Anthropic, "m", vec![FakeModel::object(i["answer"].clone())]);
    let out = draft_email(&i["input"], Arc::new(model.clone())).await;
    let seen = model.seen.lock().unwrap().first().cloned();
    let prompt = seen.as_ref().and_then(|o| o.messages.iter().find_map(|m| if let Msg::User(t) = m { Some(t.clone()) } else { None }));
    let result = match out {
        Outcome::Ok { output, .. } => json!({ "ok": true, "draft": output }),
        Outcome::Failed { reason, failure, .. } => json!({ "ok": false, "reason": reason, "failure": failure.name() }),
    };
    json!({ "system": seen.and_then(|o| o.system), "prompt": prompt, "result": result })
}

#[test]
fn runs_leads_parity() {
    check_file("runs-leads.json", include_str!("../fixtures/runs-leads.json"), |name, i| {
        Some(match name {
            "scenarioResume" => tauri::async_runtime::block_on(scenario_resume(i)),
            "companyKey" => json!(company_key(i)),
            "preScore" => {
                let kinds: Vec<String> = super::schemas::strings(i.get("kinds"));
                let places: Vec<String> = super::schemas::strings(i.get("places"));
                super::schemas::num(pre_score(&i["company"], &profile_from_json(&i["profile"]), &kinds, &places))
            }
            "priorityScore" => super::schemas::num(priority_score(i["signal"].as_f64(), i["fit"].as_f64())),
            "relationshipOf" => json!(relationship_of(i.as_str())),
            "templateDraft" => template_draft(i),
            "sendDate" => match send_date(i["renewOn"].as_str().unwrap_or_default(), i["daysBefore"].as_f64().unwrap_or(0.0), ms(i["today"].as_str().unwrap_or_default())) {
                Ok(s) => json!(s),
                Err(e) => json!({ "error": e }),
            },
            "checkDraft" => match check_draft(&i["raw"], &i["input"]) {
                Ok(d) => json!({ "ok": true, "draft": d }),
                Err(r) => json!({ "ok": false, "reasons": r }),
            },
            "draftEmail" => tauri::async_runtime::block_on(draft_parity(i)),
            "ageText" => json!(age_text(i["at"].as_str().unwrap_or_default(), ms(i["now"].as_str().unwrap_or_default()))),
            "leadSearchCacheKey" => json!(lead_search_cache_key(i["category"].as_str().unwrap_or_default(), i["place"].as_str().unwrap_or_default())),
            "perSearch" => super::schemas::num(per_search(i["total"].as_f64().unwrap_or(0.0), i["searches"].as_f64().unwrap_or(0.0))),
            other => return common(other, i),
        })
    });
}

fn no_ai() -> Arc<dyn super::ai::RunAi> {
    Arc::new(FakeAi(Box::new(|_, _| json!({ "ok": false, "reason": "no AI in tests" }))))
}

async fn call(s: &dyn Services, method: &str, args: Vec<Value>) -> Value {
    s.call(method, args, None).await.unwrap_or_else(|e| panic!("{method}: {e}"))
}

#[test]
fn leads_services_use_the_windows_sql() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "runs-leads").await;
        kit.owner("insert into public.team_members (user_id, role) select $1::uuid, 'owner' where not exists (select 1 from public.team_members)", &[json!(user)]).await;
        let (ctx, _lines) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
        let s = services(&ctx, &ws, &user, "00000000-0000-4000-8000-00000000ffff", no_ai(), None);

        // Find results saved once; the same business found again is the same company.
        let found = json!([
            { "name": "Smile Dental", "domain": "WWW.Smile.example/home", "website": "https://smile.example", "phone": null, "email": null, "address": null, "city": "Austin", "postcode": null, "country": "US", "category": "dentist", "lat": null, "lon": null, "source": { "kind": "openstreetmap", "id": "n1" } },
            { "name": "Corner Vet", "domain": null, "website": null, "phone": null, "email": null, "address": "1 Main St", "city": "Austin", "postcode": null, "country": "US", "category": "vet", "lat": null, "lon": null, "source": { "kind": "openstreetmap", "id": "n2" } },
        ]);
        let saved = call(&s, "leads.addCompanies", vec![found.clone()]).await;
        assert_eq!(saved[0]["created"], true);
        assert_eq!(saved[1]["created"], true);
        let again = call(&s, "leads.addCompanies", vec![found.clone()]).await;
        assert_eq!(again[0]["created"], false);
        assert_eq!(again[0]["id"], saved[0]["id"]);
        assert_eq!(call(&s, "leads.existing", vec![json!([{ "domain": "smile.example", "name": "x" }, { "domain": null, "name": "Nobody" }])]).await, json!([true, false]));
        let ids = json!([saved[0]["id"], saved[1]["id"]]);

        let list = call(&s, "leads.list", vec![json!("Dentists")]).await;
        assert_eq!(list["created"], true);
        assert_eq!(call(&s, "leads.list", vec![json!("Dentists")]).await["id"], list["id"]);
        assert_eq!(call(&s, "leads.addToList", vec![list["id"].clone(), ids.clone()]).await.as_array().unwrap().len(), 2);
        assert_eq!(call(&s, "leads.addToList", vec![list["id"].clone(), ids.clone()]).await, json!([]));

        let summary = call(&s, "leads.companies", vec![ids.clone()]).await;
        assert_eq!(summary[0]["name"], "Smile Dental");
        assert_eq!(summary[0]["domain"], "smile.example");
        assert_eq!(summary[1]["hasDetails"], false);

        // Scoring with the workspace's profile.
        assert!(call(&s, "leads.scoreProfile", vec![]).await["categories"].is_array());
        call(&s, "leads.rescore", vec![ids.clone()]).await;

        // Deals: made as the run's starter, read back, moved to Lost.
        let deals = call(&s, "pipeline.createDeals", vec![json!([{ "companyId": saved[0]["id"], "title": "Smile Dental" }])]).await;
        let deal = deals[0]["id"].clone();
        assert_eq!(call(&s, "pipeline.openDeals", vec![ids.clone()]).await, json!([saved[0]["id"]]));
        assert_eq!(call(&s, "pipeline.deals", vec![json!([deal])]).await[0]["stage"], "lead");
        assert_eq!(call(&s, "pipeline.setStage", vec![deal.clone(), json!("lost")]).await, json!({ "previous": "lead" }));
        assert_eq!(call(&s, "pipeline.openDeals", vec![ids.clone()]).await, json!([]));

        // Nothing to send from yet.
        assert_eq!(call(&s, "outreach.sendingProblem", vec![]).await, json!("Connect your Gmail or Outlook first, then try again."));
        assert!(call(&s, "sender", vec![]).await["business"].is_string());
        // Nobody with an email: no batch is made.
        assert_eq!(call(&s, "outreach.createBatch", vec![json!({ "name": "Try", "companies": [{ "companyId": saved[1]["id"], "contactId": null }] })]).await, Value::Null);
        let facts = call(&s, "outreach.companyFacts", vec![json!([saved[0]["id"]])]).await;
        assert_eq!(facts[0]["facts"], json!(["Smile Dental is a dentist in Austin"]));

        // Partners and their referral links.
        let partner = call(&s, "partners.createPartner", vec![json!({ "name": "Ace Accounts", "email": null, "website": "https://ace.example", "niche": "accountant", "location": "Austin" })]).await;
        let link = call(&s, "partners.createReferralLink", vec![json!({ "partnerId": partner["id"], "destination": "https://brightsmile.example/", "label": "Referrals from Ace", "prefix": "bright" })]).await;
        assert!(link["code"].as_str().unwrap().starts_with("bright-"));
        assert_eq!(link["url"], json!(format!("https://climbos.app/l/{}", link["code"].as_str().unwrap())));

        // Merging with nothing in scope merges nothing.
        assert_eq!(call(&s, "leads.mergeDuplicates", vec![json!({ "companyIds": [], "contactIds": [] })]).await, json!([]));

        // Lead search: the shared cache first.
        kit.owner(
            "insert into public.worker_cache (key, value, expires_at) values ($1, $2::jsonb, now() + interval '1 day')",
            &[json!(lead_search_cache_key("Dentist", "Austin")), json!(json!({ "companies": [{ "name": "A" }, { "name": "B" }], "notice": "From the cache" }).to_string())],
        )
        .await;
        let hit = call(&s, "leads.search", vec![json!({ "category": "dentist", "place": " austin", "limit": 1 })]).await;
        assert_eq!(hit, json!({ "companies": [{ "name": "A" }], "notice": "From the cache" }));
    });
}

#[test]
fn lead_search_and_enrichment_run_as_the_window() {
    use crate::tasks::enrich_sources::lead_osm::OsmUrls;
    use crate::tasks::enrich_sources::lead_search::{FindDeps, OVERTURE_TIMEOUT_MS, REGISTER_TIMEOUT_MS};
    use crate::tasks::http::{HttpError, HttpErrorKind, HttpRequest, HttpResponse};
    let Some(kit) = Kit::start() else { return };
    crate::tasks::enrich_sources::common::set_no_wait(true);
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "runs-leads-find").await;
        kit.owner("insert into public.team_members (user_id, role) select $1::uuid, 'owner' where not exists (select 1 from public.team_members)", &[json!(user)]).await;
        let ok = |body: String, kind: &str| Ok::<_, HttpError>(HttpResponse { status: 200, headers: vec![("content-type".into(), kind.into())], body: body.into_bytes() });
        let http = FakeHttp::new(move |r: &HttpRequest| {
            let u = url::Url::parse(&r.url).unwrap();
            match u.host_str().unwrap_or("") {
                "nominatim.openstreetmap.org" => ok(
                    json!([{ "display_name": "Lyon, France", "name": "Lyon", "boundingbox": ["45.70", "45.80", "4.77", "4.90"], "address": { "country_code": "fr", "city": "Lyon" }, "osm_type": "relation", "osm_id": 120965 }]).to_string(),
                    "application/json",
                ),
                "overpass-api.de" | "maps.mail.ru" => ok(
                    json!({ "elements": [{ "type": "node", "id": 7, "lat": 45.76, "lon": 4.83, "tags": { "name": "Cabinet Sourire", "amenity": "dentist", "website": "https://sourire.example" } }] }).to_string(),
                    "application/json",
                ),
                "sourire.example" | "www.sourire.example" if u.path() == "/" => ok("<html><head><title>Cabinet Sourire</title></head><body><p>Dentiste à Lyon. Contact: 04 72 00 00 00</p></body></html>".into(), "text/html"),
                "sourire.example" | "www.sourire.example" => Ok(HttpResponse { status: 404, headers: vec![], body: vec![] }),
                other => Err(HttpError { kind: HttpErrorKind::Failed, message: format!("unexpected host {other}") }),
            }
        });
        for h in ["sourire.example", "www.sourire.example"] {
            http.resolve(h, &["93.184.216.34"]);
        }
        let (ctx, _lines) = kit.ctx("playbook_run", http.clone(), &[]);
        let find = FindDeps { urls: OsmUrls::default(), overture: None, web: None, socrata_app_token: None, overture_max_boxes: 3, overture_timeout_ms: OVERTURE_TIMEOUT_MS, register_timeout_ms: REGISTER_TIMEOUT_MS };
        let s = services(&ctx, &ws, &user, "00000000-0000-4000-8000-00000000fffe", no_ai(), Some(find));

        // searchCached: the map's answer, kept for the week, then served from the cache without asking again.
        let found = call(&s, "leads.search", vec![json!({ "category": "dentist", "place": "Lyon", "limit": 5 })]).await;
        let names: Vec<&str> = found["companies"].as_array().unwrap().iter().filter_map(|c| c["name"].as_str()).collect();
        assert_eq!(names, vec!["Cabinet Sourire"], "{found}");
        assert_eq!(found["companies"][0]["source"]["kind"], "openstreetmap");
        assert_eq!(kit.owner("select count(*)::int as n from public.worker_cache where key = $1", &[json!(lead_search_cache_key("dentist", "Lyon"))]).await[0]["n"], json!(1));
        let asked = http.requests().len();
        assert_eq!(call(&s, "leads.search", vec![json!({ "category": "dentist", "place": "Lyon", "limit": 5 })]).await["companies"], found["companies"]);
        assert_eq!(http.requests().len(), asked);

        // enrichOneCompany for each company: the website read, an enrichment run recorded as "bulk", nothing paid.
        let saved = call(&s, "leads.addCompanies", vec![found["companies"].clone()]).await;
        let id = saved[0]["id"].clone();
        let r = call(&s, "leads.enrich", vec![json!([id])]).await;
        assert_eq!(r, json!({ "done": 1, "failed": 0, "skipped": 0 }));
        let runs = kit.owner("select trigger, status from public.enrichment_runs where company_id = $1::uuid", std::slice::from_ref(&id)).await;
        assert_eq!(runs, vec![json!({ "trigger": "bulk", "status": "done" })]);
        assert!(http.requests().iter().any(|r| r.url.starts_with("https://sourire.example") || r.url.starts_with("https://www.sourire.example")));
        assert_eq!(kit.owner("select enriched_at is not null as e from public.companies where id = $1::uuid", &[id]).await[0]["e"], json!(true));
    });
}

#[test]
fn playbook_run_carries_a_leads_recipe_through_and_records_what_it_made() {
    use super::tests::{fake_services, queue_run, run_row};
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "runs-leads-e2e").await;
        let (ctx, _lines) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
        let deal = "00000000-0000-4000-8000-000000000b01";
        let seed = json!({ "deals": [{ "id": deal, "title": "Old one", "stage": "qualified", "companyId": null, "companyName": null, "contactId": null, "contactName": null, "email": null, "idleDays": 200, "closeOn": null }] });
        let (svc, fake) = fake_services(seed);
        let params = json!({ "deals": [{ "id": deal, "title": "Old one", "idleDays": 200 }], "decisions": { deal: "lost" } });
        let (run, _req, payload) = queue_run(&kit, &ws, &user, "clear-stalled-deals", params).await;
        super::playbook_run_with(&ctx, &payload, Some(svc)).await.unwrap();
        let r = run_row(&kit, &run).await;
        assert_eq!(r["status"], "done", "{r}");
        assert_eq!(r["state"]["steps"][1]["summary"], "Moved 1 deal to Lost.");
        let items = kit.owner("select kind, ref, undo from public.playbook_run_items where run_id = $1::uuid order by id", &[json!(run)]).await;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["kind"], "deal_stage");
        assert_eq!(items[0]["undo"], json!({ "previous": "qualified", "to": "lost" }));
        assert_eq!(fake.world().list("deals")[0]["stage"], "lost");
    });
}
