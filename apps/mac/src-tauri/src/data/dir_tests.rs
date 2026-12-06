//! Admin › Data on the app's Rust Directory (data.test.ts's cases that need the merged model): real imports through
//! the Directory's import job, re-import by row hash (added, changed, removed), re-clean, the trash and restore through
//! the Directory's delete job, erasure through the Directory's own erase plus the other layers, a backup restored whole
//! (erased people kept out) and one dataset back, and every call reachable through the app's router.

use std::fs;
use std::sync::Arc;

use serde_json::{json, Value};

use super::dir_host::DirHost;
use super::jobs::TaskHelpers;
use super::pg::{s, Pg, Row};
use super::pgdump::PgTools;
use super::rpc::{call, Caller};
use super::*;
use crate::directory::rpc_testkit::{env, Env, OWNER};
use crate::directory::types::JobCtx;

#[allow(non_snake_case)]
fn B<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

struct D {
    e: Env,
    env: Arc<DataEnv>,
    tasks: HashMap<&'static str, jobs::TaskFn>,
    dir_tasks: Vec<(String, crate::directory::types::Task)>,
}

impl D {
    fn rpc(&self, name: &str, args: Value) -> Value {
        B(call(&self.env, name, args, &Caller { role: "authenticated".into(), claims: json!({ "sub": OWNER, "role": "authenticated" }) })).unwrap_or_else(|e| panic!("{name}: {e}"))
    }
    fn job(&self, id: &str) -> Row {
        B(self.env.pg.one("select id::text, kind, status, error, result from public.directory_jobs where id = $1", vec![json!(id)])).unwrap().unwrap()
    }
    /// Runs every queued job, oldest first, with Admin › Data's task or the Directory's.
    fn drain(&self) {
        for _ in 0..20 {
            let Some(next) = B(self.env.pg.one("select id::text, kind from public.directory_jobs where status = 'queued' order by created_at limit 1", vec![])).unwrap() else { return };
            let (id, kind) = (s(&next, "id"), s(&next, "kind"));
            if let Some(t) = self.tasks.get(kind.as_str()) {
                let _ = B(t(json!({ "directory_job_id": id }), TaskHelpers::default()));
            } else {
                // Jobs other parts own (the AI clean-up, duplicate checks…) are set aside here.
                let Some(t) = self.dir_tasks.iter().find(|(k, _)| *k == kind).map(|(_, t)| t.clone()) else {
                    B(self.env.pg.exec("update public.directory_jobs set status = 'done', finished_at = now() where id = $1", vec![json!(id)])).unwrap();
                    continue;
                };
                t(&json!({ "directory_job_id": id }), &JobCtx { attempts: 1, max_attempts: 3, ..Default::default() }).unwrap();
            }
            let j = self.job(&id);
            assert_ne!(s(&j, "status"), "queued", "{kind} {id} still queued: {:?}", j.get("error"));
        }
    }
    fn run_rpc(&self, name: &str, args: Value) -> Row {
        let id = self.rpc(name, args)["job_id"].as_str().unwrap().to_string();
        self.drain();
        let j = self.job(&id);
        assert_eq!(s(&j, "status"), "done", "{name}: {:?}", j.get("error"));
        j
    }
    fn csv(&self, name: &str, lines: &[String]) -> String {
        let f = self.e.scratch.0.join(format!("{name}.csv"));
        fs::write(&f, format!("email,name,title\n{}\n", lines.join("\n"))).unwrap();
        f.to_string_lossy().to_string()
    }
    fn import(&self, name: &str, path: &str) -> String {
        let r = self.e.ok("climbos_directory_import_local", json!({ "name": name, "path": path, "mapping": { "0": "email", "1": "full_name", "2": "title" }, "source": format!("{name} source") }));
        self.drain();
        let j = self.job(r["job_id"].as_str().unwrap());
        assert_eq!(s(&j, "status"), "done", "{:?}", j.get("error"));
        r["dataset_id"].as_str().unwrap().to_string()
    }
    fn people(&self, where_: &str) -> Vec<Row> {
        self.e.q(&format!("select id, email, title, dataset_ids from $people where {where_} order by id"))
    }
    fn detail(j: &Row) -> String {
        j["result"]["detail"].as_str().unwrap_or("").to_string()
    }
}

fn open() -> Option<(D, std::sync::MutexGuard<'static, ()>)> {
    let (e, g) = env("data")?;
    e.db.pg.exec_schema(&format!("insert into public.team_members (user_id, role, added_by) values ('{OWNER}', 'owner', '{OWNER}') on conflict (user_id) do update set role = 'owner'")).unwrap();
    let mut env = DataEnv::new(Pg::new(e.db.pg.svc.clone()), Arc::new(DirHost::new(e.dir.clone(), e.scratch.0.clone())), e.scratch.0.clone());
    env.every_ms = 20;
    env.free = Arc::new(|_| 1e13);
    env.downloads_dir = Some(e.scratch.0.join("Downloads"));
    env.reveal = Arc::new(|_| {});
    env.pg_tools = Some(PgTools::new(e.db.cluster.bin.clone(), e.db.cluster.socket().to_path_buf()));
    let env = Arc::new(env);
    tauri::async_runtime::block_on(install_data_sql(&env.pg)).unwrap();
    let dir_tasks = crate::directory::jobs::tasks(&e.dir, &e.scratch.0);
    let tasks = tasks(env.clone());
    Some((D { e, env, tasks, dir_tasks }, g))
}

#[test]
fn re_import_re_clean_trash_restore_erase_and_backups_on_the_rust_directory() {
    let Some((d, _g)) = open() else { return };
        // A: 30 people (a0..a29); B: 10 of them (a0..a9) plus b0..b4.
        let a_file = d.csv("a-v1", &(0..30).map(|i| format!("a{i}@data.io,A {i},Engineer")).collect::<Vec<_>>());
        let a = d.import("Dataset A", &a_file);
        let b_file = d.csv("b-v1", &(0..10).map(|i| format!("a{i}@data.io,B {i},")).chain((0..5).map(|i| format!("b{i}@data.io,B only {i},Sales"))).collect::<Vec<_>>());
        let b = d.import("Dataset B", &b_file);
        assert_eq!(d.people("true").len(), 35);
        let imp = d.rpc("climbos_data_imports", json!({}));
        let row = imp["datasets"].as_array().unwrap().iter().find(|x| x["id"] == a.as_str()).unwrap().clone();
        assert_eq!(row["has_source_rows"], true);
        assert!(row["runs"][0]["fingerprint"].as_str().unwrap().starts_with("sha256:"), "{row}");
        let o = d.rpc("climbos_data_overview", json!({}));
        assert_eq!(o["totals"]["people"], 35);

        // Re-import: an unchanged file does nothing.
        let j = d.run_rpc("climbos_data_reimport", json!({ "dataset_id": a }));
        assert!(D::detail(&j).starts_with("No changes:"), "{}", D::detail(&j));
        // Added, changed and removed rows only, as the next version.
        let a1_id = d.people("email = 'a1@data.io'")[0]["id"].clone();
        let v2 = d.csv("a-v2", &(0..29).map(|i| format!("a{i}@data.io,A {i},{}", if i == 1 { "CTO" } else { "Engineer" })).chain(std::iter::once("a30@data.io,A 30,Engineer".to_string())).collect::<Vec<_>>());
        let j = d.run_rpc("climbos_data_reimport", json!({ "dataset_id": a, "path": v2 }));
        assert_eq!(D::detail(&j), "1 rows added, 1 changed, 1 removed (1 new people, 1 removed)", "{j:?}");
        assert!(d.people("email = 'a29@data.io'").is_empty());
        assert_eq!(d.people("email = 'a30@data.io'").len(), 1);
        let a1 = &d.people("email = 'a1@data.io'")[0];
        // The new title, normalised as an import does ("CTO" reads as Chief Technology Officer), on the same person.
        assert_eq!((a1["id"].clone(), a1["title"].clone()), (a1_id, json!("Chief Technology Officer")));
        let runs = B(d.env.pg.rows("select version, kind from public.data_import_runs where dataset_id = $1 order by version", vec![json!(a)])).unwrap();
        assert_eq!(runs.iter().map(|r| s(r, "kind")).collect::<Vec<_>>(), vec!["import", "reimport"]);

        // Re-clean from the file: everyone keeps their id.
        let before = d.people("true");
        let j = d.run_rpc("climbos_data_reclean", json!({ "dataset_id": a }));
        assert!(D::detail(&j).contains("rows cleaned again"), "{}", D::detail(&j));
        let after = d.people("true");
        assert_eq!(before.iter().map(|r| (r["id"].clone(), r["email"].clone())).collect::<Vec<_>>(), after.iter().map(|r| (r["id"].clone(), r["email"].clone())).collect::<Vec<_>>());

        // The trash: B's people only there go through the Directory's delete job; shared people stay.
        let p = d.rpc("climbos_data_delete_preview", json!({ "dataset_id": b }));
        assert_eq!((p["only_here"].clone(), p["shared"].clone()), (json!(5), json!(10)));
        let b0 = d.people("email = 'b0@data.io'")[0]["id"].clone();
        let j = d.run_rpc("climbos_data_trash_dataset", json!({ "dataset_id": b }));
        assert!(D::detail(&j).starts_with("Dataset B is in the trash for 30 days."), "{}", D::detail(&j));
        assert!(d.people("email = 'b0@data.io'").is_empty());
        assert_eq!(d.people("email = 'a0@data.io'").len(), 1);
        let trash = trash::list_trash(&*d.env.dir);
        assert_eq!(trash.len(), 1);
        let j = d.run_rpc("climbos_data_restore", json!({ "trash_id": trash[0].id }));
        assert!(D::detail(&j).starts_with("Dataset B is back: 5 people") || D::detail(&j).starts_with("Dataset B is back:"), "{}", D::detail(&j));
        assert_eq!(d.people("email = 'b0@data.io'")[0]["id"], b0);
        assert!(trash::list_trash(&*d.env.dir).is_empty());

        // A backup, then an erasure through the Directory's own erase plus the other layers, with proof counts.
        d.run_rpc("climbos_data_backup_now", json!({}));
        let total = d.people("true").len();
        let r = d.rpc("climbos_data_erase", json!({ "email": "a5@data.io", "requested_by": "Jane", "note": "Asked by email" }));
        assert_eq!(r["suppressed"], true);
        assert_eq!(r["email_masked"], "a•••@data.io");
        assert!(r["layers"]["directory"].as_i64().unwrap() >= 1, "{r}");
        assert!(r["layers"]["source_rows"].as_i64().unwrap() >= 1, "{r}");
        d.e.dir.store.settled();
        assert!(d.people("email = 'a5@data.io'").is_empty());
        // The whole Directory back to the backup: everyone back but the person erased since.
        let b0k = backups::list_backups(&d.env.data_dir, &d.env.dir.root())[0].clone();
        let id = b0k["id"].as_str().unwrap().to_string();
        // The erasure reached the backup too: its files were scrubbed and its counts taken again.
        assert_eq!(b0k["counts"]["people"].as_i64().unwrap() as usize, total - 1);
        let pv = d.rpc("climbos_data_backup_preview", json!({ "backup_id": id }));
        assert_eq!(pv["datasets_back"], json!([]));
        let j = d.run_rpc("climbos_data_backup_restore", json!({ "backup_id": id }));
        assert!(D::detail(&j).contains("Every dataset came back (2)"), "{}", D::detail(&j));
        assert!(d.people("email = 'a5@data.io'").is_empty());
        assert_eq!(d.people("true").len(), total - 1);
        // One dataset back from its source rows.
        let j = d.run_rpc("climbos_data_backup_restore", json!({ "backup_id": id, "dataset_id": b }));
        assert!(D::detail(&j).starts_with("Restored Dataset B to the snapshot of"), "{}", D::detail(&j));
        assert_eq!(d.people("email = 'b0@data.io'").len(), 1);
        // The test restore of a backup with companies and the search table counted.
        let j = d.run_rpc("climbos_data_backup_test", json!({}));
        assert!(D::detail(&j).starts_with("Test restore OK"), "{}", D::detail(&j));
        let st = d.rpc("climbos_data_storage", json!({}));
        assert!(st["layers"].as_array().unwrap().iter().any(|l| l["key"] == "sources" && l["bytes"].as_u64().unwrap() > 0));
}

#[test]
fn every_call_and_job_kind_is_registered_on_the_router_and_runner() {
    let mut r = crate::api::Router::new();
    crate::directory::routes::register(&mut r);
    routes::register(&mut r);
    let names = r.rpc_names();
    for n in rpc::NAMES {
        assert!(names.iter().any(|x| x == n), "{n} isn't routed");
    }
    let kinds = crate::api::jobs::rust_kinds();
    for k in routes::KINDS {
        assert!(kinds.iter().any(|x| x == k), "{k} isn't on the runner");
    }
    assert!(crate::api::jobs::registry().crontab.iter().any(|l| l == HOUSEKEEPING_CRON));
}

#[test]
fn directory_export_on_the_rust_directory() {
    let Some((d, _g)) = open() else { return };
    let a = d.import("Apollo US 2018", &d.csv("x-a", &(0..12).map(|i| format!("p{i}@data.io,P {i},Engineer")).collect::<Vec<_>>()));
    let b = d.import("Trello customers", &d.csv("x-b", &(0..4).map(|i| format!("p{i}@data.io,Q {i},")).chain(std::iter::once("q9@data.io,Q 9,Sales".to_string())).collect::<Vec<_>>()));
    d.rpc("climbos_data_erase", json!({ "email": "p1@data.io" }));
    d.e.dir.store.settled();
    let o = d.rpc("climbos_data_dir_export_options", json!({}));
    let rows: Vec<(String, u64)> = o["datasets"].as_array().unwrap().iter().map(|x| (x["name"].as_str().unwrap().to_string(), x["rows"].as_u64().unwrap())).collect();
    assert!(rows.iter().any(|(n, _)| n == "Apollo US 2018") && rows.iter().any(|(n, _)| n == "Trello customers"), "{rows:?}");
    let path = d.e.scratch.0.join("dir export.csv");
    let j = d.run_rpc("climbos_data_dir_export", json!({ "parts": ["people", a, b], "format": "csv", "path": path }));
    let res = &j["result"]["result"];
    let parts: Vec<(String, i64)> = res["parts"].as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap().to_string(), p["rows"].as_i64().unwrap())).collect();
    // 13 people (p0..p11, q9) less the erased one; each dataset's own rows less theirs.
    assert_eq!(parts, vec![("All people (merged)".into(), 12), ("Apollo US 2018".into(), 11), ("Trello customers".into(), 4)], "{res}");
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.starts_with("dataset,id,email,") && !text.contains("p1@data.io"), "{}", &text[..200.min(text.len())]);
}
