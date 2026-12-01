//! Timings and a scripted page tour for `scripts/perf-check.mjs`, only when
//! `CLIMBOS_PERF_TRACE=1` (otherwise every function here returns at once).
//!
//! - `[perf] <mark> <ms>` lines on stderr: milliseconds since the shell started
//!   (`setup`, then `page_loaded <ms> <url>` for every page the main window
//!   finishes loading).
//! - `CLIMBOS_PERF_NAV=<file>`: once the web app has loaded, the main window
//!   follows that file. Its first line is the pause between pages in
//!   milliseconds, the rest are paths on the web app's address, visited in turn
//!   and round again. An empty file stops the tour (idle measurements). The
//!   file is read again every half second, so the script steers the tour.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{Manager, Url};

static START: OnceLock<Instant> = OnceLock::new();
static TOUR: AtomicBool = AtomicBool::new(false);

fn on() -> bool {
    std::env::var("CLIMBOS_PERF_TRACE").is_ok_and(|v| v == "1")
}

fn elapsed_ms() -> u128 {
    START.get().map_or(0, |t| t.elapsed().as_millis())
}

/// Called first thing in `run()`.
pub fn started() {
    let _ = START.set(Instant::now());
}

pub fn mark(name: &str) {
    if on() {
        eprintln!("[perf] {name} {}", elapsed_ms());
    }
}

/// The tour file: the pause and the paths (an empty or missing file: none).
fn read_tour(file: &str) -> (u64, Vec<String>) {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let pause = lines.next().and_then(|l| l.parse().ok()).unwrap_or(3000);
    (pause, lines.filter(|l| l.starts_with('/')).map(str::to_string).collect())
}

pub fn page_loaded(webview: &tauri::Webview, url: &Url) {
    if !on() {
        return;
    }
    // Without the query: the launch address carries a one-time sign-in token.
    let mut shown = url.clone();
    shown.set_query(None);
    eprintln!("[perf] page_loaded {} {}", elapsed_ms(), shown);
    // The tour starts once the web app (on 127.0.0.1) is showing.
    let Ok(file) = std::env::var("CLIMBOS_PERF_NAV") else { return };
    if url.host_str() != Some("127.0.0.1") || TOUR.swap(true, Ordering::SeqCst) {
        return;
    }
    let mut origin = url.clone();
    origin.set_path("/");
    origin.set_query(None);
    let app = webview.app_handle().clone();
    thread::spawn(move || {
        let mut i = 0usize;
        loop {
            let (pause, paths) = read_tour(&file);
            if paths.is_empty() {
                i = 0;
                thread::sleep(Duration::from_millis(500));
                continue;
            }
            let path = &paths[i % paths.len()];
            i += 1;
            if let (Some(window), Ok(to)) = (app.get_webview_window("main"), origin.join(path)) {
                eprintln!("[perf] navigate {} {}", elapsed_ms(), to);
                let _ = window.navigate(to);
            }
            thread::sleep(Duration::from_millis(pause.max(200)));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tour_file_is_a_pause_then_paths() {
        let dir = std::env::temp_dir().join(format!("climbos-perf-{}", std::process::id()));
        std::fs::write(&dir, "1500\n/app/acme\n\nnot-a-path\n/admin\n").unwrap();
        assert_eq!(read_tour(dir.to_str().unwrap()), (1500, vec!["/app/acme".to_string(), "/admin".to_string()]));
        std::fs::write(&dir, "").unwrap();
        assert_eq!(read_tour(dir.to_str().unwrap()), (3000, vec![]));
        let _ = std::fs::remove_file(&dir);
        assert_eq!(read_tour("/nonexistent/climbos-perf"), (3000, vec![]));
    }
}
