//! Test helpers for the model's parts: a scratch folder and a small DuckDB with the model's macros.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use super::duckdb::{Boost, Duck, DuckOptions};
use super::keys::KEY_MACROS;
use super::model::{rank_macros, Trust};
use super::taxonomy::taxonomy_macros;

/// A folder removed when dropped.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(name: &str) -> TempDir {
        static N: AtomicU32 = AtomicU32::new(0);
        let p = std::env::temp_dir().join(format!("climbos-model-{name}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A DuckDB with a 1 GB cap and 2 threads in a scratch folder.
pub fn test_duck(name: &str) -> (TempDir, Duck) {
    test_duck_capped(name, "1GB")
}

pub fn test_duck_capped(name: &str, cap: &str) -> (TempDir, Duck) {
    let dir = TempDir::new(name);
    let duck = Duck::open(DuckOptions { temp_dir: dir.0.join("duck-tmp"), memory_limit: Some(cap.into()), threads: Some(2), boost: Boost::Off, ..Default::default() })
        .expect("duck");
    (dir, duck)
}

/// The model's macros (default trust, these free mail domains), as DirectoryModel defines them.
pub fn define_model(duck: &Duck, free_mail: &[&str]) {
    let free: Vec<String> = free_mail.iter().map(|s| s.to_string()).collect();
    let sql = rank_macros(&Trust::new(), &free) + KEY_MACROS + taxonomy_macros();
    duck.define("model", &sql).expect("model macros");
}
