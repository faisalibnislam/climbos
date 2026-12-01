//! One climbOS per data folder.
//!
//! Two copies of climbOS on the same data folder (say the installed app and a
//! development build, which share an identifier) would run two Postgres
//! engines on one database, and that corrupts it: on 2026-12-01 one engine's
//! catalog writes overwrote the other's and 60 functions went missing. The
//! single-instance plugin doesn't catch copies installed at different paths,
//! so the shell also takes an OS file lock on `<data>/climbos.lock` before it
//! opens anything in the folder, and holds it for as long as it runs. The OS
//! releases it when the process ends, crashes included, so a stale file never
//! blocks a launch. The file records who holds it, for the message the second
//! copy shows.
//!
//! The lock is a `flock`, which belongs to the open file, and a process the
//! shell starts gets a copy of every open file until it runs its program (the
//! copy then closes, as the file is close-on-exec). Closing our descriptor
//! while another thread is starting a process would leave the lock with that
//! copy for a moment, so `DataLock` unlocks explicitly when dropped: that
//! releases it for every copy at once. (Found by a test that failed about one
//! run in ten while another test started `pmset`.)

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const LOCK_FILE: &str = "climbos.lock";

/// The lock, held until the process exits.
static HELD: OnceLock<DataLock> = OnceLock::new();

/// A held data folder lock; dropping it unlocks (see the module notes).
#[derive(Debug)]
pub struct DataLock(File);

impl Drop for DataLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// Who has the folder open, as the holder wrote it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    pub pid: Option<u32>,
    pub app: Option<String>,
}

#[derive(Debug)]
pub enum LockError {
    /// Another climbOS has this data folder open.
    Held(Holder),
    /// The lock file couldn't be made or locked (permissions, disk).
    Io(String),
}

/// Locks `dir` for this process. Errors with `Held` when another process has it.
pub fn try_lock(dir: &Path) -> Result<DataLock, LockError> {
    std::fs::create_dir_all(dir).map_err(|e| LockError::Io(format!("{}: {e}", dir.display())))?;
    let path = dir.join(LOCK_FILE);
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .map_err(|e| LockError::Io(format!("{}: {e}", path.display())))?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Err(LockError::Held(read_holder(&mut file))),
        Err(TryLockError::Error(e)) => return Err(LockError::Io(format!("{}: {e}", path.display()))),
    }
    let me = format!(
        "pid={}\napp={}\n",
        std::process::id(),
        std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default()
    );
    let _ = file.set_len(0);
    let _ = file.seek(SeekFrom::Start(0));
    let _ = file.write_all(me.as_bytes());
    let _ = file.flush();
    Ok(DataLock(file))
}

/// Locks `dir` and keeps the lock for the rest of the process.
pub fn hold(dir: &Path) -> Result<(), LockError> {
    if HELD.get().is_some() {
        return Ok(());
    }
    let file = try_lock(dir)?;
    let _ = HELD.set(file);
    Ok(())
}

fn read_holder(file: &mut File) -> Holder {
    let mut text = String::new();
    let _ = file.seek(SeekFrom::Start(0));
    let _ = file.read_to_string(&mut text);
    let field = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    Holder { pid: field("pid=").and_then(|p| p.parse().ok()), app: field("app=") }
}

/// The app bundle's name from an executable path (".../climbOS Dev.app/Contents/MacOS/climbos-mac" -> "climbOS Dev").
pub fn app_name(exe: &str) -> Option<String> {
    PathBuf::from(exe)
        .ancestors()
        .find(|p| p.extension().is_some_and(|e| e == "app"))
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().into_owned()))
}

/// What the second copy tells the person.
pub fn message(holder: &Holder) -> String {
    let which = holder.app.as_deref().and_then(app_name).map(|n| format!(" (\u{201c}{n}\u{201d})")).unwrap_or_default();
    format!(
        "climbOS is already open{which}.\n\nOnly one copy can use your data at a time. Quit the other copy, then open this one again."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        // Per test and per process; a leftover from an earlier run with the same pid is removed first.
        let dir = std::env::temp_dir().join(format!("climbos-datalock-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn second_lock_on_the_same_folder_is_refused_and_names_the_holder() {
        let dir = scratch("second");
        let first = try_lock(&dir).expect("first lock");
        match try_lock(&dir) {
            Err(LockError::Held(h)) => {
                assert_eq!(h.pid, Some(std::process::id()));
                assert!(h.app.is_some());
            }
            other => panic!("expected Held, got {other:?}"),
        }
        drop(first);
        // Released when the holder goes away (as when the process ends).
        assert!(try_lock(&dir).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[test]
    fn dropping_the_lock_releases_it_even_while_a_child_holds_a_copy() {
        use std::os::fd::AsRawFd;
        let dir = scratch("copy");
        let first = try_lock(&dir).expect("first lock");
        // What a process started at that moment holds: another descriptor for the same open file.
        // SAFETY: dup on a descriptor we own; the copy is closed below.
        let copy = unsafe { libc::dup(first.0.as_raw_fd()) };
        assert!(copy >= 0);
        drop(first);
        assert!(try_lock(&dir).is_ok(), "the lock stayed with the copy");
        // SAFETY: closing the descriptor dup returned.
        unsafe { libc::close(copy) };
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn different_folders_dont_block_each_other() {
        let (a, b) = (scratch("a"), scratch("b"));
        let _la = try_lock(&a).expect("a");
        let _lb = try_lock(&b).expect("b");
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn a_leftover_lock_file_from_a_crash_does_not_block() {
        let dir = scratch("stale");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(LOCK_FILE), "pid=999999\napp=/Applications/climbOS.app/Contents/MacOS/climbos-mac\n").unwrap();
        assert!(try_lock(&dir).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn message_names_the_other_app() {
        let h = Holder { pid: Some(1), app: Some("/Users/x/Applications/climbOS Dev.app/Contents/MacOS/climbos-mac".into()) };
        assert!(message(&h).contains("\u{201c}climbOS Dev\u{201d}"));
        assert_eq!(app_name("/usr/bin/node"), None);
        assert!(message(&Holder { pid: None, app: None }).starts_with("climbOS is already open."));
    }
}
