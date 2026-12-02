//! Test help for the Rust tasks: a migrated temporary cluster with the job table (jobs-core.ts JOBS_SCHEMA, read from
//! the TypeScript so the two never differ), a context with captured log lines and a fake HTTP client, and seeding as
//! the cluster owner.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::db::Db;
use super::http::fake::FakeHttp;
use super::{Cancel, Env, JobInfo, TaskCtx, TaskLog};
use crate::db::testing::TempCluster;
use crate::db::{QueryRequest, Service};

pub struct Kit {
    /// Kept for its lifetime: the cluster stops when the kit is dropped.
    #[allow(dead_code)]
    pub cluster: TempCluster,
    pub app: Arc<Service>,
    pub owner: Arc<Service>,
}

/// The job table and add_job, exactly as the window's runner creates them.
pub fn jobs_schema() -> String {
    let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/jobs-core.ts")).unwrap();
    let start = ts.find("export const JOBS_SCHEMA = `").unwrap() + "export const JOBS_SCHEMA = `".len();
    let end = start + ts[start..].find("`;").unwrap();
    ts[start..end].to_string()
}

impl Kit {
    /// None without a Postgres build (the test then skips, as the db tests do).
    pub fn start() -> Option<Kit> {
        let cluster = TempCluster::start()?;
        let (app, owner) = tauri::async_runtime::block_on(async {
            let app = cluster.service().await;
            let owner = crate::db::open_standalone(None, cluster.owner_target(), 2).await.expect("owner service");
            owner.exec(&jobs_schema(), None).await.expect("jobs schema");
            (app, owner)
        });
        Some(Kit { cluster, app, owner })
    }

    pub fn db(&self) -> Db {
        Db::new(self.app.clone())
    }

    /// Runs SQL as the cluster owner (seeding past RLS).
    pub async fn owner(&self, sql: &str, params: &[Value]) -> Vec<Value> {
        self.owner.query(&QueryRequest { sql: sql.into(), params: params.to_vec(), ..Default::default() }).await.unwrap_or_else(|e| panic!("{sql}: {}", e.message)).rows
    }

    pub async fn owner_script(&self, sql: &str) {
        self.owner.exec(sql, None).await.unwrap_or_else(|e| panic!("{}", e.message));
    }

    pub fn ctx(&self, kind: &str, http: Arc<FakeHttp>, env: &[(&str, &str)]) -> (TaskCtx, Arc<Mutex<Vec<String>>>) {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let ctx = TaskCtx {
            db: self.db(),
            log: TaskLog::new(kind, Arc::new(move |l: &str| sink.lock().unwrap().push(l.to_string()))),
            cancel: Cancel::default(),
            job: JobInfo { id: "1".into(), kind: kind.into(), attempts: 1, max_attempts: 1, ..Default::default() },
            env: Arc::new(Env(env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<HashMap<_, _>>())),
            http,
            pages: None,
        };
        (ctx, lines)
    }
}

/// A workspace (and its owner in auth.users) to hang rows on. Returns (workspace id, user id).
pub async fn workspace(kit: &Kit, slug: &str) -> (String, String) {
    let user = kit.owner("insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id::text", &[Value::String(format!("{slug}@example.test"))]).await;
    let uid = user[0]["id"].as_str().unwrap().to_string();
    let ws = kit.owner("insert into public.workspaces (name, slug, created_by) values ($1, $1, $2::uuid) returning id::text", &[Value::String(slug.into()), Value::String(uid.clone())]).await;
    (ws[0]["id"].as_str().unwrap().to_string(), uid)
}
