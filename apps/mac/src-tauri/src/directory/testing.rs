//! Test helpers: a temporary Postgres 19 cluster with the Directory's tables, and a scratch Directory folder.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use climbos_directory::local::{Boost, Duck, DuckOptions};

use super::pg::Pg;
use crate::db::testing::TempCluster;

/// A migrated cluster plus the app's and the owner's services on it; None when there's no Postgres build (skip).
pub struct TestDb {
    pub cluster: TempCluster,
    pub pg: Pg,
}

impl TestDb {
    pub fn start() -> Option<TestDb> {
        let cluster = TempCluster::start()?;
        let (svc, owner) = tauri::async_runtime::block_on(async {
            let svc = cluster.service().await;
            let owner = crate::db::open_standalone(None, cluster.owner_target(), 2).await.expect("owner service");
            (svc, owner)
        });
        Some(TestDb { pg: Pg::new(svc, Some(owner)), cluster })
    }
}

/// An empty folder for a Directory, removed when dropped.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new(name: &str) -> Scratch {
        static N: AtomicU32 = AtomicU32::new(0);
        let p = std::env::temp_dir().join(format!("climbos-dir-{name}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        Scratch(p)
    }

    /// A small DuckDB for tests (1 GB cap, 2 threads, no boost) with its temp folder in this one.
    pub fn duck(&self) -> Duck {
        Duck::open(DuckOptions { temp_dir: self.0.join("directory").join("tmp"), memory_limit: Some("1GB".into()), threads: Some(2), boost: Boost::Off, ..Default::default() })
            .expect("duck")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
