//! A throwaway native PostgreSQL cluster for Rust tests (the Rust side of tests/pg-cluster.ts): initdb in /tmp, start
//! on a Unix socket, roles and every migration applied as the owner, then a database service on it. Each cluster is
//! its own server (pg_ctl), so tests can run side by side; it stops and is removed when dropped.
//!
//! ```ignore
//! let Some(c) = TempCluster::start() else { return }; // no Postgres build: skip
//! tauri::async_runtime::block_on(async {
//!     let svc = c.service().await;               // Arc<Service> as climbos_app
//!     let client = svc.client().await.unwrap();   // deadpool Object → tokio_postgres::Client
//!     client.batch_execute("begin").await.unwrap();
//!     crate::db::as_role(&client, Role::Authenticated, Some(&json!({ "sub": uid }))).await.unwrap();
//! });
//! ```
//!
//! The binaries: CLIMBOS_PG_BIN, else src-tauri/postgres/bin (node apps/mac/scripts/build-postgres.mjs).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use super::{Service, Target};
use crate::postgres::{self, APP_ROLE, DATABASE, OWNER, PORT};

pub struct TempCluster {
    pub dir: PathBuf,
    pub bin: PathBuf,
    pub socket: PathBuf,
}

/// The Postgres build's programs, if there is one.
pub fn pg_bin() -> Option<PathBuf> {
    let env = std::env::var_os("CLIMBOS_PG_BIN").filter(|v| !v.is_empty()).map(PathBuf::from);
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("postgres").join("bin");
    [env, Some(dev)].into_iter().flatten().find(|d| d.join("postgres").is_file())
}

pub fn migrations_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supabase/migrations")
}

impl TempCluster {
    /// A migrated cluster, or None when there's no Postgres build (the test should then skip).
    pub fn start() -> Option<TempCluster> {
        static N: AtomicU32 = AtomicU32::new(0);
        let bin = pg_bin()?;
        let dir = PathBuf::from(format!("/tmp/climbos-rt-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let cluster = dir.join("data");
        postgres::init_cluster(&bin, &cluster).expect("initdb");
        let socket = dir.clone();
        postgres::write_config(&cluster, &socket).expect("config");
        // Tests needn't survive a power cut.
        std::fs::write(cluster.join("postgresql.auto.conf"), "fsync = off\nsynchronous_commit = off\nfull_page_writes = off\n").unwrap();
        let ok = Command::new(bin.join("pg_ctl"))
            .arg("-D")
            .arg(&cluster)
            .arg("-l")
            .arg(dir.join("postgres.log"))
            .args(["-w", "-t", "60", "start"])
            .stdout(Stdio::null())
            .status()
            .expect("pg_ctl")
            .success();
        assert!(ok, "the test cluster didn't start (see {}/postgres.log)", dir.display());
        let c = TempCluster { dir, bin, socket };
        tauri::async_runtime::block_on(postgres::prepare(&c.socket, &migrations_dir(), |_, _, _| {})).expect("migrations");
        Some(c)
    }

    /// How climbOS's login role reaches it.
    pub fn app_target(&self) -> Target {
        Target { socket_dir: self.socket.clone(), port: PORT, database: DATABASE.into(), user: APP_ROLE.into() }
    }

    /// How the owner (superuser) reaches it.
    pub fn owner_target(&self) -> Target {
        Target { socket_dir: self.socket.clone(), port: PORT, database: DATABASE.into(), user: OWNER.into() }
    }

    /// A database service on this cluster (not the app's global one): pool, transactions, LISTEN.
    pub async fn service(&self) -> Arc<Service> {
        super::open_standalone(None, self.app_target(), 8).await.expect("database service")
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }
}

impl Drop for TempCluster {
    fn drop(&mut self) {
        let _ = Command::new(self.bin.join("pg_ctl")).arg("-D").arg(self.dir.join("data")).args(["-m", "immediate", "-w", "stop"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{as_role, QueryRequest, Role};
    use serde_json::json;

    #[test]
    fn a_temp_cluster_serves_requests_under_rls() {
        let Some(c) = TempCluster::start() else { return };
        tauri::async_runtime::block_on(async {
            let svc = c.service().await;
            let client = svc.client().await.unwrap();
            client.batch_execute("begin").await.unwrap();
            as_role(&client, Role::Authenticated, Some(&json!({ "sub": "00000000-0000-0000-0000-000000000009" }))).await.unwrap();
            let row = client.query_one("select auth.uid()::text, current_user::text", &[]).await.unwrap();
            assert_eq!(row.get::<_, String>(0), "00000000-0000-0000-0000-000000000009");
            assert_eq!(row.get::<_, String>(1), "authenticated");
            client.batch_execute("rollback").await.unwrap();
            let r = svc.query(&QueryRequest { sql: "select count(*)::int as n from climbos_local.migrations".into(), ..Default::default() }).await.unwrap();
            assert!(r.rows[0]["n"].as_i64().unwrap() > 100);
        });
    }
}
