//! Make it happen on growth plan items (docs/ux-audit-1.5.md finding 3, migration 20261224100000_plan_item_runs.sql)
//! on a temporary native cluster: the recommendation row a plan item gets, planning and starting its run as a Member,
//! plan items never replacing each other, and the fix-brief playbook running through the job.

use serde_json::{json, Value};

use crate::db::{QueryRequest, Role};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::testkit::{workspace, Kit};

/// One statement as a signed-in person (row-level security and auth.uid() apply).
async fn as_person(kit: &Kit, user: &str, sql: &str, params: &[Value]) -> Result<Vec<Value>, String> {
    let req = QueryRequest {
        sql: sql.into(),
        params: params.to_vec(),
        role: Some(Role::Authenticated),
        claims: Some(json!({ "sub": user, "role": "authenticated", "aud": "authenticated" })),
        ..Default::default()
    };
    kit.app.query(&req).await.map(|r| r.rows).map_err(|e| e.message)
}

const SITE: &str = "https://brightsmile.example";

/// A finished website check with two plan items: headings (no recipe: the fix brief) and page speed (its recipe).
async fn plan(kit: &Kit, ws: &str) -> (String, String) {
    let audit = kit
        .owner("insert into public.site_audits (workspace_id, url, status, finished_at) values ($1::uuid, $2, 'done', now()) returning id::text", &[json!(ws), json!(SITE)])
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let item = |key: &str, title: &str, evidence: Value, rank: i64| {
        let (key, title) = (key.to_string(), title.to_string());
        let audit = audit.clone();
        async move {
            kit.owner(
                "insert into public.plan_items (workspace_id, audit_id, key, module, title, why, steps, evidence, effort, impact, confidence, rank)
                 values ($1::uuid, $2::uuid, $3, 'seo', $4, 'Search engines read headings to know what a page is about.', '[\"Add one main heading to each page.\"]'::jsonb,
                   $5::jsonb, 'low', '{\"metric\": \"visits from search\", \"low\": 1, \"high\": 3, \"unit\": \"%\"}'::jsonb, 'high', $6) returning id::text",
                &[json!(ws), json!(audit), json!(key), json!(title), json!(evidence.to_string()), json!(rank)],
            )
            .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string()
        }
    };
    let headings = item("seo-headings", "Fix your page headings", json!([{ "kind": "issue", "ref": "missing-h1", "detail": "No main heading on 1 page", "pages": [format!("{SITE}/services/teeth-whitening")] }]), 1).await;
    let speed = item("seo-image-alt", "Describe your images", json!([{ "kind": "issue", "ref": "images-missing-alt", "detail": "Images without alt on 1 page", "pages": [format!("{SITE}/")] }]), 2).await;
    (headings, speed)
}

#[test]
fn a_plan_item_gets_a_recommendation_row_a_member_plans_and_starts_its_run_and_the_brief_is_written() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, owner) = workspace(&kit, "plan-item-runs").await;
        kit.owner("insert into public.team_members (user_id, role) select $1::uuid, 'owner' where not exists (select 1 from public.team_members where role = 'owner')", &[json!(owner)]).await;
        let member = kit.owner("insert into auth.users (id, email) values (gen_random_uuid(), 'member@example.test') returning id::text", &[]).await[0]["id"].as_str().unwrap().to_string();
        kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'member')", &[json!(member)]).await;
        let stranger = kit.owner("insert into auth.users (id, email) values (gen_random_uuid(), 'stranger@example.test') returning id::text", &[]).await[0]["id"].as_str().unwrap().to_string();
        let (headings, alt) = plan(&kit, &ws).await;
        let key = "fix-what-the-site-check-found";

        // Someone not on the team can't make the row.
        let refused = as_person(&kit, &stranger, "select public.plan_item_recommendation($1::uuid, $2) as id", &[json!(headings), json!(key)]).await;
        assert!(refused.unwrap_err().contains("Plan item not found"));

        // A Member makes the row; asking again gives the same row back.
        let rec = as_person(&kit, &member, "select public.plan_item_recommendation($1::uuid, $2)::text as id", &[json!(headings), json!(key)]).await.unwrap()[0]["id"].as_str().unwrap().to_string();
        let again = as_person(&kit, &member, "select public.plan_item_recommendation($1::uuid, $2)::text as id", &[json!(headings), json!(key)]).await.unwrap()[0]["id"].as_str().unwrap().to_string();
        assert_eq!(rec, again);
        let row = kit
            .owner("select question_id, plan_item_id::text, module, playbook_key, title, steps, impact, effort, status, evidence from public.advisor_recommendations where id = $1::uuid", &[json!(rec)])
            .await
            .remove(0);
        assert_eq!(row["question_id"], Value::Null);
        assert_eq!(row["plan_item_id"], json!(headings));
        assert_eq!((row["module"].clone(), row["playbook_key"].clone(), row["title"].clone()), (json!("plan"), json!(key), json!("Fix your page headings")));
        assert_eq!((row["impact"].clone(), row["effort"].clone(), row["status"].clone()), (json!("high"), json!("small"), json!("new")));
        assert_eq!(row["steps"], json!(["Add one main heading to each page."]));
        assert_eq!(row["evidence"], json!([{ "label": "Website check", "detail": "No main heading on 1 page" }]));
        let item = kit.owner("select status::text from public.plan_items where id = $1::uuid", &[json!(headings)]).await.remove(0);
        assert_eq!(item["status"], "accepted");
        // A bad playbook key is refused.
        assert!(as_person(&kit, &member, "select public.plan_item_recommendation($1::uuid, 'Not A Key')", &[json!(headings)]).await.is_err());

        // The Member plans the run: params from the item, the run screen's estimate.
        let params = json!({ "maxAgeDays": 7, "title": "Fix your page headings", "codes": ["missing-h1"], "pages": [] });
        let run = as_person(
            &kit,
            &member,
            "select public.create_playbook_run($1::uuid, $2::uuid, $3, $4, $5::jsonb, '[]'::jsonb, $6::jsonb)::text as id",
            &[json!(ws), json!(rec), json!(key), json!("Fix your page headings"), json!(params.to_string()), json!(json!({ "credits": 0, "ai_credits": 0, "seconds": 2 }).to_string())],
        )
        .await
        .unwrap()[0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(kit.owner("select status from public.advisor_recommendations where id = $1::uuid", &[json!(rec)]).await[0]["status"], "planned");

        // A second plan item on the same playbook is planned too, and doesn't take the first one's place or run.
        let rec2 = as_person(&kit, &member, "select public.plan_item_recommendation($1::uuid, $2)::text as id", &[json!(alt), json!(key)]).await.unwrap()[0]["id"].as_str().unwrap().to_string();
        as_person(&kit, &member, "select public.set_advisor_status($1::uuid, 'planned')", &[json!(rec2)]).await.unwrap();
        let both = kit.owner("select id::text, status, replaced_by from public.advisor_recommendations where plan_item_id is not null order by created_at", &[]).await;
        assert!(both.iter().all(|r| r["status"] == "planned" && r["replaced_by"].is_null()), "{both:?}");
        assert_eq!(kit.owner("select recommendation_id::text from public.playbook_runs where id = $1::uuid", &[json!(run)]).await[0]["recommendation_id"], json!(rec));

        // The Member starts it: one job request, queued.
        as_person(&kit, &member, "select public.start_playbook_run($1::uuid)", &[json!(run)]).await.unwrap();
        let r = kit.owner("select status, job_request_id::text from public.playbook_runs where id = $1::uuid", &[json!(run)]).await.remove(0);
        assert_eq!(r["status"], "queued");
        let request = r["job_request_id"].as_str().unwrap().to_string();

        // The job writes the fix brief from the latest check (the fake workspace's audit, from today).
        let issues = json!([{ "code": "missing-h1", "severity": "warning", "title": "No main heading", "pages": [format!("{SITE}/services/teeth-whitening")], "count": 1 }]);
        let (svc, _) = super::tests::fake_services(json!({ "site": { "audits": [{ "sample": { "finishedAt": crate::tasks::js::now_iso(), "issues": issues } }] } }));
        let (ctx, _) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
        super::playbook_run_with(&ctx, &json!({ "request_id": request, "workspace_id": ws }), Some(svc)).await.unwrap();
        let done = super::tests::run_row(&kit, &run).await;
        assert_eq!(done["status"], "done", "{done:?}");
        assert_eq!(done["state"]["steps"][1]["summary"], "Wrote a fix brief with 1 change on 1 page.");
        let brief = &done["state"]["briefs"][0];
        assert_eq!(brief["title"], "Fix your page headings");
        assert_eq!(brief["items"][0]["snippet"], "<h1>Teeth whitening</h1>");
        assert_eq!(brief["items"][0]["where"], "/services/teeth-whitening");
        let items = kit.owner("select kind, label from public.playbook_run_items where run_id = $1::uuid", &[json!(run)]).await;
        assert_eq!(items, vec![json!({ "kind": "fix_brief", "label": "Fix your page headings" })]);
    });
}

#[test]
fn every_plan_item_kind_has_a_recipe_that_runs_in_rust() {
    // packages/runs/src/plan-items.ts PLAN_ITEM_PLAYBOOKS and BRIEF_PLAYBOOK: every playbook a plan item can map to
    // has its own steps here, so no plan item's run is a checklist or "can't run this playbook yet".
    for key in ["fix-broken-links-and-contact-details", "rewrite-titles-for-searchers", "fix-slowest-mobile-page", "local-search-basics", "fix-what-the-site-check-found"] {
        let r = super::registry::recipe_for(key).unwrap_or_else(|| panic!("{key} has no recipe"));
        assert!(!r.checklist, "{key} is only a checklist");
        let p = (r.parse)(&json!({})).unwrap();
        assert!(!(r.steps)(&p).is_empty(), "{key} has no steps");
    }
    let r = super::registry::recipe_for("fix-what-the-site-check-found").unwrap();
    let p = (r.parse)(&json!({ "codes": ["noindex", "noindex", "missing-h1"], "pages": ["https://a.example/x"], "maxAgeDays": 99 })).unwrap();
    let steps = (r.steps)(&p);
    assert_eq!(steps.iter().map(|s| s.action.as_str()).collect::<Vec<_>>(), vec!["site.audit", "site.issues_brief"]);
    assert_eq!(steps[0].params, json!({ "maxAgeDays": 30, "fresh": false }));
    assert_eq!(steps[1].params["codes"], json!(["noindex", "missing-h1"]));
}
