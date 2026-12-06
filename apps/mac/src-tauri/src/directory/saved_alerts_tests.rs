//! Saved search alerts on a scratch Directory: watching starts when the alert is turned on, an import's new matching
//! people raise one notification for the person who turned it on, Open's `newIds` shows only them, quiet when nothing
//! new matches, and a teammate's Mac that already told them keeps this one quiet.

use serde_json::{json, Value};

use super::*;
use crate::db::Role;
use crate::directory::pg::PgError;
use crate::directory::rpc_testkit::{caller, env, person, EDITOR};

fn names(e: &crate::directory::rpc_testkit::Env, b: Value) -> Vec<String> {
    let mut b = b;
    b["ws"] = json!(e.ws);
    b["parts"] = json!("page");
    let r = e.ok("climbos_directory_search", b);
    let mut n: Vec<String> = r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap().to_string()).collect();
    n.sort();
    n
}

#[test]
fn new_matching_people_after_an_import_raise_one_alert() {
    let Some((e, _g)) = env("saved-alerts") else { return };
    e.import("First", &[person("ann@a.io", json!({ "full_name": "Ann Mark", "title": "Marketing Director", "country": "US" }))]);
    // An editor saves "Marketing directors" and turns its alert on: the trigger records who gets the notification.
    let editor = caller(EDITOR);
    let id = e
        .db
        .pg
        .as_role(Role::Authenticated, &editor.claims, |tx| {
            tx.value(
                "insert into public.directory_saved_searches (workspace_id, name, filters, alert) values ($1, 'Marketing directors', '{\"person\": {\"titles\": {\"include\": [\"marketing\"]}}}', true) returning id::text as id",
                &[json!(e.ws)],
                "id",
            )
        })
        .map_err(|e: PgError| e.message)
        .unwrap();
    let id = id.as_str().unwrap().to_string();
    assert_eq!(e.pg_one("select alert_by::text as u from public.directory_saved_searches where id = $1::uuid", &[json!(id)])["u"], json!(EDITOR));
    // First look: watching starts now; Ann was already there, so nothing to report.
    let runs = check_alerts(&e.dir).unwrap();
    assert!(runs.is_empty(), "{runs:?}");

    // An import with two new marketing people and one engineer.
    e.import(
        "Second",
        &[
            person("bo@b.io", json!({ "full_name": "Bo Brand", "title": "Head of Marketing", "country": "US" })),
            person("cy@c.io", json!({ "full_name": "Cy Code", "title": "Software Engineer", "country": "US" })),
            person("di@d.io", json!({ "full_name": "Di Demand", "title": "Marketing Manager", "country": "US" })),
        ],
    );
    let runs = check_alerts(&e.dir).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!((runs[0].new, runs[0].notified), (2, true));
    let n = e.pg("select user_id::text as u, title, link from public.notifications where kind = 'saved_search'", &[]);
    assert_eq!(n.len(), 1, "{n:?}");
    assert_eq!(n[0]["u"], json!(EDITOR));
    assert_eq!(n[0]["title"], json!("2 new people match \u{201c}Marketing directors\u{201d}"));
    let link = n[0]["link"].as_str().unwrap();
    assert!(link.starts_with("/app/formkit/leads/directory?new="), "{link}");
    assert!(link.ends_with(&format!("&saved={id}")), "{link}");
    // Open shows only the new people: the saved filters plus newIds from the alert.
    let a = e.ok("climbos_directory_saved_alerts", json!({ "ws": e.ws }));
    let s = &a[&id];
    assert_eq!(s["new_count"], json!(2));
    let range = json!([s["new_from"], s["new_to"]]);
    assert_eq!(names(&e, json!({ "person": { "titles": { "include": ["marketing"] } }, "newIds": range })), vec!["Bo Brand", "Di Demand"]);
    assert_eq!(names(&e, json!({ "person": { "titles": { "include": ["marketing"] } } })), vec!["Ann Mark", "Bo Brand", "Di Demand"]);

    // Nothing new since: no run reported, no second notification, the last finding is kept for Open.
    assert!(check_alerts(&e.dir).unwrap().is_empty());
    // New people who don't match: a run with 0, quiet.
    e.import("Third", &[person("ed@e.io", json!({ "full_name": "Ed Eng", "title": "Engineer", "country": "US" }))]);
    let runs = check_alerts(&e.dir).unwrap();
    assert_eq!((runs[0].new, runs[0].notified), (0, false));
    assert_eq!(e.ok("climbos_directory_saved_alerts", json!({ "ws": e.ws }))[&id]["new_count"], json!(2));
    // A teammate's Mac already told the editor about this search: this Mac stays quiet.
    e.import("Fourth", &[person("fa@f.io", json!({ "full_name": "Fa Funnel", "title": "Marketing Lead", "country": "US" }))]);
    let runs = check_alerts(&e.dir).unwrap();
    assert_eq!((runs[0].new, runs[0].notified), (1, false));
    assert_eq!(e.pg("select 1 from public.notifications where kind = 'saved_search'", &[]).len(), 1);
    // Alerts off: nothing runs.
    e.pg("update public.directory_saved_searches set alert = false", &[]);
    assert!(check_alerts(&e.dir).unwrap().is_empty());
}

#[test]
fn titles_count_and_cap() {
    assert_eq!(alert_title(1, "X"), "1 new person matches \u{201c}X\u{201d}");
    assert_eq!(alert_title(999, "X"), "999 new people match \u{201c}X\u{201d}");
    assert_eq!(alert_title(COUNT_CAP + 1, "X"), "More than 1,000 new people match \u{201c}X\u{201d}");
}
