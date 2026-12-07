//! This Mac's sign-in: Google sign-in through the climbOS sign-in service, what it means for the local team, the
//! check on every launch and every 10 minutes, and signing out. The Rust side of
//! apps/mac/src/engine/account/account-core.ts. The runtime supplies the team and database work ([`AccountHost`]);
//! this decides when to do it and what the launch screen says.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use super::service::{AuthService, Checked, Redeemed, TeamBundle};
use super::{plan_team, AccountError, Identity, LaunchProgress, TeamPlan, SIGNED_OUT_NOTICE};

pub const CHECK_EVERY: Duration = Duration::from_secs(10 * 60);

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What the account needs from the rest of climbOS (the runtime; tests use a fake).
pub trait AccountHost: Send + Sync {
    fn device_id(&self) -> String;
    fn device_name(&self) -> String;
    /// team.json's team id, or None when this Mac has no team yet.
    fn local_team_id(&self) -> Option<String>;
    /// The local team's join bundle, for the Owner to upload.
    fn local_bundle(&self) -> Option<TeamBundle>;
    fn set_launch(&self, p: LaunchProgress);
    /// Saves the service's bundle as this Mac's team and copies the team's data.
    fn join_team(&self, bundle: TeamBundle) -> BoxFut<'_, Result<(), String>>;
    /// Starts a new team on this Mac (the Owner's first one); returns its bundle.
    fn create_team(&self) -> BoxFut<'_, Result<TeamBundle, String>>;
    /// Makes the Google person this Mac's local person with their role.
    fn link_person(&self, email: String, name: Option<String>, role: String) -> BoxFut<'_, Result<(), String>>;
    /// The signed-in person's role changed on the service.
    fn apply_own_role(&self, role: String) -> BoxFut<'_, ()>;
    /// Nobody is signed in any more: stop serving the app as them. Local data stays.
    fn clear_person(&self);
    /// Brings the window back to the sign-in screen.
    fn show_sign_in(&self);
    /// Which team id the service already holds (so the Owner's upload is retried until it lands).
    fn uploaded_team(&self) -> BoxFut<'_, Option<String>>;
    fn set_uploaded_team(&self, team_id: String) -> BoxFut<'_, ()>;
    /// identity.json.
    fn save_identity(&self, id: &Identity);
    fn remove_identity(&self);
    /// One Google sign-in, start to finish (signin.rs with the browser; tests answer at once).
    fn sign_in(&self, service: Arc<AuthService>, on_progress: Arc<dyn Fn(&str) + Send + Sync>, cancel: Arc<Notify>) -> BoxFut<'_, Result<Redeemed, AccountError>>;
    fn log(&self, line: &str);
    /// The service's bundle is this Mac's team with a newer key (sync/rotation.rs: the key changed while this Mac
    /// couldn't receive it): take the new key.
    fn adopt_key(&self, _bundle: TeamBundle) -> BoxFut<'_, ()> {
        Box::pin(async {})
    }
}

pub struct AccountCore {
    service: Arc<AuthService>,
    host: Arc<dyn AccountHost>,
    current: Mutex<Option<Identity>>,
    running: Mutex<Option<Arc<Notify>>>,
    signed_in: Notify,
    checks: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl AccountCore {
    pub fn new(service: Arc<AuthService>, host: Arc<dyn AccountHost>, saved: Option<Identity>) -> Arc<AccountCore> {
        Arc::new(AccountCore { service, host, current: Mutex::new(saved), running: Mutex::new(None), signed_in: Notify::new(), checks: Mutex::new(None) })
    }

    pub fn identity(&self) -> Option<Identity> {
        self.current.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn service(&self) -> &Arc<AuthService> {
        &self.service
    }

    fn set_identity(&self, id: Option<Identity>) {
        *self.current.lock().unwrap_or_else(|e| e.into_inner()) = id;
    }

    /// Resolves at the next successful sign-in.
    pub async fn wait_for_sign_in(&self) {
        self.signed_in.notified().await;
    }

    /// Shows the sign-in screen, with an optional note (why the person is signed out).
    pub fn need_sign_in(&self, notice: Option<&str>) {
        self.host.set_launch(LaunchProgress { step: "needs_signin".into(), notice: notice.map(str::to_string), ..Default::default() });
    }

    /// The launch-time check (5 s): "ok" (role refreshed), "signed_out" (the identity is gone), "offline" (carry on
    /// with the saved identity) or "none".
    pub async fn check_at_launch(&self) -> &'static str {
        let Some(id) = self.identity() else { return "none" };
        match self.service.check(&id.session).await {
            Ok(Checked::SignedOut) => {
                self.forget();
                "signed_out"
            }
            Ok(Checked::Ok { role, name, .. }) => {
                self.refresh(&role, name).await;
                self.retry_upload().await;
                "ok"
            }
            Err(e) => {
                self.host.log(&format!("couldn't check the sign-in, carrying on offline: {e}"));
                "offline"
            }
        }
    }

    /// Every 10 minutes while running: a 401 returns to the sign-in screen; a new role is applied.
    pub fn start_checks(self: &Arc<Self>, every: Duration) {
        self.stop_checks();
        let me = Arc::downgrade(self);
        let h = tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                let Some(me) = me.upgrade() else { return };
                me.check_now().await;
            }
        });
        *self.checks.lock().unwrap_or_else(|e| e.into_inner()) = Some(h);
    }

    pub fn stop_checks(&self) {
        if let Some(h) = self.checks.lock().unwrap_or_else(|e| e.into_inner()).take() {
            h.abort();
        }
    }

    pub async fn check_now(&self) {
        let Some(id) = self.identity() else { return };
        match self.service.check(&id.session).await {
            Ok(Checked::SignedOut) => self.signed_out_by_service(),
            Ok(Checked::Ok { role, name, .. }) => self.refresh(&role, name).await,
            // Offline: try again next time.
            Err(_) => {}
        }
    }

    /// The service ended this session (401 anywhere): forget it and show the sign-in screen.
    /// Ends this sign-in with `notice` on the sign-in screen (the team's key changed and this Mac had no copy: a new
    /// sign-in brings the service's bundle with the new key).
    pub fn sign_in_again(&self, notice: &str) {
        if self.identity().is_none() {
            return;
        }
        self.forget();
        self.host.clear_person();
        self.need_sign_in(Some(notice));
        self.host.show_sign_in();
    }

    pub fn signed_out_by_service(&self) {
        if self.identity().is_none() {
            return;
        }
        self.forget();
        self.host.clear_person();
        self.need_sign_in(Some(SIGNED_OUT_NOTICE));
        self.host.show_sign_in();
    }

    /// Sign out (account menu): revoke the session, forget it, show the sign-in screen. Local data stays.
    pub async fn sign_out(&self) {
        if let Some(id) = self.identity() {
            if let Err(e) = self.service.sign_out(&id.session).await {
                self.host.log(&format!("sign-out didn't reach the service: {e}"));
            }
        }
        self.forget();
        self.host.clear_person();
        self.need_sign_in(None);
        self.host.show_sign_in();
    }

    /// The person's own role changed on the service (from the team list).
    pub async fn own_role_changed(&self, role: &str) {
        let name = self.identity().and_then(|i| i.name);
        self.refresh(role, name).await;
    }

    async fn refresh(&self, role: &str, name: Option<String>) {
        let Some(id) = self.identity() else { return };
        if id.role != role || name.as_ref().is_some_and(|n| Some(n) != id.name.as_ref()) {
            let next = Identity { role: role.into(), name: name.or(id.name.clone()), ..id.clone() };
            self.host.save_identity(&next);
            self.set_identity(Some(next));
        }
        if id.role != role {
            self.host.apply_own_role(role.into()).await;
        }
    }

    fn forget(&self) {
        self.set_identity(None);
        self.host.remove_identity();
    }

    /// The Owner's Mac: puts the local team's bundle on the service if it isn't there yet.
    async fn retry_upload(&self) {
        let (Some(id), Some(bundle)) = (self.identity(), self.host.local_bundle()) else { return };
        if id.role != "owner" || self.host.uploaded_team().await.as_deref() == Some(bundle.team_id.as_str()) {
            return;
        }
        match self.service.put_team(&id.session, &bundle).await {
            Ok(()) => self.host.set_uploaded_team(bundle.team_id).await,
            Err(e) => self.host.log(&format!("couldn't upload the team bundle yet: {e}")),
        }
    }

    pub fn cancel(&self) {
        if let Some(n) = self.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            n.notify_one();
        }
    }

    pub fn is_signing_in(&self) -> bool {
        self.running.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    /// Starts Google sign-in (the Sign in with Google button). Its progress and outcome arrive as launch steps.
    pub fn start(self: &Arc<Self>) {
        let cancel = Arc::new(Notify::new());
        {
            let mut r = self.running.lock().unwrap_or_else(|e| e.into_inner());
            if r.is_some() {
                return;
            }
            *r = Some(cancel.clone());
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            me.run(cancel).await;
            *me.running.lock().unwrap_or_else(|e| e.into_inner()) = None;
        });
    }

    /// One sign-in, start to finish (start() runs it in the background; tests await it).
    pub async fn run(&self, cancel: Arc<Notify>) {
        let host = self.host.clone();
        let step = move |detail: &str| host.set_launch(LaunchProgress::with("signing_in", detail));
        step("Opening Google in your browser");
        let mut session: Option<String> = None;
        let r: Result<(), AccountError> = async {
            let progress: Arc<dyn Fn(&str) + Send + Sync> = {
                let host = self.host.clone();
                Arc::new(move |d: &str| host.set_launch(LaunchProgress::with("signing_in", d)))
            };
            let answer = self.host.sign_in(self.service.clone(), progress, cancel.clone()).await?;
            let (s, email, name, role, team) = match answer {
                Redeemed::NotInvited { email } => {
                    self.host.set_launch(LaunchProgress { step: "needs_signin".into(), not_invited: Some(email), ..Default::default() });
                    return Ok(());
                }
                Redeemed::Expired => {
                    self.need_sign_in(Some("That sign-in expired. Choose Sign in with Google to try again."));
                    return Ok(());
                }
                Redeemed::Ok { session, email, name, role, team } => (session, email, name, role, team),
            };
            session = Some(s.clone());
            let plan = plan_team(self.host.local_team_id().as_deref(), &role, team.as_ref());
            match &plan {
                TeamPlan::Refuse(m) => {
                    let _ = self.service.sign_out(&s).await;
                    session = None;
                    self.need_sign_in(Some(m));
                    return Ok(());
                }
                TeamPlan::Join(bundle) => {
                    step("Joining your team");
                    self.host.join_team(bundle.clone()).await.map_err(AccountError::Other)?;
                    self.host.set_uploaded_team(bundle.team_id.clone()).await;
                }
                TeamPlan::Create | TeamPlan::Upload => {
                    step("Setting up your team");
                    let bundle = if plan == TeamPlan::Create { Some(self.host.create_team().await.map_err(AccountError::Other)?) } else { self.host.local_bundle() };
                    if let Some(bundle) = bundle {
                        // The team works on this Mac even when this upload fails; it is retried on the next launch.
                        match self.service.put_team(&s, &bundle).await {
                            Ok(()) => self.host.set_uploaded_team(bundle.team_id.clone()).await,
                            Err(e) => self.host.log(&format!("couldn't upload the team bundle yet: {e}")),
                        }
                    }
                }
                TeamPlan::Keep => {
                    if let Some(t) = &team {
                        self.host.adopt_key(t.clone()).await;
                        self.host.set_uploaded_team(t.team_id.clone()).await;
                    }
                }
            }
            step("Opening climbOS as you");
            let identity = Identity { email: email.clone(), name: name.clone(), role: role.clone(), session: s, signed_in_at: crate::db::values::iso_from_unix_ms(crate::sync::controller::now_ms() as i64) };
            self.host.link_person(email, name, role).await.map_err(AccountError::Other)?;
            self.host.save_identity(&identity);
            self.set_identity(Some(identity));
            session = None;
            self.signed_in.notify_waiters();
            Ok(())
        }
        .await;
        if let Err(e) = r {
            // A session that came back but couldn't be used is ended, so it doesn't linger on the service.
            if let Some(s) = session {
                let _ = self.service.sign_out(&s).await;
            }
            match &e {
                AccountError::SignIn { reason, .. } if reason == "cancelled" => self.need_sign_in(None),
                AccountError::SignIn { message, .. } | AccountError::Offline(message) => self.need_sign_in(Some(message)),
                e if e.is_signed_out() => self.need_sign_in(Some(SIGNED_OUT_NOTICE)),
                e => {
                    self.host.log(&format!("sign-in failed: {e}"));
                    self.need_sign_in(Some(&format!("climbOS couldn't finish signing you in: {e}")));
                }
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A host that records what the account asked for; the "browser" answers with `answer`.
    pub struct FakeHost {
        pub answer: Mutex<Option<Result<Redeemed, AccountError>>>,
        pub team: Mutex<Option<String>>,
        pub launches: Mutex<Vec<LaunchProgress>>,
        pub linked: Mutex<Vec<(String, String)>>,
        pub saved: Mutex<Option<Identity>>,
        pub cleared: AtomicUsize,
        pub uploaded: Mutex<Option<String>>,
    }

    impl FakeHost {
        pub fn new(team: Option<&str>, answer: Result<Redeemed, AccountError>) -> Arc<FakeHost> {
            Arc::new(FakeHost { answer: Mutex::new(Some(answer)), team: Mutex::new(team.map(str::to_string)), launches: Mutex::new(vec![]), linked: Mutex::new(vec![]), saved: Mutex::new(None), cleared: AtomicUsize::new(0), uploaded: Mutex::new(None) })
        }
        pub fn last(&self) -> LaunchProgress {
            self.launches.lock().unwrap().last().cloned().unwrap()
        }
    }

    impl AccountHost for FakeHost {
        fn device_id(&self) -> String {
            "aaaa000000000001".into()
        }
        fn device_name(&self) -> String {
            "Test Mac".into()
        }
        fn local_team_id(&self) -> Option<String> {
            self.team.lock().unwrap().clone()
        }
        fn local_bundle(&self) -> Option<TeamBundle> {
            self.local_team_id().map(|t| TeamBundle { team_id: t, team_key: "k".into(), connections_key: "c".into(), unsubscribe_secret: "u".into(), relay_url: None, ..Default::default() })
        }
        fn set_launch(&self, p: LaunchProgress) {
            self.launches.lock().unwrap().push(p);
        }
        fn join_team(&self, bundle: TeamBundle) -> BoxFut<'_, Result<(), String>> {
            Box::pin(async move {
                *self.team.lock().unwrap() = Some(bundle.team_id);
                Ok(())
            })
        }
        fn create_team(&self) -> BoxFut<'_, Result<TeamBundle, String>> {
            Box::pin(async move {
                *self.team.lock().unwrap() = Some("new-team".into());
                Ok(self.local_bundle().unwrap())
            })
        }
        fn link_person(&self, email: String, _name: Option<String>, role: String) -> BoxFut<'_, Result<(), String>> {
            Box::pin(async move {
                self.linked.lock().unwrap().push((email, role));
                Ok(())
            })
        }
        fn apply_own_role(&self, _role: String) -> BoxFut<'_, ()> {
            Box::pin(async {})
        }
        fn clear_person(&self) {
            self.cleared.fetch_add(1, Ordering::SeqCst);
        }
        fn show_sign_in(&self) {}
        fn uploaded_team(&self) -> BoxFut<'_, Option<String>> {
            Box::pin(async move { self.uploaded.lock().unwrap().clone() })
        }
        fn set_uploaded_team(&self, team_id: String) -> BoxFut<'_, ()> {
            Box::pin(async move {
                *self.uploaded.lock().unwrap() = Some(team_id);
            })
        }
        fn save_identity(&self, id: &Identity) {
            *self.saved.lock().unwrap() = Some(id.clone());
        }
        fn remove_identity(&self) {
            *self.saved.lock().unwrap() = None;
        }
        fn sign_in(&self, _service: Arc<AuthService>, _p: Arc<dyn Fn(&str) + Send + Sync>, _cancel: Arc<Notify>) -> BoxFut<'_, Result<Redeemed, AccountError>> {
            Box::pin(async move { self.answer.lock().unwrap().take().unwrap() })
        }
        fn log(&self, _line: &str) {}
    }

    fn ok(role: &str, team: Option<&str>) -> Result<Redeemed, AccountError> {
        Ok(Redeemed::Ok {
            session: "sess".into(),
            email: "me@example.com".into(),
            name: Some("Me".into()),
            role: role.into(),
            team: team.map(|t| TeamBundle { team_id: t.into(), team_key: "k".into(), connections_key: "c".into(), unsubscribe_secret: "u".into(), relay_url: None, ..Default::default() }),
        })
    }

    // The service is never reached in these tests except for sign-out and the upload, which go to a closed port.
    fn service() -> Arc<AuthService> {
        Arc::new(AuthService::new("http://127.0.0.1:9"))
    }

    #[test]
    fn a_member_joins_the_team_the_service_hands_out() {
        tauri::async_runtime::block_on(async {
            let host = FakeHost::new(None, ok("member", Some("t1")));
            let a = AccountCore::new(service(), host.clone(), None);
            a.run(Arc::new(Notify::new())).await;
            assert_eq!(host.local_team_id().as_deref(), Some("t1"));
            assert_eq!(host.linked.lock().unwrap().as_slice(), [("me@example.com".to_string(), "member".to_string())]);
            assert_eq!(a.identity().unwrap().session, "sess");
            assert_eq!(host.saved.lock().unwrap().as_ref().unwrap().email, "me@example.com");
            assert_eq!(host.last().detail.as_deref(), Some("Opening climbOS as you"));
        });
    }

    #[test]
    fn the_owners_first_mac_starts_the_team_and_others_are_refused_without_one() {
        tauri::async_runtime::block_on(async {
            let host = FakeHost::new(None, ok("owner", None));
            let a = AccountCore::new(service(), host.clone(), None);
            a.run(Arc::new(Notify::new())).await;
            assert_eq!(host.local_team_id().as_deref(), Some("new-team"));
            assert!(a.identity().is_some());

            let host = FakeHost::new(None, ok("admin", None));
            let a = AccountCore::new(service(), host.clone(), None);
            a.run(Arc::new(Notify::new())).await;
            assert!(a.identity().is_none());
            assert_eq!(host.last(), LaunchProgress { step: "needs_signin".into(), notice: Some(super::super::NOT_SET_UP.into()), ..Default::default() });

            let host = FakeHost::new(Some("mine"), ok("member", Some("other")));
            let a = AccountCore::new(service(), host.clone(), None);
            a.run(Arc::new(Notify::new())).await;
            assert_eq!(host.last().notice.as_deref(), Some(super::super::OTHER_TEAM));
        });
    }

    #[test]
    fn not_invited_cancelled_and_offline_return_to_the_sign_in_screen() {
        tauri::async_runtime::block_on(async {
            let host = FakeHost::new(None, Ok(Redeemed::NotInvited { email: "x@y.z".into() }));
            AccountCore::new(service(), host.clone(), None).run(Arc::new(Notify::new())).await;
            assert_eq!(host.last().not_invited.as_deref(), Some("x@y.z"));
            let host = FakeHost::new(None, Err(AccountError::SignIn { reason: "cancelled".into(), message: "Sign-in was cancelled.".into() }));
            AccountCore::new(service(), host.clone(), None).run(Arc::new(Notify::new())).await;
            assert_eq!(host.last(), LaunchProgress::step("needs_signin"));
            let host = FakeHost::new(None, Err(AccountError::offline()));
            AccountCore::new(service(), host.clone(), None).run(Arc::new(Notify::new())).await;
            assert!(host.last().notice.unwrap().contains("can't be reached"));
        });
    }

    #[test]
    fn sign_out_forgets_the_identity_and_a_launch_check_offline_keeps_it() {
        tauri::async_runtime::block_on(async {
            let id = Identity { email: "me@example.com".into(), name: None, role: "owner".into(), session: "s".into(), signed_in_at: "x".into() };
            let host = FakeHost::new(Some("t"), ok("owner", None));
            let a = AccountCore::new(service(), host.clone(), Some(id.clone()));
            // The service is out of reach: carry on with the saved identity.
            assert_eq!(a.check_at_launch().await, "offline");
            assert!(a.identity().is_some());
            a.sign_out().await;
            assert!(a.identity().is_none());
            assert_eq!(host.cleared.load(Ordering::SeqCst), 1);
            assert_eq!(host.last(), LaunchProgress::step("needs_signin"));
        });
    }
}
