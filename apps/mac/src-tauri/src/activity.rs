//! Keeps macOS from throttling work the person started (App Nap) while it runs.
//!
//! Since 1.5 the Directory's DuckDB and every job run inside the app itself, and macOS naps an app whose windows are
//! hidden, minimised or covered: its threads drop to a low priority and its timers are coalesced, so an import started
//! and then left in the background could take far longer (the TypeScript's DuckDB ran in a child process macOS never
//! napped). [`Activity`] holds an NSProcessInfo activity (`beginActivityWithOptions:reason:` with
//! NSActivityUserInitiatedAllowingIdleSystemSleep) until it is dropped: no App Nap, but the Mac may still sleep when idle
//! and the display is never kept awake. Elsewhere than macOS it does nothing.
//!
//! Only work the person started holds one ([`PERSON_STARTED_KINDS`], applied by the job runner in api/jobs.rs). Work
//! that runs only when the Mac is idle (the duplicate AI check, housekeeping, watches) stays throttle-able.

use std::sync::Arc;

/// Job kinds the person starts that can run for a long time: they keep the app awake for as long as they run.
pub const PERSON_STARTED_KINDS: &[&str] = &[
    // The Directory: import, rebuild, company import, AI clean-up, enrichment, delete/promote, duplicates.
    "directory_import",
    "directory_rebuild",
    "directory_company_import",
    "directory_ai_clean",
    "directory_enrich",
    "directory_enrich_now",
    "directory_delete",
    "directory_promote_extras",
    "directory_match_recheck",
    "directory_bulk_decide",
    "directory_unmerge",
    "directory_add_matching",
    // Leads: bulk enrichment, manual runs, lead search, imports, site audits and playbook runs.
    "bulk_enrich",
    "enrich_now",
    "intent_check_now",
    "lead_search",
    "leads_import",
    "livoform_import",
    "site_audit",
    "playbook_run",
    // Admin › Data jobs started from the page (housekeeping and retention run on their own and are left out).
    "data_reimport",
    "data_reclean",
    "data_trash",
    "data_restore",
    "data_empty_trash",
    "data_backup",
    "data_backup_restore",
    "data_backup_test",
    "data_export",
    "data_dir_export",
    "data_compact",
    "data_clear_temp",
    "data_licence_remove",
];

/// Whether a job of this kind holds an [`Activity`] while it runs.
pub fn keeps_awake(kind: &str) -> bool {
    PERSON_STARTED_KINDS.contains(&kind)
}

/// Where activities begin and end: the system's NSProcessInfo, or a fake in tests.
pub trait Backend: Send + Sync {
    /// Begins an activity; the token is handed back to `end`.
    fn begin(&self, reason: &str) -> Option<Token>;
    fn end(&self, token: Token);
}

/// One begun activity (the system's activity object, or a fake's number).
pub enum Token {
    #[cfg(all(target_os = "macos", feature = "app"))]
    System(mac::SystemToken),
    #[allow(dead_code)]
    Fake(u64),
}

/// Held while the work runs; ends the activity when dropped.
pub struct Activity {
    backend: Arc<dyn Backend>,
    token: Option<Token>,
}

impl Activity {
    /// Begins one on the system (NSProcessInfo on macOS, nothing elsewhere).
    pub fn begin(reason: &str) -> Activity {
        Activity::begin_with(system(), reason)
    }

    pub fn begin_with(backend: Arc<dyn Backend>, reason: &str) -> Activity {
        let token = backend.begin(reason);
        Activity { backend, token }
    }

    /// For a job of this kind: an activity when the person started it, None otherwise.
    pub fn for_job(kind: &str) -> Option<Activity> {
        keeps_awake(kind).then(|| Activity::begin(&format!("climbOS is running {kind}")))
    }

    pub fn is_active(&self) -> bool {
        self.token.is_some()
    }
}

impl Drop for Activity {
    fn drop(&mut self) {
        if let Some(t) = self.token.take() {
            self.backend.end(t);
        }
    }
}

fn system() -> Arc<dyn Backend> {
    static SYSTEM: std::sync::OnceLock<Arc<dyn Backend>> = std::sync::OnceLock::new();
    SYSTEM
        .get_or_init(|| {
            #[cfg(all(target_os = "macos", feature = "app"))]
            {
                Arc::new(mac::ProcessInfo)
            }
            #[cfg(not(all(target_os = "macos", feature = "app")))]
            {
                Arc::new(Nothing)
            }
        })
        .clone()
}

#[cfg(not(all(target_os = "macos", feature = "app")))]
struct Nothing;

#[cfg(not(all(target_os = "macos", feature = "app")))]
impl Backend for Nothing {
    fn begin(&self, _: &str) -> Option<Token> {
        None
    }
    fn end(&self, _: Token) {}
}

#[cfg(all(target_os = "macos", feature = "app"))]
mod mac {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    use super::{Backend, Token};

    /// NSActivityUserInitiatedAllowingIdleSystemSleep: NSActivityUserInitiated (0x00FFFFFF, which includes
    /// NSActivityIdleSystemSleepDisabled, 1 << 20) without the system-sleep bit. NSActivityIdleDisplaySleepDisabled
    /// (1 << 40) is not in it: the display may always sleep.
    pub const USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP: u64 = 0x00FF_FFFF & !(1 << 20);

    /// The activity object NSProcessInfo returned (ended with endActivity:).
    pub struct SystemToken(Retained<AnyObject>);

    // SAFETY: NSProcessInfo's activity methods are thread-safe; the token is only passed back to endActivity:.
    unsafe impl Send for SystemToken {}
    unsafe impl Sync for SystemToken {}

    pub struct ProcessInfo;

    impl Backend for ProcessInfo {
        fn begin(&self, reason: &str) -> Option<Token> {
            autoreleasepool(|_| {
                let reason = NSString::from_str(reason);
                // SAFETY: +[NSProcessInfo processInfo] and -beginActivityWithOptions:reason: (NSActivityOptions is a
                // uint64_t; the reason an NSString) return objects; the activity object is retained here.
                unsafe {
                    let info: Option<Retained<AnyObject>> = msg_send![class!(NSProcessInfo), processInfo];
                    let info = info?;
                    let token: Option<Retained<AnyObject>> =
                        msg_send![&*info, beginActivityWithOptions: USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP, reason: &*reason];
                    token.map(|t| Token::System(SystemToken(t)))
                }
            })
        }

        fn end(&self, token: Token) {
            let Token::System(SystemToken(t)) = token else { return };
            autoreleasepool(|_| {
                // SAFETY: -endActivity: takes the object beginActivityWithOptions:reason: returned.
                unsafe {
                    let info: Option<Retained<AnyObject>> = msg_send![class!(NSProcessInfo), processInfo];
                    if let Some(info) = info {
                        let _: () = msg_send![&*info, endActivity: &*t];
                    }
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;

    #[derive(Default)]
    struct Fake {
        next: AtomicU64,
        open: Mutex<Vec<(u64, String)>>,
        ended: Mutex<Vec<u64>>,
    }

    impl Backend for Fake {
        fn begin(&self, reason: &str) -> Option<Token> {
            let id = self.next.fetch_add(1, Ordering::SeqCst);
            self.open.lock().unwrap().push((id, reason.to_string()));
            Some(Token::Fake(id))
        }
        fn end(&self, token: Token) {
            if let Token::Fake(id) = token {
                self.open.lock().unwrap().retain(|(i, _)| *i != id);
                self.ended.lock().unwrap().push(id);
            }
        }
    }

    #[test]
    fn held_while_alive_and_ended_once_on_drop() {
        let fake = Arc::new(Fake::default());
        let a = Activity::begin_with(fake.clone(), "import");
        assert!(a.is_active());
        assert_eq!(fake.open.lock().unwrap().clone(), vec![(0, "import".to_string())]);
        {
            let b = Activity::begin_with(fake.clone(), "rebuild");
            assert_eq!(fake.open.lock().unwrap().len(), 2);
            drop(b);
        }
        // The inner one ended; the outer one is still held.
        assert_eq!(*fake.ended.lock().unwrap(), vec![1]);
        assert_eq!(fake.open.lock().unwrap().len(), 1);
        drop(a);
        assert_eq!(*fake.ended.lock().unwrap(), vec![1, 0]);
        assert!(fake.open.lock().unwrap().is_empty());
    }

    #[test]
    fn ended_when_the_work_panics() {
        let fake = Arc::new(Fake::default());
        let f = fake.clone();
        let r = std::panic::catch_unwind(move || {
            let _a = Activity::begin_with(f, "import");
            panic!("the job failed");
        });
        assert!(r.is_err());
        assert!(fake.open.lock().unwrap().is_empty());
        assert_eq!(*fake.ended.lock().unwrap(), vec![0]);
    }

    #[test]
    fn only_person_started_jobs_keep_the_app_awake() {
        for k in ["directory_import", "directory_rebuild", "directory_company_import", "directory_ai_clean", "bulk_enrich", "directory_delete", "directory_promote_extras", "directory_match_recheck", "data_backup"] {
            assert!(keeps_awake(k), "{k}");
        }
        // Idle-only and scheduled work stays throttle-able.
        for k in ["directory_dup_ai", "data_housekeeping", "data_retention", "news_watch", "intent_daily", "outreach_tick", "worker_cleanup"] {
            assert!(!keeps_awake(k), "{k}");
            assert!(Activity::for_job(k).is_none(), "{k}");
        }
    }

    #[cfg(all(target_os = "macos", feature = "app"))]
    #[test]
    fn options_never_keep_the_display_or_the_mac_awake() {
        let o = mac::USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP;
        assert_eq!(o, 0x00EF_FFFF);
        assert_eq!(o & (1 << 40), 0, "display sleep");
        assert_eq!(o & (1 << 20), 0, "idle system sleep");
    }

    #[cfg(all(target_os = "macos", feature = "app"))]
    #[test]
    fn the_system_activity_begins_and_ends() {
        let a = Activity::begin("climbOS test");
        assert!(a.is_active());
        drop(a);
    }
}
