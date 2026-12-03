//! The native database inside a backup (new with native Postgres, docs/native-rust-plan.md section 3): every backup
//! also takes a `pg_dump` of the whole workspace database in custom format with the bundled pg_dump, as climbos_owner
//! over the Unix socket, checksummed like the Directory's files. The weekly test restore checks it can be read
//! (`pg_restore --list`), and an Owner can put the whole database back to it with pg_restore (one transaction: all or
//! nothing).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use super::jobs::Fail;

/// The dump's name in a snapshot's db/ folder.
pub const DUMP_FILE: &str = "postgres.dump";

/// How to reach the native database's tools: the bundled programs and the server's socket folder.
#[derive(Debug, Clone)]
pub struct PgTools {
    pub bin: PathBuf,
    pub socket: PathBuf,
    pub port: u16,
    pub database: String,
    pub owner: String,
}

impl PgTools {
    pub fn new(bin: PathBuf, socket: PathBuf) -> PgTools {
        PgTools { bin, socket, port: crate::postgres::PORT, database: crate::postgres::DATABASE.into(), owner: crate::postgres::OWNER.into() }
    }

    pub(crate) fn cmd(&self, program: &str) -> Command {
        let mut c = Command::new(self.bin.join(program));
        c.arg("-h").arg(&self.socket).arg("-p").arg(self.port.to_string()).arg("-U").arg(&self.owner);
        // The bundled libraries next to the programs (build-postgres.mjs puts lib/ beside bin/).
        if let Some(lib) = self.bin.parent().map(|p| p.join("lib")) {
            c.env("DYLD_LIBRARY_PATH", lib);
        }
        c.env_remove("PGPASSWORD").env("PGCONNECT_TIMEOUT", "10");
        c
    }
}

pub(crate) fn stderr_line(out: &std::process::Output) -> String {
    let e = String::from_utf8_lossy(&out.stderr);
    e.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").chars().take(500).collect()
}

/// Dumps the whole database to `file` (custom format, compressed); (bytes, ms).
pub fn dump(tools: &PgTools, file: &Path) -> Result<(u64, u64), Fail> {
    let t0 = Instant::now();
    if let Some(d) = file.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    let out = tools.cmd("pg_dump").args(["-F", "c", "-Z", "6", "--no-sync", "-d"]).arg(&tools.database).arg("-f").arg(&tmp).output().map_err(|e| Fail::Other(format!("pg_dump didn't start: {e}")))?;
    if !out.status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(Fail::Other(format!("The database dump failed: {}", stderr_line(&out))));
    }
    std::fs::rename(&tmp, file)?;
    Ok((std::fs::metadata(file)?.len(), t0.elapsed().as_millis() as u64))
}

/// Checks a dump can be read: pg_restore lists its contents; how many entries.
pub fn check(tools: &PgTools, file: &Path) -> Result<usize, String> {
    let mut c = Command::new(tools.bin.join("pg_restore"));
    if let Some(lib) = tools.bin.parent().map(|p| p.join("lib")) {
        c.env("DYLD_LIBRARY_PATH", lib);
    }
    let out = c.arg("--list").arg(file).output().map_err(|e| format!("pg_restore didn't start: {e}"))?;
    if !out.status.success() {
        return Err(format!("its database dump can't be read ({})", stderr_line(&out)));
    }
    let n = String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.starts_with(';') && !l.trim().is_empty()).count();
    if n == 0 {
        return Err("its database dump is empty".into());
    }
    Ok(n)
}

/// Puts the whole database back to the dump: every object dropped and created again in one transaction, so a failure
/// leaves the database as it was.
pub fn restore(tools: &PgTools, file: &Path) -> Result<u64, Fail> {
    let t0 = Instant::now();
    let out = tools
        .cmd("pg_restore")
        .args(["--clean", "--if-exists", "--single-transaction", "--exit-on-error", "-d"])
        .arg(&tools.database)
        .arg(file)
        .output()
        .map_err(|e| Fail::Other(format!("pg_restore didn't start: {e}")))?;
    if !out.status.success() {
        return Err(Fail::Permanent(format!("Restoring the database failed, so it was left as it was: {}", stderr_line(&out))));
    }
    Ok(t0.elapsed().as_millis() as u64)
}
