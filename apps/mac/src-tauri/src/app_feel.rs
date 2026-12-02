//! A Mac app, not a web page (the shell's half; the window's half is apps/web/src/desktop/shell/app-feel.ts).
//!
//! The release app's web view is never inspectable (no Inspect Element in any menu), never magnifies (pinch-zoom)
//! and never navigates back or forward on a two-finger swipe. climbOS Dev (`app.climbos.climbOS.dev`, built by
//! `scripts/build-local.mjs`) and `cargo tauri dev` keep Inspect Element, and each page they load is
//! marked `data-climbos-dev` so the window keeps the web view's own right-click menu and ⌘R there.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

/// climbOS Dev's bundle identifier (apps/mac/scripts/build-local.mjs `DEV_IDENTIFIER`).
pub const DEV_IDENTIFIER: &str = "app.climbos.climbOS.dev";

static DEV: AtomicBool = AtomicBool::new(false);

/// Whether this app is a development build: climbOS Dev, or `tauri dev` (the dev server). Any other build, a
/// `tauri build --debug` included, behaves as the release app.
pub fn is_dev_app(identifier: &str, tauri_dev: bool) -> bool {
    tauri_dev || identifier == DEV_IDENTIFIER
}

/// Sets the main window's web view up for this build. Call from `setup`.
pub fn install(app: &AppHandle) {
    let dev = is_dev_app(&app.config().identifier, tauri::is_dev());
    DEV.store(dev, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        configure(&window, dev);
    }
}

#[cfg(target_os = "macos")]
fn configure(window: &tauri::WebviewWindow, dev: bool) {
    use objc2::runtime::NSObjectProtocol;
    use objc2::{msg_send, sel};
    use objc2_web_kit::WKWebView;
    let _ = window.with_webview(move |webview| {
        // SAFETY: on macOS `inner()` is the window's live WKWebView, and this closure runs on the main thread.
        let wk: &WKWebView = unsafe { &*(webview.inner() as *const WKWebView) };
        // SAFETY: public WKWebView setters (isInspectable since macOS 13.3; climbOS needs 26).
        unsafe {
            wk.setInspectable(dev);
            wk.setAllowsMagnification(false);
            wk.setAllowsBackForwardNavigationGestures(false);
        }
        // Debug builds of wry also turn on WebKit's developer extras, which put Inspect Element in every menu
        // whatever isInspectable says (seen in a `tauri build --debug`); the release app turns them off too.
        // The setter has no public API; it's called only if this WebKit has it, and takes one BOOL.
        let prefs = unsafe { wk.configuration().preferences() };
        unsafe {
            if prefs.respondsToSelector(sel!(_setDeveloperExtrasEnabled:)) {
                let _: () = msg_send![&*prefs, _setDeveloperExtrasEnabled: dev];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn configure(_window: &tauri::WebviewWindow, _dev: bool) {}

/// After each page load in the main window: marks the page in development builds.
pub fn mark_page(webview: &tauri::Webview) {
    if DEV.load(Ordering::SeqCst) {
        let _ = webview.eval("document.documentElement.setAttribute('data-climbos-dev', '')");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_climbos_dev_and_tauri_dev_are_development_builds() {
        assert!(is_dev_app("app.climbos.climbOS.dev", false));
        assert!(is_dev_app("app.climbos.climbOS", true));
        assert!(!is_dev_app("app.climbos.climbOS", false));
        assert!(!is_dev_app("app.climbos.climbOS.developer", false));
    }
}
