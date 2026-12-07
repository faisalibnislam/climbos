//! The page reader for the Rust tasks: pages that build themselves in the browser (packages/leads/src/render.ts
//! `PageRenderer`), rendered by the app's hidden window (page_reader.rs). The app sets it once at startup
//! (`set_page_reader`); every run's `TaskCtx::pages` carries it. Tests pass a fake, and without one (no app, a
//! plain build) the tasks read plain pages only, as the TypeScript does with `render: null`.
//!
//! As apps/mac/src/engine/page-reader.ts makeShellRenderer: at most three pages at once, a 15-second settle, the
//! bot's user agent, and `None` for anything that couldn't be read. Checking that the address (and the address it
//! ended on) is public is the caller's job, with its HTTP client's DNS (leads_http.rs `assert_public_url`).

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

/// A rendered page: its HTML after scripts ran and the address it ended on.
#[derive(Debug, Clone, PartialEq)]
pub struct RenderedPage {
    pub html: String,
    pub url: String,
}

pub type PageFuture<'a> = Pin<Box<dyn Future<Output = Option<RenderedPage>> + Send + 'a>>;

/// Renders one page in a browser; `None` when it couldn't.
pub trait PageReader: Send + Sync {
    fn render(&self, url: String) -> PageFuture<'_>;
}

static READER: OnceLock<Arc<dyn PageReader>> = OnceLock::new();

/// Set once by the app at startup (lib.rs); later calls are ignored.
pub fn set_page_reader(reader: Arc<dyn PageReader>) {
    let _ = READER.set(reader);
}

/// The app's page reader, when the app set one.
pub fn page_reader() -> Option<Arc<dyn PageReader>> {
    READER.get().cloned()
}

#[cfg(feature = "app")]
/// The app's hidden-window reader (page_reader.rs `render`, which blocks: run on a blocking thread).
pub struct AppPageReader {
    app: tauri::AppHandle,
    slots: Arc<tokio::sync::Semaphore>,
}

#[cfg(feature = "app")]
impl AppPageReader {
    pub const TIMEOUT_MS: u64 = 15_000;

    pub fn new(app: tauri::AppHandle) -> Self {
        AppPageReader { app, slots: Arc::new(tokio::sync::Semaphore::new(3)) }
    }
}

#[cfg(feature = "app")]
impl PageReader for AppPageReader {
    fn render(&self, url: String) -> PageFuture<'_> {
        Box::pin(async move {
            let _slot = self.slots.clone().acquire_owned().await.ok()?;
            let app = self.app.clone();
            let params = serde_json::json!({ "url": url, "timeoutMs": Self::TIMEOUT_MS, "userAgent": super::intel::leads_http::BOT_USER_AGENT });
            let out = crate::rt::spawn_blocking(move || crate::page_reader::render(&app, &params)).await.ok()?.ok()?;
            let html = out.get("html").and_then(serde_json::Value::as_str).filter(|h| !h.is_empty())?.to_string();
            let end = out.get("url").and_then(serde_json::Value::as_str).filter(|u| !u.is_empty()).map(str::to_string).unwrap_or(url);
            Some(RenderedPage { html, url: end })
        })
    }
}

#[cfg(test)]
pub mod fake {
    use super::*;
    use std::sync::Mutex;

    /// Answers from a list of (address, page); records every address asked.
    #[derive(Default)]
    pub struct FakePages {
        pub pages: Mutex<Vec<(String, RenderedPage)>>,
        pub asked: Mutex<Vec<String>>,
    }

    impl FakePages {
        pub fn new(pages: &[(&str, &str)]) -> Arc<Self> {
            Arc::new(FakePages { pages: Mutex::new(pages.iter().map(|(u, h)| (u.to_string(), RenderedPage { html: h.to_string(), url: u.to_string() })).collect()), asked: Mutex::new(Vec::new()) })
        }
    }

    impl PageReader for FakePages {
        fn render(&self, url: String) -> PageFuture<'_> {
            self.asked.lock().unwrap().push(url.clone());
            let found = self.pages.lock().unwrap().iter().find(|(u, _)| *u == url).map(|(_, p)| p.clone());
            Box::pin(async move { found })
        }
    }
}
