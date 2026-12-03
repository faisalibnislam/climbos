//! The one-time move from PGlite to native PostgreSQL (docs/native-rust-plan.md section 2, "Moving existing data").
//!
//! PGlite 0.6.1 is PostgreSQL 19 compiled to WebAssembly, and its `<data>/pg` is an ordinary PostgreSQL 19 data folder
//! (same catalog version, page layout and alignment; checked in Phase 0). So nothing is dumped and restored: the native
//! server opens a copy of that folder as it is. The steps, each safe to repeat if climbOS stops part-way:
//!
//! 1. `<data>/pg` is moved (renamed, instantly) to `<data>/pg-backups/before-native-<time>`: the untouched original.
//! 2. A copy of it is made at `<data>/postgres.moving` (an APFS clone: instant and no extra disk until data changes).
//! 3. The native server starts on the copy (replaying PGlite's last changes if it didn't close cleanly), the
//!    `postgres` role becomes `climbos_owner`, the `postgres` database becomes `climbos`, climbOS's login role is added.
//! 4. Every table is read in full (every page's checksum and every compressed value checked), with progress, and the
//!    row counts are written to `<data>/postgres-move.json`.
//! 5. The server stops, and the copy becomes `<data>/postgres`.
//!
//! If any step fails, the original goes back to `<data>/pg` untouched, the launch screen says why, and the move runs
//! again at the next launch.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::postgres::{self, OWNER};

/// What the move has done so far (`<data>/postgres-move.json`).
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveState {
    pub started_at: u64,
    /// Where the original PGlite folder is kept.
    pub backup: Option<String>,
    pub moved_at: Option<u64>,
    #[serde(default)]
    pub tables: std::collections::BTreeMap<String, i64>,
    pub seconds: Option<f64>,
    pub failed: Option<String>,
}

fn state_path(data: &Path) -> PathBuf {
    data.join("postgres-move.json")
}

pub fn read_state(data: &Path) -> Option<MoveState> {
    serde_json::from_str(&fs::read_to_string(state_path(data)).ok()?).ok()
}

fn write_state(data: &Path, s: &MoveState) {
    let _ = fs::write(state_path(data), serde_json::to_string_pretty(s).unwrap_or_default());
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// A PGlite database waits to be moved: `<data>/pg` (or a backup a stopped move left) and no native cluster yet.
pub fn needed(data: &Path) -> bool {
    if postgres::cluster_dir(data).join("PG_VERSION").is_file() {
        return false;
    }
    data.join("pg").join("PG_VERSION").is_file() || pending_backup(data).is_some()
}

/// The original from a move that stopped after step 1.
fn pending_backup(data: &Path) -> Option<PathBuf> {
    let s = read_state(data)?;
    if s.moved_at.is_some() {
        return None;
    }
    let b = PathBuf::from(s.backup?);
    b.join("PG_VERSION").is_file().then_some(b)
}

/// A copy of `from` at `to`: an APFS clone when the disk can (instant), else a file-by-file copy.
pub fn clone_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let a = CString::new(from.as_os_str().as_bytes())?;
        let b = CString::new(to.as_os_str().as_bytes())?;
        // SAFETY: both are valid C strings; clonefile copies a whole folder tree copy-on-write.
        if unsafe { libc::clonefile(a.as_ptr(), b.as_ptr(), 0) } == 0 {
            return Ok(());
        }
    }
    copy_tree(from, to)
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let t = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &t)?;
        } else {
            fs::copy(e.path(), &t)?;
        }
    }
    Ok(())
}

/// Moves the PGlite database to native PostgreSQL. `progress(detail, Some((done, total)))` drives the launch screen.
pub async fn run(data: &Path, bin: &Path, socket: &Path, mut progress: impl FnMut(&str, Option<(u64, u64)>)) -> Result<(), String> {
    let t0 = std::time::Instant::now();
    let mut state = read_state(data).filter(|s| s.moved_at.is_none()).unwrap_or(MoveState { started_at: now(), ..Default::default() });
    progress("Moving your database to the new engine · keeping a copy of it first", None);

    // 1. The original out of the way, untouched (a stopped move left it in its backup folder already).
    let backup = match pending_backup(data) {
        Some(b) if !data.join("pg").exists() => b,
        _ => {
            let stamp = format!("{}", now());
            let b = data.join("pg-backups").join(format!("before-native-{stamp}"));
            fs::create_dir_all(b.parent().unwrap()).map_err(|e| format!("Couldn't make the backups folder: {e}"))?;
            fs::rename(data.join("pg"), &b).map_err(|e| format!("Couldn't set your database aside before moving it: {e}"))?;
            state.backup = Some(b.display().to_string());
            write_state(data, &state);
            b
        }
    };

    let result = move_from(data, bin, socket, &backup, &mut state, &mut progress).await;
    match result {
        Ok(()) => {
            state.moved_at = Some(now());
            state.seconds = Some(t0.elapsed().as_secs_f64());
            state.failed = None;
            write_state(data, &state);
            eprintln!("[postgres] moved PGlite's database in {:.1} s ({} tables); the original is at {}", t0.elapsed().as_secs_f64(), state.tables.len(), backup.display());
            Ok(())
        }
        Err(why) => {
            // Put the original back where it was, for the next try.
            let _ = fs::remove_dir_all(data.join("postgres.moving"));
            if !data.join("pg").exists() {
                let _ = fs::rename(&backup, data.join("pg"));
            }
            state.failed = Some(why.clone());
            state.backup = None;
            write_state(data, &state);
            Err(format!("Couldn't move your database to the new engine. Your data is unchanged; quit climbOS and open it again to retry: {why}"))
        }
    }
}

async fn move_from(data: &Path, bin: &Path, socket: &Path, backup: &Path, state: &mut MoveState, progress: &mut impl FnMut(&str, Option<(u64, u64)>)) -> Result<(), String> {
    // 2. A working copy.
    let staging = data.join("postgres.moving");
    let _ = fs::remove_dir_all(&staging);
    clone_dir(backup, &staging).map_err(|e| format!("Couldn't copy your database: {e}"))?;
    postgres::set_mode(&staging, 0o700).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(staging.join("postmaster.pid"));

    // 3. Open it natively and give it climbOS's roles and names.
    postgres::write_config(&staging, socket).map_err(|e| format!("Couldn't write the database settings: {e}"))?;
    progress("Moving your database to the new engine · opening it", None);
    // PGlite's superuser is "postgres" (the working copy is always fresh from the original).
    postgres::start_server(data, bin, &staging, socket, "postgres", |_| {}).await?;
    let out = adopt(socket).await;
    let counted = match out {
        Ok(()) => verify(socket, state, progress).await,
        Err(e) => Err(e),
    };
    // 5. Stop, and put the copy in place.
    postgres::shutdown(Duration::from_secs(30));
    postgres::reset_stopping();
    counted?;
    // The socket folder may sit where the cluster goes (`<data>/postgres/socket`); nothing else is there yet.
    let target = postgres::cluster_dir(data);
    if target.exists() && !target.join("PG_VERSION").exists() {
        fs::remove_dir_all(&target).map_err(|e| format!("Couldn't clear {}: {e}", target.display()))?;
    }
    fs::rename(&staging, &target).map_err(|e| format!("Couldn't put the moved database in place: {e}"))?;
    Ok(())
}

fn pg_err(e: tokio_postgres::Error) -> String {
    crate::db::DbError::from(e).to_string()
}

async fn connect(socket: &Path, user: &str, database: &str) -> Result<tokio_postgres::Client, String> {
    let t = crate::db::Target { socket_dir: socket.to_path_buf(), port: postgres::PORT, database: database.into(), user: user.into() };
    let (client, conn) = t.config("climbos-move").connect(tokio_postgres::NoTls).await.map_err(|e| format!("Couldn't connect to the moved database: {e}"))?;
    tauri::async_runtime::spawn(conn);
    Ok(client)
}

/// PGlite's `postgres` role and database become climbOS's `climbos_owner` and `climbos`; the app's role is added.
async fn adopt(socket: &Path) -> Result<(), String> {
    let pg = connect(socket, "postgres", "template1").await?;
    let renamed = pg.query_opt("select 1 from pg_roles where rolname = $1", &[&OWNER]).await.map_err(pg_err)?.is_some();
    if !renamed {
        // The session's own role can't be renamed, so a short-lived second superuser does it.
        pg.batch_execute("create role climbos_mover superuser login").await.map_err(pg_err)?;
        let mover = connect(socket, "climbos_mover", "template1").await?;
        mover.batch_execute(&format!("alter role postgres rename to {OWNER}")).await.map_err(|e| format!("Couldn't rename the database owner: {}", pg_err(e)))?;
        drop(mover);
        drop(pg);
        let owner = connect(socket, OWNER, "template1").await?;
        owner.batch_execute("drop role climbos_mover").await.map_err(pg_err)?;
        drop(owner);
    } else {
        drop(pg);
    }
    let owner = connect(socket, OWNER, "template1").await?;
    let has_climbos = owner.query_opt("select 1 from pg_database where datname = $1", &[&postgres::DATABASE]).await.map_err(pg_err)?.is_some();
    if !has_climbos {
        // Connections from the start-up check may still be closing.
        owner.batch_execute("select pg_terminate_backend(pid) from pg_stat_activity where datname = 'postgres' and pid <> pg_backend_pid()").await.map_err(pg_err)?;
        owner.batch_execute(&format!("alter database postgres rename to {}", postgres::DATABASE)).await.map_err(|e| format!("Couldn't rename the database: {}", pg_err(e)))?;
        owner.batch_execute("create database postgres").await.map_err(pg_err)?;
    }
    owner.batch_execute(postgres::APP_ROLE_SQL).await.map_err(|e| format!("Couldn't set up the database roles: {}", pg_err(e)))?;
    Ok(())
}

/// Reads every row of every table (each page's checksum and every compressed value) and records the row counts.
async fn verify(socket: &Path, state: &mut MoveState, progress: &mut impl FnMut(&str, Option<(u64, u64)>)) -> Result<(), String> {
    let c = connect(socket, OWNER, postgres::DATABASE).await?;
    let tables = c
        .query(
            "select format('%I.%I', n.nspname, c.relname), pg_total_relation_size(c.oid)::bigint
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where c.relkind in ('r', 'p', 'm') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
              order by 1",
            &[],
        )
        .await
        .map_err(|e| e.to_string())?;
    let total: i64 = tables.iter().map(|r| r.get::<_, i64>(1)).sum::<i64>().max(1);
    let mut done: i64 = 0;
    for r in &tables {
        let name: String = r.get(0);
        let size: i64 = r.get(1);
        progress(&format!("Moving your database to the new engine · checking {name}"), Some((done as u64, total as u64)));
        // Every column as text: reads every value, compressed ones included.
        let n: i64 = c
            .query_one(&format!("select count(*) from (select t::text from {name} t) x"), &[])
            .await
            .map_err(|e| format!("Couldn't read {name} after the move: {}", pg_err(e)))?
            .get(0);
        state.tables.insert(name, n);
        done += size;
    }
    progress("Moving your database to the new engine · done", Some((total as u64, total as u64)));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Moves a real PGlite database (CLIMBOS_PGLITE_FIXTURE: a `pg` folder PGlite wrote; the folder is copied first)
    /// and opens it natively: roles renamed, every table read, the app's role in, migrations up to date. Skipped
    /// without the fixture or the Postgres build.
    #[test]
    fn moves_a_pglite_database() {
        let _turn = postgres::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let (Some(fixture), bin) = (std::env::var_os("CLIMBOS_PGLITE_FIXTURE").map(PathBuf::from), PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("postgres/bin")) else { return };
        if !bin.join("postgres").is_file() {
            return;
        }
        let data = PathBuf::from(format!("/tmp/climbos-movetest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(&data).unwrap();
        clone_dir(&fixture, &data.join("pg")).unwrap();
        assert!(needed(&data));
        let socket = postgres::socket_dir(&data);
        let mut steps = 0;
        tauri::async_runtime::block_on(async {
            run(&data, &bin, &socket, |_, _| steps += 1).await.unwrap();
        });
        assert!(steps > 2);
        assert!(!needed(&data));
        assert!(!data.join("pg").exists());
        let state = read_state(&data).unwrap();
        assert!(state.moved_at.is_some());
        // The fixture's biggest table (directory_clean_values in the owner's copy, companies in a synthetic one).
        let (big, rows) = state.tables.iter().filter(|(t, _)| t.starts_with("public.")).max_by_key(|(_, n)| **n).map(|(t, n)| (t.clone(), *n)).unwrap();
        assert!(rows > 0);
        assert!(PathBuf::from(state.backup.unwrap()).join("PG_VERSION").is_file());
        // The moved database opens like any other: the app's role works and nothing is left to migrate.
        let cluster = postgres::cluster_dir(&data);
        postgres::write_config(&cluster, &socket).unwrap();
        let migrations = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supabase/migrations");
        tauri::async_runtime::block_on(async {
            postgres::start_server(&data, &bin, &cluster, &socket, OWNER, |_| {}).await.unwrap();
            let mut pending = 0;
            postgres::prepare(&socket, &migrations, |_, _, _| pending += 1).await.unwrap();
            assert_eq!(pending, 0);
            let app = connect(&socket, postgres::APP_ROLE, postgres::DATABASE).await.unwrap();
            let owner_c = connect(&socket, OWNER, postgres::DATABASE).await.unwrap();
            let n: i64 = owner_c.query_one(&format!("select count(*) from {big}"), &[]).await.unwrap().get(0);
            assert_eq!(n, rows);
            let owner: String = app.query_one("select pg_get_userbyid(proowner)::text from pg_proc where proname = 'create_workspace' limit 1", &[]).await.unwrap().get(0);
            assert_eq!(owner, OWNER);
        });
        postgres::shutdown(Duration::from_secs(10));
        postgres::reset_stopping();
        let _ = fs::remove_dir_all(&data);
    }
}
