//! The async runtime every part of the app spawns on. In the Mac app it is Tauri's (`tauri::async_runtime`, one
//! multi-threaded tokio runtime); the headless cloud engine (feature `engine`, no Tauri) has its own tokio runtime
//! with the same calls, so the database, team sync and the job runner run unchanged in both.

#[cfg(feature = "app")]
pub use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};

#[cfg(not(feature = "app"))]
mod own {
    use std::future::Future;
    use std::sync::OnceLock;

    pub use tokio::task::JoinHandle;

    fn runtime() -> &'static tokio::runtime::Runtime {
        static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
        RT.get_or_init(|| tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("climbos-rt").build().expect("climbOS couldn't start its async runtime"))
    }

    pub fn spawn<F>(f: F) -> JoinHandle<F::Output>
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        runtime().spawn(f)
    }

    pub fn spawn_blocking<F, R>(f: F) -> JoinHandle<R>
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        runtime().spawn_blocking(f)
    }

    /// Runs a future to its end on the runtime (never from inside one of its tasks, as with Tauri's).
    pub fn block_on<F: Future>(f: F) -> F::Output {
        runtime().block_on(f)
    }
}

#[cfg(not(feature = "app"))]
pub use own::{block_on, spawn, spawn_blocking, JoinHandle};
