//! pg_dump's custom (-Fc), directory (-Fd) and tar (-Ft) archives (src/engine/directory/pg-restore.ts,
//! docs/Plan.md 10.14). climbOS doesn't bundle PostgreSQL's tools: when pg_restore is on this Mac, the readers
//! (crate::sources::pgdump) run it to convert the archive to plain SQL as a stream, which the dump reader parses
//! (never runs). It's looked for here, so the app's own environment (CLIMBOS_PG_RESTORE) counts.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn executable(p: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = std::ffi::CString::new(p.as_os_str().as_bytes()) else { return false };
    // SAFETY: a valid C string; access() only reads it.
    let ok = unsafe { libc::access(c.as_ptr(), libc::X_OK) } == 0;
    ok && std::fs::metadata(p).map(|m| m.is_file()).unwrap_or(false)
}

fn names(dir: &str) -> Vec<String> {
    std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// Where pg_restore is on this Mac (PATH, Homebrew, Postgres.app, the EDB installer), or None.
pub fn find_pg_restore() -> Option<String> {
    find_pg_restore_in(&std::env::vars().collect())
}

/// The same, with the environment given (tests).
pub fn find_pg_restore_in(env: &HashMap<String, String>) -> Option<String> {
    if let Some(p) = env.get("CLIMBOS_PG_RESTORE").filter(|p| !p.is_empty()) {
        return executable(Path::new(p)).then(|| p.clone());
    }
    let mut dirs: Vec<PathBuf> = env.get("PATH").map(|p| p.split(':').map(PathBuf::from).collect()).unwrap_or_default();
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/Applications/Postgres.app/Contents/Versions/latest/bin"] {
        dirs.push(PathBuf::from(d));
    }
    let versioned = regex::Regex::new(r"^(postgresql|libpq)(@\d+)?$").unwrap();
    for base in ["/opt/homebrew/opt", "/usr/local/opt"] {
        let mut found: Vec<String> = names(base).into_iter().filter(|x| versioned.is_match(x)).collect();
        // JavaScript's sort(): by UTF-16 code units.
        found.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        for d in found.into_iter().rev() {
            dirs.push(Path::new(base).join(d).join("bin"));
        }
    }
    let mut edb = names("/Library/PostgreSQL");
    // Newest version first (by number).
    edb.sort_by(|a, b| b.parse::<f64>().unwrap_or(f64::NAN).partial_cmp(&a.parse::<f64>().unwrap_or(f64::NAN)).unwrap_or(std::cmp::Ordering::Equal));
    for v in edb {
        dirs.push(Path::new("/Library/PostgreSQL").join(v).join("bin"));
    }
    dirs.into_iter().filter(|d| !d.as_os_str().is_empty()).map(|d| d.join("pg_restore")).find(|p| executable(p)).map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_pg_restore_on_the_path_or_where_it_is_told() {
        let dir = std::env::temp_dir().join(format!("climbos-pgr-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join("pg_restore");
        std::fs::write(&bin, "#!/bin/sh\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env = |k: &str, v: &str| HashMap::from([(k.to_string(), v.to_string())]);
        assert_eq!(find_pg_restore_in(&env("CLIMBOS_PG_RESTORE", bin.to_str().unwrap())).as_deref(), bin.to_str());
        // Told where it is and it isn't there: no looking elsewhere.
        assert_eq!(find_pg_restore_in(&env("CLIMBOS_PG_RESTORE", "/nowhere/pg_restore")), None);
        assert_eq!(find_pg_restore_in(&env("PATH", &format!("/nowhere:{}", dir.display()))).as_deref(), bin.to_str());
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_ne!(find_pg_restore_in(&env("PATH", dir.to_str().unwrap())).as_deref(), bin.to_str());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
