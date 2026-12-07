//! Erasing a team's data on a Mac that was removed from it (docs/gaps-2026-12.md G43; owner 2026-12-07: "wipe the
//! team's data on the removed Mac at its next check-in").
//!
//! Only a verified removal notice gets here (sync/rotation.rs `judge`, called by the runtime): never a network error,
//! a refused token or a sign-out. The runtime writes the notice ([`schedule`]) and restarts climbOS; the next launch
//! erases before the database starts ([`run_pending`], from postgres.rs), so nothing holds the files open. If climbOS
//! stops half way, the marker is still there and the next launch finishes the job.
//!
//! Erased: the database (every workspace, contact and setting), stored files, backups (this Mac's and the working
//! space drive's), the Directory, and the team's keys and sign-in (team.json, identity.json, local-keys.json,
//! device-keys.json, the change-of-key records). Kept: the app itself, its logs, downloaded AI models, this Mac's
//! Background work setting and device id, and the notice, which the sign-in screen shows until someone signs in to
//! another team. climbOS then starts like a new install.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// What happened, for the sign-in screen (kept after the erase).
pub const NOTICE_FILE: &str = "team-removed.json";
/// Present until the erase has finished.
pub const PENDING_FILE: &str = "team-wipe-pending";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedNotice {
    pub team_id: String,
    /// Who removed this Mac's person (their email).
    pub by_email: String,
    /// When they did (ms).
    pub at: u64,
    pub epoch: u32,
    #[serde(default)]
    pub erased: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub erased_at: Option<u64>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(tmp, path)
}

/// Records a verified removal: the notice, then the marker the next launch erases on.
pub fn schedule(data_dir: &Path, notice: &RemovedNotice) -> std::io::Result<()> {
    write_atomic(&data_dir.join(NOTICE_FILE), &serde_json::to_string(notice).unwrap_or_default())?;
    std::fs::write(data_dir.join(PENDING_FILE), notice.team_id.as_bytes())
}

pub fn pending(data_dir: &Path) -> bool {
    data_dir.join(PENDING_FILE).is_file()
}

pub fn notice(data_dir: &Path) -> Option<RemovedNotice> {
    serde_json::from_str(&std::fs::read_to_string(data_dir.join(NOTICE_FILE)).ok()?).ok()
}

/// Someone signed in to a team again: the notice has done its job.
pub fn clear_notice(data_dir: &Path) {
    if !pending(data_dir) {
        let _ = std::fs::remove_file(data_dir.join(NOTICE_FILE));
    }
}

/// Files and folders in the data folder that hold the team's data.
pub const ERASED_FILES: [&str; 7] = ["team.json", "identity.json", "local-keys.json", "device-keys.json", "rotations.json", "rotation-pending.json", "postgres-move.json"];
/// `pg`, `pg-backups` and `postgres.moving`: the database from before 1.5 (PGlite) and its move, which would otherwise
/// be moved back in.
pub const ERASED_DIRS: [&str; 7] = ["postgres", "storage", "backups", "directory", "pg", "pg-backups", "postgres.moving"];

/// What [`run_pending`] erased.
#[derive(Debug, Default, PartialEq)]
pub struct Erased {
    pub paths: Vec<PathBuf>,
    pub failed: Vec<(PathBuf, String)>,
}

fn remove(path: &Path, out: &mut Erased) {
    let r = if path.is_dir() && !path.is_symlink() {
        std::fs::remove_dir_all(path)
    } else if path.exists() || path.is_symlink() {
        std::fs::remove_file(path)
    } else {
        return;
    };
    match r {
        Ok(()) => out.paths.push(path.to_path_buf()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => out.failed.push((path.to_path_buf(), e.to_string())),
    }
}

/// Erases the team's data if a removal is waiting (launch, before the database starts). None when nothing was due.
pub fn run_pending(data_dir: &Path) -> Option<Erased> {
    if !pending(data_dir) {
        return None;
    }
    let mut out = Erased::default();
    // The working space drive's backups (read where it is before the Directory folder goes).
    // The headless engine has no Directory or working space.
    #[cfg(feature = "app")]
    {
        let ws = crate::data::util::working_space(&data_dir.join("directory"));
        if let Some(ws) = ws {
            let b = Path::new(&ws).join(crate::data::backup_files::DRIVE_FOLDER);
            if b.exists() {
                remove(&b, &mut out);
            }
        }
    }
    for d in ERASED_DIRS {
        remove(&data_dir.join(d), &mut out);
    }
    for f in ERASED_FILES {
        remove(&data_dir.join(f), &mut out);
    }
    if out.failed.is_empty() {
        if let Some(mut n) = notice(data_dir) {
            n.erased = true;
            n.erased_at = Some(now_ms());
            let _ = write_atomic(&data_dir.join(NOTICE_FILE), &serde_json::to_string(&n).unwrap_or_default());
        }
        let _ = std::fs::remove_file(data_dir.join(PENDING_FILE));
        eprintln!("[team] removed from the team: erased {} items of the team's data", out.paths.len());
    } else {
        eprintln!("[team] removed from the team: {} items couldn't be erased yet (tried again at the next launch): {:?}", out.failed.len(), out.failed);
    }
    Some(out)
}

/// The sign-in screen's words for a notice.
pub fn screen_text(n: &RemovedNotice) -> (String, String) {
    let when = crate::db::values::iso_from_unix_ms(n.at as i64);
    let day = when.get(..10).unwrap_or("");
    let by = if n.by_email.is_empty() { "an Owner or Admin".to_string() } else { n.by_email.clone() };
    let detail = if n.erased {
        format!("{by} removed you from the team on {day}. climbOS erased the team's data on this Mac: its database, files, backups and Directory. Sign in to join another team.")
    } else {
        format!("{by} removed you from the team on {day}. climbOS is erasing the team's data on this Mac.")
    };
    ("You were removed from your team".into(), detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice() -> RemovedNotice {
        RemovedNotice { team_id: "t1".into(), by_email: "owner@x.test".into(), at: 1_796_000_000_000, epoch: 1, erased: false, erased_at: None }
    }

    #[test]
    fn nothing_is_erased_without_a_scheduled_removal() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("postgres")).unwrap();
        std::fs::write(dir.path().join("team.json"), "{}").unwrap();
        assert_eq!(run_pending(dir.path()), None);
        assert!(dir.path().join("postgres").is_dir() && dir.path().join("team.json").is_file());
    }

    #[test]
    fn a_scheduled_removal_erases_the_team_and_keeps_the_app_usable() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let ws = tempfile::tempdir().unwrap();
        for sub in ["postgres/base", "pg/base", "pg-backups/x", "storage/b", "backups/2026", "directory/people", "models/e5", "logs"] {
            std::fs::create_dir_all(d.join(sub)).unwrap();
        }
        std::fs::create_dir_all(ws.path().join("climbos-backups/x")).unwrap();
        std::fs::create_dir_all(ws.path().join("mine")).unwrap();
        std::fs::write(d.join("directory/working-space.json"), serde_json::json!({ "path": ws.path() }).to_string()).unwrap();
        for f in ["team.json", "identity.json", "local-keys.json", "device-keys.json", "rotations.json", "device.json", "background-work.json", "logs/climbos.log"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        schedule(d, &notice()).unwrap();
        assert!(pending(d));
        let out = run_pending(d).unwrap();
        assert!(out.failed.is_empty());
        for gone in ["postgres", "pg", "pg-backups", "storage", "backups", "directory", "team.json", "identity.json", "local-keys.json", "device-keys.json", "rotations.json"] {
            assert!(!d.join(gone).exists(), "{gone} should be erased");
        }
        assert!(!ws.path().join("climbos-backups").exists());
        for kept in ["models/e5", "logs/climbos.log", "device.json", "background-work.json"] {
            assert!(d.join(kept).exists(), "{kept} should stay");
        }
        assert!(ws.path().join("mine").exists(), "the rest of the drive stays");
        assert!(!pending(d));
        let n = super::notice(d).unwrap();
        assert!(n.erased && n.erased_at.is_some());
        let (title, detail) = screen_text(&n);
        assert_eq!(title, "You were removed from your team");
        assert!(detail.contains("owner@x.test") && detail.contains("erased"));
        // A second launch has nothing to do; signing in to another team clears the notice.
        assert_eq!(run_pending(d), None);
        clear_notice(d);
        assert!(super::notice(d).is_none());
    }
}
