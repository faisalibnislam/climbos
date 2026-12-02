//! climbOS's log on disk: `<data>/logs/climbos.log`. Opened from the Dock or Finder, a Mac app's standard error goes
//! nowhere, so when the engine stopped on 2026-12-02 nothing said why. Here this process's standard error is pointed
//! at a file when it goes nowhere (launched from the Dock or Finder: /dev/null; `climbos-mac` run in Terminal or by the
//! release checks, which read it through a pipe, still prints there); the engine and the tools
//! it starts inherit it, and the background window's console already comes here (background.rs `[window …]` lines).
//! One older file is kept: the log moves to `climbos.1.log` when it passes MAX_BYTES at launch.

use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 20 * 1024 * 1024;

/// The log file for a data folder.
pub fn path(data: &Path) -> PathBuf {
    data.join("logs").join("climbos.log")
}

/// Moves a log over MAX_BYTES aside (replacing the older one). Returns the path to append to.
pub fn rotate(data: &Path) -> std::io::Result<PathBuf> {
    let p = path(data);
    std::fs::create_dir_all(p.parent().unwrap_or(data))?;
    if std::fs::metadata(&p).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        std::fs::rename(&p, p.with_file_name("climbos.1.log"))?;
    }
    Ok(p)
}

/// Whether standard error goes nowhere: /dev/null (how launchd starts an app from the Dock or Finder) or closed. A
/// terminal, a pipe (the release's launch and performance checks read it) or a file keeps it.
#[cfg(unix)]
fn discarded() -> bool {
    // SAFETY: fstat fills `st` for descriptor 2; isatty only inspects it.
    unsafe {
        let mut st: libc::stat = std::mem::zeroed();
        if libc::fstat(2, &mut st) != 0 {
            return true;
        }
        (st.st_mode & libc::S_IFMT) == libc::S_IFCHR && libc::isatty(2) != 1
    }
}

/// Sends standard error to the log file when it would otherwise go nowhere (see `discarded`). Errors are printed and otherwise ignored.
pub fn install(data: &Path, version: &str) {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::fd::AsRawFd;
        if !discarded() {
            return;
        }
        let file = rotate(data).and_then(|p| std::fs::OpenOptions::new().create(true).append(true).open(p));
        match file {
            Ok(f) => {
                // SAFETY: dup2 points descriptor 2 at the open file; `f` is closed afterwards, 2 stays open.
                if unsafe { libc::dup2(f.as_raw_fd(), 2) } == -1 {
                    return;
                }
                let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                let _ = writeln!(std::io::stderr(), "\n=== climbOS {version} started (unix time {secs}, pid {}) ===", std::process::id());
            }
            Err(e) => eprintln!("Log file: {e}"),
        }
    }
    #[cfg(not(unix))]
    let _ = (data, version);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_big_log_moves_aside_at_launch() {
        let data = std::env::temp_dir().join(format!("climbos-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let p = rotate(&data).unwrap();
        assert_eq!(p, data.join("logs/climbos.log"));
        std::fs::write(&p, vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        rotate(&data).unwrap();
        assert!(!p.exists());
        assert!(data.join("logs/climbos.1.log").exists());
        let _ = std::fs::remove_dir_all(&data);
    }
}
