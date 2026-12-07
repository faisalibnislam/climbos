//! Admin › Directory's RPCs through the app's router on a temporary cluster (directory.test.ts, model.test.ts,
//! remove-empty.test.ts, import-space.test.ts and disk.test.ts, their RPC parts): datasets removed at once or queued,
//! importing a file on this computer, stopping and retrying jobs, a person and their edits, key lookups, the trust
//! ranking and Rebuild, renaming, the overview and erasing, disk space, rejected rows, the working space and choosers,
//! People Data Labs and saved database connections.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::rpc_import::{set_file_picker, set_folder_picker, set_pdl_check};
use super::rpc_testkit::{caller, env, person, Env, EDITOR, OWNER, STRANGER};

fn csv(e: &Env, name: &str, lines: &[&str]) -> String {
    let f = e.scratch.0.join(format!("{name}.csv"));
    std::fs::write(&f, lines.join("\n")).unwrap();
    f.to_string_lossy().into_owned()
}

/// climbos_directory_import_local of a small CSV (email, name): (dataset, job).
fn start_import(e: &Env, name: &str, lines: &[&str]) -> (String, String) {
    let mut all = vec!["email,name"];
    all.extend_from_slice(lines);
    let path = csv(e, name, &all);
    let r = e.ok("climbos_directory_import_local", json!({ "name": name, "path": path, "mapping": { "0": "email", "1": "full_name" } }));
    (r["dataset_id"].as_str().unwrap().to_string(), r["job_id"].as_str().unwrap().to_string())
}

/// An import that failed before adding anything, with a staging folder and a rejects file left behind.
fn failed_import(e: &Env, name: &str, days_ago: i64) -> (String, String) {
    let (ds, job) = start_import(e, name, &["x@f.io,X"]);
    e.pg("update public.directory_jobs set status = 'failed', error = 'Stopped by staff.', finished_at = now() where id = $1", &[json!(job)]);
    e.pg(
        "update public.directory_datasets set status = 'failed', error = 'Import stopped by staff.', updated_at = now() - ($2 || ' days')::interval where id = $1",
        &[json!(ds), json!(days_ago.to_string())],
    );
    let root = e.root();
    std::fs::create_dir_all(root.join("imports").join(&job)).unwrap();
    std::fs::write(root.join("imports").join(&job).join("stage-0.parquet"), "x").unwrap();
    std::fs::create_dir_all(root.join("rejects")).unwrap();
    std::fs::write(root.join("rejects").join(format!("{ds}.csv")), "x").unwrap();
    (ds, job)
}

fn exists(e: &Env, ds: &str) -> bool {
    !e.pg("select 1 from public.directory_datasets where id = $1", &[json!(ds)]).is_empty()
}

fn fails(e: &Env, name: &str, body: Value) -> (u16, String) {
    let (s, v) = e.rpc(name, body, &caller(OWNER));
    assert!(s >= 400, "{name} should fail: {v}");
    (s, v["message"].as_str().unwrap_or_default().to_string())
}

#[test]
fn datasets_imports_and_jobs() {
    let Some((e, _g)) = env("rpc-datasets") else { return };
    let full = e.import("Full", &[person("p0@full.io", json!({ "full_name": "P Zero" })), person("p1@full.io", json!({ "full_name": "P One" }))]);

    // The preview, with the up-front space check for the dialog.
    let rows: Vec<String> = (0..50).map(|i| format!("p{i}@space.io,P {i}")).collect();
    let mut lines = vec!["email,name"];
    lines.extend(rows.iter().map(String::as_str));
    let path = csv(&e, "space", &lines);
    let pv = e.ok("climbos_directory_preview", json!({ "path": path }));
    assert_eq!(pv["headers"], json!(["email", "name"]));
    assert_eq!(pv["space"]["rows"], json!(50));
    assert_eq!(pv["space"]["huge"], json!(false));
    assert!(pv["space"]["message"].as_str().unwrap().starts_with("About "), "{}", pv["space"]);

    // Refused: bad mappings, no name, a missing file, and anyone off the staff team.
    let (_, m) = fails(&e, "climbos_directory_import_local", json!({ "name": "x", "path": path, "mapping": { "0": "full_name" } }));
    assert!(m.contains("Email or LinkedIn"), "{m}");
    assert_eq!(fails(&e, "climbos_directory_import_local", json!({ "name": "x", "path": path, "mapping": { "a": "email" } })).1, "The column mapping is not valid.");
    assert_eq!(fails(&e, "climbos_directory_import_local", json!({ "name": "x", "path": path, "mapping": { "0": "email", "1": "email" } })).1, "Each field can be used for one column only.");
    assert_eq!(fails(&e, "climbos_directory_import_local", json!({ "path": path, "mapping": { "0": "email" } })).1, "Give the dataset a name.");
    assert_eq!(fails(&e, "climbos_directory_import_local", json!({ "name": "x", "path": "relative.csv", "mapping": { "0": "email" } })).1, "Give the file's full path, starting with / or ~/.");
    assert_eq!(fails(&e, "climbos_directory_preview", json!({ "path": "/nowhere/at/all.csv" })).1, "There's no file at that path.");
    let (s, v) = e.rpc("climbos_directory_preview", json!({ "path": path }), &caller(STRANGER));
    assert_eq!(s, 403);
    assert!(v["message"].as_str().unwrap().contains("staff"), "{v}");

    // An import queued as a job with its dataset, audited and dispatched.
    let (ds, job) = start_import(&e, "Queued", &["q@q.io,Q"]);
    let j = e.pg_one("select kind, status, payload, progress from public.directory_jobs where id = $1", &[json!(job)]);
    assert_eq!((j["kind"].as_str(), j["status"].as_str()), (Some("directory_import"), Some("queued")));
    assert_eq!(j["payload"]["format"], json!("csv"));
    assert!(j["progress"]["detail"].as_str().unwrap().ends_with("Queued.csv on this computer"));
    assert_eq!(e.pg_one("select status from public.directory_datasets where id = $1", &[json!(ds)])["status"], json!("importing"));
    let listed = e.ok("climbos_directory_jobs", json!({}));
    assert!(listed.as_array().unwrap().iter().any(|x| x["id"] == json!(job)));
    // A dataset that's importing can't be deleted; stopping one that added nothing removes it.
    assert_eq!(fails(&e, "admin_directory_delete_dataset", json!({ "dataset_in": ds })).1, "This dataset is importing. Stop the import first.");
    e.ok("admin_directory_stop_job", json!({ "job_in": job }));
    assert!(!exists(&e, &ds));

    // Delete removes a failed import at once, with its temporary files, and audits it.
    let (f1, j1) = failed_import(&e, "Failed one", 0);
    let r = e.ok("admin_directory_delete_dataset", json!({ "dataset_in": f1 }));
    assert_eq!(r, json!({ "file_path": null, "people_removed": 0, "people_kept": 0, "job_id": null, "queued": false, "removed": true }));
    assert!(!exists(&e, &f1));
    assert!(!e.root().join("imports").join(&j1).exists());
    assert!(!e.root().join("rejects").join(format!("{f1}.csv")).exists());
    let audit = e.pg_one("select details from public.audit_log where target_id = $1 and action = 'admin.directory_dataset_deleted'", &[json!(f1)]);
    assert_eq!((audit["details"]["at_once"].clone(), audit["details"]["reason"].clone()), (json!(true), json!("delete")));
    // A delete stuck in the queue behind a long job finishes at once.
    let (stuck, _) = failed_import(&e, "Stuck", 0);
    e.pg("insert into public.directory_jobs (kind, dataset_id, payload, progress) values ('directory_delete', $1, '{}'::jsonb, '{}'::jsonb)", &[json!(stuck)]);
    assert_eq!(e.ok("admin_directory_delete_dataset", json!({ "dataset_in": stuck }))["removed"], json!(true));
    assert!(!exists(&e, &stuck));
    // A dataset with people goes through the delete job; asking again gives the same job.
    let r = e.ok("admin_directory_delete_dataset", json!({ "dataset_in": full }));
    assert_eq!(r["queued"], json!(true));
    assert!(r.get("removed").is_none());
    assert_eq!(e.ok("admin_directory_delete_dataset", json!({ "dataset_in": full }))["job_id"], r["job_id"]);
    e.pg("delete from public.directory_jobs where id = $1", &[r["job_id"].clone()]);
    assert_eq!(fails(&e, "admin_directory_delete_dataset", json!({ "dataset_in": "nope" })), (404, "Dataset not found.".to_string()));
    // Several at once: empty ones go, ones with people are queued, unknown ones are skipped with why.
    let (f2, _) = failed_import(&e, "Bulk empty", 0);
    let gone = "00000000-0000-4000-8000-000000000000";
    let r = e.ok("climbos_directory_delete_datasets", json!({ "ids": [f2, full, gone, "junk"] }));
    assert_eq!(r, json!({ "removed": 1, "queued": 1, "skipped": [{ "id": gone, "why": "Dataset not found." }] }));
    e.pg("delete from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete'", &[json!(full)]);
    assert_eq!(fails(&e, "climbos_directory_delete_datasets", json!({ "ids": [] })).1, "Choose at least one dataset.");
    // Remove failed imports takes every failed import with nothing in the Directory, and nothing else.
    let (a, _) = failed_import(&e, "Failed A", 0);
    let (b, _) = failed_import(&e, "Failed B", 0);
    let r = e.ok("climbos_directory_remove_failed_imports", json!({}));
    let mut names: Vec<String> = r["names"].as_array().unwrap().iter().map(|n| n.as_str().unwrap().to_string()).collect();
    names.sort();
    assert_eq!((names, r["removed"].clone()), (vec!["Failed A".to_string(), "Failed B".to_string()], json!(2)));
    assert!(!exists(&e, &a) && !exists(&e, &b) && exists(&e, &full));
    // Housekeeping removes failed imports a week after they failed, not before.
    let (old, _) = failed_import(&e, "Old failure", 8);
    let (fresh, _) = failed_import(&e, "Fresh failure", 1);
    let before = e.pg_one("select (now() - interval '7 days')::text as t", &[])["t"].as_str().unwrap().to_string();
    let deps = super::remove_empty::RemoveDeps { pg: &e.dir.pg, store: &e.dir.store, working_space: Some(&e.dir.working_space) };
    let removed = super::remove_empty::remove_failed_imports(&deps, None, super::remove_empty::Reason::Housekeeping, Some(&before)).unwrap();
    assert_eq!(removed, vec!["Old failure".to_string()]);
    assert!(!exists(&e, &old) && exists(&e, &fresh));
    // Only the staff's Owners and Admins can remove.
    for who in [EDITOR, STRANGER] {
        assert!(e.rpc("climbos_directory_remove_failed_imports", json!({}), &caller(who)).0 >= 400);
        assert!(e.rpc("climbos_directory_delete_datasets", json!({ "ids": [full] }), &caller(who)).0 >= 400);
    }

    // Retry for a failed job: queued again with fresh attempts and the checkpoint dropped.
    let (rds, rjob) = start_import(&e, "Retry me", &["r@r.io,R"]);
    e.pg("update public.directory_jobs set status = 'failed', attempts = 3, error = 'disk hiccup', progress = '{\"checkpoint\": {\"rows\": 1}}'::jsonb where id = $1", &[json!(rjob)]);
    e.pg("update public.directory_datasets set status = 'failed' where id = $1", &[json!(rds)]);
    assert_eq!(e.ok("climbos_directory_retry_job", json!({ "job_in": rjob })), json!({ "job_id": rjob, "queued": true }));
    let j = e.pg_one("select status, attempts, error, progress from public.directory_jobs where id = $1", &[json!(rjob)]);
    assert_eq!((j["status"].clone(), j["attempts"].clone(), j["error"].clone()), (json!("queued"), json!(0), Value::Null));
    assert_eq!(j["progress"], json!({ "stage": "Waiting to start", "detail": "Retrying" }));
    assert_eq!(e.pg_one("select status from public.directory_datasets where id = $1", &[json!(rds)])["status"], json!("importing"));
    assert_eq!(fails(&e, "climbos_directory_retry_job", json!({ "job_in": rjob })).1, "Only a failed job can be retried.");
    assert_eq!(fails(&e, "climbos_directory_retry_job", json!({ "job_in": gone })), (404, "Job not found.".to_string()));
}

#[test]
fn people_trust_rebuild_and_renaming() {
    let Some((e, _g)) = env("rpc-people") else { return };
    let ds_a = e.import(
        "Rules A",
        &[person(
            "max@rules.com",
            json!({ "full_name": "Max Rule", "title": "Chief Executive Officer", "company_name": "Rules Inc", "company_domain": "rules.com", "website": "rules.com", "phone": "+15128675309", "country": "US" }),
        )],
    );
    e.import("Rules B", &[person("max@rules.com", json!({ "full_name": "Max Rule", "title": "Chief Technology Officer", "country": "US" })), person("ann@other.com", json!({ "full_name": "Ann Other", "country": "US" }))]);
    let max = e.id_of("max@rules.com");

    // The overview: the SQL function's shape plus the Mac's merged companies, totals and sizes from the files.
    let o = e.ok("admin_directory_overview", json!({}));
    assert!(o.get("companies").is_some());
    assert_eq!(o["totals"]["people"], json!(2));
    let mut keys: Vec<&String> = o["size_bytes"].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, vec!["database", "people_indexes", "people_table", "total"]);
    assert!(o["datasets"].as_array().unwrap().iter().all(|d| d["source_rows_kept"] == json!(true)));

    // A person, with where each field came from.
    let p = e.ok("climbos_directory_person", json!({ "id": max }));
    assert_eq!(p["sources"]["company_name"]["label"], json!("Rules A"));
    assert_eq!(fails(&e, "climbos_directory_person", json!({ "id": "x" })).1, "Choose a person.");
    assert_eq!(fails(&e, "climbos_directory_person", json!({ "id": 999_999 })), (404, "That person isn't in the directory.".to_string()));

    // Edits: cleared, normalised like an import, refused when invalid; notes don't change fields.
    let r = e.ok("climbos_directory_edit", json!({ "id": max, "field": "phone", "value": "" }));
    assert!(r["change_id"].is_string());
    assert_eq!(r["person"]["phone"], Value::Null);
    let p = e.ok("climbos_directory_person", json!({ "id": max }));
    assert!(p["history"].as_array().unwrap().iter().any(|h| h["field"] == json!("phone") && h["source"] == json!("edit")));
    assert_eq!(e.ok("climbos_directory_edit", json!({ "id": max, "field": "phone", "value": "(512) 867-5309" }))["person"]["phone"], json!("+15128675309"));
    assert_eq!(e.ok("climbos_directory_edit", json!({ "id": max, "field": "linkedin_url", "value": "linkedin.com/in/Max-Rule" }))["person"]["linkedin_url"], json!("https://www.linkedin.com/in/max-rule"));
    assert_eq!(fails(&e, "climbos_directory_edit", json!({ "id": max, "field": "email", "value": "not an email" })).1, "That value isn't valid for this field.");
    assert_eq!(fails(&e, "climbos_directory_edit", json!({ "id": max, "field": "email", "value": " " })).1, "A person keeps an email address; erase them instead.");
    assert_eq!(fails(&e, "climbos_directory_edit", json!({ "id": max, "field": "nope", "value": "x" })).1, "That field can't be edited.");
    assert_eq!(fails(&e, "climbos_directory_edit", json!({ "id": max, "kind": "note", "value": "  " })).1, "Write a note.");
    assert_eq!(fails(&e, "climbos_directory_edit", json!({ "id": 999_999, "field": "title", "value": "x" })).0, 404);
    let note = e.ok("climbos_directory_edit", json!({ "id": max, "kind": "note", "value": "Asked to be removed" }));
    assert_eq!(e.pg_one("select kind, field, value from public.directory_changes where id = $1", &[note["change_id"].clone()])["kind"], json!("note"));
    assert_eq!(e.ok("climbos_directory_edit", json!({ "id": max, "field": "title", "value": "Head of Data" }))["person"]["title"], json!("Head of Data"));

    // Lookups, normalised as the index keys are.
    let look = e.ok("climbos_directory_lookup", json!({ "keys": { "email": ["MAX@rules.com", "nobody@nowhere.com"], "domain": ["https://www.rules.com/about"] } }));
    assert_eq!(look["results"]["email"]["MAX@rules.com"], json!([max]));
    assert_eq!(look["results"]["email"]["nobody@nowhere.com"], json!([]));
    assert_eq!(look["results"]["domain"]["https://www.rules.com/about"], json!([max]));
    assert_eq!(look["ready"], json!(true));

    // The merged company.
    let co = e.ok("climbos_directory_company", json!({ "key": "d:rules.com" }));
    assert_eq!((co["key"].clone(), co["fields"].as_array().unwrap().len()), (json!("d:rules.com"), 12));
    assert!(co["history"].is_array());
    assert_eq!(fails(&e, "climbos_directory_company", json!({ "key": "d:nowhere.com" })), (404, "That company isn't in the directory.".to_string()));
    assert_eq!(fails(&e, "climbos_directory_company", json!({})).1, "Choose a company.");

    // Trust: saved without a rebuild, a rebuild said to be due, and one rebuild job however often it's asked for.
    let rebuilds = || e.pg_one("select count(*)::int as n from public.directory_jobs where kind = 'directory_rebuild'", &[])["n"].as_i64().unwrap();
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!(t["defaults"]["edit"], json!(90));
    assert_eq!(t["rebuild_job"], Value::Null);
    assert!(t["sources"].as_array().unwrap().iter().any(|s| s["source"] == json!(format!("ds:{ds_a}")) && s["label"] == json!("Rules A") && s["trust"] == json!(50)));
    assert_eq!(e.ok("climbos_directory_save_trust", json!({ "trust": { "web_search": 12 }, "rebuild": false })), json!({ "job_id": null, "saved": 1 }));
    assert_eq!(rebuilds(), 0);
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!(t["saved"]["web_search"], json!(12));
    assert_eq!(t["sources"].as_array().unwrap().iter().find(|s| s["source"] == json!("web_search")).unwrap()["trust"], json!(12));
    assert_eq!(fails(&e, "climbos_directory_save_trust", json!({ "trust": { "Bad Key": 5, "web_search": 1000 } })).1, "Give each source a trust from 0 to 999.");
    let r = e.ok("climbos_directory_rebuild", json!({}));
    let job = r["job_id"].as_str().unwrap().to_string();
    assert_eq!(e.ok("climbos_directory_rebuild", json!({})), json!({ "job_id": job, "already": true, "note": "A rebuild is already waiting or running; it uses the current ranking." }));
    assert_eq!(e.ok("climbos_directory_trust", json!({}))["rebuild_job"], json!(job));
    let r = e.ok("climbos_directory_save_trust", json!({ "trust": { format!("ds:{ds_a}"): 95 } }));
    assert_eq!(r["job_id"], json!(job));
    assert_eq!(rebuilds(), 1);
    assert_eq!(e.pg("select 1 from public.audit_log where action = 'admin.directory_rebuild_started'", &[]).len(), 1);
    assert!(e.rpc("climbos_directory_rebuild", json!({}), &caller(EDITOR)).0 >= 400);

    // Renaming: by id, refusing empty and taken names; the new name shows in the ranking and a person's sources.
    let r = e.ok("climbos_directory_rename_dataset", json!({ "dataset_id": ds_a, "name": "  Apollo US   personal 2018 " }));
    assert_eq!(r, json!({ "id": ds_a, "name": "Apollo US personal 2018", "changed": true }));
    assert_eq!(e.ok("climbos_directory_rename_dataset", json!({ "dataset_id": ds_a, "name": "Apollo US personal 2018" }))["changed"], json!(false));
    assert_eq!(fails(&e, "climbos_directory_rename_dataset", json!({ "dataset_id": ds_a, "name": "   " })).1, "Give the dataset a name.");
    assert_eq!(fails(&e, "climbos_directory_rename_dataset", json!({ "dataset_id": ds_a, "name": "rules b" })), (409, "Another dataset already has that name.".to_string()));
    assert_eq!(fails(&e, "climbos_directory_rename_dataset", json!({ "dataset_id": "00000000-0000-4000-8000-000000000000", "name": "Nope" })), (404, "Dataset not found.".to_string()));
    assert_eq!(fails(&e, "climbos_directory_rename_dataset", json!({ "dataset_id": ds_a, "name": "x".repeat(121) })).1, "Keep the name to 120 characters.");
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!(t["sources"].as_array().unwrap().iter().find(|s| s["source"] == json!(format!("ds:{ds_a}"))).unwrap()["label"], json!("Apollo US personal 2018"));
    let a = e.pg_one("select actor_id::text, details from public.audit_log where action = 'admin.directory_dataset_renamed' order by created_at desc limit 1", &[]);
    assert_eq!((a["actor_id"].clone(), a["details"]["from"].clone()), (json!(OWNER), json!("Rules A")));

    // A Possible LinkedIn decision: the workspace checks, then the person and the suggestion (linkedin_review.rs).
    let decide = |body: Value, who: &str| e.rpc("climbos_directory_linkedin_decide", body, &caller(who));
    let (s, v) = decide(json!({ "ws": "nope", "id": max, "url": "x", "decision": "accept" }), OWNER);
    assert_eq!((s, v["message"].clone()), (403, json!("Workspace not found.")));
    let (s, v) = decide(json!({ "ws": e.ws, "id": max, "url": "x", "decision": "accept" }), STRANGER);
    assert_eq!((s, v["message"].clone()), (403, json!("Workspace not found.")));
    let (s, v) = decide(json!({ "ws": e.ws, "id": max, "url": "x", "decision": "maybe" }), OWNER);
    assert_eq!((s, v["message"].clone()), (400, json!("Accept or reject the LinkedIn profile.")));
    let (s, v) = decide(json!({ "ws": e.ws, "id": 999_999, "url": "x", "decision": "reject" }), OWNER);
    assert_eq!((s, v["message"].clone()), (404, json!("That person isn't in the Directory any more.")));
    let (s, v) = decide(json!({ "ws": e.ws, "id": max, "url": "linkedin.com/in/nobody", "decision": "reject" }), OWNER);
    assert_eq!((s, v["message"].clone()), (409, json!("That possible LinkedIn profile was already decided. Reopen the person to see it.")));

    // Erasing: suppressed platform-wide and gone from the files.
    assert_eq!(e.ok("admin_directory_erase", json!({ "email_in": "Ann@Other.com" })), json!({ "removed": 1, "suppressed": true }));
    e.dir.store.settled();
    assert!(e.q("select id from $people where email = 'ann@other.com'").is_empty());
}

#[test]
fn disk_rejects_working_space_choosers_pdl_and_databases() {
    let Some((e, _g)) = env("rpc-disk") else { return };
    let ds = e.import("Disk", &[person("d@disk.io", json!({ "full_name": "Dee Disk" }))]);

    // Disk space, measured from the files, with each dataset's share.
    let r = e.ok("climbos_directory_disk", json!({ "refresh": true }));
    assert!(r["total"].as_i64().unwrap() > 0);
    assert_eq!(r["datasets"][0]["id"], json!(ds));
    assert_eq!(r["datasets"][0]["bytes"], r["total"]);
    assert_eq!(r["last_job"], Value::Null);
    let mut cats: Vec<&String> = r["categories"].as_object().unwrap().keys().collect();
    cats.sort();
    assert_eq!(cats, vec!["cleanup", "companies", "leftovers", "other", "people", "rejects", "search"]);
    assert_eq!(e.ok("climbos_directory_disk", json!({}))["measured_at"], r["measured_at"]);

    // Rejected rows: shown in Finder from the import's job alone, then removed.
    let shown: Arc<Mutex<Vec<String>>> = Arc::default();
    let s2 = shown.clone();
    super::rpc_admin::set_reveal(Some(Arc::new(move |p| s2.lock().unwrap().push(p.to_string_lossy().into_owned()))));
    let job = e.pg_one("insert into public.directory_jobs (kind, dataset_id, status, payload, progress) values ('directory_import', $1, 'done', '{}'::jsonb, '{}'::jsonb) returning id::text", &[json!(ds)])["id"].as_str().unwrap().to_string();
    let file = e.root().join("rejects").join(format!("{ds}.csv"));
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "email,reason\nnot-an-email,Not a valid email\n").unwrap();
    assert_eq!(e.ok("climbos_directory_reveal_rejects", json!({ "job_id": job })), json!({ "shown": true }));
    assert_eq!(*shown.lock().unwrap(), vec![file.to_string_lossy().into_owned()]);
    assert_eq!(fails(&e, "climbos_directory_reveal_rejects", json!({ "job_id": "00000000-0000-4000-8000-000000000000" })), (404, "That import wasn't found.".to_string()));
    assert_eq!(fails(&e, "climbos_directory_reveal_rejects", json!({ "job_id": "../../etc/passwd" })).1, "That import wasn't found.");
    let r = e.ok("climbos_directory_remove_rejects", json!({ "dataset_id": ds }));
    assert_eq!(r, json!({ "removed": true, "bytes": 44 }));
    assert!(!file.exists());
    assert_eq!(e.ok("climbos_directory_remove_rejects", json!({ "dataset_id": ds })), json!({ "removed": false, "bytes": 0 }));
    assert_eq!(fails(&e, "climbos_directory_reveal_rejects", json!({ "job_id": job })).1, "The rejected rows file is gone (it's removed with its dataset).");
    assert_eq!(fails(&e, "climbos_directory_remove_rejects", json!({ "dataset_id": "nope" })).1, "Dataset not found.");
    assert_eq!(shown.lock().unwrap().len(), 1);
    super::rpc_admin::set_reveal(None);

    // The working space: chosen with the folder chooser, refused when it can't be used, reset.
    let picked = e.scratch.0.join("picked");
    std::fs::create_dir_all(&picked).unwrap();
    let p2 = picked.to_string_lossy().into_owned();
    set_folder_picker(Some(Arc::new(move || Ok(Some(p2.clone())))));
    let v = e.ok("climbos_directory_set_working_space", json!({ "pick": true }));
    assert_eq!((v["path"].clone(), v["available"].clone(), v["mac_path"].clone()), (json!(picked.to_string_lossy()), json!(true), json!(e.root().to_string_lossy())));
    assert!(v["free"].as_f64().unwrap() > 0.0);
    assert_eq!(e.ok("climbos_directory_working_space", json!({}))["path"], v["path"]);
    let (_, m) = fails(&e, "climbos_directory_set_working_space", json!({ "path": e.scratch.0.join("nowhere").to_string_lossy() }));
    assert!(m.contains("isn't there"), "{m}");
    assert_eq!(e.ok("climbos_directory_set_working_space", json!({ "reset": true }))["path"], Value::Null);
    assert_eq!(fails(&e, "climbos_directory_set_working_space", json!({})).1, "Choose a folder.");
    set_folder_picker(Some(Arc::new(|| Ok(None))));
    assert_eq!(e.ok("climbos_directory_set_working_space", json!({ "pick": true }))["path"], Value::Null);
    set_folder_picker(None);
    // Without the app's window there's no chooser to show.
    assert_eq!(fails(&e, "climbos_directory_set_working_space", json!({ "pick": true })).1, "Type or paste the folder's path instead.");
    assert_eq!(fails(&e, "climbos_directory_pick_file", json!({})).1, "Type or paste the file's path instead.");
    set_file_picker(Some(Arc::new(|| Ok(Some("/tmp/people.csv".into())))));
    assert_eq!(e.ok("climbos_directory_pick_file", json!({})), json!({ "path": "/tmp/people.csv" }));
    set_file_picker(None);

    // People Data Labs: the link checked first, then a company import job (one at a time).
    set_pdl_check(Some(Arc::new(|url| if url.contains("expired") { Err("The link answered 403. Links from People Data Labs expire: get a new one from their form.".into()) } else { Ok(json!({ "bytes": 7_000_000_000i64, "filename": "companies.zip", "resumable": true })) })));
    let c = e.ok("climbos_directory_pdl_check", json!({ "url": "https://files.example.com/companies.zip?token=x" }));
    assert_eq!(c["filename"], json!("companies.zip"));
    assert!(c["licence"].as_str().unwrap().starts_with("CC BY 4.0"));
    assert!(fails(&e, "climbos_directory_pdl_check", json!({ "url": "https://files.example.com/expired" })).1.starts_with("The link answered 403."));
    assert_eq!(fails(&e, "climbos_directory_pdl_check", json!({})).1, "Paste the download link People Data Labs gave you.");
    set_pdl_check(None);
    assert_eq!(fails(&e, "climbos_directory_pdl_check", json!({ "url": "http://files.example.com/x.zip" })).1, "Paste the https download link People Data Labs gave you.");
    assert!(fails(&e, "climbos_directory_pdl_check", json!({ "url": "https://localhost/x.zip" })).1.contains("Internal hostname blocked"));
    let r = e.ok("climbos_directory_pdl_import", json!({ "url": "https://files.example.com/dl/companies.zip?token=secret", "bytes": 7_000_000_000i64 }));
    let j = e.pg_one("select kind, payload, progress from public.directory_jobs where id = $1", &[r["job_id"].clone()]);
    assert_eq!(j["kind"], json!("directory_company_import"));
    assert_eq!(j["progress"]["detail"], json!("7.0 GB to download"));
    let d = e.pg_one("select name, filename, file_bytes from public.directory_datasets where id = $1", &[r["dataset_id"].clone()]);
    assert_eq!((d["name"].clone(), d["filename"].clone(), d["file_bytes"].clone()), (json!("People Data Labs companies"), json!("companies.zip"), json!(7_000_000_000i64)));
    let audit = e.pg_one("select details from public.audit_log where action = 'admin.directory_import_started' and target_id = $1", &[r["dataset_id"].clone()]);
    assert_eq!(audit["details"]["host"], json!("files.example.com"));
    assert_eq!(fails(&e, "climbos_directory_pdl_import", json!({ "url": "https://files.example.com/again.zip" })), (409, "A company dataset is already being imported. Wait for it to finish.".to_string()));

    // Saved database connections: none yet; a connection that can't be reached says why and isn't saved.
    assert_eq!(e.ok("climbos_directory_db_connections", json!({})), json!([]));
    assert_eq!(fails(&e, "climbos_directory_db_connect", json!({ "engine": "postgres", "host": "127.0.0.1", "port": 1, "database": "x", "user": "u" })).1, "Enter the password.");
    let (s, m) = fails(&e, "climbos_directory_db_connect", json!({ "engine": "postgres", "host": "127.0.0.1", "port": 1, "database": "x", "user": "u", "password": "pw", "ssl": "off" }));
    assert_eq!(s, 400);
    assert!(!m.is_empty());
    assert_eq!(e.ok("climbos_directory_db_connections", json!({})), json!([]));
    assert_eq!(fails(&e, "climbos_directory_preview", json!({ "connection_id": "gone" })).1, "That connection isn't saved on this Mac any more. Connect again.");
    assert_eq!(e.ok("climbos_directory_db_forget", json!({ "connection_id": "gone" })), json!({ "ok": true }));
    assert_eq!(e.rpc("climbos_directory_db_connections", json!({}), &caller(STRANGER)).0, 403);
}

#[test]
fn data_as_of_dates_age_people_and_filter_find() {
    let Some((e, _g)) = env("data-age") else { return };
    let old = e.import("Apollo 2018", &[person("ann@old.io", json!({ "full_name": "Ann Old", "country": "US" })), person("cy@both.io", json!({ "full_name": "Cy Both", "country": "US" }))]);
    let new = e.import("Fresh list", &[person("bo@new.io", json!({ "full_name": "Bo New", "country": "US" })), person("cy@both.io", json!({ "full_name": "Cy Both", "country": "US" }))]);
    // Staff only, a real day, never in the future; cleared with null.
    assert!(e.rpc("climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2018-03-01" }), &caller(EDITOR)).0 >= 400);
    assert_eq!(fails(&e, "climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2999-01-01" })).1, "The data can't be from the future.");
    assert_eq!(fails(&e, "climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "March 2018" })).1, "Give the date as a day, month and year.");
    assert_eq!(fails(&e, "climbos_directory_dataset_as_of", json!({ "dataset_id": "00000000-0000-4000-8000-000000000000", "as_of": "2018-03-01" })).0, 404);
    let r = e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2018-03-01" }));
    assert_eq!((r["as_of"].clone(), r["changed"].clone()), (json!("2018-03-01"), json!(true)));
    assert_eq!(e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2018-03-01" }))["changed"], json!(false));
    assert_eq!(e.pg("select 1 from public.audit_log where action = 'admin.directory_dataset_as_of'", &[]).len(), 1);
    // The overview lists it beside the dataset.
    let o = e.ok("admin_directory_overview", json!({}));
    let ds = o["datasets"].as_array().unwrap().iter().find(|d| d["id"] == json!(old)).unwrap();
    assert_eq!(ds["data_as_of"], json!("2018-03-01"));
    let names = |b: Value| -> Vec<String> {
        let mut b = b;
        b["ws"] = json!(e.ws);
        b["parts"] = json!("page");
        let r = e.ok("climbos_directory_search", b);
        let mut n: Vec<String> = r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap().to_string()).collect();
        n.sort();
        n
    };
    // Data newer than 2020: people only in the 2018 dataset drop out; someone in both stays (the fresh list counts as its import day).
    assert_eq!(names(json!({ "person": { "dataNewerThan": "2020-01-01" } })), vec!["Bo New", "Cy Both"]);
    assert_eq!(names(json!({ "person": { "dataNewerThan": "2017-01-01" } })), vec!["Ann Old", "Bo New", "Cy Both"]);
    // A smuggled list is replaced by the real one.
    assert_eq!(names(json!({ "person": { "dataNewerThan": "2020-01-01" }, "_fresh_datasets": [old] })), vec!["Bo New", "Cy Both"]);
    // The person sheet says how old each person's data is: the newest dataset they're in.
    let ann = e.id_of("ann@old.io");
    let cy = e.id_of("cy@both.io");
    let r = e.ok("climbos_directory_search", json!({ "ws": e.ws, "ids": [ann, cy], "limit": 2, "parts": "page" }));
    let age = |id: i64| r["people"].as_array().unwrap().iter().find(|p| p["id"] == json!(id)).unwrap()["data_age"].clone();
    assert_eq!(age(ann), json!({ "day": "2018-03-01", "dataset": "Apollo 2018", "set": true }));
    assert_eq!(age(cy)["dataset"], json!("Fresh list"));
    assert_eq!(age(cy)["set"], json!(false));
    // Changing a date applies to the next search at once (no rebuild): the 2018 set moved to 2021.
    e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2021-06-01" }));
    assert_eq!(names(json!({ "person": { "dataNewerThan": "2020-01-01" } })), vec!["Ann Old", "Bo New", "Cy Both"]);
    let _ = new;
}

#[test]
fn data_as_of_days_age_trust_at_the_next_rebuild() {
    use super::merged::{today_day, RebuildOptions};
    let Some((e, _g)) = env("trust-age") else { return };
    // The 2024 list first, the 2018 file after: without ages the later import's title wins.
    let new = e.import("Fresh 2024", &[person("cy@both.io", json!({ "full_name": "Cy Both", "title": "VP Sales", "country": "US" }))]);
    let old = e.import("Apollo 2018", &[person("cy@both.io", json!({ "full_name": "Cy Both", "title": "Sales Manager", "country": "US" }))]);
    let title = || e.q("select title from $people where email = 'cy@both.io'")[0]["title"].clone();
    assert_eq!(title(), json!("Sales Manager"));
    let quick = RebuildOptions { on_progress: &|_, _, _| {}, should_stop: None, every: None, full: false };
    e.dir.model.rebuild(&quick).unwrap();
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!(t["pending"]["trust_changed"], json!(false));
    assert_eq!(t["age_day"], json!(today_day()));
    // No "Data as of" day: the import day doesn't count, so the dataset keeps its trust and its date is unknown.
    let src = |t: &Value, id: &str| t["sources"].as_array().unwrap().iter().find(|s| s["source"] == json!(format!("ds:{id}"))).unwrap().clone();
    let o = src(&t, &old);
    assert_eq!((o["trust"].clone(), o["effective"].clone(), o["date_known"].clone(), o["day"].clone(), o["age_years"].clone()), (json!(50), json!(50), json!(false), Value::Null, Value::Null));
    // Dating the files says a rebuild is due; nothing re-ranks until then.
    assert_eq!(e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": new, "as_of": "2024-06-01" }))["rebuild_due"], json!(true));
    e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": old, "as_of": "2018-06-01" }));
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!((t["pending"]["trust_changed"].clone(), t["pending"]["as_of_changed"].clone()), (json!(true), json!(true)));
    let (o, n) = (src(&t, &old), src(&t, &new));
    assert_eq!((o["trust"].clone(), o["day"].clone(), o["date_known"].clone()), (json!(50), json!("2018-06-01"), json!(true)));
    assert!(o["effective"].as_f64().unwrap() < n["effective"].as_f64().unwrap() && n["effective"].as_f64().unwrap() < 50.0, "{o} {n}");
    assert!(o["age_years"].as_f64().unwrap() > 8.0);
    assert_eq!(title(), json!("Sales Manager"));
    // The rebuild applies it: the 2024 title wins, and nothing is due any more.
    e.dir.model.rebuild(&quick).unwrap();
    assert_eq!(title(), json!("VP Sales"));
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!((t["pending"]["trust_changed"].clone(), t["pending"]["as_of_changed"].clone()), (json!(false), json!(false)));
    // A much more trusted old file still wins after the next rebuild (400 in 2018 is about 55 now).
    e.ok("climbos_directory_save_trust", json!({ "trust": { format!("ds:{old}"): 400 }, "rebuild": false }));
    let t = e.ok("climbos_directory_trust", json!({}));
    assert_eq!((t["pending"]["trust_changed"].clone(), t["pending"]["as_of_changed"].clone()), (json!(true), json!(false)));
    e.dir.model.rebuild(&quick).unwrap();
    assert_eq!(title(), json!("Sales Manager"));
    // Clearing a day: the dataset keeps its trust again (date unknown), still a change to rebuild.
    assert_eq!(e.ok("climbos_directory_dataset_as_of", json!({ "dataset_id": new, "as_of": null }))["rebuild_due"], json!(true));
    let n = src(&e.ok("climbos_directory_trust", json!({})), &new);
    assert_eq!((n["effective"].clone(), n["date_known"].clone()), (json!(50), json!(false)));
}
