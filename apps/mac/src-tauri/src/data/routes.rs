//! Admin › Data's calls on the Rust router (crate::api). Only the calls that work on the database alone are routed
//! here now: the Directory's files and DuckDB still belong to the Node engine until the Directory itself runs in Rust,
//! and two processes must never change them at once (datalock.rs). So every call that reads or writes the Directory
//! (overview, imports, deletes, backups, exports, storage, erasure) and every data_* job and housekeeping stay with
//! the engine; `ROUTED` grows as the Directory moves.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Map, Value};

use super::duck::Duck;
use super::host::{DirLock, DirectoryHost, FolderSql, JobInfo, Leftover, Manifest, OpenSource, SourceChunks, StageFn, StopFn};
use super::jobs::{BoxFut, Fail};
use super::pg::Pg;
use super::rpc::{call, Caller};
use super::DataEnv;
use crate::api::{ApiError, RpcCall, Router};

/// The calls Rust answers now: the database's alone (plus the suppression list's CSV, written to Downloads).
pub const ROUTED: [&str; 16] = [
    "climbos_data_role",
    "climbos_data_jobs",
    "climbos_data_stop_job",
    "climbos_data_suppressions",
    "climbos_data_suppression_add",
    "climbos_data_suppression_import",
    "climbos_data_suppression_export",
    "climbos_data_suppression_remove",
    "climbos_data_erasures",
    "climbos_data_licences",
    "climbos_data_licence_save",
    "climbos_data_retention",
    "climbos_data_retention_save",
    "climbos_data_retention_run",
    "climbos_data_audit",
    "climbos_data_backup_settings",
];

pub fn register(r: &mut Router) {
    for name in ROUTED {
        let name = name.to_string();
        r.rpc(&name.clone(), move |c: RpcCall| {
            let name = name.clone();
            async move { answer(&name, c).await }
        });
    }
}

/// Fail as the page expects it: PostgREST's `{ code, message }` with the RestError's status, a database error with
/// PostgREST's status for its SQLSTATE.
pub fn api_error(e: Fail) -> ApiError {
    match e {
        Fail::Rest { status, code, message } => ApiError::rest(status, &code, message, None, None),
        Fail::Db { code, message } => ApiError::rest(crate::api::pg_status(&code, crate::db::Role::Authenticated), &code, message, None, None),
        other => ApiError::rest(500, "XX000", other.message().to_string(), None, None),
    }
}

async fn answer(name: &str, c: RpcCall) -> Result<Option<Value>, ApiError> {
    let svc = c.ctx.db()?;
    let env = DataEnv::new(Pg::new(svc), Arc::new(PathHost { root: c.ctx.data_dir.join("directory") }), c.ctx.data_dir.clone());
    let caller = Caller { role: c.caller.role.name().to_string(), claims: c.caller.claims.clone() };
    call(&env, name, Value::Object(c.args), &caller).await.map(Some).map_err(api_error)
}

/// The Directory's folder only: what the database-only calls need (the suppression list's temporary CSV).
struct PathHost {
    root: PathBuf,
}

fn engine<T>() -> Result<T, Fail> {
    Err(Fail::Other("The Directory runs in the engine for now.".into()))
}

impl DirectoryHost for PathHost {
    fn root(&self) -> PathBuf {
        self.root.clone()
    }
    fn manifest(&self) -> Manifest {
        Manifest::read(&self.root)
    }
    fn save_manifest(&self, _patch: Map<String, Value>) -> Result<(), Fail> {
        engine()
    }
    fn locked(&self) -> bool {
        false
    }
    fn lock(&self) -> BoxFut<'_, DirLock> {
        Box::pin(async { Box::new(()) as DirLock })
    }
    fn connect(&self) -> Result<Duck, Fail> {
        engine()
    }
    fn people_sql(&self) -> String {
        String::new()
    }
    fn visible_sql(&self) -> String {
        String::new()
    }
    fn folder_sql(&self, _root: &Path) -> FolderSql {
        FolderSql { people: String::new(), has_people: false, companies: None, search: None }
    }
    fn heavy(&self) -> BoxFut<'_, DirLock> {
        Box::pin(async { Box::new(()) as DirLock })
    }
    fn rewrite_people(&self, _r: String, _j: String, _s: StageFn, _st: StopFn, _e: u64) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn purge_erased(&self) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn recount_totals(&self) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn find_leftovers(&self, _jobs: &[JobInfo]) -> Vec<Leftover> {
        vec![]
    }
    fn remove_failed_imports(&self, _before_ms: i64) -> BoxFut<'_, Result<Vec<String>, Fail>> {
        Box::pin(async { engine() })
    }
    fn source_root(&self) -> PathBuf {
        self.root.join("source")
    }
    fn source_files(&self) -> Vec<PathBuf> {
        vec![]
    }
    fn sources_sql(&self) -> String {
        String::new()
    }
    fn not_kept_datasets(&self) -> Vec<String> {
        vec![]
    }
    fn recompute(&self, _ids: Vec<i64>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn search_text_path(&self) -> Option<PathBuf> {
        None
    }
    fn reload_files(&self, _keep: Vec<PathBuf>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn apply_pending(&self, _p: Arc<dyn Fn(&str) + Send + Sync>) -> BoxFut<'_, Result<i64, Fail>> {
        Box::pin(async { engine() })
    }
    fn rebuild(&self, _s: StageFn, _st: StopFn, _e: u64) -> BoxFut<'_, Result<i64, Fail>> {
        Box::pin(async { engine() })
    }
    fn erase(&self, _email: String, _caller: Caller) -> BoxFut<'_, Result<Value, Fail>> {
        Box::pin(async { engine() })
    }
    fn connections(&self) -> Vec<Value> {
        vec![]
    }
    fn connection(&self, _id: &str) -> Option<Value> {
        None
    }
    fn test_connection(&self, _id: String) -> BoxFut<'_, Result<usize, String>> {
        Box::pin(async { Err("The Directory runs in the engine for now.".to_string()) })
    }
    fn run_import(&self, _j: String, _a: Arc<std::sync::atomic::AtomicBool>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn check_columns(&self, _f: PathBuf, _p: Value, _h: Vec<String>) -> BoxFut<'_, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn open_source<'a>(&'a self, _o: OpenSource<'a>) -> BoxFut<'a, Result<Box<dyn SourceChunks>, Fail>> {
        Box::pin(async { engine() })
    }
    fn prepare_normaliser<'a>(&'a self, _d: &'a mut Duck, _f: Vec<String>, _s: Vec<String>) -> BoxFut<'a, Result<(), Fail>> {
        Box::pin(async { engine() })
    }
    fn normalise_sql<'a>(&'a self, _d: &'a mut Duck, _v: &'a str, _m: &'a Value, _h: &'a [String]) -> BoxFut<'a, Result<String, Fail>> {
        Box::pin(async { engine() })
    }
    fn reject_reason_sql(&self, col: &str) -> String {
        col.to_string()
    }
    fn with_stub(&self, _kind: &str, _files: &[PathBuf]) -> String {
        String::new()
    }
    fn merge_fields(&self) -> Vec<String> {
        climbos_directory::local::model::MERGE_FIELDS.iter().map(|f| f.to_string()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::auth::Caller as ApiCaller;
    use crate::api::{Ctx, Request};
    use crate::db::testing::TempCluster;
    use crate::db::Role;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn the_database_calls_answer_through_the_router_and_the_rest_stays_with_the_engine() {
        let Some(c) = TempCluster::start() else { return };
        let dir = tempfile::tempdir().unwrap();
        tauri::async_runtime::block_on(async {
            let svc = c.service().await;
            let owner_client = crate::postgres::owner_client(c.socket(), crate::postgres::DATABASE).await.unwrap();
            let owner: String = owner_client.query_one("insert into auth.users (email, raw_user_meta_data) values ('o@example.com', '{}') returning id::text", &[]).await.unwrap().get(0);
            let member: String = owner_client.query_one("insert into auth.users (email, raw_user_meta_data) values ('m@example.com', '{}') returning id::text", &[]).await.unwrap().get(0);
            owner_client
                .batch_execute(&format!(
                    "insert into public.team_members (user_id, role, added_by) values ('{owner}', 'owner', '{owner}') on conflict (user_id) do update set role = 'owner';
                     insert into public.team_members (user_id, role, added_by) values ('{member}', 'member', '{owner}') on conflict (user_id) do update set role = 'member';"
                ))
                .await
                .unwrap();
            let ctx = Arc::new(Ctx::new(dir.path().to_path_buf(), None, Some(svc)));
            let mut r = Router::new();
            register(&mut r);
            let names = r.rpc_names();
            assert!(names.contains(&"climbos_data_licence_save".to_string()) && !names.contains(&"climbos_data_overview".to_string()));
            let ask = |name: &str, body: Value, sub: &str| Request {
                method: "POST".into(),
                path: format!("/rest/v1/rpc/{name}"),
                query: vec![],
                headers: BTreeMap::new(),
                body: body.to_string().into_bytes(),
                caller: ApiCaller { role: Role::Authenticated, claims: json!({ "sub": sub, "role": "authenticated" }) },
                ctx: ctx.clone(),
            };
            let rep = r.answer(ask("climbos_data_role", json!({}), &owner)).await;
            assert_eq!((rep.status, rep.body_json()), (200, json!({ "role": "owner" })));
            let rep = r.answer(ask("climbos_data_licences", json!({}), &member)).await;
            assert_eq!(rep.status, 403);
            assert_eq!(rep.body_json()["code"], "42501");
            assert_eq!(rep.body_json()["message"], "Only Owners and Admins can manage data.");
            let rep = r.answer(ask("climbos_data_licence_save", json!({ "source": "Leads Co", "ends_on": "2027-01-31" }), &owner)).await;
            assert_eq!((rep.status, rep.body_json()), (200, json!({ "ok": true })));
            let rep = r.answer(ask("climbos_data_licence_save", json!({ "source": "Leads Co", "ends_on": "soon" }), &owner)).await;
            assert_eq!((rep.status, rep.body_json()["message"].clone()), (400, json!("Choose the date the licence ends.")));
            let rep = r.answer(ask("climbos_data_licences", json!({}), &owner)).await;
            assert_eq!(rep.body_json()[0]["ends_on"], "2027-01-31");
            let rep = r.answer(ask("climbos_data_suppression_add", json!({ "value": "x@spam.io" }), &owner)).await;
            assert_eq!(rep.body_json(), json!({ "added": 1, "already": 0, "invalid": 0 }));
            let rep = r.answer(ask("climbos_data_retention_save", json!({ "rejects_days": 30 }), &owner)).await;
            assert_eq!(rep.body_json(), json!({ "rejects_days": 30, "job_logs_days": 90, "trash_days": 30 }));
            let rep = r.answer(ask("climbos_data_backup_settings", json!({ "keep": 3 }), &owner)).await;
            assert_eq!(rep.body_json(), json!({ "keep": 3, "nightly": true }));
            let rep = r.answer(ask("climbos_data_audit", json!({ "q": "licence" }), &owner)).await;
            assert!(rep.body_json().as_array().unwrap().iter().any(|a| a["action"] == "admin.data_licence_changed"));
        });
    }
}
