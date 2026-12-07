//! Timings and a scripted page tour for `scripts/perf-check.mjs`, only when
//! `CLIMBOS_PERF_TRACE=1` (otherwise every function here returns at once).
//!
//! - `[perf] <mark> <ms>` lines on stderr: milliseconds since the shell started
//!   (`setup`, then `page_loaded <ms> <url>` for every page the main window
//!   finishes loading).
//! - `CLIMBOS_PERF_NAV=<file>`: once the interface has loaded (climbos://), the main window
//!   follows that file. Its first line is the pause between pages in
//!   milliseconds, the rest are paths on the web app's address, visited in turn
//!   and round again. An empty file stops the tour (idle measurements). The
//!   file is read again every half second, so the script steers the tour. A
//!   line `!js <script>` runs the script in the page instead of navigating
//!   (scripts/click-through.mjs signs out this way, as the account menu does).

use std::sync::OnceLock;
use std::time::Instant;
#[cfg(feature = "app")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(feature = "app")]
use std::thread;
#[cfg(feature = "app")]
use std::time::Duration;

#[cfg(feature = "app")]
use tauri::{Manager, Url};

static START: OnceLock<Instant> = OnceLock::new();
#[cfg(feature = "app")]
static TOUR: AtomicBool = AtomicBool::new(false);

fn on() -> bool {
    std::env::var("CLIMBOS_PERF_TRACE").is_ok_and(|v| v == "1")
}

fn elapsed_ms() -> u128 {
    START.get().map_or(0, |t| t.elapsed().as_millis())
}

#[cfg(feature = "app")]
/// Called first thing in `run()`.
pub fn started() {
    let _ = START.set(Instant::now());
}

pub fn mark(name: &str) {
    if on() {
        eprintln!("[perf] {name} {}", elapsed_ms());
    }
}

#[cfg(feature = "app")]
/// The interface rather than the launch page: the bundle on the app's scheme (app_scheme.rs).
fn is_interface(url: &Url) -> bool {
    url.scheme() == crate::app_scheme::SCHEME
}

#[cfg(feature = "app")]
/// The tour file: the pause and the paths (an empty or missing file: none).
fn read_tour(file: &str) -> (u64, Vec<String>) {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let pause = lines.next().and_then(|l| l.parse().ok()).unwrap_or(3000);
    (pause, lines.filter(|l| l.starts_with('/') || l.starts_with("!js ")).map(str::to_string).collect())
}

#[cfg(feature = "app")]
pub fn page_loaded(webview: &tauri::Webview, url: &Url) {
    if !on() {
        return;
    }
    // Without the query: the launch address carries a one-time sign-in token.
    let mut shown = url.clone();
    shown.set_query(None);
    eprintln!("[perf] page_loaded {} {}", elapsed_ms(), shown);
    // The tour starts once the interface is showing (climbos://localhost).
    let Ok(file) = std::env::var("CLIMBOS_PERF_NAV") else { return };
    if !is_interface(url) || TOUR.swap(true, Ordering::SeqCst) {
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
            if let Some(script) = path.strip_prefix("!js ") {
                if let Some(window) = app.get_webview_window("main") {
                    eprintln!("[perf] eval {}", elapsed_ms());
                    let _ = window.eval(script);
                }
            } else if let (Some(window), Ok(to)) = (app.get_webview_window("main"), origin.join(path)) {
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
        std::fs::write(&dir, "1500\n/app/acme\n\nnot-a-path\n/admin\n!js location.reload()\n").unwrap();
        assert_eq!(read_tour(dir.to_str().unwrap()), (1500, vec!["/app/acme".to_string(), "/admin".to_string(), "!js location.reload()".to_string()]));
        std::fs::write(&dir, "").unwrap();
        assert_eq!(read_tour(dir.to_str().unwrap()), (3000, vec![]));
        let _ = std::fs::remove_file(&dir);
        assert_eq!(read_tour("/nonexistent/climbos-perf"), (3000, vec![]));
    }

    #[test]
    fn the_tour_starts_on_the_interface_not_the_launch_page() {
        assert!(is_interface(&Url::parse("climbos://localhost/app").unwrap()));
        assert!(!is_interface(&Url::parse("http://127.0.0.1:52011/app").unwrap()));
        assert!(!is_interface(&Url::parse("tauri://localhost").unwrap()));
    }
}
