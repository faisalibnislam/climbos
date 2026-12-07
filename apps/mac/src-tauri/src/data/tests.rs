//! Admin › Data end to end on a temporary PostgreSQL 19 cluster (every migration) and the Rust Directory store
//! (data.test.ts and backups.test.ts, the cases that don't need the merged model yet): permissions, the job runner's
//! progress, stops and pauses, retention, the trash's 30 days and trashInUse, licences, suppressions, exports, storage
//! and compaction, housekeeping, backups (incremental, checksummed, pg_dump, where they go, the floor), the weekly test
//! restore (with pg_restore into a scratch database) and erasure across layers.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use climbos_directory::local::{store::people_columns, Boost, DirectoryStore, Duck as LocalDuck, DuckOptions};
use serde_json::{json, Value};

use super::jobs::{Fail, TaskHelpers};
use super::pg::{s, Pg, Row};
use super::pgdump::PgTools;
use super::rpc::{call, Caller};
use super::store_host::StoreHost;
use super::util::{iso, now_ms};
use super::*;
use crate::db::testing::TempCluster;

pub(super) struct T {
    pub(super) _c: TempCluster,
    pub(super) tmp: tempfile::TempDir,
    pub(super) env: Arc<DataEnv>,
    pub(super) tasks: HashMap<&'static str, jobs::TaskFn>,
    pub(super) owner: String,
    pub(super) admin: String,
    pub(super) member: String,
    pub(super) data: PathBuf,
    pub(super) store: Arc<DirectoryStore>,
    pub(super) socket: PathBuf,
    pub(super) notified: Arc<std::sync::Mutex<Vec<String>>>,
}

const DS_A: &str = "00000000-0000-4000-8000-00000000000a";
const DS_B: &str = "00000000-0000-4000-8000-00000000000b";

pub(super) async fn owner_exec(socket: &Path, sql: &str) {
    let c = crate::postgres::owner_client(socket, crate::postgres::DATABASE).await.unwrap();
    c.batch_execute(sql).await.unwrap();
}

pub(super) async fn owner_one(socket: &Path, sql: &str) -> String {
    let c = crate::postgres::owner_client(socket, crate::postgres::DATABASE).await.unwrap();
    c.query_one(sql, &[]).await.unwrap().get::<_, String>(0)
}

/// People rows for a version (id, email, dataset, country); Germany is region-blocked.
fn people_relation(rows: &[(i64, String, &str, &str)]) -> String {
    let sel: Vec<String> = rows
        .iter()
        .map(|(id, email, ds, country)| {
            let cols: Vec<String> = people_columns()
                .iter()
                .map(|(c, t)| match *c {
                    "id" => format!("{id}::bigint as id"),
                    "email" => format!("'{email}' as email"),
                    "email_domain" => format!("'{}' as email_domain", email.split('@').nth(1).unwrap_or("")),
                    "country" => format!("'{country}' as country"),
                    "region_blocked" => format!("{} as region_blocked", *country == "DE"),
                    "email_status" => "'valid' as email_status".into(),
                    "dataset_ids" => format!("['{ds}']::varchar[] as dataset_ids"),
                    "created_at" | "updated_at" => format!("now()::timestamp as {c}"),
                    _ => format!("null::{t} as {c}"),
                })
                .collect();
            format!("select {}", cols.join(", "))
        })
        .collect();
    format!("({})", sel.join(" union all "))
}

fn write_people(store: &Arc<DirectoryStore>, rows: &[(i64, String, &str, &str)]) {
    let c = store.duck.connect().unwrap();
    let dir = store.next_version_dir();
    store.write_version(&c, &people_relation(rows), &dir, &mut |sql| c.run(sql), &mut |_, _| {}).unwrap();
    store.switch_to(&c, &dir, |_| {}).unwrap();
}

pub(super) fn clone_env(e: &DataEnv) -> DataEnv {
    DataEnv {
        pg: e.pg.clone(),
        dir: e.dir.clone(),
        data_dir: e.data_dir.clone(),
        pg_dir: e.pg_dir.clone(),
        pg_tools: e.pg_tools.clone(),
        downloads_dir: e.downloads_dir.clone(),
        reveal: e.reveal.clone(),
        device_name: e.device_name.clone(),
        notify: e.notify.clone(),
        may_run_background: e.may_run_background.clone(),
        free: e.free.clone(),
        every_ms: e.every_ms,
        chunk_bytes: e.chunk_bytes,
        health_cache: std::sync::Mutex::new(None),
        hold_background: e.hold_background.clone(),
        migrations_dir: e.migrations_dir.clone(),
        rollback: rollback::State::default(),
        cloud: e.cloud.clone(),
        cloud_fetch: std::sync::Mutex::new(Value::Null),
    }
}

pub(super) fn setup() -> Option<T> {
    let c = TempCluster::start()?;
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    let root = data.join("directory");
    fs::create_dir_all(&root).unwrap();
    let duck = LocalDuck::open(DuckOptions {
        temp_dir: data.join("duck-tmp"),
        memory_limit: Some("512MB".into()),
        everyday_limit: Some("256MB".into()),
        threads: Some(2),
        watch_dirs: vec![],
        boost: Boost::Off,
    })
    .unwrap();
    let store = DirectoryStore::open(&root, duck).unwrap();
    let socket = c.socket().to_path_buf();
    let bin = c.bin.clone();
    let notified = Arc::new(std::sync::Mutex::new(vec![]));
    let (env, owner, admin, member) = tauri::async_runtime::block_on(async {
        let svc = c.service().await;
        let mut env = DataEnv::new(Pg::new(svc), Arc::new(StoreHost::new(store.clone())), data.clone());
        env.every_ms = 20;
        env.pg_tools = Some(PgTools::new(bin, socket.clone()));
        env.downloads_dir = Some(tmp.path().join("Downloads"));
        env.reveal = Arc::new(|_| {});
        env.device_name = Arc::new(|| "Studio Mac".into());
        // Tests never read the real disk: plenty of room unless a test says otherwise.
        env.free = Arc::new(|_| 1e13);
        let n = notified.clone();
        env.notify = Some(Arc::new(move |title, _b, _l| {
            n.lock().unwrap().push(title);
            Box::pin(async {})
        }));
        let env = Arc::new(env);
        install_data_sql(&env.pg).await.unwrap();
        let owner = owner_one(&socket, "insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id::text").await;
        let admin = owner_one(&socket, "insert into auth.users (email, raw_user_meta_data) values ('admin@example.com', '{}') returning id::text").await;
        let member = owner_one(&socket, "insert into auth.users (email, raw_user_meta_data) values ('member@example.com', '{}') returning id::text").await;
        owner_exec(&socket, &climbos_directory::local::model::model_sql()).await;
        owner_exec(
            &socket,
            &format!(
                "insert into public.workspaces (id, name, slug, created_by) values ('20000000-0000-4000-8000-000000000001', 'Team', 'team', '{owner}');
                 insert into public.workspace_members (workspace_id, user_id, role) values ('20000000-0000-4000-8000-000000000001', '{owner}', 'owner'), ('20000000-0000-4000-8000-000000000001', '{admin}', 'editor') on conflict do nothing;
                 insert into public.team_members (user_id, role, added_by) values ('{owner}', 'owner', '{owner}') on conflict (user_id) do update set role = 'owner';
                 insert into public.team_members (user_id, role, added_by) values ('{admin}', 'admin', '{owner}'), ('{member}', 'member', '{owner}') on conflict (user_id) do update set role = excluded.role;
                 insert into public.directory_datasets (id, name, source, status, rows_read, rows_imported, created_by) values
                   ('{DS_A}', 'Dataset A', 'Test source', 'ready', 30, 30, '{owner}'), ('{DS_B}', 'Dataset B', 'Other source', 'ready', 15, 5, '{owner}');"
            ),
        )
        .await;
        (env, owner, admin, member)
    });
    // A: 30 people (3 in Germany: region-blocked); B: 5 more.
    let rows: Vec<(i64, String, &str, &str)> =
        (0..30).map(|i| (i + 1, format!("a{i}@data.io"), DS_A, if i < 3 { "DE" } else { "US" })).chain((0..5).map(|i| (100 + i, format!("b{i}@data.io"), DS_B, "GB"))).collect();
    write_people(&store, &rows);
    let tasks = tasks(env.clone());
    Some(T { _c: c, tmp, env, tasks, owner, admin, member, data, store, socket, notified })
}

impl T {
    pub(super) async fn call(&self, name: &str, args: Value, sub: &str) -> Result<Value, Fail> {
        call(&self.env, name, args, &Caller { role: "authenticated".into(), claims: json!({ "sub": sub }) }).await
    }
    pub(super) async fn rpc(&self, name: &str, args: Value) -> Value {
        self.call(name, args, &self.owner.clone()).await.unwrap_or_else(|e| panic!("{name}: {e}"))
    }
    pub(super) async fn job(&self, id: &str) -> Row {
        self.env.pg.one("select id::text, kind, status, error, progress, result from public.directory_jobs where id = $1", vec![json!(id)]).await.unwrap().unwrap()
    }
    /// Runs a queued job with the task for its kind.
    pub(super) async fn run(&self, id: &str) -> Row {
        let kind = s(&self.job(id).await, "kind");
        let task = self.tasks.get(kind.as_str()).unwrap_or_else(|| panic!("no task for {kind}"));
        let _ = task(json!({ "directory_job_id": id }), TaskHelpers::default()).await;
        self.job(id).await
    }
    pub(super) async fn run_rpc(&self, name: &str, args: Value) -> Row {
        let r = self.rpc(name, args).await;
        let id = r["job_id"].as_str().unwrap().to_string();
        let j = self.run(&id).await;
        assert_eq!(s(&j, "status"), "done", "{name}: {:?}", j.get("error"));
        j
    }
    async fn queue(&self, kind: &'static str, payload: Value) -> String {
        jobs::queue_data_job(&self.env.pg, jobs::QueueOpts { kind, user_id: None, dataset_id: None, payload, detail: "Test".into(), audit: None }).await.unwrap().0
    }
    fn detail(j: &Row) -> String {
        j["result"]["detail"].as_str().unwrap_or("").to_string()
    }
    fn trash_entry(&self, id: &str, name: &str, source: &str, purge: i64) {
        let d = self.store.root.join("trash").join(id);
        fs::create_dir_all(d.join("source")).unwrap();
        let e = json!({ "id": id, "dataset_id": DS_A, "name": name, "dataset": { "id": DS_A, "source": source }, "meta": null, "people": 1, "only_here": 1, "shared": 0, "rows": 1,
            "bytes": 10, "deleted_by": null, "deleted_at": iso(purge - 30 * 86_400_000), "purge_after": iso(purge), "delete_job_id": null, "status": "trashed" });
        fs::write(d.join("entry.json"), serde_json::to_vec_pretty(&e).unwrap()).unwrap();
    }
}

pub(super) fn status(e: &Fail) -> u16 {
    match e {
        Fail::Rest { status, .. } => *status,
        _ => 0,
    }
}

#[test]
fn permissions_overview_and_the_job_runner() {
    let Some(t) = setup() else { return };
    tauri::async_runtime::block_on(async {
        // Owner and Admins in, Members out, the Owner-only actions for the Owner.
        assert_eq!(status(&t.call("climbos_data_overview", json!({}), &t.member).await.unwrap_err()), 403);
        assert_eq!(status(&t.call("climbos_data_export", json!({ "format": "csv" }), &t.member).await.unwrap_err()), 403);
        assert_eq!(t.call("climbos_data_role", json!({}), &t.member).await.unwrap()["role"], Value::Null);
        assert_eq!(t.call("climbos_data_overview", json!({}), &t.admin).await.unwrap()["role"], "admin");
        assert_eq!(status(&t.call("climbos_data_empty_trash", json!({}), &t.admin).await.unwrap_err()), 403);
        assert_eq!(status(&t.call("climbos_data_backup_restore", json!({ "backup_id": "2026-01-01T00-00-00-000Z" }), &t.admin).await.unwrap_err()), 403);
        let o = t.rpc("climbos_data_overview", json!({})).await;
        assert_eq!(o["role"], "owner");
        assert_eq!(o["totals"]["people"], 35);
        assert_eq!(o["totals"]["imports"], 2);
        assert_eq!(o["health"]["people"], 35);
        assert_eq!(o["health"]["region_blocked"], 3);
        assert!(o["disk"].as_array().unwrap().iter().any(|l| l["key"] == "database"));
        // The data_* kinds are allowed; installing twice changes nothing.
        install_data_sql(&t.env.pg).await.unwrap();

        // A queued job, its bar, and staff stopping it.
        let q = t.rpc("climbos_data_retention_run", json!({})).await;
        let id = q["job_id"].as_str().unwrap().to_string();
        let j = t.job(&id).await;
        assert_eq!(s(&j, "status"), "queued");
        assert_eq!(j["progress"]["stage"], "Waiting to start");
        // Asked again while it waits: the one already queued.
        assert_eq!(t.rpc("climbos_data_retention_run", json!({})).await["job_id"], q["job_id"]);
        t.rpc("climbos_data_stop_job", json!({ "job_id": id })).await;
        assert_eq!(s(&t.job(&id).await, "status"), "failed");
        assert_eq!(status(&t.call("climbos_data_stop_job", json!({ "job_id": id }), &t.owner).await.unwrap_err()), 404);

        // Retention: an old rejects file and an old job log go; a recent one stays.
        let rej = t.store.root.join("rejects");
        fs::write(rej.join("old.csv"), "row,reason\n").unwrap();
        fs::write(rej.join("new.csv"), "row,reason\n").unwrap();
        fs::File::options().write(true).open(rej.join("old.csv")).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(100 * 86_400)).unwrap();
        owner_exec(&t.socket, "update public.directory_jobs set finished_at = now() - interval '200 days' where status = 'failed'").await;
        let j = t.run_rpc("climbos_data_retention_run", json!({})).await;
        assert_eq!(T::detail(&j), "Removed 1 rejects file, 1 job log and 0 trash entries.");
        assert!(!rej.join("old.csv").exists() && rej.join("new.csv").exists());
        assert_eq!(j["result"]["history"], json!(["Applying retention rules"]));
        let audit = t.rpc("climbos_data_audit", json!({ "q": "retention" })).await;
        assert!(audit.as_array().unwrap().iter().any(|a| a["action"] == "admin.data_retention_applied"));
        let jobs = t.rpc("climbos_data_jobs", json!({})).await;
        assert!(jobs.as_array().unwrap().iter().any(|j| j["title"] == "Applying retention rules"));

        // A job paused by closing goes back to the queue; the next launch runs it.
        let q = t.rpc("climbos_data_export", json!({ "format": "csv", "name": "Paused" })).await;
        let id = q["job_id"].as_str().unwrap().to_string();
        let abort = Arc::new(AtomicBool::new(true));
        let r = t.tasks["data_export"](json!({ "directory_job_id": id }), TaskHelpers { abort: abort.clone(), ..Default::default() }).await;
        assert!(r.is_err());
        let j = t.job(&id).await;
        assert_eq!(s(&j, "status"), "queued");
        assert_eq!(j["progress"]["stage"], "Paused");
        abort.store(false, Ordering::SeqCst);
        assert_eq!(s(&t.run(&id).await, "status"), "done");
    });
}

#[test]
fn trash_licences_suppressions_exports_and_storage() {
    let Some(t) = setup() else { return };
    tauri::async_runtime::block_on(async {
        let dir = &*t.env.dir;
        let p = t.rpc("climbos_data_delete_preview", json!({ "dataset_id": DS_B })).await;
        assert_eq!(p, json!({ "name": "Dataset B", "only_here": 5, "shared": 0, "trash_days": 30 }));

        // The trash: an expired entry goes, a fresh one stays, and one a restore job is reading stays (trashInUse).
        let (old, fresh, busy) = ("10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000003");
        t.trash_entry(old, "Old", "Test source", now_ms() - 1000);
        t.trash_entry(fresh, "Fresh", "Test source", now_ms() + 86_400_000);
        t.trash_entry(busy, "Busy", "Test source", now_ms() - 1000);
        assert_eq!(trash::list_trash(dir).len(), 3);
        t.rpc("climbos_data_restore", json!({ "trash_id": busy })).await;
        let id = t.queue("data_empty_trash", json!({ "key": "expired" })).await;
        assert_eq!(T::detail(&t.run(&id).await), "Removed 1 dataset from the trash for good.");
        let mut left: Vec<String> = trash::list_trash(dir).into_iter().map(|e| e.name).collect();
        left.sort();
        assert_eq!(left, vec!["Busy", "Fresh"]);

        // Licences: a reminder 14 days before (once), and removal when it ends (the delete job queued, trash copies gone).
        t.rpc("climbos_data_licence_save", json!({ "source": "Test source", "licence": "CC", "ends_on": &iso(now_ms() + 5 * 86_400_000)[..10], "remove_on_expiry": true })).await;
        let l = t.rpc("climbos_data_licences", json!({})).await;
        let row = l.as_array().unwrap().iter().find(|x| x["source"] == "Test source").unwrap().clone();
        assert_eq!(row["datasets"], 1);
        assert_eq!(row["days_left"], 5);
        assert_eq!(privacy::send_licence_reminders(&t.env.pg, &iso(now_ms())[..10]).await.unwrap(), 1);
        assert_eq!(privacy::send_licence_reminders(&t.env.pg, &iso(now_ms())[..10]).await.unwrap(), 0);
        let bell = t.env.pg.rows("select title from public.notifications where kind = 'data_licence'", vec![]).await.unwrap();
        assert!(!bell.is_empty() && s(&bell[0], "title").starts_with("The licence for Test source ends in 5 days"), "{bell:?}");
        owner_exec(&t.socket, "delete from public.directory_jobs where kind = 'data_restore'").await;
        let id = t.queue("data_licence_remove", json!({ "source": "Test source", "key": "Test source" })).await;
        let j = t.run(&id).await;
        assert!(T::detail(&j).starts_with("1 dataset from Test source is being deleted; 2 trash copies removed."), "{}", T::detail(&j));
        assert_eq!(t.env.pg.rows("select 1 from public.directory_jobs where kind = 'directory_delete' and dataset_id = $1", vec![json!(DS_A)]).await.unwrap().len(), 1);
        assert!(trash::list_trash(dir).is_empty());

        // Suppressions: add, import (a CSV's first column, header skipped), export, remove with a reason.
        assert_eq!(t.rpc("climbos_data_suppression_add", json!({ "value": "A5@Data.io" })).await, json!({ "added": 1, "already": 0, "invalid": 0 }));
        let r = t.rpc("climbos_data_suppression_import", json!({ "text": "email,name\na5@data.io,x\nmailto:a6@data.io\nbad domain\nspam.example\n" })).await;
        assert_eq!(r, json!({ "added": 2, "already": 1, "invalid": 2 }));
        assert_eq!(t.rpc("climbos_data_suppressions", json!({ "q": "a6" })).await["rows"].as_array().unwrap().len(), 1);
        let e = t.rpc("climbos_data_suppression_export", json!({})).await;
        let body = fs::read_to_string(e["path"].as_str().unwrap()).unwrap();
        assert!(body.starts_with("value,reason,source,added\n") && body.contains("a6@data.io"));
        assert_eq!(status(&t.call("climbos_data_suppression_remove", json!({ "value": "a6@data.io" }), &t.owner).await.unwrap_err()), 400);
        t.rpc("climbos_data_suppression_remove", json!({ "value": "a6@data.io", "reason": "Asked back in" })).await;

        // Exports: never the region-blocked or the suppressed; CSV and Parquet.
        let j = t.run_rpc("climbos_data_export", json!({ "format": "csv", "name": "All/US", "filters": { "countries": ["us"] } })).await;
        assert_eq!(j["result"]["result"]["people"], 26, "{}", T::detail(&j));
        let path = j["result"]["result"]["path"].as_str().unwrap().to_string();
        assert!(path.ends_with(" AllUS.csv"), "{path}");
        assert!(!fs::read_to_string(&path).unwrap().contains("a5@data.io"));
        let j = t.run_rpc("climbos_data_export", json!({ "format": "parquet", "filters": { "dataset_id": DS_B } })).await;
        assert_eq!(j["result"]["result"]["people"], 5);
        let saved = t.rpc("climbos_data_save_file", json!({ "kind": "export", "file": Path::new(&path).file_name().unwrap().to_string_lossy() })).await;
        assert!(Path::new(saved["path"].as_str().unwrap()).exists());
        let b = t.rpc("climbos_data_backups", json!({})).await;
        assert_eq!(b["exports"].as_array().unwrap().len(), 2);
        assert_eq!(b["countries"][0], json!({ "country": "US", "n": 27 }));

        // Storage: each layer; the database line is the native cluster's folder. Compaction keeps everyone.
        fs::create_dir_all(t.data.join("postgres")).unwrap();
        fs::write(t.data.join("postgres").join("PG_VERSION"), "19\n").unwrap();
        let st = t.rpc("climbos_data_storage", json!({})).await;
        let db = st["layers"].as_array().unwrap().iter().find(|l| l["key"] == "database").unwrap().clone();
        assert_eq!(db["bytes"], 3);
        assert_eq!(st["directory"]["people"], 35);
        assert_eq!(st["devices"][0]["name"], "Studio Mac");
        // Email files kept in the database: none yet, then their stored size (a file too large to keep counts nothing).
        assert_eq!(st["attachments"], super::storage::attachments_json(0, 0));
        owner_exec(
            &t.socket,
            "insert into public.outreach_attachments (workspace_id, file_name, mime, bytes, data) values
               ('20000000-0000-4000-8000-000000000001', 'a.pdf', 'application/pdf', 5, '\\x0102030405'),
               ('20000000-0000-4000-8000-000000000001', 'b.txt', 'text/plain', 3, '\\x414243'),
               ('20000000-0000-4000-8000-000000000001', 'big.zip', 'application/zip', 50000000, null)",
        )
        .await;
        let st = t.rpc("climbos_data_storage", json!({})).await;
        assert_eq!((st["attachments"]["bytes"].as_i64(), st["attachments"]["files"].as_i64(), st["attachments"]["warn"].as_bool()), (Some(8), Some(2), Some(false)));
        // Compaction refuses while a dataset deletion waits.
        assert_eq!(status(&t.call("climbos_data_compact", json!({}), &t.owner).await.unwrap_err()), 400);
        owner_exec(&t.socket, "delete from public.directory_jobs where kind = 'directory_delete'").await;
        let v = t.store.manifest().version;
        let j = t.run_rpc("climbos_data_compact", json!({})).await;
        assert!(T::detail(&j).starts_with("People data went from"), "{}", T::detail(&j));
        assert_eq!(t.store.manifest().version, v + 1);
        assert_eq!(t.store.manifest().totals.people, 35);
        let j = t.run_rpc("climbos_data_clear_temp", json!({})).await;
        assert_eq!(T::detail(&j), "There were no leftovers to clear.");
    });
}

#[test]
fn backups_are_incremental_checksummed_with_the_database_and_test_restored() {
    let Some(t) = setup() else { return };
    tauri::async_runtime::block_on(async {
        let root = t.data.join("backups");
        let j = t.run_rpc("climbos_data_backup_now", json!({})).await;
        let line = T::detail(&j);
        assert!(line.starts_with("Snapshot of 35 people, 2 datasets and 8 tables with the database on this Mac:"), "{line}");
        let list = backups::list_backups(&t.data, &t.store.root);
        assert_eq!(list.len(), 1);
        let b = &list[0];
        assert_eq!(b["format"], 2);
        assert_eq!(b["counts"]["people"], 35);
        assert_eq!(b["counts"]["per_dataset"][DS_A], 30);
        assert_eq!(b["sample"].as_array().unwrap().len(), 20);
        assert!(b["database"]["bytes"].as_u64().unwrap() > 1000);
        let id = b["id"].as_str().unwrap().to_string();
        let sf = backup_files::read_snapshot_files(&root, &id).unwrap();
        assert!(sf.pg_dump.is_some());
        assert!(backup_files::verify_files(&root, &sf, &id).is_empty());
        assert!(root.join(&id).join("db").join("directory_datasets.ndjson").exists());

        // The second backup copies nothing new (only its tables and dump).
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let j = t.run_rpc("climbos_data_backup_now", json!({})).await;
        assert_eq!(j["result"]["result"]["new_files"], 0, "{}", T::detail(&j));
        assert_eq!(j["result"]["result"]["written_bytes"], 0);
        // Keep 1: the older snapshots go; their shared files stay for the kept one.
        t.rpc("climbos_data_backup_settings", json!({ "keep": 1, "nightly": true })).await;
        let j = t.run_rpc("climbos_data_backup_now", json!({})).await;
        assert_eq!(j["result"]["result"]["kept"], 1);
        let list = backups::list_backups(&t.data, &t.store.root);
        assert_eq!(list.len(), 1);
        let id = list[0]["id"].as_str().unwrap().to_string();
        assert!(backup_files::verify_files(&root, &backup_files::read_snapshot_files(&root, &id).unwrap(), &id).is_empty());

        // The page.
        let p = t.rpc("climbos_data_backups", json!({})).await;
        assert_eq!(p["settings"], json!({ "keep": 1, "nightly": true }));
        assert_eq!(p["location"]["kind"], "mac");
        assert!(p["backups"][0].get("sample").is_none());
        let pv = t.rpc("climbos_data_backup_preview", json!({ "backup_id": id })).await;
        assert_eq!(pv["people_then"], 35);
        assert_eq!(pv["datasets_back"], json!([]));

        // The weekly test restore: files, tables, the database restored into a scratch database, counts and sample.
        let j = t.run_rpc("climbos_data_backup_test", json!({})).await;
        let msg = T::detail(&j);
        assert!(msg.starts_with("Test restore OK:") && msg.contains("the database restored with every table's rows"), "{msg}");
        let r = backups::read_test_result(&t.data).unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(r["checks"]["people"], 35);
        assert_eq!(r["checks"]["database_tables"], 8);
        assert!(!fs::read_dir(&root).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("test-restore-")));

        // A damaged file: the test restore fails and alerts Owners and Admins (bell and Mac).
        let sf = backup_files::read_snapshot_files(&root, &id).unwrap();
        let e = sf.files.iter().find(|e| e.path == "manifest.json").unwrap();
        let obj = root.join(&e.obj);
        fs::remove_file(&obj).unwrap();
        fs::write(&obj, "{}").unwrap();
        let q = t.rpc("climbos_data_backup_test", json!({})).await;
        let j = t.run(q["job_id"].as_str().unwrap()).await;
        assert_eq!(s(&j, "status"), "failed");
        assert!(s(&j, "error").starts_with("Test restore failed: manifest.json in the backup doesn't match its checksum"), "{}", s(&j, "error"));
        assert_eq!(backups::read_test_result(&t.data).unwrap()["ok"], false);
        assert!(t.notified.lock().unwrap().iter().any(|n| n == "The weekly test restore of the Directory backup failed"));
        assert!(!t.env.pg.rows("select 1 from public.notifications where kind = 'data_backup'", vec![]).await.unwrap().is_empty());
    });
}

#[test]
fn backups_go_where_there_is_room_and_housekeeping_queues_the_hourly_work() {
    let Some(t) = setup() else { return };
    tauri::async_runtime::block_on(async {
        // A working space drive that isn't plugged in: the Mac, saying so.
        fs::write(t.store.root.join("working-space.json"), r#"{"path":"/Volumes/Not-Here-Drive"}"#).unwrap();
        let j = t.run_rpc("climbos_data_backup_now", json!({})).await;
        assert_eq!(j["result"]["result"]["where"], "mac");
        let note = j["result"]["result"]["note"].as_str().unwrap().to_string();
        assert!(note.starts_with("The working space /Volumes/Not-Here-Drive isn't there (is the drive plugged in?). This backup went to this Mac instead."), "{note}");
        // A working space with room: backups go there.
        let drive = t.tmp.path().join("drive");
        fs::create_dir_all(&drive).unwrap();
        fs::write(t.store.root.join("working-space.json"), json!({ "path": drive }).to_string()).unwrap();
        let j = t.run_rpc("climbos_data_backup_now", json!({})).await;
        assert_eq!(j["result"]["result"]["where"], "drive");
        assert!(drive.join("climbos-backups").exists());
        assert_eq!(backups::list_backups(&t.data, &t.store.root).len(), 2);
        // Neither has room above the floor: skipped, with the alert.
        let tight = Arc::new(DataEnv { free: Arc::new(|_| 1e9), ..clone_env(&t.env) });
        let tight_tasks = tasks(tight);
        let q = t.rpc("climbos_data_backup_now", json!({})).await;
        tight_tasks["data_backup"](json!({ "directory_job_id": q["job_id"] }), TaskHelpers::default()).await.unwrap();
        let j = t.job(q["job_id"].as_str().unwrap()).await;
        assert!(T::detail(&j).starts_with("Backup skipped. Not enough disk space for a backup: the working space drive"), "{}", T::detail(&j));
        assert!(t.notified.lock().unwrap().iter().any(|n| n == "The Directory backup was skipped: not enough disk space"));

        // Housekeeping: retention, an expired trash entry; the test restore only when nothing waits and the Mac is idle.
        owner_exec(&t.socket, "delete from public.directory_jobs").await;
        t.trash_entry("10000000-0000-4000-8000-000000000009", "Old", "Test source", 1000);
        let now = now_ms();
        let q = housekeeping::run_housekeeping(&t.env, now).await.unwrap();
        assert!(q.contains(&"data_retention".to_string()) && q.contains(&"data_empty_trash".to_string()), "{q:?}");
        assert!(!q.contains(&"data_backup_test".to_string()) && !q.contains(&"data_backup".to_string()), "{q:?}");
        // Retention and the trash done: nothing waits now.
        owner_exec(&t.socket, "update public.directory_jobs set status = 'done', finished_at = now()").await;
        trash::remove_entry(&*t.env.dir, "10000000-0000-4000-8000-000000000009");
        let busy_env = Arc::new(DataEnv { may_run_background: Some(Arc::new(|| Box::pin(async { Some("Someone is using the Mac.".to_string()) }))), ..clone_env(&t.env) });
        let q = housekeeping::run_housekeeping(&busy_env, now).await.unwrap();
        assert!(!q.contains(&"data_backup_test".to_string()), "{q:?}");
        let q = housekeeping::run_housekeeping(&t.env, now).await.unwrap();
        let waiting = t.env.pg.rows("select kind, status from public.directory_jobs where status in ('queued', 'running')", vec![]).await.unwrap();
        assert!(q.contains(&"data_backup_test".to_string()), "{q:?} due={} waiting={waiting:?}", backups::test_restore_due(&t.data, &t.store.root, now));
        use crate::bgwork::{Decision, Speed};
        let dec = |speed: Speed, why: &str| Decision { speed, code: "x", why: why.into() };
        assert_eq!(background_wait(&dec(Speed::Stopped, "Paused by you")).as_deref(), Some("Paused by you."));
        // Slowed while the Mac is in use: it runs, at the slow pace.
        assert_eq!(background_wait(&dec(Speed::Slow, "Slowed: you're using the Mac")), None);
        assert_eq!(background_wait(&dec(Speed::Full, "Full speed: idle and plugged in")), None);
    });
}

#[test]
fn erasure_reaches_the_trash_backups_rejects_and_exports() {
    let Some(t) = setup() else { return };
    tauri::async_runtime::block_on(async {
        t.run_rpc("climbos_data_backup_now", json!({})).await;
        t.run_rpc("climbos_data_export", json!({ "format": "csv" })).await;
        t.run_rpc("climbos_data_export", json!({ "format": "parquet" })).await;
        fs::write(t.store.root.join("rejects").join(format!("{DS_A}.csv")), "row,reason,email\n1,Bad,A7@data.io\n2,Bad,x@y.io\n").unwrap();
        let tr = t.store.root.join("trash").join("10000000-0000-4000-8000-000000000004").join("source");
        fs::create_dir_all(&tr).unwrap();
        let mut d = t.env.dir.connect().unwrap();
        d.run(format!("copy (select 'a7@data.io' as email, '{DS_A}' as dataset_id, 8::bigint as person_id) to '{}' (format parquet)", tr.join("1.parquet").display())).await.unwrap();
        let l = privacy::erase_layers(&t.env, "a7@data.io").await.unwrap();
        assert_eq!((l.trash, l.rejects, l.exports), (1, 1, 2));
        assert!(l.backups >= 1, "{l:?}");
        // Checksums and counts were brought up to date, so the backup still verifies and tests clean.
        let root = t.data.join("backups");
        let b = backups::list_backups(&t.data, &t.store.root)[0].clone();
        let id = b["id"].as_str().unwrap().to_string();
        assert!(backup_files::verify_files(&root, &backup_files::read_snapshot_files(&root, &id).unwrap(), &id).is_empty());
        assert_eq!(b["counts"]["people"], 34);
        let j = t.run_rpc("climbos_data_backup_test", json!({})).await;
        assert!(T::detail(&j).starts_with("Test restore OK"), "{}", T::detail(&j));
        // A hard-linked backup file was replaced, not changed in place: the live Directory keeps its own (its erasure
        // is the Directory's own, with the merged model).
        assert_eq!(t.store.manifest().totals.people, 35);
        let id = privacy::log_erasure(&t.env.pg, "a7@data.io", Some("Jane"), None, None, &privacy::erasure_counts(1, 0, 0, 0, l), Some(&t.owner)).await.unwrap();
        let e = t.rpc("climbos_data_erasures", json!({})).await;
        assert_eq!(e[0]["id"], id);
        assert_eq!(e[0]["email_masked"], "a•••@data.io");
    });
}
