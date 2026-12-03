//! The Owner's database rollback (rollback.rs) on a temporary PostgreSQL 19 cluster: Owner only (enforced in Rust),
//! the safety backup and undoing with it, the data rolled back while the team, suppressions, erasures, the audit log
//! and the Directory's tables stay, the rollback written as new changes for teammates' Macs, an older backup brought
//! up to date by the migrations since, and a failure putting the safety backup back.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::pg::s;
use super::rollback::{self, Source};
use super::rpc::Caller;
use super::tests::{clone_env, owner_exec, owner_one, setup, status, T};
use super::DataEnv;

const W_OLD: &str = "20000000-0000-4000-8000-0000000000a1";
const W_NEW: &str = "20000000-0000-4000-8000-0000000000a2";

fn caller(sub: &str) -> Caller {
    Caller { role: "authenticated".into(), claims: json!({ "sub": sub }) }
}

/// A migrations folder: every real migration (linked), plus extra ones.
fn migrations_with(dir: &Path, extra: &[(&str, &str)]) -> PathBuf {
    let m = dir.join(format!("migrations-{}", extra.len()));
    std::fs::create_dir_all(&m).unwrap();
    for e in std::fs::read_dir(crate::db::testing::migrations_dir()).unwrap().flatten() {
        let _ = std::os::unix::fs::symlink(e.path(), m.join(e.file_name()));
    }
    for (name, sql) in extra {
        std::fs::write(m.join(name), sql).unwrap();
    }
    m
}

struct R {
    t: T,
    env: Arc<DataEnv>,
    held: Arc<Mutex<Vec<&'static str>>>,
}

/// The data test setup with sync installed (this Mac and a teammate's), the real migrations, and a recorded hold.
fn rsetup(migrations: Option<&[(&str, &str)]>) -> Option<R> {
    let t = setup()?;
    let mut e = clone_env(&t.env);
    e.migrations_dir = Some(match migrations {
        Some(extra) => migrations_with(t.tmp.path(), extra),
        None => crate::db::testing::migrations_dir(),
    });
    let held = Arc::new(Mutex::new(vec![]));
    let h = held.clone();
    e.hold_background = Some(Arc::new(move |on: bool| {
        h.lock().unwrap().push(if on { "hold" } else { "release" });
        Box::pin(async {})
    }));
    let env = Arc::new(e);
    tauri::async_runtime::block_on(async {
        let c = crate::postgres::owner_client(&t.socket, crate::postgres::DATABASE).await.unwrap();
        crate::sync::store::install(&c, "mac-a").await.unwrap();
        owner_exec(&t.socket, "insert into climbos_team.devices (device_id, name, is_sender) values ('mac-a', 'Studio Mac', true), ('mac-b', 'Laptop', false)").await;
    });
    Some(R { t, env, held })
}

impl R {
    async fn backup(&self) -> String {
        self.t.run_rpc("climbos_data_backup_now", json!({})).await;
        let b = self.t.rpc("climbos_data_backups", json!({})).await;
        b["backups"][0]["id"].as_str().unwrap().to_string()
    }
    async fn one(&self, sql: &str) -> String {
        owner_one(&self.t.socket, sql).await
    }
    async fn call(&self, name: &str, args: Value, sub: &str) -> Result<Value, super::jobs::Fail> {
        rollback::call(&self.env, name, args, &caller(sub)).await
    }
}

#[test]
fn only_the_owner_puts_everything_back_and_a_safety_backup_undoes_it() {
    let Some(r) = rsetup(None) else { return };
    let t = &r.t;
    tauri::async_runtime::block_on(async {
        let owner = t.owner.clone();
        owner_exec(
            &t.socket,
            &format!(
                "insert into public.workspaces (id, name, slug, created_by) values ('{W_OLD}', 'Old', 'old', '{owner}');
                 insert into public.platform_settings (key, value) values ('rollback_probe', '\"then\"')"
            ),
        )
        .await;
        let id = r.backup().await;

        // Since the backup: a workspace gone, one new, a setting changed; a suppression, a teammate, an audit entry
        // and a queued Directory job, which all stay.
        owner_exec(
            &t.socket,
            &format!(
                "delete from public.workspaces where id = '{W_OLD}';
                 insert into public.workspaces (id, name, slug, created_by) values ('{W_NEW}', 'New', 'new', '{owner}');
                 update public.platform_settings set value = '\"now\"' where key = 'rollback_probe';
                 insert into public.outreach_platform_suppressions (value, reason, source) values ('late@optout.io', 'Opted out', 'admin');
                 insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-4000-8000-0000000000c1', 'new@example.com', '{{}}');
                 insert into public.team_members (user_id, role, added_by) values ('00000000-0000-4000-8000-0000000000c1', 'member', '{owner}');"
            ),
        )
        .await;
        super::jobs::audit(&t.env.pg, Some(&owner), "admin.test_after_backup", "test", None, json!({})).await.unwrap();
        let queued = super::jobs::queue_data_job(&t.env.pg, super::jobs::QueueOpts { kind: "data_export", user_id: None, dataset_id: None, payload: json!({}), detail: "Test".into(), audit: None })
            .await
            .unwrap()
            .0;

        // Admins and Members can't see or run it, in Rust, whatever the page shows.
        for who in [&t.admin, &t.member] {
            for name in rollback::NAMES {
                let e = r.call(name, json!({ "backup_id": id, "confirm": "RESTORE" }), who).await.unwrap_err();
                assert_eq!(status(&e), 403, "{name}");
            }
            assert_eq!(status(&rollback::run(&r.env, &caller(who), Source::Backup(id.clone())).await.unwrap_err()), 403);
        }
        assert!(t.call("climbos_data_backups", json!({}), &t.admin).await.unwrap()["safety"].as_array().unwrap().is_empty());
        assert!(r.held.lock().unwrap().is_empty(), "nothing stopped for a refusal");

        // The Owner: what it'll do, the typed word, then the work in the background.
        let p = r.call("climbos_data_rollback_preview", json!({ "backup_id": id }), &owner).await.unwrap();
        assert_eq!(p["other_macs"], 1);
        assert_eq!(p["backup"]["id"], id.as_str());
        assert_eq!(status(&r.call("climbos_data_rollback", json!({ "backup_id": id, "confirm": "restore it" }), &owner).await.unwrap_err()), 400);
        let started = r.call("climbos_data_rollback", json!({ "backup_id": id, "confirm": "RESTORE" }), &owner).await.unwrap();
        assert_eq!(started["started"], true);
        let st = rollback::wait_done(&r.env).await;
        assert_eq!(st.ok, Some(true), "{:?}", st.message);
        assert_eq!(*r.held.lock().unwrap(), vec!["hold", "release"]);
        assert!(st.history.contains(&"Taking a safety backup".to_string()) && st.history.contains(&"Putting the database back".to_string()), "{:?}", st.history);
        assert!(st.message.as_deref().unwrap_or("").contains("on their way to your teammates' Macs"), "{:?}", st.message);

        // Rolled back.
        assert_eq!(r.one(&format!("select count(*)::text from public.workspaces where id = '{W_OLD}'")).await, "1");
        assert_eq!(r.one(&format!("select count(*)::text from public.workspaces where id = '{W_NEW}'")).await, "0");
        assert_eq!(r.one("select value::text from public.platform_settings where key = 'rollback_probe'").await, "\"then\"");
        // Stayed.
        assert_eq!(r.one("select count(*)::text from public.outreach_platform_suppressions where value = 'late@optout.io'").await, "1");
        assert_eq!(r.one("select role from public.team_members where user_id = '00000000-0000-4000-8000-0000000000c1'").await, "member");
        assert_eq!(r.one("select count(*)::text from public.audit_log where action = 'admin.test_after_backup'").await, "1");
        assert_eq!(r.one("select count(*)::text from public.audit_log where action = 'admin.data_database_rolled_back'").await, "1");
        assert_eq!(r.one("select count(*)::text from climbos_team.devices").await, "2");
        // The new teammate is in every workspace the backup has.
        assert_eq!(r.one(&format!("select count(*)::text from public.workspace_members where user_id = '00000000-0000-4000-8000-0000000000c1' and workspace_id = '{W_OLD}'")).await, "1");
        // The waiting job was stopped; nothing of the scratch schema is left.
        assert_eq!(s(&t.job(&queued).await, "status"), "failed");
        assert_eq!(r.one("select count(*)::text from pg_namespace where nspname = 'climbos_rollback'").await, "0");
        // Written as new changes from this Mac, so they win on every teammate's Mac.
        assert_eq!(r.one(&format!("select op from climbos_sync.changes where tbl = 'public.workspaces' and pk->>'id' = '{W_NEW}' order by seq desc limit 1")).await, "delete");
        assert_eq!(r.one(&format!("select op || ' ' || origin from climbos_sync.changes where tbl = 'public.workspaces' and pk->>'id' = '{W_OLD}' order by seq desc limit 1")).await, "upsert mac-a");
        assert_eq!(r.one("select count(*)::text from climbos_sync.changes where tbl = 'public.team_members' and pk->>'user_id' = '00000000-0000-4000-8000-0000000000c1'").await, "1", "what stayed isn't sent again");
        // Capture still works after the reload.
        owner_exec(&t.socket, "update public.platform_settings set value = '\"later\"' where key = 'rollback_probe'").await;
        assert_eq!(r.one("select row->>'value' from climbos_sync.changes where tbl = 'public.platform_settings' and pk->>'key' = 'rollback_probe' order by seq desc limit 1").await, "later");

        // The safety backup is listed for the Owner, and undoes the rollback.
        let safety = t.rpc("climbos_data_backups", json!({})).await["safety"].as_array().unwrap().clone();
        assert_eq!(safety.len(), 1);
        let sid = safety[0]["id"].as_str().unwrap().to_string();
        assert_eq!(st.safety_id.as_deref(), Some(sid.as_str()));
        assert!(rollback::safety_root(&t.data).join(&sid).join(super::pgdump::DUMP_FILE).is_file());
        let msg = rollback::run(&r.env, &caller(&owner), Source::Safety(sid)).await.unwrap();
        assert!(msg.starts_with("The database is back to the backup of"), "{msg}");
        assert_eq!(r.one(&format!("select count(*)::text from public.workspaces where id = '{W_NEW}'")).await, "1");
        assert_eq!(r.one(&format!("select count(*)::text from public.workspaces where id = '{W_OLD}'")).await, "0");
        assert_eq!(r.one("select value::text from public.platform_settings where key = 'rollback_probe'").await, "\"now\"");
        assert_eq!(rollback::list_safety(&t.data).len(), 2);
    });
}

#[test]
fn an_erased_person_stays_erased() {
    let Some(r) = rsetup(None) else { return };
    let t = &r.t;
    tauri::async_runtime::block_on(async {
        owner_exec(&t.socket, "insert into public.directory_people (email, email_domain, dataset_ids) values ('a5@data.io', 'data.io', array['00000000-0000-4000-8000-00000000000a']::uuid[])").await;
        let id = r.backup().await;
        // Erased after the backup: the database copy goes, the address is suppressed and the erasure logged.
        owner_exec(
            &t.socket,
            "delete from public.directory_people where email = 'a5@data.io';
             insert into public.outreach_platform_suppressions (value, reason, source) values ('a5@data.io', 'Erased from the climbOS Directory', 'admin')",
        )
        .await;
        super::privacy::log_erasure(&t.env.pg, "a5@data.io", Some("By email"), None, None, &json!({ "directory": 1 }), Some(&t.owner)).await.unwrap();

        rollback::run(&r.env, &caller(&t.owner), Source::Backup(id)).await.unwrap();
        assert_eq!(r.one("select count(*)::text from public.directory_people where email = 'a5@data.io'").await, "0");
        assert_eq!(r.one("select count(*)::text from public.outreach_platform_suppressions where value = 'a5@data.io'").await, "1");
        assert_eq!(r.one(&format!("select count(*)::text from public.data_erasure_requests where email_hash = '{}'", super::privacy::sha("a5@data.io"))).await, "1");
        // The Directory's own files weren't touched.
        assert_eq!(t.env.dir.manifest().total("people"), 35);
    });
}

#[test]
fn an_older_backup_is_brought_up_to_date() {
    let probe = ("29991230000000_rollback_probe.sql", "create table public.rollback_probe (id int primary key); insert into public.rollback_probe values (1);");
    let Some(r) = rsetup(Some(&[probe])) else { return };
    let t = &r.t;
    tauri::async_runtime::block_on(async {
        // The backup is from before the update; the database now has it (and a row the update didn't make).
        let id = r.backup().await;
        let dir = r.env.migrations_dir.clone().unwrap();
        crate::postgres::prepare(&t.socket, &dir, |_, _, _| {}).await.unwrap();
        owner_exec(&t.socket, "insert into public.rollback_probe values (2)").await;

        let msg = rollback::run(&r.env, &caller(&t.owner), Source::Backup(id)).await.unwrap();
        assert!(msg.contains("1 update since then applied"), "{msg}");
        assert_eq!(r.one("select string_agg(id::text, ',') from public.rollback_probe").await, "1");
        assert_eq!(r.one("select count(*)::text from climbos_local.migrations where name = '29991230000000_rollback_probe.sql'").await, "1");
    });
}

#[test]
fn a_failure_puts_the_safety_backup_back() {
    let broken = ("29991231000000_broken.sql", "select 1 / 0;");
    let Some(r) = rsetup(Some(&[broken])) else { return };
    let t = &r.t;
    tauri::async_runtime::block_on(async {
        let id = r.backup().await;
        let owner = t.owner.clone();
        owner_exec(&t.socket, &format!("insert into public.workspaces (id, name, slug, created_by) values ('{W_NEW}', 'New', 'new', '{owner}')")).await;

        let e = rollback::run(&r.env, &caller(&owner), Source::Backup(id)).await.unwrap_err();
        assert!(e.message().contains("it was put back as it was before") && e.message().contains("division by zero"), "{}", e.message());
        assert_eq!(r.one(&format!("select count(*)::text from public.workspaces where id = '{W_NEW}'")).await, "1");
        assert_eq!(r.one("select count(*)::text from climbos_local.migrations where name = '29991231000000_broken.sql'").await, "0");
        assert_eq!(r.one("select count(*)::text from pg_namespace where nspname = 'climbos_rollback'").await, "0");
        assert_eq!(r.one("select count(*)::text from public.audit_log where action = 'admin.data_database_rollback_failed'").await, "1");
        assert_eq!(*r.held.lock().unwrap(), vec!["hold", "release"]);
        let st = rollback::status(&r.env).unwrap();
        assert_eq!(st.ok, Some(false));
        assert!(!st.running);
        // A damaged backup changes nothing.
        let id2 = r.backup().await;
        let b = super::backups::read_backup(&t.data, &id2, &t.env.dir.root()).unwrap();
        let dump = super::backups::backup_root(&b).join(&id2).join("db").join(super::pgdump::DUMP_FILE);
        std::fs::write(&dump, b"not a dump").unwrap();
        let e = rollback::run(&r.env, &caller(&owner), Source::Backup(id2)).await.unwrap_err();
        assert!(e.message().contains("damaged"), "{}", e.message());
    });
}
