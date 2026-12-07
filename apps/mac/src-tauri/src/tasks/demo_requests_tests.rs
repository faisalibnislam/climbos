//! Demo requests from the relay on a temporary Postgres: the pull, a repeat from the same email, the bell, the
//! acknowledgement, another team's relay, a decision with its history line and audit row.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::HttpResponse;
use super::super::testkit::{workspace, Kit};
use super::*;

const A: &str = "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a01";
const B: &str = "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a02";

fn team() -> RelayTarget {
    RelayTarget { team_id: "team-1".into(), team_key: "a2V5LWtleS1rZXkta2V5LWtleS1rZXkta2V5LWtleS0=".into(), relay_url: "https://relay.example.test/".into() }
}

fn ok(body: Value) -> Result<HttpResponse, super::super::http::HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() })
}

#[test]
fn items_are_checked_against_the_tables_rules() {
    let good = json!({ "seq": 1, "id": A.to_uppercase(), "name": " Ada ", "email": " Ada@Example.com ", "company": "", "website": "engines.example", "message": "Hi", "createdAt": 1_700_000_000_000u64, "updatedAt": 1_700_000_100_000u64 });
    let r = parse_item(&good).unwrap();
    assert_eq!((r.id.as_str(), r.name.as_str(), r.email.as_str()), (A, "Ada", "ada@example.com"));
    assert_eq!(r.company, None);
    assert_eq!(r.created_ms, 1_700_000_000_000.0);
    for bad in [
        json!({ "id": "nope", "name": "Ada", "email": "ada@example.com" }),
        json!({ "id": A, "name": "", "email": "ada@example.com" }),
        json!({ "id": A, "name": "Ada", "email": "ada at example" }),
        json!({ "id": A, "name": "x".repeat(121), "email": "ada@example.com" }),
        json!({ "id": A, "name": "Ada", "email": "ada@example.com", "message": "x".repeat(2001) }),
    ] {
        assert!(parse_item(&bad).is_none(), "{bad}");
    }
}

#[test]
fn pulls_stores_tells_owners_and_admins_and_records_decisions() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, owner) = workspace(&kit, "intake").await;
        let admin = kit.owner("insert into auth.users (id, email) values (gen_random_uuid(), 'admin@example.test') returning id::text", &[]).await[0]["id"].as_str().unwrap().to_string();
        let member = kit.owner("insert into auth.users (id, email) values (gen_random_uuid(), 'member@example.test') returning id::text", &[]).await[0]["id"].as_str().unwrap().to_string();
        kit.owner_script(&format!("insert into public.team_members (user_id, role) values ('{owner}', 'owner'), ('{admin}', 'admin'), ('{member}', 'member');")).await;

        let pages = Arc::new(Mutex::new(vec![
            json!({ "items": [
                { "seq": 4, "id": A, "name": "Ada Lovelace", "email": "ada@example.com", "company": "Engines Ltd", "website": null, "message": "More leads", "createdAt": 1_700_000_000_000u64, "updatedAt": 1_700_000_000_000u64, "asked": 1 },
                { "seq": 5, "id": "bad", "name": "?", "email": "x@example.com" },
                { "seq": 6, "id": B, "name": "Grace Hopper", "email": "grace@example.com", "company": null, "createdAt": 1_700_000_001_000u64, "updatedAt": 1_700_000_001_000u64 }
            ], "more": false }),
            // Ada asks again before anyone handled it: the relay sends the same request again with the new message.
            json!({ "items": [{ "seq": 7, "id": A, "name": "Ada Lovelace", "email": "ada@example.com", "company": "Engines Ltd", "message": "Bookings too", "createdAt": 1_700_000_000_000u64, "updatedAt": 1_700_000_500_000u64 }], "more": false }),
        ]));
        let acks = Arc::new(Mutex::new(Vec::new()));
        let (p2, a2) = (pages.clone(), acks.clone());
        let http = FakeHttp::new(move |r| {
            let body: Value = serde_json::from_slice(&r.body).unwrap();
            if r.url.ends_with("/demo_requests_ack") {
                a2.lock().unwrap().push(body["upTo"].clone());
                return ok(json!({ "ok": true }));
            }
            let mut p = p2.lock().unwrap();
            ok(if p.is_empty() { json!({ "items": [], "more": false }) } else { p.remove(0) })
        });
        let db = kit.db();
        let t = team();
        assert_eq!(pull(&*http, &db, &t, 10).await.unwrap(), PullOutcome::Pulled { stored: 2, new: 2, skipped: 1 });
        assert_eq!(acks.lock().unwrap().clone(), vec![json!(6)]);
        let first = &http.requests()[0];
        assert_eq!(first.url, format!("https://relay.example.test/v1/teams/{}/demo_requests", crate::sync::crypto::team_tag("team-1")));
        assert!(first.headers.iter().any(|(k, v)| k == "authorization" && v.starts_with("Bearer ")));

        // The bell: the Owner and the Admin, not the Member, one per request, linking to it.
        let n = kit.owner("select u.email, n.title, n.link, n.workspace_id::text as ws from public.notifications n join auth.users u on u.id = n.user_id where n.kind = 'demo.request' order by n.title, u.email", &[]).await;
        let who: Vec<(String, String)> = n.iter().map(|r| (r["email"].as_str().unwrap().to_string(), r["title"].as_str().unwrap().to_string())).collect();
        assert_eq!(
            who,
            vec![
                ("admin@example.test".into(), "Demo request from Ada Lovelace".into()),
                ("intake@example.test".into(), "Demo request from Ada Lovelace".into()),
                ("admin@example.test".into(), "Demo request from Grace Hopper".into()),
                ("intake@example.test".into(), "Demo request from Grace Hopper".into()),
            ]
        );
        assert_eq!(n[0]["link"], json!(link_for(A)));
        assert_eq!(n[0]["ws"], json!(ws));

        // Asking again: the same row, the new message, an "asked again" line, no second notification.
        assert_eq!(pull(&*http, &db, &t, 10).await.unwrap(), PullOutcome::Pulled { stored: 1, new: 0, skipped: 0 });
        let rows = list(&db).await.unwrap();
        assert_eq!(rows.len(), 2);
        let ada = rows.iter().find(|r| r["id"] == json!(A)).unwrap();
        assert_eq!(ada["message"], json!("Bookings too"));
        let what: Vec<&str> = ada["history"].as_array().unwrap().iter().map(|h| h["what"].as_str().unwrap()).collect();
        assert_eq!(what, vec!["asked", "asked_again"]);
        assert_eq!(ada["on_team"], json!(false));
        assert_eq!(kit.owner("select count(*)::int as n from public.notifications where kind = 'demo.request'", &[]).await[0]["n"], json!(4));
        // The same batch pulled again (another Mac got there first): nothing changes.
        let again = parse_item(&json!({ "id": A, "name": "Ada Lovelace", "email": "ada@example.com", "updatedAt": 1_700_000_500_000u64 })).unwrap();
        assert_eq!(store_one(&db, &again).await.unwrap(), None);

        // Approve Ada as a Member: status, who, role, the history line, the audit row, the bell read for everyone.
        assert_eq!(find(&db, A).await.unwrap(), Some(("ada@example.com".into(), "new".into())));
        assert!(record_decision(&db, A, true, Some("member"), "admin@example.test").await.unwrap());
        assert!(!record_decision(&db, A, false, None, "intake@example.test").await.unwrap(), "already handled");
        let ada = kit.owner("select status, handled_by_email, invited_role, handled_by::text as by, history from public.demo_requests where id = $1::uuid", &[json!(A)]).await;
        assert_eq!(ada[0]["status"], json!("approved"));
        assert_eq!(ada[0]["handled_by_email"], json!("admin@example.test"));
        assert_eq!(ada[0]["invited_role"], json!("member"));
        assert_eq!(ada[0]["by"], json!(admin));
        let last = ada[0]["history"].as_array().unwrap().last().unwrap().clone();
        assert_eq!((last["what"].clone(), last["by"].clone(), last["role"].clone()), (json!("approved"), json!("admin@example.test"), json!("member")));
        let audit = kit.owner("select action, actor_id::text as actor, details->>'email' as email, platform from public.audit_log where target_type = 'demo_request'", &[]).await;
        assert_eq!(audit, vec![json!({ "action": "admin.demo_approved", "actor": admin, "email": "ada@example.com", "platform": true })]);
        let unread = kit.owner("select link from public.notifications where kind = 'demo.request' and read_at is null order by link", &[]).await;
        assert_eq!(unread.iter().map(|r| r["link"].as_str().unwrap().to_string()).collect::<Vec<_>>(), vec![link_for(B), link_for(B)]);

        // Decline Grace; opening the page marks the rest read for that person only.
        assert!(record_decision(&db, B, false, Some("admin"), "intake@example.test").await.unwrap());
        let grace = kit.owner("select status, invited_role from public.demo_requests where id = $1::uuid", &[json!(B)]).await;
        assert_eq!(grace[0], json!({ "status": "declined", "invited_role": null }));
        mark_seen(&db, "admin@example.test").await.unwrap();
        assert_eq!(find(&db, "not-a-uuid").await.unwrap(), None);
    });
}

#[test]
fn another_teams_relay_and_an_unknown_team_store_nothing() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let other = FakeHttp::new(|_| Ok(HttpResponse { status: 403, headers: vec![], body: br#"{"error":"Demo requests go to another team.","intake":false,"configured":false}"#.to_vec() }));
        let t = team();
        assert_eq!(pull(&*other, &kit.db(), &t, 10).await.unwrap(), PullOutcome::OtherTeam { tag: crate::sync::crypto::team_tag("team-1"), configured: false });
        let unknown = FakeHttp::new(|_| Ok(HttpResponse { status: 404, headers: vec![], body: br#"{"error":"No such team yet"}"#.to_vec() }));
        assert_eq!(pull(&*unknown, &kit.db(), &t, 10).await.unwrap(), PullOutcome::NoTeamYet);
        let broken = FakeHttp::new(|_| Ok(HttpResponse { status: 500, headers: vec![], body: b"{}".to_vec() }));
        assert!(pull(&*broken, &kit.db(), &t, 10).await.unwrap_err().contains("500"));
        assert!(list(&kit.db()).await.unwrap().is_empty());
    });
}
