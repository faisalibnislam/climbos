//! Several "Macs" for sync tests: one migrated test cluster (db/testing.rs) with a database per Mac, each copied from
//! the migrated one, and a database service on each.

use std::sync::Arc;

use crate::db::testing::TempCluster;
use crate::db::{Service, Target};

pub struct Macs {
    /// Kept so the cluster lives as long as the test.
    #[allow(dead_code)]
    pub cluster: TempCluster,
    pub services: Vec<Arc<Service>>,
    #[allow(dead_code)]
    pub targets: Vec<Target>,
}

impl Macs {
    /// `n` databases with every migration (None without a Postgres build: the test skips).
    pub fn start(n: usize) -> Option<Macs> {
        Self::start_with(n, "")
    }

    /// `n` databases; `setup` runs as the owner on the template first (extra tables for a test).
    pub fn start_with(n: usize, setup: &str) -> Option<Macs> {
        let cluster = TempCluster::start()?;
        let setup = setup.to_string();
        let (services, targets) = tauri::async_runtime::block_on(async {
            let owner = cluster.owner_target();
            if !setup.is_empty() {
                let (c, conn) = owner.config("setup").connect(tokio_postgres::NoTls).await.unwrap();
                let h = tauri::async_runtime::spawn(conn);
                c.batch_execute(&setup).await.unwrap();
                drop(c);
                let _ = h.await;
            }
            let mut admin = owner.clone();
            admin.database = "postgres".into();
            let (c, conn) = admin.config("setup").connect(tokio_postgres::NoTls).await.unwrap();
            let h = tauri::async_runtime::spawn(conn);
            let mut services = Vec::new();
            let mut targets = Vec::new();
            for i in 0..n {
                let name = format!("mac{i}");
                c.batch_execute(&format!("create database {name} template {} owner {}", owner.database, owner.user)).await.unwrap();
                let mut t = cluster.app_target();
                t.database = name;
                services.push(crate::db::open_standalone(None, t.clone(), 6).await.expect("database service"));
                targets.push(t);
            }
            drop(c);
            let _ = h.await;
            (services, targets)
        });
        Some(Macs { cluster, services, targets })
    }
}
